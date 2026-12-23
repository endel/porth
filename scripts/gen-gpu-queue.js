#!/usr/bin/env node
// Writes platform/porth_gpuq_stubs.h: a stub in front of each Dawn function runtime/webgpu.js calls, and of each
// porth_gpu_* entry it calls, for WebGPU on a thread of its own (platform/porth_gpuq.h). runtime/webgpu.js includes
// it, so its calls name the stubs; platform/porth_gpu.c, which the thread runs, calls Dawn itself.
//
//   node scripts/gen-gpu-queue.js <dawn include dir>
//
// A stub of a call with nothing back and only values for arguments queues it. A few that read memory copy it (the
// list below); the encoders, passes, command buffers and views a frame makes are proxies the thread fills in. Every
// other call waits until the thread has run everything queued, then calls Dawn on the page's thread.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const include = process.argv[2];
if (!include) throw new Error('usage: gen-gpu-queue.js <dawn include dir>');
const dawnHeader = fs.readFileSync(path.join(include, 'dawn/webgpu.h'), 'utf8');
const js = fs.readFileSync(path.join(root, 'runtime/webgpu.js'), 'utf8');
const ours = fs.readFileSync(path.join(root, 'platform/porth_gpu.h'), 'utf8');

// a prototype: [ return type, name, [ [ type, name ] ] ]
const parse = (ret, name, params) => [ ret.replace(/WGPU_NULLABLE /g, '').trim(), name,
  params.trim() === 'void' ? [] : params.split(',').map(p => { const m = p.replace(/WGPU_NULLABLE /g, '').trim().match(/^(.*?)\s*(\w+)$/); return [ m[1].trim(), m[2] ]; }) ];
const protos = new Map();
for (const m of dawnHeader.matchAll(/^WGPU_EXPORT (.+?) (wgpu\w+)\((.*?)\) WGPU_FUNCTION_ATTRIBUTE;/gm)) protos.set(m[2], parse(m[1], m[2], m[3]));
for (const m of ours.matchAll(/^([\w ]+?\**)\s*(porth_gpu_\w+)\(([^)]*)\);/gm)) protos.set(m[2], parse(m[1], m[2], m[3]));

const used = [ ...new Set(js.match(/\b(wgpu[A-Z]\w*|porth_gpu_\w+)(?=\()/g)) ].sort();

// objects a frame makes: proxies while the thread runs, so any argument of these kinds is looked up on the thread
const proxied = new Set([ 'WGPUTexture', 'WGPUTextureView', 'WGPUCommandEncoder', 'WGPURenderPassEncoder', 'WGPUComputePassEncoder', 'WGPUCommandBuffer', 'WGPUBuffer', 'WGPUBindGroup' ]);
const isValue = t => !t.includes('*') || /^WGPU\w+$/.test(t);
const real = (t, v) => proxied.has(t) ? `(${t})porth_gpuq_real((void *)${v})` : v;

// hand-written: what they read is copied, or what they give back is a proxy
const custom = {
  wgpuRenderPassEncoderSetBindGroup: setBindGroup('WGPURenderPassEncoder', 'wgpuRenderPassEncoderSetBindGroup'),
  wgpuComputePassEncoderSetBindGroup: setBindGroup('WGPUComputePassEncoder', 'wgpuComputePassEncoderSetBindGroup'),
  wgpuRenderBundleEncoderSetBindGroup: setBindGroup('WGPURenderBundleEncoder', 'wgpuRenderBundleEncoderSetBindGroup'),
  wgpuQueueSubmit: `typedef struct { WGPUQueue queue; size_t n; WGPUCommandBuffer *list; } gq_submit_t;
static void gq_submit_run(void *p) {
  gq_submit_t *a = p;
  for (size_t i = 0; i < a->n; i++) a->list[i] = (WGPUCommandBuffer)porth_gpuq_real((void *)a->list[i]);
  wgpuQueueSubmit(a->queue, a->n, a->list);
}
static inline void gq_wgpuQueueSubmit(WGPUQueue queue, size_t n, WGPUCommandBuffer const *list) {
  if (!porth_gpuq_on) { wgpuQueueSubmit(queue, n, list); return; }
  void *data = NULL;
  gq_submit_t *a = porth_gpuq_reserve(sizeof *a, sizeof *list * n, gq_submit_run, &data);
  memcpy(data, list, sizeof *list * n);
  a->queue = queue; a->n = n; a->list = data;
  porth_gpuq_commit();
}`,
  wgpuQueueWriteBuffer: `typedef struct { WGPUQueue queue; WGPUBuffer buffer; uint64_t offset; const void *data; size_t size; } gq_write_t;
static void gq_write_run(void *p) { gq_write_t *a = p; wgpuQueueWriteBuffer(a->queue, (WGPUBuffer)porth_gpuq_real((void *)a->buffer), a->offset, a->data, a->size); }
static inline void gq_wgpuQueueWriteBuffer(WGPUQueue queue, WGPUBuffer buffer, uint64_t offset, void const *bytes, size_t size) {
  if (!porth_gpuq_on) { wgpuQueueWriteBuffer(queue, buffer, offset, bytes, size); return; }
  void *data = NULL;
  gq_write_t *a = porth_gpuq_reserve(sizeof *a, size, gq_write_run, &data);
  memcpy(data, bytes, size);
  a->queue = queue; a->buffer = buffer; a->offset = offset; a->data = data; a->size = size;
  porth_gpuq_commit();
}`,
  wgpuQueueWriteTexture: `typedef struct { WGPUQueue queue; WGPUTexelCopyTextureInfo to; WGPUTexelCopyBufferLayout layout; WGPUExtent3D size; const void *data; size_t n; } gq_wtex_t;
static void gq_wtex_run(void *p) {
  gq_wtex_t *a = p;
  a->to.texture = (WGPUTexture)porth_gpuq_real((void *)a->to.texture);
  wgpuQueueWriteTexture(a->queue, &a->to, a->data, a->n, &a->layout, &a->size);
}
static inline void gq_wgpuQueueWriteTexture(WGPUQueue queue, WGPUTexelCopyTextureInfo const *to, void const *bytes, size_t n, WGPUTexelCopyBufferLayout const *layout, WGPUExtent3D const *size) {
  if (!porth_gpuq_on) { wgpuQueueWriteTexture(queue, to, bytes, n, layout, size); return; }
  void *data = NULL;
  gq_wtex_t *a = porth_gpuq_reserve(sizeof *a, n, gq_wtex_run, &data);
  memcpy(data, bytes, n);
  a->queue = queue; a->to = *to; a->layout = *layout; a->size = *size; a->data = data; a->n = n;
  porth_gpuq_commit();
}`,
  wgpuCommandEncoderCopyBufferToTexture: copy('wgpuCommandEncoderCopyBufferToTexture', 'WGPUTexelCopyBufferInfo', 'WGPUTexelCopyTextureInfo'),
  wgpuCommandEncoderCopyTextureToBuffer: copy('wgpuCommandEncoderCopyTextureToBuffer', 'WGPUTexelCopyTextureInfo', 'WGPUTexelCopyBufferInfo'),
  wgpuCommandEncoderCopyTextureToTexture: copy('wgpuCommandEncoderCopyTextureToTexture', 'WGPUTexelCopyTextureInfo', 'WGPUTexelCopyTextureInfo'),
  wgpuRenderPassEncoderSetBlendConstant: `typedef struct { WGPURenderPassEncoder pass; WGPUColor color; } gq_blend_t;
static void gq_blend_run(void *p) { gq_blend_t *a = p; wgpuRenderPassEncoderSetBlendConstant((WGPURenderPassEncoder)porth_gpuq_real((void *)a->pass), &a->color); }
static inline void gq_wgpuRenderPassEncoderSetBlendConstant(WGPURenderPassEncoder pass, WGPUColor const *color) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderSetBlendConstant(pass, color); return; }
  gq_blend_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_blend_run, NULL);
  a->pass = pass; a->color = *color;
  porth_gpuq_commit();
}`,
  wgpuRenderPassEncoderExecuteBundles: `typedef struct { WGPURenderPassEncoder pass; size_t n; const WGPURenderBundle *list; } gq_bundles_t;
static void gq_bundles_run(void *p) { gq_bundles_t *a = p; wgpuRenderPassEncoderExecuteBundles((WGPURenderPassEncoder)porth_gpuq_real((void *)a->pass), a->n, a->list); }
static inline void gq_wgpuRenderPassEncoderExecuteBundles(WGPURenderPassEncoder pass, size_t n, WGPURenderBundle const *list) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderExecuteBundles(pass, n, list); return; }
  void *data = NULL;
  gq_bundles_t *a = porth_gpuq_reserve(sizeof *a, sizeof *list * n, gq_bundles_run, &data);
  memcpy(data, list, sizeof *list * n);
  a->pass = pass; a->n = n; a->list = data;
  porth_gpuq_commit();
}`,
  // labels are left out of what is queued: the thread would read them after the page let go of them
  wgpuDeviceCreateCommandEncoder: `typedef struct { WGPUDevice device; void *proxy; } gq_encoder_t;
static void gq_encoder_run(void *p) { gq_encoder_t *a = p; porth_gpuq_fill(a->proxy, wgpuDeviceCreateCommandEncoder(a->device, NULL)); }
static inline WGPUCommandEncoder gq_wgpuDeviceCreateCommandEncoder(WGPUDevice device, WGPUCommandEncoderDescriptor const *d) {
  if (!porth_gpuq_on) return wgpuDeviceCreateCommandEncoder(device, d);
  gq_encoder_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_encoder_run, NULL);
  a->device = device; a->proxy = porth_gpuq_proxy();
  porth_gpuq_commit();
  return (WGPUCommandEncoder)a->proxy;
}`,
  wgpuCommandEncoderFinish: `typedef struct { WGPUCommandEncoder encoder; void *proxy; } gq_finish_t;
static void gq_finish_run(void *p) { gq_finish_t *a = p; porth_gpuq_fill(a->proxy, wgpuCommandEncoderFinish((WGPUCommandEncoder)porth_gpuq_real((void *)a->encoder), NULL)); }
static inline WGPUCommandBuffer gq_wgpuCommandEncoderFinish(WGPUCommandEncoder encoder, WGPUCommandBufferDescriptor const *d) {
  if (!porth_gpuq_on) return wgpuCommandEncoderFinish(encoder, d);
  gq_finish_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_finish_run, NULL);
  a->encoder = encoder; a->proxy = porth_gpuq_proxy();
  porth_gpuq_commit();
  return (WGPUCommandBuffer)a->proxy;
}`,
  wgpuCommandEncoderBeginComputePass: `typedef struct { WGPUCommandEncoder encoder; WGPUComputePassDescriptor d; WGPUPassTimestampWrites stamps; void *proxy; } gq_compute_t;
static void gq_compute_run(void *p) {
  gq_compute_t *a = p;
  if (a->d.timestampWrites) a->d.timestampWrites = &a->stamps;
  porth_gpuq_fill(a->proxy, wgpuCommandEncoderBeginComputePass((WGPUCommandEncoder)porth_gpuq_real((void *)a->encoder), &a->d));
}
static inline WGPUComputePassEncoder gq_wgpuCommandEncoderBeginComputePass(WGPUCommandEncoder encoder, WGPUComputePassDescriptor const *d) {
  if (!porth_gpuq_on) return wgpuCommandEncoderBeginComputePass(encoder, d);
  gq_compute_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_compute_run, NULL);
  a->encoder = encoder; a->proxy = porth_gpuq_proxy();
  a->d = d ? *d : (WGPUComputePassDescriptor){ 0 };
  a->d.nextInChain = NULL; a->d.label = (WGPUStringView){ NULL, WGPU_STRLEN };
  if (a->d.timestampWrites) { a->stamps = *a->d.timestampWrites; a->stamps.nextInChain = NULL; }
  porth_gpuq_commit();
  return (WGPUComputePassEncoder)a->proxy;
}`,
  wgpuTextureCreateView: `typedef struct { WGPUTexture texture; WGPUTextureViewDescriptor d; int given; void *proxy; } gq_view_t;
static void gq_view_run(void *p) { gq_view_t *a = p; porth_gpuq_fill(a->proxy, wgpuTextureCreateView((WGPUTexture)porth_gpuq_real((void *)a->texture), a->given ? &a->d : NULL)); }
static inline WGPUTextureView gq_wgpuTextureCreateView(WGPUTexture texture, WGPUTextureViewDescriptor const *d) {
  if (!porth_gpuq_on) return wgpuTextureCreateView(texture, d);
  gq_view_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_view_run, NULL);
  a->texture = texture; a->given = d != NULL; a->proxy = porth_gpuq_proxy();
  if (d) { a->d = *d; a->d.nextInChain = NULL; a->d.label = (WGPUStringView){ NULL, WGPU_STRLEN }; }
  porth_gpuq_commit();
  return (WGPUTextureView)a->proxy;
}`,
  porth_gpu_render_pass: `typedef struct { WGPUCommandEncoder encoder; const double *s; void *proxy; } gq_pass_t;
static void gq_pass_run(void *p) { gq_pass_t *a = p; porth_gpuq_fill(a->proxy, porth_gpu_render_pass((WGPUCommandEncoder)porth_gpuq_real((void *)a->encoder), a->s)); }
static inline WGPURenderPassEncoder gq_porth_gpu_render_pass(WGPUCommandEncoder encoder, const double *s) {
  if (!porth_gpuq_on) return porth_gpu_render_pass(encoder, s);
  const size_t n = porth_gpu_render_pass_length(s);
  void *data = NULL;
  gq_pass_t *a = porth_gpuq_reserve(sizeof *a, n * sizeof *s, gq_pass_run, &data);
  memcpy(data, s, n * sizeof *s);
  a->encoder = encoder; a->s = data; a->proxy = porth_gpuq_proxy();
  porth_gpuq_commit();
  return (WGPURenderPassEncoder)a->proxy;
}`,
  // a buffer mapped at creation is read from at once: made here
  wgpuDeviceCreateBuffer: `typedef struct { WGPUDevice device; WGPUBufferDescriptor d; void *proxy; } gq_buffer_t;
static void gq_buffer_run(void *p) { gq_buffer_t *a = p; porth_gpuq_fill(a->proxy, wgpuDeviceCreateBuffer(a->device, &a->d)); }
static inline WGPUBuffer gq_wgpuDeviceCreateBuffer(WGPUDevice device, WGPUBufferDescriptor const *d) {
  if (!porth_gpuq_on || d->mappedAtCreation) { porth_gpuq_drain(); return wgpuDeviceCreateBuffer(device, d); }
  gq_buffer_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_buffer_run, NULL);
  a->device = device; a->d = *d; a->d.nextInChain = NULL; a->d.label = (WGPUStringView){ NULL, WGPU_STRLEN }; a->proxy = porth_gpuq_proxy();
  porth_gpuq_commit();
  return (WGPUBuffer)a->proxy;
}`,
  porth_gpu_bind_group: `typedef struct { WGPUDevice device; const double *s; void *proxy; } gq_group_t;
static void gq_group_run(void *p) { gq_group_t *a = p; porth_gpuq_fill(a->proxy, porth_gpu_bind_group(a->device, a->s)); }
static inline WGPUBindGroup gq_porth_gpu_bind_group(WGPUDevice device, const double *s) {
  if (!porth_gpuq_on) return porth_gpu_bind_group(device, s);
  const size_t n = 2 + 5 * (size_t)s[1];
  void *data = NULL;
  gq_group_t *a = porth_gpuq_reserve(sizeof *a, n * sizeof *s, gq_group_run, &data);
  memcpy(data, s, n * sizeof *s);
  a->device = device; a->s = data; a->proxy = porth_gpuq_proxy();
  porth_gpuq_commit();
  return (WGPUBindGroup)a->proxy;
}`,
  // the page's thread's own answers while the thread runs (porth_gpu.c)
  porth_gpu_current_texture: 'static inline WGPUTexture gq_porth_gpu_current_texture(void) { return porth_gpuq_on ? porth_gpu_current_texture_queued() : porth_gpu_current_texture(); }',
  porth_gpu_poll: 'static inline int gq_porth_gpu_poll(void) { return porth_gpu_poll(); }',
  porth_gpu_event_id: 'static inline double gq_porth_gpu_event_id(int i) { return porth_gpu_event_id(i); }',
  porth_gpu_event_status: 'static inline double gq_porth_gpu_event_status(int i) { return porth_gpu_event_status(i); }',
  porth_gpu_event_message: 'static inline const char *gq_porth_gpu_event_message(int i) { return porth_gpu_event_message(i); }',
  porth_gpu_events_clear: 'static inline void gq_porth_gpu_events_clear(void) { porth_gpu_events_clear(); }',
  porth_gpu_frame: 'static inline unsigned gq_porth_gpu_frame(void) { return porth_gpu_frame(); }',
  porth_gpu_waited: 'static inline double gq_porth_gpu_waited(void) { return porth_gpu_waited(); }',
  // the thread starts once there is an instance
  porth_gpu_init: 'static inline int gq_porth_gpu_init(void) { const int ok = porth_gpu_init(); if (ok) porth_gpuq_start(); return ok; }',
};
function setBindGroup(type, fn) {
  const t = `gq_${fn}_t`;
  return `typedef struct { ${type} e; uint32_t at; WGPUBindGroup group; size_t n; const uint32_t *offsets; } ${t};
static void gq_${fn}_run(void *p) { ${t} *a = p; ${fn}(${real(type, 'a->e')}, a->at, (WGPUBindGroup)porth_gpuq_real((void *)a->group), a->n, a->offsets); }
static inline void gq_${fn}(${type} e, uint32_t at, WGPUBindGroup group, size_t n, uint32_t const *offsets) {
  if (!porth_gpuq_on) { ${fn}(e, at, group, n, offsets); return; }
  void *data = NULL;
  ${t} *a = porth_gpuq_reserve(sizeof *a, n * 4, gq_${fn}_run, &data);
  if (n) memcpy(data, offsets, n * 4);
  a->e = e; a->at = at; a->group = group; a->n = n; a->offsets = n ? data : NULL;
  porth_gpuq_commit();
}`;
}
function copy(fn, from, to) {
  const t = `gq_${fn}_t`, fix = (ty, x) => ty === 'WGPUTexelCopyTextureInfo' ? `a->${x}.texture = (WGPUTexture)porth_gpuq_real((void *)a->${x}.texture); ` : `a->${x}.buffer = (WGPUBuffer)porth_gpuq_real((void *)a->${x}.buffer); `;
  return `typedef struct { WGPUCommandEncoder e; ${from} from; ${to} to; WGPUExtent3D size; } ${t};
static void gq_${fn}_run(void *p) { ${t} *a = p; ${fix(from, 'from')}${fix(to, 'to')}${fn}((WGPUCommandEncoder)porth_gpuq_real((void *)a->e), &a->from, &a->to, &a->size); }
static inline void gq_${fn}(WGPUCommandEncoder e, ${from} const *from, ${to} const *to, WGPUExtent3D const *size) {
  if (!porth_gpuq_on) { ${fn}(e, from, to, size); return; }
  ${t} *a = porth_gpuq_reserve(sizeof *a, 0, gq_${fn}_run, NULL);
  a->e = e; a->from = *from; a->to = *to; a->size = *size;
  porth_gpuq_commit();
}`;
}
// fields that chain or name more memory: the copies above clear nextInChain; the info structs hold handles only
const queuedOurs = new Set([ 'porth_gpu_backdrop', 'porth_gpu_string', 'porth_gpu_map', 'porth_gpu_pop_error_scope', 'porth_gpu_work_done' ]);

const out = [];
const counts = { queued: 0, copied: 0, waited: 0 };
for (const name of used) {
  if (custom[name]) { out.push(custom[name]); counts.copied++; continue; }
  const p = protos.get(name);
  if (!p) throw new Error(`no prototype for ${name}`);
  const [ ret, , params ] = p;
  const args = params.map(([ t, n ]) => `${t} ${n}`).join(', ') || 'void', names = params.map(([ , n ]) => n);
  // a call with nothing back, of values only (or a string a porth_gpu_* entry takes over): queued
  if ((ret === 'void' && params.every(([ t ]) => isValue(t)) && name.startsWith('wgpu')) || queuedOurs.has(name)) {
    const t = `gq_${name}_t`, fields = params.map(([ ty, n ]) => `${ty} ${n};`).join(' ');
    const release = /^wgpu(Texture|TextureView|CommandEncoder|RenderPassEncoder|ComputePassEncoder|CommandBuffer|Buffer|BindGroup)Release$/.test(name);
    out.push(`typedef struct { ${fields || 'int unused;'} } ${t};
static void gq_${name}_run(void *p) { ${t} *a = p; (void)a; ${name}(${params.map(([ ty, n ]) => real(ty, `a->${n}`)).join(', ')});${release ? ` porth_gpuq_proxy_free((void *)a->${names[0]});` : ''} }
static inline void gq_${name}(${args}) {
  if (!porth_gpuq_on) { ${name}(${names.join(', ')}); return; }
  ${t} *a = porth_gpuq_reserve(sizeof *a, 0, gq_${name}_run, NULL);
  ${names.map(n => `a->${n} = ${n};`).join(' ')}
  porth_gpuq_commit();
}`);
    counts.queued++;
    continue;
  }
  // anything else: once the thread has run everything, here
  out.push(`static inline ${ret} gq_${name}(${args}) { porth_gpuq_drain(); ${ret === 'void' ? '' : 'return '}${name}(${params.map(([ ty, n ]) => real(ty, n)).join(', ')}); }`);
  counts.waited++;
}

const text = `// Written by scripts/gen-gpu-queue.js: do not edit. ${counts.queued} queued, ${counts.copied} by hand, ${counts.waited} waited for.
#ifndef PORTH_GPUQ_STUBS_H
#define PORTH_GPUQ_STUBS_H
#include <string.h>
#include "porth_gpu.h"
#include "porth_gpuq.h"

${out.join('\n\n')}

${used.map(n => `#define ${n} gq_${n}`).join('\n')}

#endif
`;
fs.writeFileSync(path.join(root, 'platform/porth_gpuq_stubs.h'), text);
console.log(`porth_gpuq_stubs.h: ${counts.queued} queued, ${counts.copied} by hand, ${counts.waited} waited for`);
