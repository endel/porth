// writes runtime/webgl2-generated.js: the WebGL2 methods that map 1:1 onto a GL call
// run with: node scripts/gen-webgl.js
import { writeFileSync } from 'node:fs';

// argument kinds -> C cast. o: object (null is 0), l: uniform location (null skips the call),
// b: boolean, p: byte offset passed as a pointer
const casts = {
  e: '(GLenum)', i: '(GLint)', u: '(GLuint)', s: '(GLsizei)', f: '(GLfloat)',
  b: '(GLboolean)', o: '(GLuint)', l: '(GLint)', p: '(const void *)(uintptr_t)', k: '(GLbitfield)', n: '(GLintptr)',
};

// [ js name, gl function, argument kinds, returns: '' | 'n' number | 'b' boolean ]
const calls = [
  [ 'activeTexture', 'glActiveTexture', 'e' ],
  [ 'attachShader', 'glAttachShader', 'oo' ],
  [ 'bindBuffer', 'glBindBuffer', 'eo' ],
  [ 'bindBufferBase', 'glBindBufferBase', 'euo' ],
  [ 'bindBufferRange', 'glBindBufferRange', 'euonn' ],
  [ 'bindRenderbuffer', 'glBindRenderbuffer', 'eo' ],
  [ 'bindSampler', 'glBindSampler', 'uo' ],
  [ 'bindTexture', 'glBindTexture', 'eo' ],
  [ 'blendColor', 'glBlendColor', 'ffff' ],
  [ 'blendEquation', 'glBlendEquation', 'e' ],
  [ 'blendEquationSeparate', 'glBlendEquationSeparate', 'ee' ],
  [ 'blendFunc', 'glBlendFunc', 'ee' ],
  [ 'blendFuncSeparate', 'glBlendFuncSeparate', 'eeee' ],
  [ 'blitFramebuffer', 'glBlitFramebuffer', 'iiiiiiiike' ],
  [ 'checkFramebufferStatus', 'glCheckFramebufferStatus', 'e', 'n' ],
  [ 'clear', 'glClear', 'k' ],
  [ 'clearBufferfi', 'glClearBufferfi', 'eifi' ],
  [ 'clearColor', 'glClearColor', 'ffff' ],
  [ 'clearDepth', 'glClearDepthf', 'f' ],
  [ 'clearStencil', 'glClearStencil', 'i' ],
  [ 'colorMask', 'glColorMask', 'bbbb' ],
  [ 'compileShader', 'glCompileShader', 'o' ],
  [ 'copyBufferSubData', 'glCopyBufferSubData', 'eennn' ],
  [ 'copyTexImage2D', 'glCopyTexImage2D', 'eieiissi' ],
  [ 'copyTexSubImage2D', 'glCopyTexSubImage2D', 'eiiiiiss' ],
  [ 'copyTexSubImage3D', 'glCopyTexSubImage3D', 'eiiiiiiss' ],
  [ 'cullFace', 'glCullFace', 'e' ],
  [ 'depthFunc', 'glDepthFunc', 'e' ],
  [ 'depthMask', 'glDepthMask', 'b' ],
  [ 'depthRange', 'glDepthRangef', 'ff' ],
  [ 'detachShader', 'glDetachShader', 'oo' ],
  [ 'deleteProgram', 'glDeleteProgram', 'o' ],
  [ 'deleteShader', 'glDeleteShader', 'o' ],
  [ 'disable', 'glDisable', 'e' ],
  [ 'disableVertexAttribArray', 'glDisableVertexAttribArray', 'u' ],
  [ 'drawArrays', 'glDrawArrays', 'eis' ],
  [ 'drawArraysInstanced', 'glDrawArraysInstanced', 'eiss' ],
  [ 'drawElements', 'glDrawElements', 'esep' ],
  [ 'drawElementsInstanced', 'glDrawElementsInstanced', 'eseps' ],
  [ 'drawRangeElements', 'glDrawRangeElements', 'euusep' ],
  [ 'enable', 'glEnable', 'e' ],
  [ 'enableVertexAttribArray', 'glEnableVertexAttribArray', 'u' ],
  [ 'finish', 'glFinish', '' ],
  [ 'flush', 'glFlush', '' ],
  [ 'framebufferRenderbuffer', 'glFramebufferRenderbuffer', 'eeeo' ],
  [ 'framebufferTexture2D', 'glFramebufferTexture2D', 'eeeoi' ],
  [ 'framebufferTextureLayer', 'glFramebufferTextureLayer', 'eeoii' ],
  [ 'frontFace', 'glFrontFace', 'e' ],
  [ 'generateMipmap', 'glGenerateMipmap', 'e' ],
  [ 'getError', 'glGetError', '', 'n' ],
  [ 'hint', 'glHint', 'ee' ],
  [ 'isEnabled', 'glIsEnabled', 'e', 'b' ],
  [ 'lineWidth', 'glLineWidth', 'f' ],
  [ 'linkProgram', 'glLinkProgram', 'o' ],
  [ 'polygonOffset', 'glPolygonOffset', 'ff' ],
  [ 'readBuffer', 'glReadBuffer', 'e' ],
  [ 'renderbufferStorage', 'glRenderbufferStorage', 'eess' ],
  [ 'renderbufferStorageMultisample', 'glRenderbufferStorageMultisample', 'esess' ],
  [ 'sampleCoverage', 'glSampleCoverage', 'fb' ],
  [ 'samplerParameterf', 'glSamplerParameterf', 'oef' ],
  [ 'samplerParameteri', 'glSamplerParameteri', 'oei' ],
  [ 'scissor', 'glScissor', 'iiss' ],
  [ 'stencilFunc', 'glStencilFunc', 'eiu' ],
  [ 'stencilFuncSeparate', 'glStencilFuncSeparate', 'eeiu' ],
  [ 'stencilMask', 'glStencilMask', 'u' ],
  [ 'stencilMaskSeparate', 'glStencilMaskSeparate', 'eu' ],
  [ 'stencilOp', 'glStencilOp', 'eee' ],
  [ 'stencilOpSeparate', 'glStencilOpSeparate', 'eeee' ],
  [ 'texParameterf', 'glTexParameterf', 'eef' ],
  [ 'texParameteri', 'glTexParameteri', 'eei' ],
  [ 'texStorage2D', 'glTexStorage2D', 'esess' ],
  [ 'texStorage3D', 'glTexStorage3D', 'esesss' ],
  [ 'uniform1f', 'glUniform1f', 'lf' ],
  [ 'uniform2f', 'glUniform2f', 'lff' ],
  [ 'uniform3f', 'glUniform3f', 'lfff' ],
  [ 'uniform4f', 'glUniform4f', 'lffff' ],
  [ 'uniform1i', 'glUniform1i', 'li' ],
  [ 'uniform2i', 'glUniform2i', 'lii' ],
  [ 'uniform3i', 'glUniform3i', 'liii' ],
  [ 'uniform4i', 'glUniform4i', 'liiii' ],
  [ 'uniform1ui', 'glUniform1ui', 'lu' ],
  [ 'uniform2ui', 'glUniform2ui', 'luu' ],
  [ 'uniform3ui', 'glUniform3ui', 'luuu' ],
  [ 'uniform4ui', 'glUniform4ui', 'luuuu' ],
  [ 'uniformBlockBinding', 'glUniformBlockBinding', 'ouu' ],
  [ 'useProgram', 'glUseProgram', 'o' ],
  [ 'validateProgram', 'glValidateProgram', 'o' ],
  [ 'vertexAttrib1f', 'glVertexAttrib1f', 'uf' ],
  [ 'vertexAttrib2f', 'glVertexAttrib2f', 'uff' ],
  [ 'vertexAttrib3f', 'glVertexAttrib3f', 'ufff' ],
  [ 'vertexAttrib4f', 'glVertexAttrib4f', 'uffff' ],
  [ 'vertexAttribDivisor', 'glVertexAttribDivisor', 'uu' ],
  [ 'vertexAttribI4i', 'glVertexAttribI4i', 'uiiii' ],
  [ 'vertexAttribI4ui', 'glVertexAttribI4ui', 'uuuuu' ],
  [ 'vertexAttribIPointer', 'glVertexAttribIPointer', 'uiesp' ],
  [ 'vertexAttribPointer', 'glVertexAttribPointer', 'uiebsp' ],
  [ 'viewport', 'glViewport', 'iiss' ],
];

// [ create, delete, gl gen, gl delete, wrapper class, tracking kind ]
const objects = [
  [ 'createBuffer', 'deleteBuffer', 'glGenBuffers', 'glDeleteBuffers', 'WebGLBuffer', 'buffer' ],
  [ 'createTexture', 'deleteTexture', 'glGenTextures', 'glDeleteTextures', 'WebGLTexture', 'texture' ],
  [ 'createFramebuffer', 'deleteFramebuffer', 'glGenFramebuffers', 'glDeleteFramebuffers', 'WebGLFramebuffer', 'framebuffer' ],
  [ 'createRenderbuffer', 'deleteRenderbuffer', 'glGenRenderbuffers', 'glDeleteRenderbuffers', 'WebGLRenderbuffer', 'renderbuffer' ],
  [ 'createVertexArray', 'deleteVertexArray', 'glGenVertexArrays', 'glDeleteVertexArrays', 'WebGLVertexArrayObject', 'vertexArray' ],
  [ 'createSampler', 'deleteSampler', 'glGenSamplers', 'glDeleteSamplers', 'WebGLSampler', 'sampler' ],
  [ 'createQuery', 'deleteQuery', 'glGenQueries', 'glDeleteQueries', 'WebGLQuery', 'query' ],
];

const method = ([ name, fn, kinds, ret = '' ]) => {
  const params = [ ...kinds ].map((_, i) => `a${i}`);
  const pre = [], args = [];
  [ ...kinds ].forEach((k, i) => {
    if (k === 'l') {
      pre.push(`if (a${i} === null || a${i} === undefined) return${ret === 'b' ? ' false' : ''};`, `const h${i} = a${i}._h;`);
      args.push(`${casts[k]}NUM(\${h${i}})`);
    } else if (k === 'o') {
      pre.push(`const h${i} = a${i} === null || a${i} === undefined ? 0 : a${i}._h;`);
      args.push(`${casts[k]}NUM(\${h${i}})`);
    } else if (k === 'b') {
      pre.push(`const b${i} = a${i} ? 1 : 0;`);
      args.push(`${casts[k]}NUM(\${b${i}})`);
    } else args.push(`${casts[k]}NUM(\${a${i}})`);
  });
  let call = `${fn}(${args.join(', ')})`;
  // what the window shows changed: frames.js presents drawing done outside a frame callback
  if (/^(draw|clear$|blitFramebuffer)/.test(name)) call = `porth_draws++; ${call}`;
  const body = ret ? [ 'let out = 0;', `Porffor.c\`\${out} = ${call};\`;`, ret === 'b' ? 'return out !== 0;' : 'return out;' ] : [ `Porffor.c\`${call};\`;` ];
  return `  ${name}(${params.join(', ')}) {\n${[ ...pre, ...body ].map(x => `    ${x}`).join('\n')}\n  }\n`;
};

const objectMethods = ([ create, del, gen, glDelete, cls, kind ]) =>
  `  ${create}() {\n    let out = 0;\n    Porffor.c\`{ GLuint v = 0; ${gen}(1, &v); \${out} = v; }\`;\n    return this._track(new ${cls}(out), '${kind}');\n  }\n` +
  `  ${del}(a0) {\n    if (a0 === null || a0 === undefined) return;\n    const h0 = a0._h;\n    Porffor.c\`{ GLuint v = (GLuint)NUM(\${h0}); ${glDelete}(1, &v); }\`;\n    this._untrack(a0, '${kind}');\n  }\n`;

const classes = [ ...new Set(objects.map(x => x[4])) ];
const out = `// generated by scripts/gen-webgl.js: WebGL2 methods that map 1:1 onto a GLES 3.0 call
import './native.js';
import { ${classes.join(', ')} } from './webgl2-objects.js';

export class WebGL2Generated {
${calls.map(method).join('')}${objects.map(objectMethods).join('')}}
`;

writeFileSync(new URL('../runtime/webgl2-generated.js', import.meta.url), out);
console.log(`wrote ${calls.length + objects.length * 2} methods`);
