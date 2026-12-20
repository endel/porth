// WebGPU on Dawn: navigator.gpu and the GPU* objects. Linked only into programs that name them (bin/porth.js).
// Native objects are handles held as numbers; descriptors are flattened into a Float64Array that
// platform/porth_gpu.c reads back in the same order.
import './native.js';
import { DOMEvent, DOMEventTarget, contextFactories } from './dom.js';
import { showCanvas, windowDrawsWith, surfaceBox, frameHooks } from './frames.js';
import { touch, ATTRS } from './dom-changes.js';
import { stats } from './stats.js';
import {
  TextureFormat, TextureDimension, TextureViewDimension, TextureAspect, AddressMode, FilterMode, MipmapFilterMode,
  CompareFunction, BufferBindingType, SamplerBindingType, TextureSampleType, StorageTextureAccess, PrimitiveTopology,
  IndexFormat, FrontFace, CullMode, VertexFormat, VertexStepMode, BlendFactor, BlendOperation, StencilOperation,
  LoadOp, StoreOp, QueryType, FeatureName, CompositeAlphaMode, ErrorFilter, WGSLLanguageFeatureName,
} from './webgpu-enums.js';

Porffor.c`
#include "porth_gpu.h"
#include "porth_canvas.h"
uint32_t porth_html_backdrop(void);
// Dawn through stubs that queue for its thread when PORTH_GPU_THREAD runs one (scripts/gen-gpu-queue.js)
#include "porth_gpuq_stubs.h"

#define PG_H(x) ((void *)(uintptr_t)NUM(x))
#define PG_OUT(x) ((f64)(uintptr_t)(x))
// bytes of an ArrayBuffer (kind 3) or of a view on one
#define PG_DATA(kind, v) ((const uint8_t *)((int)NUM(kind) == 3 ? PW_ARRAYBUFFER(v) : PW_VIEW(v)))
#define PG_SIZE(x) (NUM(x) < 0 ? WGPU_WHOLE_SIZE : (uint64_t)NUM(x))
#define PG_TEXT(s) ((WGPUStringView){ (s), WGPU_STRLEN })
`;

const debug = process.env.PORTH_DEBUG ? message => console.error(`porth: ${message}`) : () => {};
const EMPTY = {};
const isView = x => ArrayBuffer.isView(x);

// 'depth24plus-stencil8' is Depth24PlusStencil8 in the header: the tables are keyed without dashes or case
const enumOf = (table, name) => {
  if (name === undefined || name === null) return 0;
  let value = table.get(name);
  if (value === undefined) {
    value = table.get(String(name).replaceAll('-', '').replaceAll('_', '').toLowerCase()) ?? 0;
    table.set(name, value);
  }
  return value;
};
// a binding layout member with no type is still present: it takes the default by name, as 0 would say it is absent
const bindingEnum = (table, name, byDefault) => enumOf(table, name ?? byDefault);

const LOAD = enumOf(LoadOp, 'load'), CLEAR = enumOf(LoadOp, 'clear');
const STORE = enumOf(StoreOp, 'store'), DISCARD = enumOf(StoreOp, 'discard');
const loadOp = x => x === 'clear' ? CLEAR : x === 'load' ? LOAD : 0;
const storeOp = x => x === 'store' ? STORE : x === 'discard' ? DISCARD : 0;
const UINT16 = enumOf(IndexFormat, 'uint16'), UINT32 = enumOf(IndexFormat, 'uint32');

// --- the descriptor stream

let S = new Float64Array(4096), sn = 0, slots = 0;
const w = x => {
  if (sn === S.length) {
    const grown = new Float64Array(S.length * 2);
    grown.set(S);
    S = grown;
  }
  S[sn++] = x;
};
// text goes beside the stream, which names it by slot
const str = text => {
  if (text === undefined || text === null) return w(-1);
  const slot = slots++, value = String(text);
  Porffor.c`porth_gpu_string((int)NUM(${slot}), pw_cstr(${value}));`;
  w(slot);
};
const begin = () => {
  sn = 0;
  slots = 0;
};

// GPUExtent3D, GPUOrigin3D and GPUColor come as a sequence or a dictionary
let ex = 0, ey = 0, ez = 0;
const extent = size => {
  if (typeof size === 'number') { ex = size; ey = 1; ez = 1; }
    else if (size.width !== undefined) { ex = size.width; ey = size.height ?? 1; ez = size.depthOrArrayLayers ?? 1; }
    else { ex = size[0]; ey = size[1] ?? 1; ez = size[2] ?? 1; }
};
const origin = at => {
  if (at === undefined || at === null) { ex = 0; ey = 0; ez = 0; }
    else if (at.x !== undefined || at.y !== undefined || at.z !== undefined) { ex = at.x ?? 0; ey = at.y ?? 0; ez = at.z ?? 0; }
    else { ex = at[0] ?? 0; ey = at[1] ?? 0; ez = at[2] ?? 0; }
};

// --- completions: Dawn's callbacks queue events, a timer hands them to the promises waiting

const pending = new Map(), devices = [];
let nextId = 16, polling = false;

const eventAt = at => {
  let id = 0, status = 0, message;
  Porffor.c`${id} = porth_gpu_event_id((int)NUM(${at})); ${status} = porth_gpu_event_status((int)NUM(${at})); ${message} = pw_str(porth_gpu_event_message((int)NUM(${at})));`;
  return [ id, status, message ];
};

const poll = () => {
  let count = 0;
  Porffor.c`${count} = porth_gpu_poll();`;
  const got = [];
  for (let i = 0; i < count; i++) got.push(eventAt(i));
  Porffor.c`porth_gpu_events_clear();`;
  for (const [ id, status, message ] of got) {
    if (id === 1) {
      for (const device of devices) device.dispatchEvent(new DOMEvent('uncapturederror', { error: gpuError(status, message) }));
      continue;
    }
    const settle = pending.get(id);
    pending.delete(id);
    if (settle) settle(status, message);
  }
  if (pending.size > 0) setTimeout(poll, 1);
    else polling = false;
};

const wait = settle => {
  const id = nextId++;
  pending.set(id, settle);
  if (!polling) {
    polling = true;
    setTimeout(poll, 0);
  }
  return id;
};

// started here, finished in poll
const mapBuffer = (h, mode, from, length, id) => {
  Porffor.c`porth_gpu_map(PG_H(${h}), NUM(${mode}), NUM(${from}), NUM(${length}), NUM(${id}));`;
};
const popErrorScope = (h, id) => {
  Porffor.c`porth_gpu_pop_error_scope(PG_H(${h}), NUM(${id}));`;
};
const workDone = (h, id) => {
  Porffor.c`porth_gpu_work_done(PG_H(${h}), NUM(${id}));`;
};

class GPUError {
  constructor(message) { this.message = message; }
}
class GPUValidationError extends GPUError {}
class GPUOutOfMemoryError extends GPUError {}
class GPUInternalError extends GPUError {}
// by WGPUErrorType
const gpuError = (type, message) => type === 3 ? new GPUOutOfMemoryError(message) : type === 4 ? new GPUInternalError(message) : new GPUValidationError(message);

class GPUPipelineError extends Error {
  constructor(message, options) {
    super(message);
    this.name = 'GPUPipelineError';
    this.reason = options?.reason ?? 'validation';
  }
}

// --- objects

const GPUBufferUsage = { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 };
const GPUTextureUsage = { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 };
const GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
const GPUMapMode = { READ: 1, WRITE: 2 };
const GPUColorWrite = { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 };

class GPUBuffer {
  constructor(h, size, usage, mapped) {
    this._h = h;
    this.label = '';
    this.size = size;
    this.usage = usage;
    // 0 unmapped, 1 mapped to read, 2 mapped to write, 3 waiting on mapAsync
    this._map = mapped ? 2 : 0;
    this._fresh = mapped;
    this._ranges = [];
  }
  get mapState() { return this._map === 0 ? 'unmapped' : this._map === 3 ? 'pending' : 'mapped'; }
  mapAsync(mode, offset, size) {
    const h = this._h, from = offset ?? 0, length = size ?? -1;
    return new Promise((resolve, reject) => {
      this._map = 3;
      const id = wait((ok, message) => {
        if (ok === 1) {
          this._map = (mode & 2) !== 0 ? 2 : 1;
          this._fresh = false;
          resolve(undefined);
        } else {
          this._map = 0;
          const error = new Error(message || 'the buffer could not be mapped');
          error.name = 'OperationError';
          reject(error);
        }
      });
      mapBuffer(h, mode, from, length, id);
    });
  }
  // porffor's ArrayBuffers live in its own heap: the range is a copy, written back by unmap
  getMappedRange(offset, size) {
    const h = this._h, from = offset ?? 0, length = size ?? this.size - from;
    const range = new ArrayBuffer(length);
    if (!this._fresh && length > 0) {
      Porffor.c`{ const void *mapped = wgpuBufferGetConstMappedRange(PG_H(${h}), (size_t)NUM(${from}), (size_t)NUM(${length})); if (mapped) memcpy(PW_ARRAYBUFFER(${range}), mapped, (size_t)NUM(${length})); }`;
    }
    if (this._map === 2) this._ranges.push([ from, length, range ]);
    return range;
  }
  unmap() {
    const h = this._h;
    if (h === 0) return;
    for (const [ from, length, range ] of this._ranges) this._write(from, length, range);
    this._ranges = [];
    this._map = 0;
    Porffor.c`wgpuBufferUnmap(PG_H(${h}));`;
  }
  _write(from, length, range) {
    const h = this._h;
    if (length === 0) return;
    Porffor.c`{ void *mapped = wgpuBufferGetMappedRange(PG_H(${h}), (size_t)NUM(${from}), (size_t)NUM(${length})); if (mapped) memcpy(mapped, PW_ARRAYBUFFER(${range}), (size_t)NUM(${length})); }`;
  }
  destroy() {
    const h = this._h;
    if (h === 0) return;
    this._h = 0;
    this._ranges = [];
    this._map = 0;
    Porffor.c`wgpuBufferDestroy(PG_H(${h})); wgpuBufferRelease(PG_H(${h}));`;
  }
}

class GPUTextureView {
  constructor(h, texture) {
    this._h = h;
    this.label = '';
    this.texture = texture;
  }
}

class GPUTexture {
  constructor(h, width, height, depthOrArrayLayers, mipLevelCount, sampleCount, dimension, format, usage) {
    this._h = h;
    this.label = '';
    this.width = width;
    this.height = height;
    this.depthOrArrayLayers = depthOrArrayLayers;
    this.mipLevelCount = mipLevelCount;
    this.sampleCount = sampleCount;
    this.dimension = dimension;
    this.format = format;
    this.usage = usage;
    this._isTexture = true;
    // nothing frees a view its page dropped (there are no finalizers), so the same description gets the same view
    this._views = null;
    this._plain = null;
    // the window's texture goes back to the window
    this._owned = true;
  }
  createView(d) {
    const h = this._h;
    let out = 0;
    if (d === undefined || d === null) {
      if (this._plain !== null) return this._plain;
      Porffor.c`${out} = PG_OUT(wgpuTextureCreateView(PG_H(${h}), NULL));`;
      return this._plain = new GPUTextureView(out, this);
    }
    const format = enumOf(TextureFormat, d.format), dimension = enumOf(TextureViewDimension, d.dimension), aspect = enumOf(TextureAspect, d.aspect);
    const baseMip = d.baseMipLevel ?? 0, mips = d.mipLevelCount ?? -1, baseLayer = d.baseArrayLayer ?? 0, layers = d.arrayLayerCount ?? -1, usage = d.usage ?? 0;
    const key = `${format},${dimension},${aspect},${baseMip},${mips},${baseLayer},${layers},${usage}`;
    if (this._views === null) this._views = new Map();
    const made = this._views.get(key);
    if (made !== undefined) return made;
    Porffor.c`{
  WGPUTextureViewDescriptor view = { 0 };
  view.format = (WGPUTextureFormat)NUM(${format});
  view.dimension = (WGPUTextureViewDimension)NUM(${dimension});
  view.aspect = (WGPUTextureAspect)NUM(${aspect});
  view.baseMipLevel = (uint32_t)NUM(${baseMip});
  view.mipLevelCount = NUM(${mips}) < 0 ? WGPU_MIP_LEVEL_COUNT_UNDEFINED : (uint32_t)NUM(${mips});
  view.baseArrayLayer = (uint32_t)NUM(${baseLayer});
  view.arrayLayerCount = NUM(${layers}) < 0 ? WGPU_ARRAY_LAYER_COUNT_UNDEFINED : (uint32_t)NUM(${layers});
  view.usage = (WGPUTextureUsage)NUM(${usage});
  ${out} = PG_OUT(wgpuTextureCreateView(PG_H(${h}), &view));
}`;
    const view = new GPUTextureView(out, this);
    this._views.set(key, view);
    return view;
  }
  _releaseViews() {
    if (this._plain !== null) releaseView(this._plain);
    this._plain = null;
    if (this._views !== null) for (const view of this._views.values()) releaseView(view);
    this._views = null;
  }
  destroy() {
    const h = this._h;
    if (h === 0 || !this._owned) return;
    this._releaseViews();
    this._h = 0;
    Porffor.c`wgpuTextureDestroy(PG_H(${h})); wgpuTextureRelease(PG_H(${h}));`;
  }
}

const releaseView = view => {
  const h = view._h;
  if (h === 0) return;
  view._h = 0;
  Porffor.c`wgpuTextureViewRelease(PG_H(${h}));`;
};
// an attachment or binding may name the texture itself: its default view
const viewOf = x => x._isTexture === true ? x.createView()._h : x._h;

class GPUSampler {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
}
class GPUBindGroupLayout {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
}
class GPUPipelineLayout {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
}
class GPUBindGroup {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
}
class GPUShaderModule {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
  // what the compiler had to say went to stderr as an uncaptured error
  getCompilationInfo() { return Promise.resolve({ messages: [] }); }
}
class GPUCommandBuffer {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
}
class GPURenderBundle {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
}

class GPUQuerySet {
  constructor(h, type, count) {
    this._h = h;
    this.label = '';
    this.type = type;
    this.count = count;
  }
  destroy() {
    const h = this._h;
    if (h === 0) return;
    this._h = 0;
    Porffor.c`wgpuQuerySetDestroy(PG_H(${h})); wgpuQuerySetRelease(PG_H(${h}));`;
  }
}

class GPURenderPipeline {
  constructor(h) {
    this._h = h;
    this.label = '';
    this._layouts = [];
  }
  getBindGroupLayout(at) {
    const h = this._h;
    if (this._layouts[at] !== undefined) return this._layouts[at];
    let out = 0;
    Porffor.c`${out} = PG_OUT(wgpuRenderPipelineGetBindGroupLayout(PG_H(${h}), (uint32_t)NUM(${at})));`;
    return this._layouts[at] = new GPUBindGroupLayout(out);
  }
}

class GPUComputePipeline {
  constructor(h) {
    this._h = h;
    this.label = '';
    this._layouts = [];
  }
  getBindGroupLayout(at) {
    const h = this._h;
    if (this._layouts[at] !== undefined) return this._layouts[at];
    let out = 0;
    Porffor.c`${out} = PG_OUT(wgpuComputePipelineGetBindGroupLayout(PG_H(${h}), (uint32_t)NUM(${at})));`;
    return this._layouts[at] = new GPUBindGroupLayout(out);
  }
}

// dynamic offsets as a typed array and where they start in it: the page's own, or a copy of its plain array
let offsetScratch = new Uint32Array(16);
const offsetView = offsets => {
  if (offsets.BYTES_PER_ELEMENT === 4) return offsets;
  if (offsets.length > offsetScratch.length) offsetScratch = new Uint32Array(offsets.length);
  for (let i = 0; i < offsets.length; i++) offsetScratch[i] = offsets[i];
  return offsetScratch;
};

class GPURenderPassEncoder {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
  setPipeline(pipeline) {
    const h = this._h, p = pipeline._h;
    Porffor.c`wgpuRenderPassEncoderSetPipeline(PG_H(${h}), PG_H(${p}));`;
  }
  setBindGroup(at, group, offsets, start, length) {
    const h = this._h, g = group ? group._h : 0;
    if (offsets === undefined || offsets === null || offsets.length === 0) {
      Porffor.c`wgpuRenderPassEncoderSetBindGroup(PG_H(${h}), (uint32_t)NUM(${at}), PG_H(${g}), 0, NULL);`;
      return;
    }
    const view = offsetView(offsets), from = view === offsets ? start ?? 0 : 0, count = length ?? offsets.length;
    Porffor.c`wgpuRenderPassEncoderSetBindGroup(PG_H(${h}), (uint32_t)NUM(${at}), PG_H(${g}), (size_t)NUM(${count}), (const uint32_t *)PW_VIEW(${view}) + (size_t)NUM(${from}));`;
  }
  setVertexBuffer(slot, buffer, offset, size) {
    const h = this._h, b = buffer ? buffer._h : 0, from = offset ?? 0, length = size ?? -1;
    Porffor.c`wgpuRenderPassEncoderSetVertexBuffer(PG_H(${h}), (uint32_t)NUM(${slot}), PG_H(${b}), (uint64_t)NUM(${from}), PG_SIZE(${length}));`;
  }
  setIndexBuffer(buffer, format, offset, size) {
    const h = this._h, b = buffer._h, kind = format === 'uint32' ? UINT32 : UINT16, from = offset ?? 0, length = size ?? -1;
    Porffor.c`wgpuRenderPassEncoderSetIndexBuffer(PG_H(${h}), PG_H(${b}), (WGPUIndexFormat)NUM(${kind}), (uint64_t)NUM(${from}), PG_SIZE(${length}));`;
  }
  draw(vertexCount, instanceCount, firstVertex, firstInstance) {
    const h = this._h, instances = instanceCount ?? 1, vertex = firstVertex ?? 0, instance = firstInstance ?? 0;
    Porffor.c`wgpuRenderPassEncoderDraw(PG_H(${h}), (uint32_t)NUM(${vertexCount}), (uint32_t)NUM(${instances}), (uint32_t)NUM(${vertex}), (uint32_t)NUM(${instance}));`;
  }
  drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance) {
    const h = this._h, instances = instanceCount ?? 1, first = firstIndex ?? 0, base = baseVertex ?? 0, instance = firstInstance ?? 0;
    Porffor.c`wgpuRenderPassEncoderDrawIndexed(PG_H(${h}), (uint32_t)NUM(${indexCount}), (uint32_t)NUM(${instances}), (uint32_t)NUM(${first}), (int32_t)NUM(${base}), (uint32_t)NUM(${instance}));`;
  }
  drawIndirect(buffer, offset) {
    const h = this._h, b = buffer._h;
    Porffor.c`wgpuRenderPassEncoderDrawIndirect(PG_H(${h}), PG_H(${b}), (uint64_t)NUM(${offset}));`;
  }
  drawIndexedIndirect(buffer, offset) {
    const h = this._h, b = buffer._h;
    Porffor.c`wgpuRenderPassEncoderDrawIndexedIndirect(PG_H(${h}), PG_H(${b}), (uint64_t)NUM(${offset}));`;
  }
  setViewport(x, y, width, height, minDepth, maxDepth) {
    const h = this._h;
    Porffor.c`wgpuRenderPassEncoderSetViewport(PG_H(${h}), (float)NUM(${x}), (float)NUM(${y}), (float)NUM(${width}), (float)NUM(${height}), (float)NUM(${minDepth}), (float)NUM(${maxDepth}));`;
  }
  setScissorRect(x, y, width, height) {
    const h = this._h;
    Porffor.c`wgpuRenderPassEncoderSetScissorRect(PG_H(${h}), (uint32_t)NUM(${x}), (uint32_t)NUM(${y}), (uint32_t)NUM(${width}), (uint32_t)NUM(${height}));`;
  }
  setBlendConstant(color) {
    const h = this._h, dict = color.r !== undefined;
    const r = dict ? color.r : color[0], g = dict ? color.g : color[1], b = dict ? color.b : color[2], a = dict ? color.a : color[3];
    Porffor.c`{ const WGPUColor c = { NUM(${r}), NUM(${g}), NUM(${b}), NUM(${a}) }; wgpuRenderPassEncoderSetBlendConstant(PG_H(${h}), &c); }`;
  }
  setStencilReference(reference) {
    const h = this._h;
    Porffor.c`wgpuRenderPassEncoderSetStencilReference(PG_H(${h}), (uint32_t)NUM(${reference}));`;
  }
  beginOcclusionQuery(at) {
    const h = this._h;
    Porffor.c`wgpuRenderPassEncoderBeginOcclusionQuery(PG_H(${h}), (uint32_t)NUM(${at}));`;
  }
  endOcclusionQuery() {
    const h = this._h;
    Porffor.c`wgpuRenderPassEncoderEndOcclusionQuery(PG_H(${h}));`;
  }
  executeBundles(bundles) {
    const h = this._h, handles = new Float64Array(bundles.length), count = bundles.length;
    for (let i = 0; i < count; i++) handles[i] = bundles[i]._h;
    Porffor.c`{
  const double *list = (const double *)PW_VIEW(${handles});
  const size_t n = (size_t)NUM(${count});
  WGPURenderBundle *all = malloc(sizeof(*all) * (n ? n : 1));
  for (size_t i = 0; i < n; i++) all[i] = (WGPURenderBundle)(uintptr_t)list[i];
  wgpuRenderPassEncoderExecuteBundles(PG_H(${h}), n, all);
  free(all);
}`;
  }
  pushDebugGroup(label) {}
  popDebugGroup() {}
  insertDebugMarker(label) {}
  end() {
    const h = this._h;
    if (h === 0) return;
    this._h = 0;
    Porffor.c`wgpuRenderPassEncoderEnd(PG_H(${h})); wgpuRenderPassEncoderRelease(PG_H(${h}));`;
  }
}

class GPURenderBundleEncoder {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
  setPipeline(pipeline) {
    const h = this._h, p = pipeline._h;
    Porffor.c`wgpuRenderBundleEncoderSetPipeline(PG_H(${h}), PG_H(${p}));`;
  }
  setBindGroup(at, group, offsets, start, length) {
    const h = this._h, g = group ? group._h : 0;
    if (offsets === undefined || offsets === null || offsets.length === 0) {
      Porffor.c`wgpuRenderBundleEncoderSetBindGroup(PG_H(${h}), (uint32_t)NUM(${at}), PG_H(${g}), 0, NULL);`;
      return;
    }
    const view = offsetView(offsets), from = view === offsets ? start ?? 0 : 0, count = length ?? offsets.length;
    Porffor.c`wgpuRenderBundleEncoderSetBindGroup(PG_H(${h}), (uint32_t)NUM(${at}), PG_H(${g}), (size_t)NUM(${count}), (const uint32_t *)PW_VIEW(${view}) + (size_t)NUM(${from}));`;
  }
  setVertexBuffer(slot, buffer, offset, size) {
    const h = this._h, b = buffer ? buffer._h : 0, from = offset ?? 0, length = size ?? -1;
    Porffor.c`wgpuRenderBundleEncoderSetVertexBuffer(PG_H(${h}), (uint32_t)NUM(${slot}), PG_H(${b}), (uint64_t)NUM(${from}), PG_SIZE(${length}));`;
  }
  setIndexBuffer(buffer, format, offset, size) {
    const h = this._h, b = buffer._h, kind = format === 'uint32' ? UINT32 : UINT16, from = offset ?? 0, length = size ?? -1;
    Porffor.c`wgpuRenderBundleEncoderSetIndexBuffer(PG_H(${h}), PG_H(${b}), (WGPUIndexFormat)NUM(${kind}), (uint64_t)NUM(${from}), PG_SIZE(${length}));`;
  }
  draw(vertexCount, instanceCount, firstVertex, firstInstance) {
    const h = this._h, instances = instanceCount ?? 1, vertex = firstVertex ?? 0, instance = firstInstance ?? 0;
    Porffor.c`wgpuRenderBundleEncoderDraw(PG_H(${h}), (uint32_t)NUM(${vertexCount}), (uint32_t)NUM(${instances}), (uint32_t)NUM(${vertex}), (uint32_t)NUM(${instance}));`;
  }
  drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance) {
    const h = this._h, instances = instanceCount ?? 1, first = firstIndex ?? 0, base = baseVertex ?? 0, instance = firstInstance ?? 0;
    Porffor.c`wgpuRenderBundleEncoderDrawIndexed(PG_H(${h}), (uint32_t)NUM(${indexCount}), (uint32_t)NUM(${instances}), (uint32_t)NUM(${first}), (int32_t)NUM(${base}), (uint32_t)NUM(${instance}));`;
  }
  drawIndirect(buffer, offset) {
    const h = this._h, b = buffer._h;
    Porffor.c`wgpuRenderBundleEncoderDrawIndirect(PG_H(${h}), PG_H(${b}), (uint64_t)NUM(${offset}));`;
  }
  drawIndexedIndirect(buffer, offset) {
    const h = this._h, b = buffer._h;
    Porffor.c`wgpuRenderBundleEncoderDrawIndexedIndirect(PG_H(${h}), PG_H(${b}), (uint64_t)NUM(${offset}));`;
  }
  pushDebugGroup(label) {}
  popDebugGroup() {}
  insertDebugMarker(label) {}
  finish(d) {
    const h = this._h;
    let out = 0;
    this._h = 0;
    Porffor.c`${out} = PG_OUT(wgpuRenderBundleEncoderFinish(PG_H(${h}), NULL)); wgpuRenderBundleEncoderRelease(PG_H(${h}));`;
    return new GPURenderBundle(out);
  }
}

class GPUComputePassEncoder {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
  setPipeline(pipeline) {
    const h = this._h, p = pipeline._h;
    Porffor.c`wgpuComputePassEncoderSetPipeline(PG_H(${h}), PG_H(${p}));`;
  }
  setBindGroup(at, group, offsets, start, length) {
    const h = this._h, g = group ? group._h : 0;
    if (offsets === undefined || offsets === null || offsets.length === 0) {
      Porffor.c`wgpuComputePassEncoderSetBindGroup(PG_H(${h}), (uint32_t)NUM(${at}), PG_H(${g}), 0, NULL);`;
      return;
    }
    const view = offsetView(offsets), from = view === offsets ? start ?? 0 : 0, count = length ?? offsets.length;
    Porffor.c`wgpuComputePassEncoderSetBindGroup(PG_H(${h}), (uint32_t)NUM(${at}), PG_H(${g}), (size_t)NUM(${count}), (const uint32_t *)PW_VIEW(${view}) + (size_t)NUM(${from}));`;
  }
  dispatchWorkgroups(x, y, z) {
    const h = this._h, cy = y ?? 1, cz = z ?? 1;
    Porffor.c`wgpuComputePassEncoderDispatchWorkgroups(PG_H(${h}), (uint32_t)NUM(${x}), (uint32_t)NUM(${cy}), (uint32_t)NUM(${cz}));`;
  }
  dispatchWorkgroupsIndirect(buffer, offset) {
    const h = this._h, b = buffer._h;
    Porffor.c`wgpuComputePassEncoderDispatchWorkgroupsIndirect(PG_H(${h}), PG_H(${b}), (uint64_t)NUM(${offset}));`;
  }
  pushDebugGroup(label) {}
  popDebugGroup() {}
  insertDebugMarker(label) {}
  end() {
    const h = this._h;
    if (h === 0) return;
    this._h = 0;
    Porffor.c`wgpuComputePassEncoderEnd(PG_H(${h})); wgpuComputePassEncoderRelease(PG_H(${h}));`;
  }
}

// texture, mip level, origin and aspect of a copy's GPUTexelCopyTextureInfo, into the stream
const texelCopyTexture = t => {
  origin(t.origin);
  w(t.texture._h);
  w(t.mipLevel ?? 0);
  w(ex);
  w(ey);
  w(ez);
  w(enumOf(TextureAspect, t.aspect));
};
// buffer, offset, bytes per row, rows per image (-1 unset)
const texelCopyBuffer = b => {
  w(b.buffer._h);
  w(b.offset ?? 0);
  w(b.bytesPerRow ?? -1);
  w(b.rowsPerImage ?? -1);
};
const copySize = size => {
  extent(size);
  w(ex);
  w(ey);
  w(ez);
};

Porffor.c`
static const double *pg_copy_texture(const double *s, WGPUTexelCopyTextureInfo *t) {
  t->texture = (WGPUTexture)(uintptr_t)s[0];
  t->mipLevel = (uint32_t)s[1];
  t->origin = (WGPUOrigin3D){ (uint32_t)s[2], (uint32_t)s[3], (uint32_t)s[4] };
  t->aspect = (WGPUTextureAspect)s[5];
  return s + 6;
}
static const double *pg_copy_buffer(const double *s, WGPUTexelCopyBufferInfo *b) {
  b->buffer = (WGPUBuffer)(uintptr_t)s[0];
  b->layout.offset = (uint64_t)s[1];
  b->layout.bytesPerRow = s[2] < 0 ? WGPU_COPY_STRIDE_UNDEFINED : (uint32_t)s[2];
  b->layout.rowsPerImage = s[3] < 0 ? WGPU_COPY_STRIDE_UNDEFINED : (uint32_t)s[3];
  return s + 4;
}
static const double *pg_copy_size(const double *s, WGPUExtent3D *e) {
  *e = (WGPUExtent3D){ (uint32_t)s[0], (uint32_t)s[1], (uint32_t)s[2] };
  return s + 3;
}
`;

class GPUCommandEncoder {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
  beginRenderPass(d) {
    const h = this._h, s = S, colors = d.colorAttachments, count = colors.length;
    let n = 0, out = 0;
    s[n++] = count;
    for (let i = 0; i < count; i++) {
      const c = colors[i];
      if (c === null || c === undefined) {
        s[n++] = 0; s[n++] = -1; s[n++] = 0; s[n++] = 0; s[n++] = 0; s[n++] = 0; s[n++] = 0; s[n++] = 0; s[n++] = 0;
        continue;
      }
      s[n++] = viewOf(c.view);
      s[n++] = c.depthSlice ?? -1;
      s[n++] = c.resolveTarget ? viewOf(c.resolveTarget) : 0;
      s[n++] = loadOp(c.loadOp);
      s[n++] = storeOp(c.storeOp);
      const value = c.clearValue;
      if (value === undefined || value === null) {
        s[n++] = 0; s[n++] = 0; s[n++] = 0; s[n++] = 0;
      } else if (value.r !== undefined) {
        s[n++] = value.r; s[n++] = value.g; s[n++] = value.b; s[n++] = value.a;
      } else {
        s[n++] = value[0]; s[n++] = value[1]; s[n++] = value[2]; s[n++] = value[3];
      }
    }
    const depth = d.depthStencilAttachment;
    if (depth === undefined || depth === null) s[n++] = 0;
    else {
      s[n++] = 1;
      s[n++] = viewOf(depth.view);
      s[n++] = loadOp(depth.depthLoadOp);
      s[n++] = storeOp(depth.depthStoreOp);
      s[n++] = depth.depthClearValue ?? NaN;
      s[n++] = depth.depthReadOnly ? 1 : 0;
      s[n++] = loadOp(depth.stencilLoadOp);
      s[n++] = storeOp(depth.stencilStoreOp);
      s[n++] = depth.stencilClearValue ?? 0;
      s[n++] = depth.stencilReadOnly ? 1 : 0;
    }
    s[n++] = d.occlusionQuerySet ? d.occlusionQuerySet._h : 0;
    const stamps = d.timestampWrites;
    if (stamps === undefined || stamps === null) s[n++] = 0;
    else {
      s[n++] = 1;
      s[n++] = stamps.querySet._h;
      s[n++] = stamps.beginningOfPassWriteIndex ?? -1;
      s[n++] = stamps.endOfPassWriteIndex ?? -1;
    }
    Porffor.c`${out} = PG_OUT(porth_gpu_render_pass(PG_H(${h}), (const double *)PW_VIEW(${s})));`;
    return new GPURenderPassEncoder(out);
  }
  beginComputePass(d) {
    const h = this._h, stamps = d ? d.timestampWrites : undefined;
    const set = stamps ? stamps.querySet._h : 0, first = stamps ? stamps.beginningOfPassWriteIndex ?? -1 : -1, last = stamps ? stamps.endOfPassWriteIndex ?? -1 : -1;
    let out = 0;
    Porffor.c`{
  WGPUPassTimestampWrites stamps = { 0 };
  stamps.querySet = PG_H(${set});
  stamps.beginningOfPassWriteIndex = NUM(${first}) < 0 ? WGPU_QUERY_SET_INDEX_UNDEFINED : (uint32_t)NUM(${first});
  stamps.endOfPassWriteIndex = NUM(${last}) < 0 ? WGPU_QUERY_SET_INDEX_UNDEFINED : (uint32_t)NUM(${last});
  WGPUComputePassDescriptor pass = { 0 };
  if (stamps.querySet) pass.timestampWrites = &stamps;
  ${out} = PG_OUT(wgpuCommandEncoderBeginComputePass(PG_H(${h}), &pass));
}`;
    return new GPUComputePassEncoder(out);
  }
  copyBufferToBuffer(source, sourceOffset, destination, destinationOffset, size) {
    // the short form is (source, destination, size?)
    const short = typeof sourceOffset !== 'number', target = short ? sourceOffset : destination;
    const h = this._h, from = source._h, to = target._h, fromOffset = short ? 0 : sourceOffset, toOffset = short ? 0 : destinationOffset;
    const bytes = (short ? destination : size) ?? source.size - fromOffset;
    Porffor.c`wgpuCommandEncoderCopyBufferToBuffer(PG_H(${h}), PG_H(${from}), (uint64_t)NUM(${fromOffset}), PG_H(${to}), (uint64_t)NUM(${toOffset}), (uint64_t)NUM(${bytes}));`;
  }
  copyBufferToTexture(source, destination, size) {
    begin();
    texelCopyBuffer(source);
    texelCopyTexture(destination);
    copySize(size);
    const h = this._h, s = S;
    Porffor.c`{
  WGPUTexelCopyBufferInfo from = { 0 }; WGPUTexelCopyTextureInfo to = { 0 }; WGPUExtent3D size;
  pg_copy_size(pg_copy_texture(pg_copy_buffer((const double *)PW_VIEW(${s}), &from), &to), &size);
  wgpuCommandEncoderCopyBufferToTexture(PG_H(${h}), &from, &to, &size);
}`;
  }
  copyTextureToBuffer(source, destination, size) {
    begin();
    texelCopyTexture(source);
    texelCopyBuffer(destination);
    copySize(size);
    const h = this._h, s = S;
    Porffor.c`{
  WGPUTexelCopyTextureInfo from = { 0 }; WGPUTexelCopyBufferInfo to = { 0 }; WGPUExtent3D size;
  pg_copy_size(pg_copy_buffer(pg_copy_texture((const double *)PW_VIEW(${s}), &from), &to), &size);
  wgpuCommandEncoderCopyTextureToBuffer(PG_H(${h}), &from, &to, &size);
}`;
  }
  copyTextureToTexture(source, destination, size) {
    begin();
    texelCopyTexture(source);
    texelCopyTexture(destination);
    copySize(size);
    const h = this._h, s = S;
    Porffor.c`{
  WGPUTexelCopyTextureInfo from = { 0 }, to = { 0 }; WGPUExtent3D size;
  pg_copy_size(pg_copy_texture(pg_copy_texture((const double *)PW_VIEW(${s}), &from), &to), &size);
  wgpuCommandEncoderCopyTextureToTexture(PG_H(${h}), &from, &to, &size);
}`;
  }
  clearBuffer(buffer, offset, size) {
    const h = this._h, b = buffer._h, from = offset ?? 0, length = size ?? -1;
    Porffor.c`wgpuCommandEncoderClearBuffer(PG_H(${h}), PG_H(${b}), (uint64_t)NUM(${from}), PG_SIZE(${length}));`;
  }
  resolveQuerySet(querySet, firstQuery, queryCount, destination, destinationOffset) {
    const h = this._h, q = querySet._h, b = destination._h;
    Porffor.c`wgpuCommandEncoderResolveQuerySet(PG_H(${h}), PG_H(${q}), (uint32_t)NUM(${firstQuery}), (uint32_t)NUM(${queryCount}), PG_H(${b}), (uint64_t)NUM(${destinationOffset}));`;
  }
  pushDebugGroup(label) {}
  popDebugGroup() {}
  insertDebugMarker(label) {}
  finish(d) {
    const h = this._h;
    let out = 0;
    this._h = 0;
    Porffor.c`${out} = PG_OUT(wgpuCommandEncoderFinish(PG_H(${h}), NULL)); wgpuCommandEncoderRelease(PG_H(${h}));`;
    return new GPUCommandBuffer(out);
  }
}

class GPUQueue {
  constructor(h) {
    this._h = h;
    this.label = '';
  }
  submit(buffers) {
    const h = this._h, s = S, count = buffers.length;
    for (let i = 0; i < count; i++) {
      s[i] = buffers[i]._h;
      buffers[i]._h = 0;
    }
    Porffor.c`{
  const double *list = (const double *)PW_VIEW(${s});
  const size_t n = (size_t)NUM(${count});
  WGPUCommandBuffer few[16], *all = n > 16 ? malloc(sizeof(*all) * n) : few;
  for (size_t i = 0; i < n; i++) all[i] = (WGPUCommandBuffer)(uintptr_t)list[i];
  wgpuQueueSubmit(PG_H(${h}), n, all);
  for (size_t i = 0; i < n; i++) wgpuCommandBufferRelease(all[i]);
  if (all != few) free(all);
  // what the window shows may have changed: frames.js presents drawing done outside a frame callback
  porth_draws++;
}`;
  }
  writeBuffer(buffer, bufferOffset, data, dataOffset, size) {
    const h = this._h, b = buffer._h, view = isView(data), kind = view ? 1 : 3;
    // offset and size count elements of a typed array, bytes of anything else
    const unit = view ? data.BYTES_PER_ELEMENT ?? 1 : 1, start = (dataOffset ?? 0) * unit;
    const bytes = size === undefined ? data.byteLength - start : size * unit;
    Porffor.c`wgpuQueueWriteBuffer(PG_H(${h}), PG_H(${b}), (uint64_t)NUM(${bufferOffset}), PG_DATA(${kind}, ${data}) + (size_t)NUM(${start}), (size_t)NUM(${bytes}));`;
  }
  writeTexture(destination, data, layout, size) {
    begin();
    texelCopyTexture(destination);
    w(layout.offset ?? 0);
    w(layout.bytesPerRow ?? -1);
    w(layout.rowsPerImage ?? -1);
    copySize(size);
    const h = this._h, s = S, kind = isView(data) ? 1 : 3, bytes = data.byteLength;
    Porffor.c`{
  WGPUTexelCopyTextureInfo to = { 0 }; WGPUTexelCopyBufferLayout rows = { 0 }; WGPUExtent3D size;
  const double *at = pg_copy_texture((const double *)PW_VIEW(${s}), &to);
  rows.offset = (uint64_t)at[0];
  rows.bytesPerRow = at[1] < 0 ? WGPU_COPY_STRIDE_UNDEFINED : (uint32_t)at[1];
  rows.rowsPerImage = at[2] < 0 ? WGPU_COPY_STRIDE_UNDEFINED : (uint32_t)at[2];
  pg_copy_size(at + 3, &size);
  wgpuQueueWriteTexture(PG_H(${h}), &to, PG_DATA(${kind}, ${data}), (size_t)NUM(${bytes}), &rows, &size);
}`;
  }
  // an image, bitmap, ImageData or 2d canvas: their pixels are straight rgba8 in memory
  copyExternalImageToTexture(source, destination, size) {
    const from = source.source, pixels = from._pixels ?? from.data ?? null;
    if (pixels === null) {
      debug('copyExternalImageToTexture: the source has no pixels to copy');
      return;
    }
    const h = this._h, sw = from.width, sh = from.height, flip = source.flipY ? 1 : 0, premultiply = destination.premultipliedAlpha ? 1 : 0;
    origin(source.origin);
    const sx = ex, sy = ey;
    origin(destination.origin);
    const dx = ex, dy = ey, dz = ez;
    extent(size);
    const cw = ex, ch = ey, t = destination.texture._h, mip = destination.mipLevel ?? 0;
    Porffor.c`porth_gpu_copy_image(PG_H(${h}), (const uint8_t *)PW_VIEW(${pixels}), (int)NUM(${sw}), (int)NUM(${sh}), (int)NUM(${sx}), (int)NUM(${sy}), (int)NUM(${flip}), (int)NUM(${premultiply}),
  PG_H(${t}), (int)NUM(${mip}), (int)NUM(${dx}), (int)NUM(${dy}), (int)NUM(${dz}), (int)NUM(${cw}), (int)NUM(${ch}));`;
  }
  onSubmittedWorkDone() {
    const h = this._h;
    return new Promise(resolve => {
      const id = wait(() => resolve(undefined));
      workDone(h, id);
    });
  }
}

// in the order of PORTH_GPU_LIMITS
const limitNames = [
  'maxTextureDimension1D', 'maxTextureDimension2D', 'maxTextureDimension3D', 'maxTextureArrayLayers', 'maxBindGroups',
  'maxBindGroupsPlusVertexBuffers', 'maxBindingsPerBindGroup', 'maxDynamicUniformBuffersPerPipelineLayout',
  'maxDynamicStorageBuffersPerPipelineLayout', 'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage',
  'maxStorageBuffersPerShaderStage', 'maxStorageTexturesPerShaderStage', 'maxUniformBuffersPerShaderStage',
  'maxUniformBufferBindingSize', 'maxStorageBufferBindingSize', 'minUniformBufferOffsetAlignment',
  'minStorageBufferOffsetAlignment', 'maxVertexBuffers', 'maxBufferSize', 'maxVertexAttributes', 'maxVertexBufferArrayStride',
  'maxInterStageShaderVariables', 'maxColorAttachments', 'maxColorAttachmentBytesPerSample', 'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup', 'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ',
  'maxComputeWorkgroupsPerDimension',
];
const featureNames = [
  'core-features-and-limits', 'depth-clip-control', 'depth32float-stencil8', 'texture-compression-bc', 'texture-compression-bc-sliced-3d',
  'texture-compression-etc2', 'texture-compression-astc', 'texture-compression-astc-sliced-3d', 'timestamp-query',
  'indirect-first-instance', 'shader-f16', 'rg11b10ufloat-renderable', 'bgra8unorm-storage', 'float32-filterable',
  'float32-blendable', 'clip-distances', 'dual-source-blending', 'subgroups', 'texture-formats-tier1', 'texture-formats-tier2',
  'primitive-index',
];
const wgslFeatureNames = [
  'readonly_and_readwrite_storage_textures', 'packed_4x8_integer_dot_product', 'unrestricted_pointer_parameters', 'pointer_composite_access',
  'uniform_buffer_standard_layout', 'subgroup_id', 'texture_and_sampler_let', 'subgroup_uniformity', 'texture_formats_tier1',
];

// device 0: the adapter's
const readLimits = device => {
  const values = new Float64Array(limitNames.length), limits = {};
  Porffor.c`porth_gpu_limits(PG_H(${device}), (double *)PW_VIEW(${values}));`;
  for (let i = 0; i < limitNames.length; i++) limits[limitNames[i]] = values[i];
  return limits;
};
const hasFeature = (device, feature) => {
  let has = 0;
  Porffor.c`${has} = porth_gpu_has_feature(PG_H(${device}), (int)NUM(${feature}));`;
  return has !== 0;
};
const readFeatures = device => {
  const features = new Set();
  for (const name of featureNames) {
    const feature = enumOf(FeatureName, name);
    if (feature !== 0 && hasFeature(device, feature)) features.add(name);
  }
  return features;
};
const adapterText = which => {
  let text;
  Porffor.c`${text} = pw_str(porth_gpu_adapter_text((int)NUM(${which})));`;
  return text;
};
const hasWgslFeature = feature => {
  let has = 0;
  Porffor.c`${has} = porth_gpu_has_wgsl_feature((int)NUM(${feature}));`;
  return has !== 0;
};

const constants = record => {
  if (record === undefined || record === null) return w(0);
  const keys = Object.keys(record);
  w(keys.length);
  for (const key of keys) {
    str(key);
    w(Number(record[key]));
  }
};
const stencilFace = face => {
  const f = face ?? EMPTY;
  w(enumOf(CompareFunction, f.compare));
  w(enumOf(StencilOperation, f.failOp));
  w(enumOf(StencilOperation, f.depthFailOp));
  w(enumOf(StencilOperation, f.passOp));
};
const blendComponent = component => {
  const c = component ?? EMPTY;
  w(enumOf(BlendOperation, c.operation));
  w(enumOf(BlendFactor, c.srcFactor));
  w(enumOf(BlendFactor, c.dstFactor));
};
const layoutOf = layout => layout === undefined || layout === null || layout === 'auto' ? 0 : layout._h;

// see porth_gpu_render_pipeline for the order
const renderPipelineStream = d => {
  begin();
  w(layoutOf(d.layout));
  const vertex = d.vertex, buffers = vertex.buffers ?? [];
  w(vertex.module._h);
  str(vertex.entryPoint);
  constants(vertex.constants);
  w(buffers.length);
  for (const buffer of buffers) {
    if (buffer === null || buffer === undefined) {
      w(0);
      continue;
    }
    w(1);
    w(buffer.arrayStride);
    w(enumOf(VertexStepMode, buffer.stepMode));
    w(buffer.attributes.length);
    for (const attribute of buffer.attributes) {
      w(enumOf(VertexFormat, attribute.format));
      w(attribute.offset);
      w(attribute.shaderLocation);
    }
  }
  const primitive = d.primitive ?? EMPTY;
  w(enumOf(PrimitiveTopology, primitive.topology));
  w(enumOf(IndexFormat, primitive.stripIndexFormat));
  w(enumOf(FrontFace, primitive.frontFace));
  w(enumOf(CullMode, primitive.cullMode));
  w(primitive.unclippedDepth ? 1 : 0);
  const depth = d.depthStencil;
  if (depth === undefined || depth === null) w(0);
  else {
    w(1);
    w(enumOf(TextureFormat, depth.format));
    w(depth.depthWriteEnabled === undefined ? 2 : depth.depthWriteEnabled ? 1 : 0);
    w(enumOf(CompareFunction, depth.depthCompare));
    stencilFace(depth.stencilFront);
    stencilFace(depth.stencilBack);
    w(depth.stencilReadMask ?? 0xffffffff);
    w(depth.stencilWriteMask ?? 0xffffffff);
    w(depth.depthBias ?? 0);
    w(depth.depthBiasSlopeScale ?? 0);
    w(depth.depthBiasClamp ?? 0);
  }
  const multisample = d.multisample ?? EMPTY;
  w(multisample.count ?? 1);
  w(multisample.mask ?? 0xffffffff);
  w(multisample.alphaToCoverageEnabled ? 1 : 0);
  const fragment = d.fragment;
  if (fragment === undefined || fragment === null) return w(0);
  w(1);
  w(fragment.module._h);
  str(fragment.entryPoint);
  constants(fragment.constants);
  w(fragment.targets.length);
  for (const target of fragment.targets) {
    if (target === null || target === undefined) {
      w(0);
      w(0);
      w(0);
      continue;
    }
    w(enumOf(TextureFormat, target.format));
    w(target.writeMask ?? 15);
    const blend = target.blend;
    if (blend === undefined || blend === null) w(0);
    else {
      w(1);
      blendComponent(blend.color);
      blendComponent(blend.alpha);
    }
  }
};

class GPUDevice extends DOMEventTarget {
  constructor(h, adapter) {
    super();
    this._h = h;
    this.label = '';
    this.features = readFeatures(h);
    this.limits = readLimits(h);
    this.adapterInfo = adapter.info;
    let queue = 0;
    Porffor.c`${queue} = PG_OUT(wgpuDeviceGetQueue(PG_H(${h})));`;
    this.queue = new GPUQueue(queue);
    this.lost = new Promise(resolve => { this._lose = resolve; });
    this.onuncapturederror = null;
    devices.push(this);
  }
  destroy() {
    const h = this._h, at = devices.indexOf(this);
    if (at !== -1) devices.splice(at, 1);
    Porffor.c`wgpuDeviceDestroy(PG_H(${h}));`;
    this._lose({ reason: 'destroyed', message: '' });
  }
  createBuffer(d) {
    const h = this._h, size = d.size, usage = d.usage, mapped = d.mappedAtCreation ? 1 : 0;
    let out = 0;
    Porffor.c`{
  WGPUBufferDescriptor buffer = { 0 };
  buffer.usage = (WGPUBufferUsage)NUM(${usage});
  buffer.size = (uint64_t)NUM(${size});
  buffer.mappedAtCreation = (WGPUBool)NUM(${mapped});
  ${out} = PG_OUT(wgpuDeviceCreateBuffer(PG_H(${h}), &buffer));
}`;
    return new GPUBuffer(out, size, usage, mapped === 1);
  }
  createTexture(d) {
    begin();
    extent(d.size);
    const width = ex, height = ey, layers = ez, mips = d.mipLevelCount ?? 1, samples = d.sampleCount ?? 1, dimension = d.dimension ?? '2d';
    const formats = d.viewFormats ?? [];
    w(d.usage);
    w(enumOf(TextureDimension, dimension));
    w(width);
    w(height);
    w(layers);
    w(enumOf(TextureFormat, d.format));
    w(mips);
    w(samples);
    w(formats.length);
    for (const format of formats) w(enumOf(TextureFormat, format));
    const h = this._h, s = S;
    let out = 0;
    Porffor.c`${out} = PG_OUT(porth_gpu_texture(PG_H(${h}), (const double *)PW_VIEW(${s})));`;
    return new GPUTexture(out, width, height, layers, mips, samples, dimension, d.format, d.usage);
  }
  createSampler(d) {
    const o = d ?? EMPTY, h = this._h;
    const u = enumOf(AddressMode, o.addressModeU), v = enumOf(AddressMode, o.addressModeV), r = enumOf(AddressMode, o.addressModeW);
    const mag = enumOf(FilterMode, o.magFilter), min = enumOf(FilterMode, o.minFilter), mip = enumOf(MipmapFilterMode, o.mipmapFilter);
    const lodMin = o.lodMinClamp ?? 0, lodMax = o.lodMaxClamp ?? 32, compare = enumOf(CompareFunction, o.compare), anisotropy = o.maxAnisotropy ?? 1;
    let out = 0;
    Porffor.c`{
  WGPUSamplerDescriptor sampler = { 0 };
  sampler.addressModeU = (WGPUAddressMode)NUM(${u});
  sampler.addressModeV = (WGPUAddressMode)NUM(${v});
  sampler.addressModeW = (WGPUAddressMode)NUM(${r});
  sampler.magFilter = (WGPUFilterMode)NUM(${mag});
  sampler.minFilter = (WGPUFilterMode)NUM(${min});
  sampler.mipmapFilter = (WGPUMipmapFilterMode)NUM(${mip});
  sampler.lodMinClamp = (float)NUM(${lodMin});
  sampler.lodMaxClamp = (float)NUM(${lodMax});
  sampler.compare = (WGPUCompareFunction)NUM(${compare});
  sampler.maxAnisotropy = (uint16_t)NUM(${anisotropy});
  ${out} = PG_OUT(wgpuDeviceCreateSampler(PG_H(${h}), &sampler));
}`;
    return new GPUSampler(out);
  }
  createBindGroupLayout(d) {
    begin();
    w(d.entries.length);
    for (const entry of d.entries) {
      w(entry.binding);
      w(entry.visibility);
      w(entry.bindingArraySize ?? 0);
      if (entry.buffer) {
        w(1);
        w(bindingEnum(BufferBindingType, entry.buffer.type, 'uniform'));
        w(entry.buffer.hasDynamicOffset ? 1 : 0);
        w(entry.buffer.minBindingSize ?? 0);
      } else if (entry.sampler) {
        w(2);
        w(bindingEnum(SamplerBindingType, entry.sampler.type, 'filtering'));
      } else if (entry.texture) {
        w(3);
        w(bindingEnum(TextureSampleType, entry.texture.sampleType, 'float'));
        w(enumOf(TextureViewDimension, entry.texture.viewDimension));
        w(entry.texture.multisampled ? 1 : 0);
      } else if (entry.storageTexture) {
        w(4);
        w(bindingEnum(StorageTextureAccess, entry.storageTexture.access, 'write-only'));
        w(enumOf(TextureFormat, entry.storageTexture.format));
        w(enumOf(TextureViewDimension, entry.storageTexture.viewDimension));
      } else throw new TypeError('external textures are not supported');
    }
    const h = this._h, s = S;
    let out = 0;
    Porffor.c`${out} = PG_OUT(porth_gpu_bind_group_layout(PG_H(${h}), (const double *)PW_VIEW(${s})));`;
    return new GPUBindGroupLayout(out);
  }
  createPipelineLayout(d) {
    begin();
    w(d.bindGroupLayouts.length);
    for (const layout of d.bindGroupLayouts) w(layout ? layout._h : 0);
    const h = this._h, s = S;
    let out = 0;
    Porffor.c`${out} = PG_OUT(porth_gpu_pipeline_layout(PG_H(${h}), (const double *)PW_VIEW(${s})));`;
    return new GPUPipelineLayout(out);
  }
  createBindGroup(d) {
    begin();
    w(d.layout._h);
    w(d.entries.length);
    for (const entry of d.entries) {
      const resource = entry.resource;
      w(entry.binding);
      if (resource instanceof GPUSampler) {
        w(2); w(resource._h); w(0); w(-1);
      } else if (resource instanceof GPUTextureView || resource instanceof GPUTexture) {
        w(3); w(viewOf(resource)); w(0); w(-1);
      } else if (resource instanceof GPUBuffer) {
        w(1); w(resource._h); w(0); w(-1);
      } else {
        w(1); w(resource.buffer._h); w(resource.offset ?? 0); w(resource.size ?? -1);
      }
    }
    const h = this._h, s = S;
    let out = 0;
    Porffor.c`${out} = PG_OUT(porth_gpu_bind_group(PG_H(${h}), (const double *)PW_VIEW(${s})));`;
    return new GPUBindGroup(out);
  }
  createShaderModule(d) {
    const h = this._h, code = String(d.code);
    let out = 0;
    Porffor.c`{ char *text = pw_cstr(${code}); ${out} = PG_OUT(porth_gpu_shader_module(PG_H(${h}), text)); free(text); }`;
    return new GPUShaderModule(out);
  }
  createRenderPipeline(d) {
    renderPipelineStream(d);
    const h = this._h, s = S;
    let out = 0;
    Porffor.c`${out} = PG_OUT(porth_gpu_render_pipeline(PG_H(${h}), (const double *)PW_VIEW(${s})));`;
    return new GPURenderPipeline(out);
  }
  createComputePipeline(d) {
    begin();
    w(layoutOf(d.layout));
    w(d.compute.module._h);
    str(d.compute.entryPoint);
    constants(d.compute.constants);
    const h = this._h, s = S;
    let out = 0;
    Porffor.c`${out} = PG_OUT(porth_gpu_compute_pipeline(PG_H(${h}), (const double *)PW_VIEW(${s})));`;
    return new GPUComputePipeline(out);
  }
  // compiled here and now: there is no other thread for it to be ready on later
  createRenderPipelineAsync(d) {
    const pipeline = this.createRenderPipeline(d);
    return pipeline._h === 0 ? Promise.reject(new GPUPipelineError('the render pipeline could not be created', { reason: 'validation' })) : Promise.resolve(pipeline);
  }
  createComputePipelineAsync(d) {
    const pipeline = this.createComputePipeline(d);
    return pipeline._h === 0 ? Promise.reject(new GPUPipelineError('the compute pipeline could not be created', { reason: 'validation' })) : Promise.resolve(pipeline);
  }
  createCommandEncoder(d) {
    const h = this._h;
    let out = 0;
    Porffor.c`${out} = PG_OUT(wgpuDeviceCreateCommandEncoder(PG_H(${h}), NULL));`;
    return new GPUCommandEncoder(out);
  }
  createRenderBundleEncoder(d) {
    begin();
    w(enumOf(TextureFormat, d.depthStencilFormat));
    w(d.sampleCount ?? 1);
    w(d.depthReadOnly ? 1 : 0);
    w(d.stencilReadOnly ? 1 : 0);
    w(d.colorFormats.length);
    for (const format of d.colorFormats) w(enumOf(TextureFormat, format));
    const h = this._h, s = S;
    let out = 0;
    Porffor.c`${out} = PG_OUT(porth_gpu_bundle_encoder(PG_H(${h}), (const double *)PW_VIEW(${s})));`;
    return new GPURenderBundleEncoder(out);
  }
  createQuerySet(d) {
    const h = this._h, type = enumOf(QueryType, d.type), count = d.count;
    let out = 0;
    Porffor.c`{
  WGPUQuerySetDescriptor set = { 0 };
  set.type = (WGPUQueryType)NUM(${type});
  set.count = (uint32_t)NUM(${count});
  ${out} = PG_OUT(wgpuDeviceCreateQuerySet(PG_H(${h}), &set));
}`;
    return new GPUQuerySet(out, d.type, count);
  }
  importExternalTexture() { throw new TypeError('external textures are not supported'); }
  pushErrorScope(filter) {
    const h = this._h, kind = enumOf(ErrorFilter, filter);
    Porffor.c`wgpuDevicePushErrorScope(PG_H(${h}), (WGPUErrorFilter)NUM(${kind}));`;
  }
  popErrorScope() {
    const h = this._h;
    return new Promise((resolve, reject) => {
      // status is the WGPUErrorType: 1 none, below 0 when there was no scope to pop
      const id = wait((status, message) => {
        if (status < 0) {
          const error = new Error(message || 'no error scope to pop');
          error.name = 'OperationError';
          reject(error);
        } else resolve(status <= 1 ? null : gpuError(status, message));
      });
      popErrorScope(h, id);
    });
  }
}

class GPUAdapter {
  constructor() {
    this.features = readFeatures(0);
    this.limits = readLimits(0);
    this.isFallbackAdapter = false;
    this.info = { vendor: adapterText(0), architecture: adapterText(1), device: adapterText(2), description: adapterText(3), subgroupMinSize: 4, subgroupMaxSize: 64, isFallbackAdapter: false };
  }
  requestAdapterInfo() { return Promise.resolve(this.info); }
  requestDevice(d) {
    const o = d ?? EMPTY, wanted = o.requiredFeatures ?? [], limits = o.requiredLimits ?? null;
    const features = new Float64Array(wanted.length || 1), values = new Float64Array(limitNames.length);
    let count = 0;
    for (const name of wanted) {
      if (!this.features.has(name)) {
        const error = new TypeError(`the adapter has no feature '${name}'`);
        return Promise.reject(error);
      }
      features[count++] = enumOf(FeatureName, name);
    }
    for (let i = 0; i < limitNames.length; i++) values[i] = limits !== null && limits[limitNames[i]] !== undefined ? limits[limitNames[i]] : -1;
    const given = limits === null ? 0 : 1;
    let out = 0;
    Porffor.c`${out} = PG_OUT(porth_gpu_device((const double *)PW_VIEW(${features}), (int)NUM(${count}), (int)NUM(${given}) ? (const double *)PW_VIEW(${values}) : NULL));`;
    if (out === 0) {
      const error = new Error('the device could not be created');
      error.name = 'OperationError';
      return Promise.reject(error);
    }
    return Promise.resolve(new GPUDevice(out, this));
  }
}

// --- the canvas

const openGpuWindow = (title, width, height) => {
  let ok = 0;
  Porffor.c`{ char *t = pw_cstr(${title}); ${ok} = porth_gpu_open(t, NUM(${width}), NUM(${height})); free(t); }`;
  return ok === 1;
};

// the context whose configuration the window's surface has
let surfaceOwner = null;

// canvases not the window's, each read back into a 2d canvas of porth_canvas.c's that the page paints (_id, _version,
// as a 2d context has them)
const mirrored = new Set();
const mirrorCanvas = (w, h) => {
  let id = 0;
  Porffor.c`${id} = porth_canvas_create((int)NUM(${w}), (int)NUM(${h}));`;
  return id;
};
const mirrorResize = (id, w, h) => {
  Porffor.c`porth_canvas_resize((int)NUM(${id}), (int)NUM(${w}), (int)NUM(${h}));`;
};
const mirrorRead = (device, texture, id, w, h, format, opaque) => {
  let landed = 0;
  Porffor.c`${landed} = porth_gpu_mirror(PG_H(${device}), PG_H(${texture}), (int)NUM(${id}), (int)NUM(${w}), (int)NUM(${h}), (int)NUM(${format}), (int)NUM(${opaque}));`;
  return landed;
};
frameHooks.mirror = () => {
  for (const context of mirrored) {
    const canvas = context.canvas, texture = context._texture;
    if (!canvas.isConnected || canvas._surface || context._config === null || texture === null || !texture._owned) continue;
    const w = context._width, h = context._height;
    if (context._id === 0) {
      const id = mirrorCanvas(w, h);
      if (id === 0) continue;
      context._id = id;
      context._mirrorW = w;
      context._mirrorH = h;
      // written as its pixels from now on
      touch(canvas, ATTRS, 'mirror');
    } else if (context._mirrorW !== w || context._mirrorH !== h) {
      mirrorResize(context._id, w, h);
      context._mirrorW = w;
      context._mirrorH = h;
    }
    const landed = mirrorRead(context._config.device._h, context._drawn ? texture._h : 0, context._id, w, h,
      enumOf(TextureFormat, context._config.format), context._config.alphaMode === 'premultiplied' ? 0 : 1);
    context._drawn = false;
    if (landed !== context._landed) {
      context._landed = landed;
      context._version++;
    }
  }
};

class GPUCanvasContext {
  constructor(canvas) {
    this.canvas = canvas;
    this._config = null;
    this._texture = null;
    this._frame = -1;
    this._width = 0;
    this._height = 0;
    this._composing = false;
    // read back for the page when the canvas is not the window's
    this._mirror = true;
    this._id = 0;
    this._version = 0;
    this._landed = 0;
    this._drawn = false;
    this._mirrorW = 0;
    this._mirrorH = 0;
  }
  configure(config) {
    this._config = {
      device: config.device, format: config.format, usage: config.usage ?? GPUTextureUsage.RENDER_ATTACHMENT, viewFormats: config.viewFormats ?? [],
      colorSpace: config.colorSpace ?? 'srgb', toneMapping: config.toneMapping ?? { mode: 'standard' }, alphaMode: config.alphaMode ?? 'opaque',
    };
    this._drop();
    if (surfaceOwner === this) surfaceOwner = null;
  }
  unconfigure() {
    this._config = null;
    this._drop();
    if (surfaceOwner === this) {
      surfaceOwner = null;
      Porffor.c`porth_gpu_unconfigure();`;
    }
  }
  getConfiguration() { return this._config; }
  _compose(box) {
    const config = this._config, device = box === null ? 0 : config.device._h, format = box === null ? 0 : enumOf(TextureFormat, config.format);
    const texture = box === null ? 0 : this._texture._h, premultiplied = box !== null && config.alphaMode === 'premultiplied' ? 1 : 0;
    const x = box === null ? 0 : box[0], y = box === null ? 0 : box[1], w = box === null ? 1 : box[2], h = box === null ? 1 : box[3];
    Porffor.c`porth_gpu_compose(PG_H(${device}), (int)NUM(${format}), PG_H(${texture}), NUM(${x}), NUM(${y}), NUM(${w}), NUM(${h}), (int)NUM(${premultiplied}));`;
    this._composing = box !== null;
  }
  _drop() {
    if (this._texture === null) return;
    // the window lets go of it first
    if (this._composing) this._compose(null);
    this._texture._releaseViews();
    if (this._texture._owned) this._texture.destroy();
    this._texture = null;
  }
  // the window has no page behind it to blend with: it is opaque whatever the page asked for
  _configureSurface(width, height) {
    const config = this._config, device = config.device._h, format = enumOf(TextureFormat, config.format), usage = config.usage;
    const alpha = enumOf(CompositeAlphaMode, 'opaque'), formats = new Float64Array(config.viewFormats.length || 1), count = config.viewFormats.length;
    for (let i = 0; i < count; i++) formats[i] = enumOf(TextureFormat, config.viewFormats[i]);
    Porffor.c`porth_gpu_configure(PG_H(${device}), (int)NUM(${format}), NUM(${usage}), (int)NUM(${width}), (int)NUM(${height}), (int)NUM(${alpha}), (const double *)PW_VIEW(${formats}), (int)NUM(${count}));`;
    surfaceOwner = this;
    this._width = width;
    this._height = height;
  }
  getCurrentTexture() {
    const config = this._config, canvas = this.canvas, width = canvas.width, height = canvas.height;
    if (config === null) throw new Error('the canvas context is not configured');
    // a canvas that is not the window's draws into a texture of its own, read back for the page to show; so does the
    // window's in a box of the page, put there as the frame is presented
    const box = canvas._surface ? surfaceBox() : null;
    if (!canvas._surface || box !== null) {
      if (this._texture === null || !this._texture._owned || width !== this._width || height !== this._height) {
        this._drop();
        const usage = box !== null ? config.usage | GPUTextureUsage.TEXTURE_BINDING : config.usage | GPUTextureUsage.COPY_SRC;
        this._texture = config.device.createTexture({ size: [ width, height ], format: config.format, usage, viewFormats: config.viewFormats });
        this._width = width;
        this._height = height;
      }
      if (box !== null) {
        if (surfaceOwner === this) surfaceOwner = null;
        this._compose(box);
      } else {
        this._drawn = true;
        mirrored.add(this);
      }
      return this._texture;
    }
    if (this._composing) this._drop();
    if (surfaceOwner !== this || width !== this._width || height !== this._height) {
      this._drop();
      this._configureSurface(width, height);
    }
    let h = 0, frame = 0, waited = 0;
    // a transparent pixel shows the page behind the canvas, as in a browser
    const premultiplied = config.alphaMode === 'premultiplied' ? 1 : 0;
    Porffor.c`porth_gpu_backdrop((int)NUM(${premultiplied}), porth_html_backdrop()); ${h} = PG_OUT(porth_gpu_current_texture()); ${frame} = porth_gpu_frame(); ${waited} = porth_gpu_waited();`;
    stats.wait = waited;
    if (this._texture !== null && this._frame === frame && this._texture._h === h) return this._texture;
    // last frame's texture went to the window, and its views with it
    this._drop();
    const texture = new GPUTexture(h, width, height, 1, 1, 1, '2d', config.format, config.usage);
    texture._owned = false;
    this._texture = texture;
    this._frame = frame;
    return texture;
  }
}

contextFactories.webgpu = (canvas, attributes) => {
  if (!showCanvas(canvas, 'webgpu', openGpuWindow)) return null;
  return new GPUCanvasContext(canvas);
};

// --- navigator.gpu

let adapter = null;
const formatName = value => {
  for (const [ name, v ] of TextureFormat) if (v === value) return name;
  return 'bgra8unorm';
};

const gpu = {
  requestAdapter(options) {
    let ok = 0;
    Porffor.c`${ok} = porth_gpu_init();`;
    if (ok !== 1 || (options && options.forceFallbackAdapter)) return Promise.resolve(null);
    // a window that already draws with webgl cannot show a webgpu canvas: no adapter, so a library takes its webgl path
    if (windowDrawsWith() === 'webgl') return Promise.resolve(null);
    if (adapter === null) adapter = new GPUAdapter();
    return Promise.resolve(adapter);
  },
  getPreferredCanvasFormat() {
    let format = 0;
    Porffor.c`${format} = porth_gpu_preferred_format();`;
    return formatName(format);
  },
  get wgslLanguageFeatures() {
    const features = new Set();
    let ok = 0;
    Porffor.c`${ok} = porth_gpu_init();`;
    if (ok !== 1) return features;
    for (const name of wgslFeatureNames) {
      const feature = enumOf(WGSLLanguageFeatureName, name);
      if (feature !== 0 && hasWgslFeature(feature)) features.add(name);
    }
    return features;
  },
};

// direct writes, see dom.js
globalThis.__porth_navigator.gpu = gpu;
globalThis.GPUBufferUsage = GPUBufferUsage;
globalThis.GPUTextureUsage = GPUTextureUsage;
globalThis.GPUShaderStage = GPUShaderStage;
globalThis.GPUMapMode = GPUMapMode;
globalThis.GPUColorWrite = GPUColorWrite;
globalThis.GPUAdapter = GPUAdapter;
globalThis.GPUDevice = GPUDevice;
globalThis.GPUQueue = GPUQueue;
globalThis.GPUBuffer = GPUBuffer;
globalThis.GPUTexture = GPUTexture;
globalThis.GPUTextureView = GPUTextureView;
globalThis.GPUSampler = GPUSampler;
globalThis.GPUBindGroupLayout = GPUBindGroupLayout;
globalThis.GPUPipelineLayout = GPUPipelineLayout;
globalThis.GPUBindGroup = GPUBindGroup;
globalThis.GPUShaderModule = GPUShaderModule;
globalThis.GPURenderPipeline = GPURenderPipeline;
globalThis.GPUComputePipeline = GPUComputePipeline;
globalThis.GPUCommandEncoder = GPUCommandEncoder;
globalThis.GPUCommandBuffer = GPUCommandBuffer;
globalThis.GPURenderPassEncoder = GPURenderPassEncoder;
globalThis.GPUComputePassEncoder = GPUComputePassEncoder;
globalThis.GPURenderBundleEncoder = GPURenderBundleEncoder;
globalThis.GPURenderBundle = GPURenderBundle;
globalThis.GPUQuerySet = GPUQuerySet;
globalThis.GPUCanvasContext = GPUCanvasContext;
globalThis.GPUError = GPUError;
globalThis.GPUValidationError = GPUValidationError;
globalThis.GPUOutOfMemoryError = GPUOutOfMemoryError;
globalThis.GPUInternalError = GPUInternalError;
globalThis.GPUPipelineError = GPUPipelineError;
