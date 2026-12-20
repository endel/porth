// WebGL2RenderingContext on GLES 3.0: the generated 1:1 calls plus everything WebGL shapes differently
import { canvasSize } from './native.js';
import { stats } from './stats.js';
import { constants as C, methods as webglMethods } from './webgl2-api.js';
import { WebGL2Generated } from './webgl2-generated.js';
import {
  WebGLShader, WebGLProgram, WebGLUniformLocation, WebGLActiveInfo, WebGLShaderPrecisionFormat, WebGLSync,
} from './webgl2-objects.js';

Porffor.c`
#include "porth_canvas.h"

// upload pixels to a texture, flipping rows when asked; dom sources ignore the unpack row state
static void pw_tex_upload(int sub, int dims, GLenum target, GLint level, GLint ifmt, GLint x, GLint y, GLint z,
    GLsizei w, GLsizei h, GLsizei d, GLenum format, GLenum type, const u8 *data, size_t row_bytes, int flip, int dom) {
  u8 *tmp = NULL;
  if (data && flip && h > 1 && row_bytes > 0) {
    const size_t slices = d > 0 ? (size_t)d : 1;
    tmp = malloc(row_bytes * (size_t)h * slices);
    for (size_t s = 0; s < slices; s++) for (GLsizei r = 0; r < h; r++)
      memcpy(tmp + (s * h + r) * row_bytes, data + (s * h + (h - 1 - r)) * row_bytes, row_bytes);
    data = tmp;
  }
  GLint align = 4, row_length = 0, skip_rows = 0, skip_pixels = 0;
  if (dom) {
    glGetIntegerv(GL_UNPACK_ALIGNMENT, &align);
    glGetIntegerv(GL_UNPACK_ROW_LENGTH, &row_length);
    glGetIntegerv(GL_UNPACK_SKIP_ROWS, &skip_rows);
    glGetIntegerv(GL_UNPACK_SKIP_PIXELS, &skip_pixels);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
    glPixelStorei(GL_UNPACK_SKIP_ROWS, 0);
    glPixelStorei(GL_UNPACK_SKIP_PIXELS, 0);
  }
  if (dims == 2) {
    if (sub) glTexSubImage2D(target, level, x, y, w, h, format, type, data);
      else glTexImage2D(target, level, ifmt, w, h, 0, format, type, data);
  } else {
    if (sub) glTexSubImage3D(target, level, x, y, z, w, h, d, format, type, data);
      else glTexImage3D(target, level, ifmt, w, h, d, 0, format, type, data);
  }
  if (dom) {
    glPixelStorei(GL_UNPACK_ALIGNMENT, align);
    glPixelStorei(GL_UNPACK_ROW_LENGTH, row_length);
    glPixelStorei(GL_UNPACK_SKIP_ROWS, skip_rows);
    glPixelStorei(GL_UNPACK_SKIP_PIXELS, skip_pixels);
  }
  free(tmp);
}

// dom sources are straight rgba8: narrow them to the format's channels and premultiply when the page asked
static u8 *pw_dom_pixels(const u8 *rgba, size_t count, int channels, int premultiply) {
  u8 *out = malloc(count * (size_t)channels + 1);
  for (size_t i = 0; i < count; i++) {
    const u8 *p = rgba + i * 4;
    u8 *o = out + i * (size_t)channels;
    const u32 a = premultiply ? p[3] : 255;
    for (int c = 0; c < channels; c++) o[c] = c < 3 ? (u8)((p[c] * a + 127) / 255) : p[c];
  }
  return out;
}

static jsval pw_info_log(GLuint object, int program) {
  GLint n = 0;
  if (program) glGetProgramiv(object, GL_INFO_LOG_LENGTH, &n); else glGetShaderiv(object, GL_INFO_LOG_LENGTH, &n);
  char *buf = malloc(n + 1);
  GLsizei got = 0;
  if (program) glGetProgramInfoLog(object, n + 1, &got, buf); else glGetShaderInfoLog(object, n + 1, &got, buf);
  const jsval out = porf_bstr_of(buf, got);
  free(buf);
  return out;
}

// data pointer for an upload: 1 typed array (+ byte offset), 2 bound buffer offset, else none
#define PW_DATA(kind, view, offset) ((const u8 *)((int)NUM(kind) == 1 ? (u8 *)PW_VIEW(view) + (size_t)NUM(offset) : (int)NUM(kind) == 2 ? (u8 *)(uintptr_t)NUM(offset) : NULL))
`;

const isView = x => ArrayBuffer.isView(x);
const isDomSource = x => x !== null && typeof x === 'object' && !isView(x) && !(x instanceof ArrayBuffer);

const f32 = (data, offset, length) => {
  let out = data instanceof Float32Array ? data : new Float32Array(data);
  if (offset || length) out = out.subarray(offset ?? 0, length ? (offset ?? 0) + length : out.length);
  return out;
};
const i32 = (data, offset, length) => {
  let out = data instanceof Int32Array ? data : new Int32Array(data);
  if (offset || length) out = out.subarray(offset ?? 0, length ? (offset ?? 0) + length : out.length);
  return out;
};
const u32 = (data, offset, length) => {
  let out = data instanceof Uint32Array ? data : new Uint32Array(data);
  if (offset || length) out = out.subarray(offset ?? 0, length ? (offset ?? 0) + length : out.length);
  return out;
};

// bytes per pixel, for flipping rows of typed array uploads
const channels = {
  [C.RED]: 1, [C.RED_INTEGER]: 1, [C.ALPHA]: 1, [C.LUMINANCE]: 1, [C.DEPTH_COMPONENT]: 1, [C.DEPTH_STENCIL]: 1,
  [C.RG]: 2, [C.RG_INTEGER]: 2, [C.LUMINANCE_ALPHA]: 2,
  [C.RGB]: 3, [C.RGB_INTEGER]: 3,
  [C.RGBA]: 4, [C.RGBA_INTEGER]: 4,
};
const typeBytes = {
  [C.UNSIGNED_BYTE]: 1, [C.BYTE]: 1, [C.UNSIGNED_SHORT]: 2, [C.SHORT]: 2, [C.HALF_FLOAT]: 2,
  [C.UNSIGNED_INT]: 4, [C.INT]: 4, [C.FLOAT]: 4,
};
const packedBytes = {
  [C.UNSIGNED_SHORT_5_6_5]: 2, [C.UNSIGNED_SHORT_4_4_4_4]: 2, [C.UNSIGNED_SHORT_5_5_5_1]: 2,
  [C.UNSIGNED_INT_2_10_10_10_REV]: 4, [C.UNSIGNED_INT_10F_11F_11F_REV]: 4, [C.UNSIGNED_INT_5_9_9_9_REV]: 4,
  [C.UNSIGNED_INT_24_8]: 4, [C.FLOAT_32_UNSIGNED_INT_24_8_REV]: 8,
};
const pixelBytes = (format, type) => packedBytes[type] ?? (channels[format] ?? 4) * (typeBytes[type] ?? 1);

// getParameter result shapes
const stringParams = new Set([ C.VENDOR, C.RENDERER, C.VERSION, C.SHADING_LANGUAGE_VERSION ]);
const int4Params = new Set([ C.VIEWPORT, C.SCISSOR_BOX ]);
const int2Params = new Set([ C.MAX_VIEWPORT_DIMS ]);
const float4Params = new Set([ C.COLOR_CLEAR_VALUE, C.BLEND_COLOR ]);
const float2Params = new Set([ C.DEPTH_RANGE, C.ALIASED_LINE_WIDTH_RANGE, C.ALIASED_POINT_SIZE_RANGE ]);
const floatParams = new Set([
  C.LINE_WIDTH, C.POLYGON_OFFSET_FACTOR, C.POLYGON_OFFSET_UNITS, C.SAMPLE_COVERAGE_VALUE, C.DEPTH_CLEAR_VALUE,
  C.MAX_TEXTURE_LOD_BIAS, 0x84FF, // MAX_TEXTURE_MAX_ANISOTROPY_EXT
]);
const boolParams = new Set([
  C.BLEND, C.CULL_FACE, C.DEPTH_TEST, C.DITHER, C.POLYGON_OFFSET_FILL, C.SAMPLE_ALPHA_TO_COVERAGE, C.SAMPLE_COVERAGE,
  C.SCISSOR_TEST, C.STENCIL_TEST, C.DEPTH_WRITEMASK, C.RASTERIZER_DISCARD, C.SAMPLE_COVERAGE_INVERT,
  C.TRANSFORM_FEEDBACK_ACTIVE, C.TRANSFORM_FEEDBACK_PAUSED,
]);
const bindingParams = {
  [C.ARRAY_BUFFER_BINDING]: 'buffer', [C.ELEMENT_ARRAY_BUFFER_BINDING]: 'buffer', [C.UNIFORM_BUFFER_BINDING]: 'buffer',
  [C.COPY_READ_BUFFER_BINDING]: 'buffer', [C.COPY_WRITE_BUFFER_BINDING]: 'buffer', [C.PIXEL_PACK_BUFFER_BINDING]: 'buffer',
  [C.PIXEL_UNPACK_BUFFER_BINDING]: 'buffer', [C.TRANSFORM_FEEDBACK_BUFFER_BINDING]: 'buffer',
  [C.CURRENT_PROGRAM]: 'program', [C.FRAMEBUFFER_BINDING]: 'framebuffer', [C.READ_FRAMEBUFFER_BINDING]: 'framebuffer',
  [C.RENDERBUFFER_BINDING]: 'renderbuffer', [C.TEXTURE_BINDING_2D]: 'texture', [C.TEXTURE_BINDING_CUBE_MAP]: 'texture',
  [C.TEXTURE_BINDING_3D]: 'texture', [C.TEXTURE_BINDING_2D_ARRAY]: 'texture', [C.VERTEX_ARRAY_BINDING]: 'vertexArray',
  [C.SAMPLER_BINDING]: 'sampler',
};

// WebGL extensions the page can ask for, kept when the driver has every GLES one it needs (`gles`, else GL_<name>):
// those Chrome offers on ANGLE that are constants and shader text alone
const range = (prefix, names, first) => Object.fromEntries(names.map((n, i) => [ `${prefix}${n}`, first + i ]));
const astcSizes = [ '4x4', '5x4', '5x5', '6x5', '6x6', '8x5', '8x6', '8x8', '10x5', '10x6', '10x8', '10x10', '12x10', '12x12' ];
const extensions = {
  EXT_color_buffer_float: {},
  EXT_color_buffer_half_float: {},
  OES_texture_float_linear: {},
  EXT_float_blend: {},
  EXT_texture_filter_anisotropic: { TEXTURE_MAX_ANISOTROPY_EXT: 0x84FE, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84FF },
  KHR_parallel_shader_compile: { COMPLETION_STATUS_KHR: 0x91B1 },
  EXT_texture_norm16: { R16_EXT: 0x822A, RG16_EXT: 0x822C, RGB16_EXT: 0x8054, RGBA16_EXT: 0x805B, R16_SNORM_EXT: 0x8F98, RG16_SNORM_EXT: 0x8F99, RGB16_SNORM_EXT: 0x8F9A, RGBA16_SNORM_EXT: 0x8F9B },
  EXT_texture_compression_bptc: { COMPRESSED_RGBA_BPTC_UNORM_EXT: 0x8E8C, COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT: 0x8E8D, COMPRESSED_RGB_BPTC_SIGNED_FLOAT_EXT: 0x8E8E, COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT_EXT: 0x8E8F },
  EXT_texture_compression_rgtc: { COMPRESSED_RED_RGTC1_EXT: 0x8DBB, COMPRESSED_SIGNED_RED_RGTC1_EXT: 0x8DBC, COMPRESSED_RED_GREEN_RGTC2_EXT: 0x8DBD, COMPRESSED_SIGNED_RED_GREEN_RGTC2_EXT: 0x8DBE },
  WEBGL_compressed_texture_s3tc: { gles: [ 'GL_EXT_texture_compression_dxt1', 'GL_ANGLE_texture_compression_dxt3', 'GL_ANGLE_texture_compression_dxt5' ],
    COMPRESSED_RGB_S3TC_DXT1_EXT: 0x83F0, COMPRESSED_RGBA_S3TC_DXT1_EXT: 0x83F1, COMPRESSED_RGBA_S3TC_DXT3_EXT: 0x83F2, COMPRESSED_RGBA_S3TC_DXT5_EXT: 0x83F3 },
  WEBGL_compressed_texture_s3tc_srgb: { gles: [ 'GL_EXT_texture_compression_s3tc_srgb' ],
    COMPRESSED_SRGB_S3TC_DXT1_EXT: 0x8C4C, COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT: 0x8C4D, COMPRESSED_SRGB_ALPHA_S3TC_DXT3_EXT: 0x8C4E, COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT: 0x8C4F },
  WEBGL_compressed_texture_etc: { gles: [ 'GL_OES_compressed_ETC2_RGB8_texture' ],
    ...range('COMPRESSED_', [ 'R11_EAC', 'SIGNED_R11_EAC', 'RG11_EAC', 'SIGNED_RG11_EAC', 'RGB8_ETC2', 'SRGB8_ETC2', 'RGB8_PUNCHTHROUGH_ALPHA1_ETC2', 'SRGB8_PUNCHTHROUGH_ALPHA1_ETC2', 'RGBA8_ETC2_EAC', 'SRGB8_ALPHA8_ETC2_EAC' ], 0x9270) },
  WEBGL_compressed_texture_etc1: { gles: [ 'GL_OES_compressed_ETC1_RGB8_texture' ], COMPRESSED_RGB_ETC1_WEBGL: 0x8D64 },
  WEBGL_compressed_texture_astc: { gles: [ 'GL_KHR_texture_compression_astc_ldr' ], getSupportedProfiles: () => [ 'ldr' ],
    ...range('COMPRESSED_RGBA_ASTC_', astcSizes.map(x => `${x}_KHR`), 0x93B0), ...range('COMPRESSED_SRGB8_ALPHA8_ASTC_', astcSizes.map(x => `${x}_KHR`), 0x93D0) },
  WEBGL_clip_cull_distance: { gles: [ 'GL_ANGLE_clip_cull_distance' ], MAX_CLIP_DISTANCES_WEBGL: 0x0D32, MAX_CULL_DISTANCES_WEBGL: 0x82F9,
    MAX_COMBINED_CLIP_AND_CULL_DISTANCES_WEBGL: 0x82FA, ...range('CLIP_DISTANCE', [ 0, 1, 2, 3, 4, 5, 6, 7 ].map(i => `${i}_WEBGL`), 0x3000) },
  EXT_depth_clamp: { DEPTH_CLAMP_EXT: 0x864F },
  EXT_render_snorm: {},
  EXT_conservative_depth: {},
  NV_shader_noperspective_interpolation: {},
  OES_sample_variables: {},
  OES_shader_multisample_interpolation: { MIN_FRAGMENT_INTERPOLATION_OFFSET_OES: 0x8E5B, MAX_FRAGMENT_INTERPOLATION_OFFSET_OES: 0x8E5C, FRAGMENT_INTERPOLATION_OFFSET_BITS_OES: 0x8E5D },
  WEBGL_blend_func_extended: { gles: [ 'GL_EXT_blend_func_extended' ], SRC1_COLOR_WEBGL: 0x88F9, SRC1_ALPHA_WEBGL: 0x8589,
    ONE_MINUS_SRC1_COLOR_WEBGL: 0x88FA, ONE_MINUS_SRC1_ALPHA_WEBGL: 0x88FB, MAX_DUAL_SOURCE_DRAW_BUFFERS_WEBGL: 0x88FC },
  WEBGL_stencil_texturing: { gles: [ 'GL_ANGLE_stencil_texturing' ], DEPTH_STENCIL_TEXTURE_MODE_WEBGL: 0x90EA, STENCIL_INDEX_WEBGL: 0x1901 },
  WEBGL_render_shared_exponent: { gles: [ 'GL_QCOM_render_shared_exponent' ] },
  WEBGL_debug_renderer_info: { gles: [], UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 },
  WEBGL_lose_context: { gles: [], loseContext() {}, restoreContext() {} },
};
// what the page sees: the constants and functions, without the GLES names
const extensionObjects = Object.fromEntries(Object.entries(extensions).map(([ name, { gles, ...rest } ]) => [ name, rest ]));

export class WebGL2RenderingContext extends WebGL2Generated {
  constructor(canvas, attributes) {
    super();
    this.canvas = canvas;
    this.drawingBufferColorSpace = 'srgb';
    this.unpackColorSpace = 'srgb';
    this._attributes = attributes;
    this._objects = new Map();
    this._shaderSources = new Map();
    this._flipY = false;
    this._premultiplyAlpha = false;
    this._unpackAlignment = 4;
  }
  // the window's buffer resized as its size is set, as a browser's is: a page that draws once, before its first frame,
  // draws at that size
  _resized() {
    if (this.canvas._surface === true) canvasSize(this.canvas.width, this.canvas.height);
  }

  get drawingBufferWidth() { return this.canvas.width; }
  get drawingBufferHeight() { return this.canvas.height; }

  _track(object, kind) {
    let byHandle = this._objects.get(kind);
    if (!byHandle) this._objects.set(kind, byHandle = new Map());
    byHandle.set(object._h, object);
    return object;
  }
  _untrack(object, kind) {
    this._objects.get(kind)?.delete(object._h);
  }
  _lookup(kind, handle) {
    return handle === 0 ? null : this._objects.get(kind)?.get(handle) ?? null;
  }

  getContextAttributes() {
    const a = this._attributes;
    return {
      alpha: a.alpha !== false, antialias: a.antialias !== false, depth: a.depth !== false, stencil: !!a.stencil,
      premultipliedAlpha: a.premultipliedAlpha !== false, preserveDrawingBuffer: !!a.preserveDrawingBuffer,
      powerPreference: a.powerPreference ?? 'default', failIfMajorPerformanceCaveat: false, desynchronized: false, xrCompatible: false,
    };
  }
  isContextLost() { return false; }
  getSupportedExtensions() {
    if (!this._extensions) {
      const driver = ` ${this._getString(0x1F03)} `; // GL_EXTENSIONS
      this._extensions = Object.keys(extensions).filter(x => (extensions[x].gles ?? [ `GL_${x}` ]).every(g => driver.includes(` ${g} `)));
      if (driver.includes(' GL_KHR_texture_compression_astc_hdr ')) extensionObjects.WEBGL_compressed_texture_astc.getSupportedProfiles = () => [ 'ldr', 'hdr' ];
    }
    return [ ...this._extensions ];
  }
  getExtension(name) { return this.getSupportedExtensions().includes(name) ? extensionObjects[name] : null; }
  makeXRCompatible() { return Promise.resolve(); }

  // shaders and programs
  compileShader(shader) {
    const start = performance.now();
    super.compileShader(shader);
    stats.shaders += performance.now() - start;
  }
  linkProgram(program) {
    const start = performance.now();
    super.linkProgram(program);
    stats.shaders += performance.now() - start;
  }
  createShader(type) {
    let out = 0;
    Porffor.c`${out} = glCreateShader((GLenum)NUM(${type}));`;
    return out === 0 ? null : this._track(new WebGLShader(out), 'shader');
  }
  shaderSource(shader, source) {
    this._shaderSources.set(shader._h, source);
    const h = shader._h, src = source;
    Porffor.c`{ char *s = pw_cstr(${src}); const GLchar *list[1] = { s }; glShaderSource((GLuint)NUM(${h}), 1, list, NULL); free(s); }`;
  }
  getShaderSource(shader) { return this._shaderSources.get(shader._h) ?? null; }
  getShaderParameter(shader, pname) {
    const h = shader._h;
    let out = 0;
    Porffor.c`{ GLint v = 0; glGetShaderiv((GLuint)NUM(${h}), (GLenum)NUM(${pname}), &v); ${out} = v; }`;
    return pname === C.SHADER_TYPE ? out : out !== 0;
  }
  getShaderInfoLog(shader) {
    const h = shader._h;
    let out;
    Porffor.c`${out} = pw_info_log((GLuint)NUM(${h}), 0);`;
    return out;
  }
  createProgram() {
    let out = 0;
    Porffor.c`${out} = glCreateProgram();`;
    return this._track(new WebGLProgram(out), 'program');
  }
  getProgramParameter(program, pname) {
    const h = program._h;
    let out = 0;
    Porffor.c`{ GLint v = 0; glGetProgramiv((GLuint)NUM(${h}), (GLenum)NUM(${pname}), &v); ${out} = v; }`;
    return pname === C.LINK_STATUS || pname === C.VALIDATE_STATUS || pname === C.DELETE_STATUS || pname === 0x91B1 ? out !== 0 : out;
  }
  getProgramInfoLog(program) {
    const h = program._h;
    let out;
    Porffor.c`${out} = pw_info_log((GLuint)NUM(${h}), 1);`;
    return out;
  }
  getAttribLocation(program, name) {
    const h = program._h;
    let out = 0;
    Porffor.c`{ char *s = pw_cstr(${name}); ${out} = glGetAttribLocation((GLuint)NUM(${h}), s); free(s); }`;
    return out;
  }
  bindAttribLocation(program, at, name) {
    const h = program._h;
    Porffor.c`{ char *s = pw_cstr(${name}); glBindAttribLocation((GLuint)NUM(${h}), (GLuint)NUM(${at}), s); free(s); }`;
  }
  getUniformLocation(program, name) {
    const h = program._h;
    let out = 0;
    Porffor.c`{ char *s = pw_cstr(${name}); ${out} = glGetUniformLocation((GLuint)NUM(${h}), s); free(s); }`;
    return out === -1 ? null : new WebGLUniformLocation(out);
  }
  getUniformBlockIndex(program, name) {
    const h = program._h;
    let out = 0;
    Porffor.c`{ char *s = pw_cstr(${name}); ${out} = glGetUniformBlockIndex((GLuint)NUM(${h}), s); free(s); }`;
    return out;
  }
  getActiveUniform(program, at) { return this._activeInfo(program._h, at, 0); }
  getActiveAttrib(program, at) { return this._activeInfo(program._h, at, 1); }
  _activeInfo(h, at, attrib) {
    let name, size = 0, type = 0, length = 0;
    Porffor.c`{
  GLchar buf[256];
  GLsizei len = 0;
  GLint sz = 0;
  GLenum ty = 0;
  if ((int)NUM(${attrib})) glGetActiveAttrib((GLuint)NUM(${h}), (GLuint)NUM(${at}), 256, &len, &sz, &ty, buf);
    else glGetActiveUniform((GLuint)NUM(${h}), (GLuint)NUM(${at}), 256, &len, &sz, &ty, buf);
  ${name} = porf_bstr_of(buf, len);
  ${size} = sz;
  ${type} = ty;
  ${length} = len;
}`;
    return length === 0 ? null : new WebGLActiveInfo(name, size, type);
  }
  getShaderPrecisionFormat(shaderType, precisionType) {
    let rangeMin = 0, rangeMax = 0, precision = 0;
    Porffor.c`{ GLint range[2] = { 0, 0 }, p = 0; glGetShaderPrecisionFormat((GLenum)NUM(${shaderType}), (GLenum)NUM(${precisionType}), range, &p); ${rangeMin} = range[0]; ${rangeMax} = range[1]; ${precision} = p; }`;
    return new WebGLShaderPrecisionFormat(rangeMin, rangeMax, precision);
  }

  bindVertexArray(vertexArray) {
    const h = vertexArray === null || vertexArray === undefined ? 0 : vertexArray._h;
    Porffor.c`glBindVertexArray((GLuint)NUM(${h}));`;
  }

  // buffers
  bufferData(target, data, usage, srcOffset, length) {
    if (typeof data === 'number') return this._bufferData(target, data, 0, null, 0, usage);
    if (isView(data)) {
      const bpe = data.BYTES_PER_ELEMENT ?? 1, start = (srcOffset ?? 0) * bpe;
      return this._bufferData(target, length ? length * bpe : data.byteLength - start, 1, data, start, usage);
    }
    this._bufferData(target, data.byteLength, 3, data, 0, usage);
  }
  _bufferData(target, size, kind, data, offset, usage) {
    Porffor.c`glBufferData((GLenum)NUM(${target}), (GLsizeiptr)NUM(${size}), (int)NUM(${kind}) == 3 ? PW_ARRAYBUFFER(${data}) : PW_DATA(${kind}, ${data}, ${offset}), (GLenum)NUM(${usage}));`;
  }
  bufferSubData(target, dstByteOffset, data, srcOffset, length) {
    if (isView(data)) {
      const bpe = data.BYTES_PER_ELEMENT ?? 1, start = (srcOffset ?? 0) * bpe;
      return this._bufferSubData(target, dstByteOffset, length ? length * bpe : data.byteLength - start, 1, data, start);
    }
    this._bufferSubData(target, dstByteOffset, data.byteLength, 3, data, 0);
  }
  _bufferSubData(target, dst, size, kind, data, offset) {
    Porffor.c`glBufferSubData((GLenum)NUM(${target}), (GLintptr)NUM(${dst}), (GLsizeiptr)NUM(${size}), (int)NUM(${kind}) == 3 ? PW_ARRAYBUFFER(${data}) : PW_DATA(${kind}, ${data}, ${offset}));`;
  }
  getBufferSubData(target, srcByteOffset, dst, dstOffset, length) {
    const bpe = dst.BYTES_PER_ELEMENT ?? 1, start = (dstOffset ?? 0) * bpe, size = length ? length * bpe : dst.byteLength - start;
    Porffor.c`{
  const void *src = glMapBufferRange((GLenum)NUM(${target}), (GLintptr)NUM(${srcByteOffset}), (GLsizeiptr)NUM(${size}), GL_MAP_READ_BIT);
  if (src) { memcpy((u8 *)PW_VIEW(${dst}) + (size_t)NUM(${start}), src, (size_t)NUM(${size})); glUnmapBuffer((GLenum)NUM(${target})); }
}`;
  }
  getBufferParameter(target, pname) {
    let out = 0;
    Porffor.c`{ GLint v = 0; glGetBufferParameteriv((GLenum)NUM(${target}), (GLenum)NUM(${pname}), &v); ${out} = v; }`;
    return out;
  }

  // textures
  pixelStorei(pname, param) {
    const value = param === true ? 1 : param === false ? 0 : param;
    if (pname === C.UNPACK_FLIP_Y_WEBGL) return void (this._flipY = value !== 0);
    if (pname === C.UNPACK_PREMULTIPLY_ALPHA_WEBGL) return void (this._premultiplyAlpha = value !== 0);
    if (pname === C.UNPACK_COLORSPACE_CONVERSION_WEBGL) return;
    if (pname === C.UNPACK_ALIGNMENT) this._unpackAlignment = value;
    Porffor.c`glPixelStorei((GLenum)NUM(${pname}), (GLint)NUM(${value}));`;
  }

  texImage2D(...a) {
    const start = performance.now();
    this._texImage2D(...a);
    stats.uploads += performance.now() - start;
  }
  _texImage2D(...a) {
    // (target, level, internalformat, format, type, source)
    if (a.length <= 6 && isDomSource(a[5])) return this._uploadDom(0, 2, a[0], a[1], a[2], 0, 0, 0, a[3], a[4], a[5]);
    // (target, level, internalformat, width, height, border, format, type, source | data | offset, srcOffset)
    if (isDomSource(a[8])) return this._uploadDom(0, 2, a[0], a[1], a[2], 0, 0, 0, a[6], a[7], a[8]);
    this._uploadData(0, 2, a[0], a[1], a[2], 0, 0, 0, a[3], a[4], 1, a[6], a[7], a[8], a[9]);
  }
  texSubImage2D(...a) {
    const start = performance.now();
    this._texSubImage2D(...a);
    stats.uploads += performance.now() - start;
  }
  _texSubImage2D(...a) {
    // (target, level, x, y, format, type, source)
    if (a.length <= 7 && isDomSource(a[6])) return this._uploadDom(1, 2, a[0], a[1], 0, a[2], a[3], 0, a[4], a[5], a[6]);
    // (target, level, x, y, width, height, format, type, source | data | offset, srcOffset)
    if (isDomSource(a[8])) return this._uploadDom(1, 2, a[0], a[1], 0, a[2], a[3], 0, a[6], a[7], a[8]);
    this._uploadData(1, 2, a[0], a[1], 0, a[2], a[3], 0, a[4], a[5], 1, a[6], a[7], a[8], a[9]);
  }
  texImage3D(target, level, internalformat, width, height, depth, border, format, type, source, srcOffset) {
    if (isDomSource(source)) return this._uploadDom(0, 3, target, level, internalformat, 0, 0, 0, format, type, source, depth);
    this._uploadData(0, 3, target, level, internalformat, 0, 0, 0, width, height, depth, format, type, source, srcOffset);
  }
  texSubImage3D(target, level, x, y, z, width, height, depth, format, type, source, srcOffset) {
    if (isDomSource(source)) return this._uploadDom(1, 3, target, level, 0, x, y, z, format, type, source, depth);
    this._uploadData(1, 3, target, level, 0, x, y, z, width, height, depth, format, type, source, srcOffset);
  }

  // typed array, bound pixel buffer offset, or no data
  _uploadData(sub, dims, target, level, internalformat, x, y, z, width, height, depth, format, type, source, srcOffset) {
    let kind = 0, offset = 0, rowBytes = 0;
    if (typeof source === 'number') {
      kind = 2;
      offset = source;
    } else if (isView(source)) {
      kind = 1;
      offset = (srcOffset ?? 0) * (source.BYTES_PER_ELEMENT ?? 1);
      const align = this._unpackAlignment;
      rowBytes = Math.ceil(width * pixelBytes(format, type) / align) * align;
    }
    const flip = kind === 1 && this._flipY ? 1 : 0;
    Porffor.c`pw_tex_upload((int)NUM(${sub}), (int)NUM(${dims}), (GLenum)NUM(${target}), (GLint)NUM(${level}), (GLint)NUM(${internalformat}),
  (GLint)NUM(${x}), (GLint)NUM(${y}), (GLint)NUM(${z}), (GLsizei)NUM(${width}), (GLsizei)NUM(${height}), (GLsizei)NUM(${depth}),
  (GLenum)NUM(${format}), (GLenum)NUM(${type}), PW_DATA(${kind}, ${source}, ${offset}), (size_t)NUM(${rowBytes}), (int)NUM(${flip}), 0);`;
  }

  // images, canvases and ImageData: rgba8 pixels converted to what the call asked for
  _uploadDom(sub, dims, target, level, internalformat, x, y, z, format, type, source, depth) {
    // a 2d canvas goes up straight from its surface: one native pass, no copies through JS
    if (source._contextType === '2d' && type === C.UNSIGNED_BYTE && (channels[format] ?? 4) === 4 && dims === 2) {
      const context = source._context, id = context._begin();
      if (context._width > 0 && context._height > 0) {
        return this._uploadCanvas(sub, target, level, internalformat, x, y, format, type, id, context._width, context._height);
      }
    }
    const width = source.naturalWidth || source.width, height = source.naturalHeight || source.height;
    let pixels = source._pixels ?? source.data ?? null;
    if (pixels === null) pixels = new Uint8Array(width * height * 4);
    if (type !== C.UNSIGNED_BYTE) {
      console.warn(`porth: image uploads as type 0x${type.toString(16)} are not supported`);
      return;
    }
    const n = channels[format] ?? 4, convert = n !== 4 || this._premultiplyAlpha ? 1 : 0, premultiply = this._premultiplyAlpha ? 1 : 0;
    const d = dims === 3 ? (depth ?? 1) : 1, rows = dims === 3 ? height / d : height, rowBytes = width * n, flip = this._flipY ? 1 : 0;
    Porffor.c`{
  const u8 *px = (const u8 *)PW_VIEW(${pixels});
  u8 *converted = (int)NUM(${convert}) ? pw_dom_pixels(px, (size_t)NUM(${width}) * (size_t)NUM(${height}), (int)NUM(${n}), (int)NUM(${premultiply})) : NULL;
  pw_tex_upload((int)NUM(${sub}), (int)NUM(${dims}), (GLenum)NUM(${target}), (GLint)NUM(${level}), (GLint)NUM(${internalformat}),
    (GLint)NUM(${x}), (GLint)NUM(${y}), (GLint)NUM(${z}), (GLsizei)NUM(${width}), (GLsizei)NUM(${rows}), (GLsizei)NUM(${d}),
    (GLenum)NUM(${format}), (GLenum)NUM(${type}), converted ? converted : px, (size_t)NUM(${rowBytes}), (int)NUM(${flip}), 1);
  free(converted);
}`;
  }

  _uploadCanvas(sub, target, level, internalformat, x, y, format, type, id, width, height) {
    const premultiply = this._premultiplyAlpha ? 1 : 0, flip = this._flipY ? 1 : 0, rowBytes = width * 4;
    Porffor.c`{
  const size_t bytes = (size_t)NUM(${width}) * (size_t)NUM(${height}) * 4;
  u8 *px = malloc(bytes);
  porth_canvas_copy((int)NUM(${id}), px, bytes, (int)NUM(${premultiply}), (int)NUM(${flip}));
  pw_tex_upload((int)NUM(${sub}), 2, (GLenum)NUM(${target}), (GLint)NUM(${level}), (GLint)NUM(${internalformat}),
    (GLint)NUM(${x}), (GLint)NUM(${y}), 0, (GLsizei)NUM(${width}), (GLsizei)NUM(${height}), 1,
    (GLenum)NUM(${format}), (GLenum)NUM(${type}), px, (size_t)NUM(${rowBytes}), 0, 1);
  free(px);
}`;
  }

  getTexParameter(target, pname) {
    let out = 0;
    Porffor.c`{ GLint v = 0; glGetTexParameteriv((GLenum)NUM(${target}), (GLenum)NUM(${pname}), &v); ${out} = v; }`;
    return out;
  }

  readPixels(x, y, width, height, format, type, dst, dstOffset) {
    const kind = typeof dst === 'number' ? 2 : 1, offset = kind === 2 ? dst : (dstOffset ?? 0) * (dst.BYTES_PER_ELEMENT ?? 1);
    Porffor.c`glReadPixels((GLint)NUM(${x}), (GLint)NUM(${y}), (GLsizei)NUM(${width}), (GLsizei)NUM(${height}), (GLenum)NUM(${format}), (GLenum)NUM(${type}), (void *)PW_DATA(${kind}, ${dst}, ${offset}));`;
  }

  // uniforms: arrays become typed arrays, a null location does nothing
  uniform1fv(l, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformfv(l._h, 1, d, d.length); } }
  uniform2fv(l, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformfv(l._h, 2, d, d.length / 2); } }
  uniform3fv(l, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformfv(l._h, 3, d, d.length / 3); } }
  uniform4fv(l, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformfv(l._h, 4, d, d.length / 4); } }
  _uniformfv(h, size, data, count) {
    Porffor.c`{
  const GLint l = (GLint)NUM(${h});
  const GLsizei n = (GLsizei)NUM(${count});
  const GLfloat *p = (const GLfloat *)PW_VIEW(${data});
  switch ((int)NUM(${size})) {
    case 1: glUniform1fv(l, n, p); break;
    case 2: glUniform2fv(l, n, p); break;
    case 3: glUniform3fv(l, n, p); break;
    case 4: glUniform4fv(l, n, p); break;
  }
}`;
  }
  uniform1iv(l, v, o, n) { if (l !== null) { const d = i32(v, o, n); this._uniformiv(l._h, 1, d, d.length); } }
  uniform2iv(l, v, o, n) { if (l !== null) { const d = i32(v, o, n); this._uniformiv(l._h, 2, d, d.length / 2); } }
  uniform3iv(l, v, o, n) { if (l !== null) { const d = i32(v, o, n); this._uniformiv(l._h, 3, d, d.length / 3); } }
  uniform4iv(l, v, o, n) { if (l !== null) { const d = i32(v, o, n); this._uniformiv(l._h, 4, d, d.length / 4); } }
  _uniformiv(h, size, data, count) {
    Porffor.c`{
  const GLint l = (GLint)NUM(${h});
  const GLsizei n = (GLsizei)NUM(${count});
  const GLint *p = (const GLint *)PW_VIEW(${data});
  switch ((int)NUM(${size})) {
    case 1: glUniform1iv(l, n, p); break;
    case 2: glUniform2iv(l, n, p); break;
    case 3: glUniform3iv(l, n, p); break;
    case 4: glUniform4iv(l, n, p); break;
  }
}`;
  }
  uniform1uiv(l, v, o, n) { if (l !== null) { const d = u32(v, o, n); this._uniformuiv(l._h, 1, d, d.length); } }
  uniform2uiv(l, v, o, n) { if (l !== null) { const d = u32(v, o, n); this._uniformuiv(l._h, 2, d, d.length / 2); } }
  uniform3uiv(l, v, o, n) { if (l !== null) { const d = u32(v, o, n); this._uniformuiv(l._h, 3, d, d.length / 3); } }
  uniform4uiv(l, v, o, n) { if (l !== null) { const d = u32(v, o, n); this._uniformuiv(l._h, 4, d, d.length / 4); } }
  _uniformuiv(h, size, data, count) {
    Porffor.c`{
  const GLint l = (GLint)NUM(${h});
  const GLsizei n = (GLsizei)NUM(${count});
  const GLuint *p = (const GLuint *)PW_VIEW(${data});
  switch ((int)NUM(${size})) {
    case 1: glUniform1uiv(l, n, p); break;
    case 2: glUniform2uiv(l, n, p); break;
    case 3: glUniform3uiv(l, n, p); break;
    case 4: glUniform4uiv(l, n, p); break;
  }
}`;
  }
  uniformMatrix2fv(l, t, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformMatrix(l._h, 2, t ? 1 : 0, d, d.length / 4); } }
  uniformMatrix3fv(l, t, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformMatrix(l._h, 3, t ? 1 : 0, d, d.length / 9); } }
  uniformMatrix4fv(l, t, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformMatrix(l._h, 4, t ? 1 : 0, d, d.length / 16); } }
  _uniformMatrix(h, size, transpose, data, count) {
    Porffor.c`{
  const GLint l = (GLint)NUM(${h});
  const GLsizei n = (GLsizei)NUM(${count});
  const GLboolean t = (GLboolean)NUM(${transpose});
  const GLfloat *p = (const GLfloat *)PW_VIEW(${data});
  switch ((int)NUM(${size})) {
    case 2: glUniformMatrix2fv(l, n, t, p); break;
    case 3: glUniformMatrix3fv(l, n, t, p); break;
    case 4: glUniformMatrix4fv(l, n, t, p); break;
  }
}`;
  }
  vertexAttrib1fv(at, v) { this._vertexAttribfv(at, f32(v)); }
  vertexAttrib2fv(at, v) { this._vertexAttribfv(at, f32(v)); }
  vertexAttrib3fv(at, v) { this._vertexAttribfv(at, f32(v)); }
  vertexAttrib4fv(at, v) { this._vertexAttribfv(at, f32(v)); }
  _vertexAttribfv(at, data) {
    const size = data.length;
    Porffor.c`{
  const GLuint i = (GLuint)NUM(${at});
  const GLfloat *p = (const GLfloat *)PW_VIEW(${data});
  switch ((int)NUM(${size})) {
    case 1: glVertexAttrib1fv(i, p); break;
    case 2: glVertexAttrib2fv(i, p); break;
    case 3: glVertexAttrib3fv(i, p); break;
    default: glVertexAttrib4fv(i, p); break;
  }
}`;
  }

  // framebuffers: null is the window's, which the system may draw through one of its own
  bindFramebuffer(target, framebuffer) {
    const h = framebuffer === null || framebuffer === undefined ? 0 : framebuffer._h;
    Porffor.c`glBindFramebuffer((GLenum)NUM(${target}), NUM(${h}) == 0 ? porth_default_framebuffer() : (GLuint)NUM(${h}));`;
  }
  drawBuffers(buffers) {
    const list = u32(buffers), count = list.length;
    Porffor.c`glDrawBuffers((GLsizei)NUM(${count}), (const GLenum *)PW_VIEW(${list}));`;
  }
  clearBufferfv(buffer, drawbuffer, values, srcOffset) {
    const d = f32(values, srcOffset);
    Porffor.c`glClearBufferfv((GLenum)NUM(${buffer}), (GLint)NUM(${drawbuffer}), (const GLfloat *)PW_VIEW(${d}));`;
  }
  clearBufferiv(buffer, drawbuffer, values, srcOffset) {
    const d = i32(values, srcOffset);
    Porffor.c`glClearBufferiv((GLenum)NUM(${buffer}), (GLint)NUM(${drawbuffer}), (const GLint *)PW_VIEW(${d}));`;
  }
  clearBufferuiv(buffer, drawbuffer, values, srcOffset) {
    const d = u32(values, srcOffset);
    Porffor.c`glClearBufferuiv((GLenum)NUM(${buffer}), (GLint)NUM(${drawbuffer}), (const GLuint *)PW_VIEW(${d}));`;
  }
  // only a hint, safe to skip
  invalidateFramebuffer() {}
  invalidateSubFramebuffer() {}

  // syncs: finish now, report signalled
  fenceSync() {
    this.finish();
    return new WebGLSync(1);
  }
  clientWaitSync() { return C.ALREADY_SIGNALED; }
  waitSync() {}
  deleteSync() {}
  getSyncParameter(sync, pname) { return pname === C.SYNC_STATUS ? C.SIGNALED : 0; }

  // uniform blocks
  getActiveUniformBlockName(program, at) {
    const h = program._h;
    let out;
    Porffor.c`{ GLchar buf[256]; GLsizei len = 0; glGetActiveUniformBlockName((GLuint)NUM(${h}), (GLuint)NUM(${at}), 256, &len, buf); ${out} = porf_bstr_of(buf, len); }`;
    return out;
  }
  getActiveUniformBlockParameter(program, at, pname) {
    const h = program._h;
    if (pname === C.UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES) {
      return this._blockUniformIndices(h, at, this.getActiveUniformBlockParameter(program, at, C.UNIFORM_BLOCK_ACTIVE_UNIFORMS));
    }
    let out = 0;
    Porffor.c`{ GLint v = 0; glGetActiveUniformBlockiv((GLuint)NUM(${h}), (GLuint)NUM(${at}), (GLenum)NUM(${pname}), &v); ${out} = v; }`;
    return pname === C.UNIFORM_BLOCK_REFERENCED_BY_VERTEX_SHADER || pname === C.UNIFORM_BLOCK_REFERENCED_BY_FRAGMENT_SHADER ? out !== 0 : out;
  }
  _blockUniformIndices(h, at, count) {
    const list = new Int32Array(Math.max(1, count));
    Porffor.c`glGetActiveUniformBlockiv((GLuint)NUM(${h}), (GLuint)NUM(${at}), GL_UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES, (GLint *)PW_VIEW(${list}));`;
    return new Uint32Array(list.subarray(0, count));
  }
  getUniformIndices(program, names) {
    const h = program._h, out = [];
    for (const name of names) out.push(this._uniformIndex(h, name));
    return out;
  }
  _uniformIndex(h, name) {
    let out = 0;
    Porffor.c`{ char *s = pw_cstr(${name}); const GLchar *list[1] = { s }; GLuint v = 0; glGetUniformIndices((GLuint)NUM(${h}), 1, list, &v); ${out} = v; free(s); }`;
    return out;
  }
  getActiveUniforms(program, indices, pname) {
    const h = program._h, list = u32(indices), count = list.length, values = new Int32Array(Math.max(1, count));
    Porffor.c`glGetActiveUniformsiv((GLuint)NUM(${h}), (GLsizei)NUM(${count}), (const GLuint *)PW_VIEW(${list}), (GLenum)NUM(${pname}), (GLint *)PW_VIEW(${values}));`;
    const out = [];
    for (let i = 0; i < count; i++) out.push(pname === C.UNIFORM_IS_ROW_MAJOR ? values[i] !== 0 : values[i]);
    return out;
  }
  getFragDataLocation(program, name) {
    const h = program._h;
    let out = 0;
    Porffor.c`{ char *s = pw_cstr(${name}); ${out} = glGetFragDataLocation((GLuint)NUM(${h}), s); free(s); }`;
    return out;
  }
  uniformMatrix2x3fv(l, t, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformMatrixNxM(l._h, 23, t ? 1 : 0, d, d.length / 6); } }
  uniformMatrix3x2fv(l, t, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformMatrixNxM(l._h, 32, t ? 1 : 0, d, d.length / 6); } }
  uniformMatrix2x4fv(l, t, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformMatrixNxM(l._h, 24, t ? 1 : 0, d, d.length / 8); } }
  uniformMatrix4x2fv(l, t, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformMatrixNxM(l._h, 42, t ? 1 : 0, d, d.length / 8); } }
  uniformMatrix3x4fv(l, t, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformMatrixNxM(l._h, 34, t ? 1 : 0, d, d.length / 12); } }
  uniformMatrix4x3fv(l, t, v, o, n) { if (l !== null) { const d = f32(v, o, n); this._uniformMatrixNxM(l._h, 43, t ? 1 : 0, d, d.length / 12); } }
  _uniformMatrixNxM(h, shape, transpose, data, count) {
    Porffor.c`{
  const GLint l = (GLint)NUM(${h});
  const GLsizei n = (GLsizei)NUM(${count});
  const GLboolean t = (GLboolean)NUM(${transpose});
  const GLfloat *p = (const GLfloat *)PW_VIEW(${data});
  switch ((int)NUM(${shape})) {
    case 23: glUniformMatrix2x3fv(l, n, t, p); break;
    case 32: glUniformMatrix3x2fv(l, n, t, p); break;
    case 24: glUniformMatrix2x4fv(l, n, t, p); break;
    case 42: glUniformMatrix4x2fv(l, n, t, p); break;
    case 34: glUniformMatrix3x4fv(l, n, t, p); break;
    case 43: glUniformMatrix4x3fv(l, n, t, p); break;
  }
}`;
  }
  vertexAttribI4iv(at, v) {
    const d = i32(v);
    Porffor.c`glVertexAttribI4iv((GLuint)NUM(${at}), (const GLint *)PW_VIEW(${d}));`;
  }
  vertexAttribI4uiv(at, v) {
    const d = u32(v);
    Porffor.c`glVertexAttribI4uiv((GLuint)NUM(${at}), (const GLuint *)PW_VIEW(${d}));`;
  }

  // object queries
  getFramebufferAttachmentParameter(target, attachment, pname) {
    let out = 0;
    Porffor.c`{ GLint v = 0; glGetFramebufferAttachmentParameteriv((GLenum)NUM(${target}), (GLenum)NUM(${attachment}), (GLenum)NUM(${pname}), &v); ${out} = v; }`;
    if (pname !== C.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME) return out;
    return this._lookup('texture', out) ?? this._lookup('renderbuffer', out);
  }
  getRenderbufferParameter(target, pname) {
    let out = 0;
    Porffor.c`{ GLint v = 0; glGetRenderbufferParameteriv((GLenum)NUM(${target}), (GLenum)NUM(${pname}), &v); ${out} = v; }`;
    return out;
  }
  getInternalformatParameter(target, internalformat, pname) {
    let count = 0;
    Porffor.c`{ GLint v = 0; glGetInternalformativ((GLenum)NUM(${target}), (GLenum)NUM(${internalformat}), GL_NUM_SAMPLE_COUNTS, 1, &v); ${count} = v; }`;
    const out = new Int32Array(Math.max(1, count));
    Porffor.c`glGetInternalformativ((GLenum)NUM(${target}), (GLenum)NUM(${internalformat}), (GLenum)NUM(${pname}), (GLsizei)NUM(${count}), (GLint *)PW_VIEW(${out}));`;
    return out.subarray(0, count);
  }
  getIndexedParameter(target, at) {
    let out = 0;
    Porffor.c`{ GLint64 v = 0; glGetInteger64i_v((GLenum)NUM(${target}), (GLuint)NUM(${at}), &v); ${out} = (f64)v; }`;
    return target === C.UNIFORM_BUFFER_BINDING || target === C.TRANSFORM_FEEDBACK_BUFFER_BINDING ? this._lookup('buffer', out) : out;
  }
  getSamplerParameter(sampler, pname) {
    const h = sampler._h;
    let out = 0;
    Porffor.c`{ GLfloat v = 0; glGetSamplerParameterfv((GLuint)NUM(${h}), (GLenum)NUM(${pname}), &v); ${out} = v; }`;
    return out;
  }
  getVertexAttribOffset(at, pname) {
    let out = 0;
    Porffor.c`{ void *p = NULL; glGetVertexAttribPointerv((GLuint)NUM(${at}), (GLenum)NUM(${pname}), &p); ${out} = (f64)(uintptr_t)p; }`;
    return out;
  }
  getAttachedShaders() { return []; }
  _is(kind, object) { return object !== null && object !== undefined && this._lookup(kind, object._h) === object; }
  isBuffer(x) { return this._is('buffer', x); }
  isTexture(x) { return this._is('texture', x); }
  isFramebuffer(x) { return this._is('framebuffer', x); }
  isRenderbuffer(x) { return this._is('renderbuffer', x); }
  isVertexArray(x) { return this._is('vertexArray', x); }
  isSampler(x) { return this._is('sampler', x); }
  isQuery(x) { return this._is('query', x); }
  isProgram(x) { return this._is('program', x); }
  isShader(x) { return this._is('shader', x); }
  isSync(x) { return x instanceof WebGLSync; }
  isTransformFeedback(x) { return this._is('transformFeedback', x); }

  // occlusion and timing queries
  beginQuery(target, query) {
    const h = query._h;
    Porffor.c`glBeginQuery((GLenum)NUM(${target}), (GLuint)NUM(${h}));`;
  }
  endQuery(target) {
    Porffor.c`glEndQuery((GLenum)NUM(${target}));`;
  }
  getQuery() { return null; }
  getQueryParameter(query, pname) {
    const h = query._h;
    let out = 0;
    Porffor.c`{ GLuint v = 0; glGetQueryObjectuiv((GLuint)NUM(${h}), (GLenum)NUM(${pname}), &v); ${out} = v; }`;
    return pname === C.QUERY_RESULT_AVAILABLE ? out !== 0 : out;
  }

  // compressed textures: bytes go up as they are
  compressedTexImage2D(target, level, internalformat, width, height, border, data) {
    const size = data.byteLength;
    Porffor.c`glCompressedTexImage2D((GLenum)NUM(${target}), (GLint)NUM(${level}), (GLenum)NUM(${internalformat}), (GLsizei)NUM(${width}), (GLsizei)NUM(${height}), 0, (GLsizei)NUM(${size}), PW_VIEW(${data}));`;
  }
  compressedTexSubImage2D(target, level, x, y, width, height, format, data) {
    const size = data.byteLength;
    Porffor.c`glCompressedTexSubImage2D((GLenum)NUM(${target}), (GLint)NUM(${level}), (GLint)NUM(${x}), (GLint)NUM(${y}), (GLsizei)NUM(${width}), (GLsizei)NUM(${height}), (GLenum)NUM(${format}), (GLsizei)NUM(${size}), PW_VIEW(${data}));`;
  }

  // inline C only sees parameters and function-level locals, so each result shape gets its own method
  getParameter(pname) {
    if (pname === C.VERSION) return 'WebGL 2.0 (porth, OpenGL ES 3.0)';
    if (pname === C.SHADING_LANGUAGE_VERSION) return 'WebGL GLSL ES 3.00 (porth)';
    if (pname === C.VENDOR) return 'porth';
    // WEBGL_debug_renderer_info's unmasked vendor and renderer: the driver's own
    if (pname === 0x9245 || pname === 0x9246) return this.getSupportedExtensions().includes('WEBGL_debug_renderer_info') ? this._getString(pname === 0x9245 ? C.VENDOR : C.RENDERER) : null;
    if (pname === C.UNPACK_FLIP_Y_WEBGL) return this._flipY;
    if (pname === C.UNPACK_PREMULTIPLY_ALPHA_WEBGL) return this._premultiplyAlpha;
    if (pname === C.UNPACK_COLORSPACE_CONVERSION_WEBGL) return C.BROWSER_DEFAULT_WEBGL;
    if (pname === C.MAX_CLIENT_WAIT_TIMEOUT_WEBGL) return 0;
    if (stringParams.has(pname)) return this._getString(pname);
    if (pname in bindingParams) {
      const handle = this._getInt(pname);
      return this._lookup(bindingParams[pname], handle);
    }
    if (int4Params.has(pname)) return this._getInts(pname);
    if (int2Params.has(pname)) return this._getInts(pname).subarray(0, 2);
    if (float4Params.has(pname)) return this._getFloats(pname);
    if (float2Params.has(pname)) return this._getFloats(pname).subarray(0, 2);
    if (pname === C.COLOR_WRITEMASK) {
      const mask = this._getBools(pname);
      return [ mask[0] !== 0, mask[1] !== 0, mask[2] !== 0, mask[3] !== 0 ];
    }
    if (boolParams.has(pname)) return this._getBools(pname)[0] !== 0;
    if (floatParams.has(pname)) return this._getFloats(pname)[0];
    return this._getInt(pname);
  }
  _getString(pname) {
    let out;
    Porffor.c`${out} = pw_str((const char *)glGetString((GLenum)NUM(${pname})));`;
    return out;
  }
  _getInt(pname) {
    let out = 0;
    Porffor.c`{ GLint64 v[64] = { 0 }; glGetInteger64v((GLenum)NUM(${pname}), v); ${out} = (f64)v[0]; }`;
    return out;
  }
  _getInts(pname) {
    const out = new Int32Array(4);
    Porffor.c`{ GLint v[64] = { 0 }; glGetIntegerv((GLenum)NUM(${pname}), v); memcpy(PW_VIEW(${out}), v, 4 * sizeof(GLint)); }`;
    return out;
  }
  _getFloats(pname) {
    const out = new Float32Array(4);
    Porffor.c`{ GLfloat v[64] = { 0 }; glGetFloatv((GLenum)NUM(${pname}), v); memcpy(PW_VIEW(${out}), v, 4 * sizeof(GLfloat)); }`;
    return out;
  }
  _getBools(pname) {
    const out = new Uint8Array(4);
    Porffor.c`{ GLboolean v[64] = { 0 }; glGetBooleanv((GLenum)NUM(${pname}), v); memcpy(PW_VIEW(${out}), v, 4); }`;
    return out;
  }
}

for (const name in C) WebGL2RenderingContext.prototype[name] = C[name];

// anything three.js (or other code) calls that isn't here yet says so once instead of throwing
const warned = new Set();
for (const name of webglMethods) {
  if (typeof WebGL2RenderingContext.prototype[name] === 'function') continue;
  WebGL2RenderingContext.prototype[name] = function () {
    if (!warned.has(name)) {
      warned.add(name);
      console.warn(`porth: WebGL2RenderingContext.${name} is not implemented`);
    }
    return null;
  };
}
