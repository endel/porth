// Written by scripts/gen-gpu-queue.js: do not edit. 47 queued, 27 by hand, 27 waited for.
#ifndef PORTH_GPUQ_STUBS_H
#define PORTH_GPUQ_STUBS_H
#include <string.h>
#include "porth_gpu.h"
#include "porth_gpuq.h"

static inline const char * gq_porth_gpu_adapter_text(int which) { porth_gpuq_drain(); return porth_gpu_adapter_text(which); }

typedef struct { int premultiplied; uint32_t argb; } gq_porth_gpu_backdrop_t;
static void gq_porth_gpu_backdrop_run(void *p) { gq_porth_gpu_backdrop_t *a = p; (void)a; porth_gpu_backdrop(a->premultiplied, a->argb); }
static inline void gq_porth_gpu_backdrop(int premultiplied, uint32_t argb) {
  if (!porth_gpuq_on) { porth_gpu_backdrop(premultiplied, argb); return; }
  gq_porth_gpu_backdrop_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_porth_gpu_backdrop_run, NULL);
  a->premultiplied = premultiplied; a->argb = argb;
  porth_gpuq_commit();
}

typedef struct { WGPUDevice device; const double *s; void *proxy; } gq_group_t;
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
}

static inline WGPUBindGroupLayout gq_porth_gpu_bind_group_layout(WGPUDevice device, const double * s) { porth_gpuq_drain(); return porth_gpu_bind_group_layout(device, s); }

static inline WGPURenderBundleEncoder gq_porth_gpu_bundle_encoder(WGPUDevice device, const double * s) { porth_gpuq_drain(); return porth_gpu_bundle_encoder(device, s); }

static inline void gq_porth_gpu_compose(WGPUDevice device, int format, WGPUTexture texture, double x, double y, double w, double h, int premultiplied) { porth_gpuq_drain(); porth_gpu_compose(device, format, (WGPUTexture)porth_gpuq_real((void *)texture), x, y, w, h, premultiplied); }

static inline WGPUComputePipeline gq_porth_gpu_compute_pipeline(WGPUDevice device, const double * s) { porth_gpuq_drain(); return porth_gpu_compute_pipeline(device, s); }

static inline void gq_porth_gpu_configure(WGPUDevice device, int format, double usage, int w, int h, int alpha, const double * view_formats, int view_format_count) { porth_gpuq_drain(); porth_gpu_configure(device, format, usage, w, h, alpha, view_formats, view_format_count); }

static inline void gq_porth_gpu_copy_image(WGPUQueue queue, const uint8_t * rgba, int sw, int sh, int sx, int sy, int flip, int premultiply, WGPUTexture texture, int mip, int dx, int dy, int dz, int w, int h) { porth_gpuq_drain(); porth_gpu_copy_image(queue, rgba, sw, sh, sx, sy, flip, premultiply, (WGPUTexture)porth_gpuq_real((void *)texture), mip, dx, dy, dz, w, h); }

static inline WGPUTexture gq_porth_gpu_current_texture(void) { return porth_gpuq_on ? porth_gpu_current_texture_queued() : porth_gpu_current_texture(); }

static inline WGPUDevice gq_porth_gpu_device(const double * features, int feature_count, const double * limits) { porth_gpuq_drain(); return porth_gpu_device(features, feature_count, limits); }

static inline double gq_porth_gpu_event_id(int i) { return porth_gpu_event_id(i); }

static inline const char *gq_porth_gpu_event_message(int i) { return porth_gpu_event_message(i); }

static inline double gq_porth_gpu_event_status(int i) { return porth_gpu_event_status(i); }

static inline void gq_porth_gpu_events_clear(void) { porth_gpu_events_clear(); }

static inline unsigned gq_porth_gpu_frame(void) { return porth_gpu_frame(); }

static inline int gq_porth_gpu_has_feature(WGPUDevice device, int feature) { porth_gpuq_drain(); return porth_gpu_has_feature(device, feature); }

static inline int gq_porth_gpu_has_wgsl_feature(int feature) { porth_gpuq_drain(); return porth_gpu_has_wgsl_feature(feature); }

static inline int gq_porth_gpu_init(void) { const int ok = porth_gpu_init(); if (ok) porth_gpuq_start(); return ok; }

static inline void gq_porth_gpu_limits(WGPUDevice device, double * out) { porth_gpuq_drain(); porth_gpu_limits(device, out); }

typedef struct { WGPUBuffer buffer; double mode; double offset; double size; double id; } gq_porth_gpu_map_t;
static void gq_porth_gpu_map_run(void *p) { gq_porth_gpu_map_t *a = p; (void)a; porth_gpu_map((WGPUBuffer)porth_gpuq_real((void *)a->buffer), a->mode, a->offset, a->size, a->id); }
static inline void gq_porth_gpu_map(WGPUBuffer buffer, double mode, double offset, double size, double id) {
  if (!porth_gpuq_on) { porth_gpu_map(buffer, mode, offset, size, id); return; }
  gq_porth_gpu_map_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_porth_gpu_map_run, NULL);
  a->buffer = buffer; a->mode = mode; a->offset = offset; a->size = size; a->id = id;
  porth_gpuq_commit();
}

static inline unsigned gq_porth_gpu_mirror(WGPUDevice device, WGPUTexture texture, int canvas, int w, int h, int format, int opaque) { porth_gpuq_drain(); return porth_gpu_mirror(device, (WGPUTexture)porth_gpuq_real((void *)texture), canvas, w, h, format, opaque); }

static inline int gq_porth_gpu_open(const char * title, double w, double h) { porth_gpuq_drain(); return porth_gpu_open(title, w, h); }

static inline WGPUPipelineLayout gq_porth_gpu_pipeline_layout(WGPUDevice device, const double * s) { porth_gpuq_drain(); return porth_gpu_pipeline_layout(device, s); }

static inline int gq_porth_gpu_poll(void) { return porth_gpu_poll(); }

typedef struct { WGPUDevice device; double id; } gq_porth_gpu_pop_error_scope_t;
static void gq_porth_gpu_pop_error_scope_run(void *p) { gq_porth_gpu_pop_error_scope_t *a = p; (void)a; porth_gpu_pop_error_scope(a->device, a->id); }
static inline void gq_porth_gpu_pop_error_scope(WGPUDevice device, double id) {
  if (!porth_gpuq_on) { porth_gpu_pop_error_scope(device, id); return; }
  gq_porth_gpu_pop_error_scope_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_porth_gpu_pop_error_scope_run, NULL);
  a->device = device; a->id = id;
  porth_gpuq_commit();
}

static inline int gq_porth_gpu_preferred_format(void) { porth_gpuq_drain(); return porth_gpu_preferred_format(); }

typedef struct { WGPUCommandEncoder encoder; const double *s; void *proxy; } gq_pass_t;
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
}

static inline WGPURenderPipeline gq_porth_gpu_render_pipeline(WGPUDevice device, const double * s) { porth_gpuq_drain(); return porth_gpu_render_pipeline(device, s); }

static inline WGPUShaderModule gq_porth_gpu_shader_module(WGPUDevice device, const char * code) { porth_gpuq_drain(); return porth_gpu_shader_module(device, code); }

typedef struct { int slot; char * owned; } gq_porth_gpu_string_t;
static void gq_porth_gpu_string_run(void *p) { gq_porth_gpu_string_t *a = p; (void)a; porth_gpu_string(a->slot, a->owned); }
static inline void gq_porth_gpu_string(int slot, char * owned) {
  if (!porth_gpuq_on) { porth_gpu_string(slot, owned); return; }
  gq_porth_gpu_string_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_porth_gpu_string_run, NULL);
  a->slot = slot; a->owned = owned;
  porth_gpuq_commit();
}

static inline WGPUTexture gq_porth_gpu_texture(WGPUDevice device, const double * s) { porth_gpuq_drain(); return porth_gpu_texture(device, s); }

static inline void gq_porth_gpu_unconfigure(void) { porth_gpuq_drain(); porth_gpu_unconfigure(); }

static inline double gq_porth_gpu_waited(void) { return porth_gpu_waited(); }

typedef struct { WGPUQueue queue; double id; } gq_porth_gpu_work_done_t;
static void gq_porth_gpu_work_done_run(void *p) { gq_porth_gpu_work_done_t *a = p; (void)a; porth_gpu_work_done(a->queue, a->id); }
static inline void gq_porth_gpu_work_done(WGPUQueue queue, double id) {
  if (!porth_gpuq_on) { porth_gpu_work_done(queue, id); return; }
  gq_porth_gpu_work_done_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_porth_gpu_work_done_run, NULL);
  a->queue = queue; a->id = id;
  porth_gpuq_commit();
}

typedef struct { WGPUBuffer buffer; } gq_wgpuBufferDestroy_t;
static void gq_wgpuBufferDestroy_run(void *p) { gq_wgpuBufferDestroy_t *a = p; (void)a; wgpuBufferDestroy((WGPUBuffer)porth_gpuq_real((void *)a->buffer)); }
static inline void gq_wgpuBufferDestroy(WGPUBuffer buffer) {
  if (!porth_gpuq_on) { wgpuBufferDestroy(buffer); return; }
  gq_wgpuBufferDestroy_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuBufferDestroy_run, NULL);
  a->buffer = buffer;
  porth_gpuq_commit();
}

static inline void const * gq_wgpuBufferGetConstMappedRange(WGPUBuffer buffer, size_t offset, size_t size) { porth_gpuq_drain(); return wgpuBufferGetConstMappedRange((WGPUBuffer)porth_gpuq_real((void *)buffer), offset, size); }

static inline void * gq_wgpuBufferGetMappedRange(WGPUBuffer buffer, size_t offset, size_t size) { porth_gpuq_drain(); return wgpuBufferGetMappedRange((WGPUBuffer)porth_gpuq_real((void *)buffer), offset, size); }

typedef struct { WGPUBuffer buffer; } gq_wgpuBufferRelease_t;
static void gq_wgpuBufferRelease_run(void *p) { gq_wgpuBufferRelease_t *a = p; (void)a; wgpuBufferRelease((WGPUBuffer)porth_gpuq_real((void *)a->buffer)); porth_gpuq_proxy_free((void *)a->buffer); }
static inline void gq_wgpuBufferRelease(WGPUBuffer buffer) {
  if (!porth_gpuq_on) { wgpuBufferRelease(buffer); return; }
  gq_wgpuBufferRelease_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuBufferRelease_run, NULL);
  a->buffer = buffer;
  porth_gpuq_commit();
}

typedef struct { WGPUBuffer buffer; } gq_wgpuBufferUnmap_t;
static void gq_wgpuBufferUnmap_run(void *p) { gq_wgpuBufferUnmap_t *a = p; (void)a; wgpuBufferUnmap((WGPUBuffer)porth_gpuq_real((void *)a->buffer)); }
static inline void gq_wgpuBufferUnmap(WGPUBuffer buffer) {
  if (!porth_gpuq_on) { wgpuBufferUnmap(buffer); return; }
  gq_wgpuBufferUnmap_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuBufferUnmap_run, NULL);
  a->buffer = buffer;
  porth_gpuq_commit();
}

typedef struct { WGPUCommandBuffer commandBuffer; } gq_wgpuCommandBufferRelease_t;
static void gq_wgpuCommandBufferRelease_run(void *p) { gq_wgpuCommandBufferRelease_t *a = p; (void)a; wgpuCommandBufferRelease((WGPUCommandBuffer)porth_gpuq_real((void *)a->commandBuffer)); porth_gpuq_proxy_free((void *)a->commandBuffer); }
static inline void gq_wgpuCommandBufferRelease(WGPUCommandBuffer commandBuffer) {
  if (!porth_gpuq_on) { wgpuCommandBufferRelease(commandBuffer); return; }
  gq_wgpuCommandBufferRelease_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuCommandBufferRelease_run, NULL);
  a->commandBuffer = commandBuffer;
  porth_gpuq_commit();
}

typedef struct { WGPUCommandEncoder encoder; WGPUComputePassDescriptor d; WGPUPassTimestampWrites stamps; void *proxy; } gq_compute_t;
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
}

typedef struct { WGPUCommandEncoder commandEncoder; WGPUBuffer buffer; uint64_t offset; uint64_t size; } gq_wgpuCommandEncoderClearBuffer_t;
static void gq_wgpuCommandEncoderClearBuffer_run(void *p) { gq_wgpuCommandEncoderClearBuffer_t *a = p; (void)a; wgpuCommandEncoderClearBuffer((WGPUCommandEncoder)porth_gpuq_real((void *)a->commandEncoder), (WGPUBuffer)porth_gpuq_real((void *)a->buffer), a->offset, a->size); }
static inline void gq_wgpuCommandEncoderClearBuffer(WGPUCommandEncoder commandEncoder, WGPUBuffer buffer, uint64_t offset, uint64_t size) {
  if (!porth_gpuq_on) { wgpuCommandEncoderClearBuffer(commandEncoder, buffer, offset, size); return; }
  gq_wgpuCommandEncoderClearBuffer_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuCommandEncoderClearBuffer_run, NULL);
  a->commandEncoder = commandEncoder; a->buffer = buffer; a->offset = offset; a->size = size;
  porth_gpuq_commit();
}

typedef struct { WGPUCommandEncoder commandEncoder; WGPUBuffer source; uint64_t sourceOffset; WGPUBuffer destination; uint64_t destinationOffset; uint64_t size; } gq_wgpuCommandEncoderCopyBufferToBuffer_t;
static void gq_wgpuCommandEncoderCopyBufferToBuffer_run(void *p) { gq_wgpuCommandEncoderCopyBufferToBuffer_t *a = p; (void)a; wgpuCommandEncoderCopyBufferToBuffer((WGPUCommandEncoder)porth_gpuq_real((void *)a->commandEncoder), (WGPUBuffer)porth_gpuq_real((void *)a->source), a->sourceOffset, (WGPUBuffer)porth_gpuq_real((void *)a->destination), a->destinationOffset, a->size); }
static inline void gq_wgpuCommandEncoderCopyBufferToBuffer(WGPUCommandEncoder commandEncoder, WGPUBuffer source, uint64_t sourceOffset, WGPUBuffer destination, uint64_t destinationOffset, uint64_t size) {
  if (!porth_gpuq_on) { wgpuCommandEncoderCopyBufferToBuffer(commandEncoder, source, sourceOffset, destination, destinationOffset, size); return; }
  gq_wgpuCommandEncoderCopyBufferToBuffer_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuCommandEncoderCopyBufferToBuffer_run, NULL);
  a->commandEncoder = commandEncoder; a->source = source; a->sourceOffset = sourceOffset; a->destination = destination; a->destinationOffset = destinationOffset; a->size = size;
  porth_gpuq_commit();
}

typedef struct { WGPUCommandEncoder e; WGPUTexelCopyBufferInfo from; WGPUTexelCopyTextureInfo to; WGPUExtent3D size; } gq_wgpuCommandEncoderCopyBufferToTexture_t;
static void gq_wgpuCommandEncoderCopyBufferToTexture_run(void *p) { gq_wgpuCommandEncoderCopyBufferToTexture_t *a = p; a->from.buffer = (WGPUBuffer)porth_gpuq_real((void *)a->from.buffer); a->to.texture = (WGPUTexture)porth_gpuq_real((void *)a->to.texture); wgpuCommandEncoderCopyBufferToTexture((WGPUCommandEncoder)porth_gpuq_real((void *)a->e), &a->from, &a->to, &a->size); }
static inline void gq_wgpuCommandEncoderCopyBufferToTexture(WGPUCommandEncoder e, WGPUTexelCopyBufferInfo const *from, WGPUTexelCopyTextureInfo const *to, WGPUExtent3D const *size) {
  if (!porth_gpuq_on) { wgpuCommandEncoderCopyBufferToTexture(e, from, to, size); return; }
  gq_wgpuCommandEncoderCopyBufferToTexture_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuCommandEncoderCopyBufferToTexture_run, NULL);
  a->e = e; a->from = *from; a->to = *to; a->size = *size;
  porth_gpuq_commit();
}

typedef struct { WGPUCommandEncoder e; WGPUTexelCopyTextureInfo from; WGPUTexelCopyBufferInfo to; WGPUExtent3D size; } gq_wgpuCommandEncoderCopyTextureToBuffer_t;
static void gq_wgpuCommandEncoderCopyTextureToBuffer_run(void *p) { gq_wgpuCommandEncoderCopyTextureToBuffer_t *a = p; a->from.texture = (WGPUTexture)porth_gpuq_real((void *)a->from.texture); a->to.buffer = (WGPUBuffer)porth_gpuq_real((void *)a->to.buffer); wgpuCommandEncoderCopyTextureToBuffer((WGPUCommandEncoder)porth_gpuq_real((void *)a->e), &a->from, &a->to, &a->size); }
static inline void gq_wgpuCommandEncoderCopyTextureToBuffer(WGPUCommandEncoder e, WGPUTexelCopyTextureInfo const *from, WGPUTexelCopyBufferInfo const *to, WGPUExtent3D const *size) {
  if (!porth_gpuq_on) { wgpuCommandEncoderCopyTextureToBuffer(e, from, to, size); return; }
  gq_wgpuCommandEncoderCopyTextureToBuffer_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuCommandEncoderCopyTextureToBuffer_run, NULL);
  a->e = e; a->from = *from; a->to = *to; a->size = *size;
  porth_gpuq_commit();
}

typedef struct { WGPUCommandEncoder e; WGPUTexelCopyTextureInfo from; WGPUTexelCopyTextureInfo to; WGPUExtent3D size; } gq_wgpuCommandEncoderCopyTextureToTexture_t;
static void gq_wgpuCommandEncoderCopyTextureToTexture_run(void *p) { gq_wgpuCommandEncoderCopyTextureToTexture_t *a = p; a->from.texture = (WGPUTexture)porth_gpuq_real((void *)a->from.texture); a->to.texture = (WGPUTexture)porth_gpuq_real((void *)a->to.texture); wgpuCommandEncoderCopyTextureToTexture((WGPUCommandEncoder)porth_gpuq_real((void *)a->e), &a->from, &a->to, &a->size); }
static inline void gq_wgpuCommandEncoderCopyTextureToTexture(WGPUCommandEncoder e, WGPUTexelCopyTextureInfo const *from, WGPUTexelCopyTextureInfo const *to, WGPUExtent3D const *size) {
  if (!porth_gpuq_on) { wgpuCommandEncoderCopyTextureToTexture(e, from, to, size); return; }
  gq_wgpuCommandEncoderCopyTextureToTexture_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuCommandEncoderCopyTextureToTexture_run, NULL);
  a->e = e; a->from = *from; a->to = *to; a->size = *size;
  porth_gpuq_commit();
}

typedef struct { WGPUCommandEncoder encoder; void *proxy; } gq_finish_t;
static void gq_finish_run(void *p) { gq_finish_t *a = p; porth_gpuq_fill(a->proxy, wgpuCommandEncoderFinish((WGPUCommandEncoder)porth_gpuq_real((void *)a->encoder), NULL)); }
static inline WGPUCommandBuffer gq_wgpuCommandEncoderFinish(WGPUCommandEncoder encoder, WGPUCommandBufferDescriptor const *d) {
  if (!porth_gpuq_on) return wgpuCommandEncoderFinish(encoder, d);
  gq_finish_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_finish_run, NULL);
  a->encoder = encoder; a->proxy = porth_gpuq_proxy();
  porth_gpuq_commit();
  return (WGPUCommandBuffer)a->proxy;
}

typedef struct { WGPUCommandEncoder commandEncoder; } gq_wgpuCommandEncoderRelease_t;
static void gq_wgpuCommandEncoderRelease_run(void *p) { gq_wgpuCommandEncoderRelease_t *a = p; (void)a; wgpuCommandEncoderRelease((WGPUCommandEncoder)porth_gpuq_real((void *)a->commandEncoder)); porth_gpuq_proxy_free((void *)a->commandEncoder); }
static inline void gq_wgpuCommandEncoderRelease(WGPUCommandEncoder commandEncoder) {
  if (!porth_gpuq_on) { wgpuCommandEncoderRelease(commandEncoder); return; }
  gq_wgpuCommandEncoderRelease_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuCommandEncoderRelease_run, NULL);
  a->commandEncoder = commandEncoder;
  porth_gpuq_commit();
}

typedef struct { WGPUCommandEncoder commandEncoder; WGPUQuerySet querySet; uint32_t firstQuery; uint32_t queryCount; WGPUBuffer destination; uint64_t destinationOffset; } gq_wgpuCommandEncoderResolveQuerySet_t;
static void gq_wgpuCommandEncoderResolveQuerySet_run(void *p) { gq_wgpuCommandEncoderResolveQuerySet_t *a = p; (void)a; wgpuCommandEncoderResolveQuerySet((WGPUCommandEncoder)porth_gpuq_real((void *)a->commandEncoder), a->querySet, a->firstQuery, a->queryCount, (WGPUBuffer)porth_gpuq_real((void *)a->destination), a->destinationOffset); }
static inline void gq_wgpuCommandEncoderResolveQuerySet(WGPUCommandEncoder commandEncoder, WGPUQuerySet querySet, uint32_t firstQuery, uint32_t queryCount, WGPUBuffer destination, uint64_t destinationOffset) {
  if (!porth_gpuq_on) { wgpuCommandEncoderResolveQuerySet(commandEncoder, querySet, firstQuery, queryCount, destination, destinationOffset); return; }
  gq_wgpuCommandEncoderResolveQuerySet_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuCommandEncoderResolveQuerySet_run, NULL);
  a->commandEncoder = commandEncoder; a->querySet = querySet; a->firstQuery = firstQuery; a->queryCount = queryCount; a->destination = destination; a->destinationOffset = destinationOffset;
  porth_gpuq_commit();
}

typedef struct { WGPUComputePassEncoder computePassEncoder; uint32_t workgroupCountX; uint32_t workgroupCountY; uint32_t workgroupCountZ; } gq_wgpuComputePassEncoderDispatchWorkgroups_t;
static void gq_wgpuComputePassEncoderDispatchWorkgroups_run(void *p) { gq_wgpuComputePassEncoderDispatchWorkgroups_t *a = p; (void)a; wgpuComputePassEncoderDispatchWorkgroups((WGPUComputePassEncoder)porth_gpuq_real((void *)a->computePassEncoder), a->workgroupCountX, a->workgroupCountY, a->workgroupCountZ); }
static inline void gq_wgpuComputePassEncoderDispatchWorkgroups(WGPUComputePassEncoder computePassEncoder, uint32_t workgroupCountX, uint32_t workgroupCountY, uint32_t workgroupCountZ) {
  if (!porth_gpuq_on) { wgpuComputePassEncoderDispatchWorkgroups(computePassEncoder, workgroupCountX, workgroupCountY, workgroupCountZ); return; }
  gq_wgpuComputePassEncoderDispatchWorkgroups_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuComputePassEncoderDispatchWorkgroups_run, NULL);
  a->computePassEncoder = computePassEncoder; a->workgroupCountX = workgroupCountX; a->workgroupCountY = workgroupCountY; a->workgroupCountZ = workgroupCountZ;
  porth_gpuq_commit();
}

typedef struct { WGPUComputePassEncoder computePassEncoder; WGPUBuffer indirectBuffer; uint64_t indirectOffset; } gq_wgpuComputePassEncoderDispatchWorkgroupsIndirect_t;
static void gq_wgpuComputePassEncoderDispatchWorkgroupsIndirect_run(void *p) { gq_wgpuComputePassEncoderDispatchWorkgroupsIndirect_t *a = p; (void)a; wgpuComputePassEncoderDispatchWorkgroupsIndirect((WGPUComputePassEncoder)porth_gpuq_real((void *)a->computePassEncoder), (WGPUBuffer)porth_gpuq_real((void *)a->indirectBuffer), a->indirectOffset); }
static inline void gq_wgpuComputePassEncoderDispatchWorkgroupsIndirect(WGPUComputePassEncoder computePassEncoder, WGPUBuffer indirectBuffer, uint64_t indirectOffset) {
  if (!porth_gpuq_on) { wgpuComputePassEncoderDispatchWorkgroupsIndirect(computePassEncoder, indirectBuffer, indirectOffset); return; }
  gq_wgpuComputePassEncoderDispatchWorkgroupsIndirect_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuComputePassEncoderDispatchWorkgroupsIndirect_run, NULL);
  a->computePassEncoder = computePassEncoder; a->indirectBuffer = indirectBuffer; a->indirectOffset = indirectOffset;
  porth_gpuq_commit();
}

typedef struct { WGPUComputePassEncoder computePassEncoder; } gq_wgpuComputePassEncoderEnd_t;
static void gq_wgpuComputePassEncoderEnd_run(void *p) { gq_wgpuComputePassEncoderEnd_t *a = p; (void)a; wgpuComputePassEncoderEnd((WGPUComputePassEncoder)porth_gpuq_real((void *)a->computePassEncoder)); }
static inline void gq_wgpuComputePassEncoderEnd(WGPUComputePassEncoder computePassEncoder) {
  if (!porth_gpuq_on) { wgpuComputePassEncoderEnd(computePassEncoder); return; }
  gq_wgpuComputePassEncoderEnd_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuComputePassEncoderEnd_run, NULL);
  a->computePassEncoder = computePassEncoder;
  porth_gpuq_commit();
}

typedef struct { WGPUComputePassEncoder computePassEncoder; } gq_wgpuComputePassEncoderRelease_t;
static void gq_wgpuComputePassEncoderRelease_run(void *p) { gq_wgpuComputePassEncoderRelease_t *a = p; (void)a; wgpuComputePassEncoderRelease((WGPUComputePassEncoder)porth_gpuq_real((void *)a->computePassEncoder)); porth_gpuq_proxy_free((void *)a->computePassEncoder); }
static inline void gq_wgpuComputePassEncoderRelease(WGPUComputePassEncoder computePassEncoder) {
  if (!porth_gpuq_on) { wgpuComputePassEncoderRelease(computePassEncoder); return; }
  gq_wgpuComputePassEncoderRelease_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuComputePassEncoderRelease_run, NULL);
  a->computePassEncoder = computePassEncoder;
  porth_gpuq_commit();
}

typedef struct { WGPUComputePassEncoder e; uint32_t at; WGPUBindGroup group; size_t n; const uint32_t *offsets; } gq_wgpuComputePassEncoderSetBindGroup_t;
static void gq_wgpuComputePassEncoderSetBindGroup_run(void *p) { gq_wgpuComputePassEncoderSetBindGroup_t *a = p; wgpuComputePassEncoderSetBindGroup((WGPUComputePassEncoder)porth_gpuq_real((void *)a->e), a->at, (WGPUBindGroup)porth_gpuq_real((void *)a->group), a->n, a->offsets); }
static inline void gq_wgpuComputePassEncoderSetBindGroup(WGPUComputePassEncoder e, uint32_t at, WGPUBindGroup group, size_t n, uint32_t const *offsets) {
  if (!porth_gpuq_on) { wgpuComputePassEncoderSetBindGroup(e, at, group, n, offsets); return; }
  void *data = NULL;
  gq_wgpuComputePassEncoderSetBindGroup_t *a = porth_gpuq_reserve(sizeof *a, n * 4, gq_wgpuComputePassEncoderSetBindGroup_run, &data);
  if (n) memcpy(data, offsets, n * 4);
  a->e = e; a->at = at; a->group = group; a->n = n; a->offsets = n ? data : NULL;
  porth_gpuq_commit();
}

typedef struct { WGPUComputePassEncoder computePassEncoder; WGPUComputePipeline pipeline; } gq_wgpuComputePassEncoderSetPipeline_t;
static void gq_wgpuComputePassEncoderSetPipeline_run(void *p) { gq_wgpuComputePassEncoderSetPipeline_t *a = p; (void)a; wgpuComputePassEncoderSetPipeline((WGPUComputePassEncoder)porth_gpuq_real((void *)a->computePassEncoder), a->pipeline); }
static inline void gq_wgpuComputePassEncoderSetPipeline(WGPUComputePassEncoder computePassEncoder, WGPUComputePipeline pipeline) {
  if (!porth_gpuq_on) { wgpuComputePassEncoderSetPipeline(computePassEncoder, pipeline); return; }
  gq_wgpuComputePassEncoderSetPipeline_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuComputePassEncoderSetPipeline_run, NULL);
  a->computePassEncoder = computePassEncoder; a->pipeline = pipeline;
  porth_gpuq_commit();
}

static inline WGPUBindGroupLayout gq_wgpuComputePipelineGetBindGroupLayout(WGPUComputePipeline computePipeline, uint32_t groupIndex) { porth_gpuq_drain(); return wgpuComputePipelineGetBindGroupLayout(computePipeline, groupIndex); }

typedef struct { WGPUDevice device; WGPUBufferDescriptor d; void *proxy; } gq_buffer_t;
static void gq_buffer_run(void *p) { gq_buffer_t *a = p; porth_gpuq_fill(a->proxy, wgpuDeviceCreateBuffer(a->device, &a->d)); }
static inline WGPUBuffer gq_wgpuDeviceCreateBuffer(WGPUDevice device, WGPUBufferDescriptor const *d) {
  if (!porth_gpuq_on || d->mappedAtCreation) { porth_gpuq_drain(); return wgpuDeviceCreateBuffer(device, d); }
  gq_buffer_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_buffer_run, NULL);
  a->device = device; a->d = *d; a->d.nextInChain = NULL; a->d.label = (WGPUStringView){ NULL, WGPU_STRLEN }; a->proxy = porth_gpuq_proxy();
  porth_gpuq_commit();
  return (WGPUBuffer)a->proxy;
}

typedef struct { WGPUDevice device; void *proxy; } gq_encoder_t;
static void gq_encoder_run(void *p) { gq_encoder_t *a = p; porth_gpuq_fill(a->proxy, wgpuDeviceCreateCommandEncoder(a->device, NULL)); }
static inline WGPUCommandEncoder gq_wgpuDeviceCreateCommandEncoder(WGPUDevice device, WGPUCommandEncoderDescriptor const *d) {
  if (!porth_gpuq_on) return wgpuDeviceCreateCommandEncoder(device, d);
  gq_encoder_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_encoder_run, NULL);
  a->device = device; a->proxy = porth_gpuq_proxy();
  porth_gpuq_commit();
  return (WGPUCommandEncoder)a->proxy;
}

static inline WGPUQuerySet gq_wgpuDeviceCreateQuerySet(WGPUDevice device, WGPUQuerySetDescriptor const * descriptor) { porth_gpuq_drain(); return wgpuDeviceCreateQuerySet(device, descriptor); }

static inline WGPUSampler gq_wgpuDeviceCreateSampler(WGPUDevice device, WGPUSamplerDescriptor const * descriptor) { porth_gpuq_drain(); return wgpuDeviceCreateSampler(device, descriptor); }

typedef struct { WGPUDevice device; } gq_wgpuDeviceDestroy_t;
static void gq_wgpuDeviceDestroy_run(void *p) { gq_wgpuDeviceDestroy_t *a = p; (void)a; wgpuDeviceDestroy(a->device); }
static inline void gq_wgpuDeviceDestroy(WGPUDevice device) {
  if (!porth_gpuq_on) { wgpuDeviceDestroy(device); return; }
  gq_wgpuDeviceDestroy_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuDeviceDestroy_run, NULL);
  a->device = device;
  porth_gpuq_commit();
}

static inline WGPUQueue gq_wgpuDeviceGetQueue(WGPUDevice device) { porth_gpuq_drain(); return wgpuDeviceGetQueue(device); }

typedef struct { WGPUDevice device; WGPUErrorFilter filter; } gq_wgpuDevicePushErrorScope_t;
static void gq_wgpuDevicePushErrorScope_run(void *p) { gq_wgpuDevicePushErrorScope_t *a = p; (void)a; wgpuDevicePushErrorScope(a->device, a->filter); }
static inline void gq_wgpuDevicePushErrorScope(WGPUDevice device, WGPUErrorFilter filter) {
  if (!porth_gpuq_on) { wgpuDevicePushErrorScope(device, filter); return; }
  gq_wgpuDevicePushErrorScope_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuDevicePushErrorScope_run, NULL);
  a->device = device; a->filter = filter;
  porth_gpuq_commit();
}

typedef struct { WGPUQuerySet querySet; } gq_wgpuQuerySetDestroy_t;
static void gq_wgpuQuerySetDestroy_run(void *p) { gq_wgpuQuerySetDestroy_t *a = p; (void)a; wgpuQuerySetDestroy(a->querySet); }
static inline void gq_wgpuQuerySetDestroy(WGPUQuerySet querySet) {
  if (!porth_gpuq_on) { wgpuQuerySetDestroy(querySet); return; }
  gq_wgpuQuerySetDestroy_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuQuerySetDestroy_run, NULL);
  a->querySet = querySet;
  porth_gpuq_commit();
}

typedef struct { WGPUQuerySet querySet; } gq_wgpuQuerySetRelease_t;
static void gq_wgpuQuerySetRelease_run(void *p) { gq_wgpuQuerySetRelease_t *a = p; (void)a; wgpuQuerySetRelease(a->querySet); }
static inline void gq_wgpuQuerySetRelease(WGPUQuerySet querySet) {
  if (!porth_gpuq_on) { wgpuQuerySetRelease(querySet); return; }
  gq_wgpuQuerySetRelease_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuQuerySetRelease_run, NULL);
  a->querySet = querySet;
  porth_gpuq_commit();
}

typedef struct { WGPUQueue queue; size_t n; WGPUCommandBuffer *list; } gq_submit_t;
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
}

typedef struct { WGPUQueue queue; WGPUBuffer buffer; uint64_t offset; const void *data; size_t size; } gq_write_t;
static void gq_write_run(void *p) { gq_write_t *a = p; wgpuQueueWriteBuffer(a->queue, (WGPUBuffer)porth_gpuq_real((void *)a->buffer), a->offset, a->data, a->size); }
static inline void gq_wgpuQueueWriteBuffer(WGPUQueue queue, WGPUBuffer buffer, uint64_t offset, void const *bytes, size_t size) {
  if (!porth_gpuq_on) { wgpuQueueWriteBuffer(queue, buffer, offset, bytes, size); return; }
  void *data = NULL;
  gq_write_t *a = porth_gpuq_reserve(sizeof *a, size, gq_write_run, &data);
  memcpy(data, bytes, size);
  a->queue = queue; a->buffer = buffer; a->offset = offset; a->data = data; a->size = size;
  porth_gpuq_commit();
}

typedef struct { WGPUQueue queue; WGPUTexelCopyTextureInfo to; WGPUTexelCopyBufferLayout layout; WGPUExtent3D size; const void *data; size_t n; } gq_wtex_t;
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
}

typedef struct { WGPURenderBundleEncoder renderBundleEncoder; uint32_t vertexCount; uint32_t instanceCount; uint32_t firstVertex; uint32_t firstInstance; } gq_wgpuRenderBundleEncoderDraw_t;
static void gq_wgpuRenderBundleEncoderDraw_run(void *p) { gq_wgpuRenderBundleEncoderDraw_t *a = p; (void)a; wgpuRenderBundleEncoderDraw(a->renderBundleEncoder, a->vertexCount, a->instanceCount, a->firstVertex, a->firstInstance); }
static inline void gq_wgpuRenderBundleEncoderDraw(WGPURenderBundleEncoder renderBundleEncoder, uint32_t vertexCount, uint32_t instanceCount, uint32_t firstVertex, uint32_t firstInstance) {
  if (!porth_gpuq_on) { wgpuRenderBundleEncoderDraw(renderBundleEncoder, vertexCount, instanceCount, firstVertex, firstInstance); return; }
  gq_wgpuRenderBundleEncoderDraw_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderBundleEncoderDraw_run, NULL);
  a->renderBundleEncoder = renderBundleEncoder; a->vertexCount = vertexCount; a->instanceCount = instanceCount; a->firstVertex = firstVertex; a->firstInstance = firstInstance;
  porth_gpuq_commit();
}

typedef struct { WGPURenderBundleEncoder renderBundleEncoder; uint32_t indexCount; uint32_t instanceCount; uint32_t firstIndex; int32_t baseVertex; uint32_t firstInstance; } gq_wgpuRenderBundleEncoderDrawIndexed_t;
static void gq_wgpuRenderBundleEncoderDrawIndexed_run(void *p) { gq_wgpuRenderBundleEncoderDrawIndexed_t *a = p; (void)a; wgpuRenderBundleEncoderDrawIndexed(a->renderBundleEncoder, a->indexCount, a->instanceCount, a->firstIndex, a->baseVertex, a->firstInstance); }
static inline void gq_wgpuRenderBundleEncoderDrawIndexed(WGPURenderBundleEncoder renderBundleEncoder, uint32_t indexCount, uint32_t instanceCount, uint32_t firstIndex, int32_t baseVertex, uint32_t firstInstance) {
  if (!porth_gpuq_on) { wgpuRenderBundleEncoderDrawIndexed(renderBundleEncoder, indexCount, instanceCount, firstIndex, baseVertex, firstInstance); return; }
  gq_wgpuRenderBundleEncoderDrawIndexed_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderBundleEncoderDrawIndexed_run, NULL);
  a->renderBundleEncoder = renderBundleEncoder; a->indexCount = indexCount; a->instanceCount = instanceCount; a->firstIndex = firstIndex; a->baseVertex = baseVertex; a->firstInstance = firstInstance;
  porth_gpuq_commit();
}

typedef struct { WGPURenderBundleEncoder renderBundleEncoder; WGPUBuffer indirectBuffer; uint64_t indirectOffset; } gq_wgpuRenderBundleEncoderDrawIndexedIndirect_t;
static void gq_wgpuRenderBundleEncoderDrawIndexedIndirect_run(void *p) { gq_wgpuRenderBundleEncoderDrawIndexedIndirect_t *a = p; (void)a; wgpuRenderBundleEncoderDrawIndexedIndirect(a->renderBundleEncoder, (WGPUBuffer)porth_gpuq_real((void *)a->indirectBuffer), a->indirectOffset); }
static inline void gq_wgpuRenderBundleEncoderDrawIndexedIndirect(WGPURenderBundleEncoder renderBundleEncoder, WGPUBuffer indirectBuffer, uint64_t indirectOffset) {
  if (!porth_gpuq_on) { wgpuRenderBundleEncoderDrawIndexedIndirect(renderBundleEncoder, indirectBuffer, indirectOffset); return; }
  gq_wgpuRenderBundleEncoderDrawIndexedIndirect_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderBundleEncoderDrawIndexedIndirect_run, NULL);
  a->renderBundleEncoder = renderBundleEncoder; a->indirectBuffer = indirectBuffer; a->indirectOffset = indirectOffset;
  porth_gpuq_commit();
}

typedef struct { WGPURenderBundleEncoder renderBundleEncoder; WGPUBuffer indirectBuffer; uint64_t indirectOffset; } gq_wgpuRenderBundleEncoderDrawIndirect_t;
static void gq_wgpuRenderBundleEncoderDrawIndirect_run(void *p) { gq_wgpuRenderBundleEncoderDrawIndirect_t *a = p; (void)a; wgpuRenderBundleEncoderDrawIndirect(a->renderBundleEncoder, (WGPUBuffer)porth_gpuq_real((void *)a->indirectBuffer), a->indirectOffset); }
static inline void gq_wgpuRenderBundleEncoderDrawIndirect(WGPURenderBundleEncoder renderBundleEncoder, WGPUBuffer indirectBuffer, uint64_t indirectOffset) {
  if (!porth_gpuq_on) { wgpuRenderBundleEncoderDrawIndirect(renderBundleEncoder, indirectBuffer, indirectOffset); return; }
  gq_wgpuRenderBundleEncoderDrawIndirect_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderBundleEncoderDrawIndirect_run, NULL);
  a->renderBundleEncoder = renderBundleEncoder; a->indirectBuffer = indirectBuffer; a->indirectOffset = indirectOffset;
  porth_gpuq_commit();
}

static inline WGPURenderBundle gq_wgpuRenderBundleEncoderFinish(WGPURenderBundleEncoder renderBundleEncoder, WGPURenderBundleDescriptor const * descriptor) { porth_gpuq_drain(); return wgpuRenderBundleEncoderFinish(renderBundleEncoder, descriptor); }

typedef struct { WGPURenderBundleEncoder renderBundleEncoder; } gq_wgpuRenderBundleEncoderRelease_t;
static void gq_wgpuRenderBundleEncoderRelease_run(void *p) { gq_wgpuRenderBundleEncoderRelease_t *a = p; (void)a; wgpuRenderBundleEncoderRelease(a->renderBundleEncoder); }
static inline void gq_wgpuRenderBundleEncoderRelease(WGPURenderBundleEncoder renderBundleEncoder) {
  if (!porth_gpuq_on) { wgpuRenderBundleEncoderRelease(renderBundleEncoder); return; }
  gq_wgpuRenderBundleEncoderRelease_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderBundleEncoderRelease_run, NULL);
  a->renderBundleEncoder = renderBundleEncoder;
  porth_gpuq_commit();
}

typedef struct { WGPURenderBundleEncoder e; uint32_t at; WGPUBindGroup group; size_t n; const uint32_t *offsets; } gq_wgpuRenderBundleEncoderSetBindGroup_t;
static void gq_wgpuRenderBundleEncoderSetBindGroup_run(void *p) { gq_wgpuRenderBundleEncoderSetBindGroup_t *a = p; wgpuRenderBundleEncoderSetBindGroup(a->e, a->at, (WGPUBindGroup)porth_gpuq_real((void *)a->group), a->n, a->offsets); }
static inline void gq_wgpuRenderBundleEncoderSetBindGroup(WGPURenderBundleEncoder e, uint32_t at, WGPUBindGroup group, size_t n, uint32_t const *offsets) {
  if (!porth_gpuq_on) { wgpuRenderBundleEncoderSetBindGroup(e, at, group, n, offsets); return; }
  void *data = NULL;
  gq_wgpuRenderBundleEncoderSetBindGroup_t *a = porth_gpuq_reserve(sizeof *a, n * 4, gq_wgpuRenderBundleEncoderSetBindGroup_run, &data);
  if (n) memcpy(data, offsets, n * 4);
  a->e = e; a->at = at; a->group = group; a->n = n; a->offsets = n ? data : NULL;
  porth_gpuq_commit();
}

typedef struct { WGPURenderBundleEncoder renderBundleEncoder; WGPUBuffer buffer; WGPUIndexFormat format; uint64_t offset; uint64_t size; } gq_wgpuRenderBundleEncoderSetIndexBuffer_t;
static void gq_wgpuRenderBundleEncoderSetIndexBuffer_run(void *p) { gq_wgpuRenderBundleEncoderSetIndexBuffer_t *a = p; (void)a; wgpuRenderBundleEncoderSetIndexBuffer(a->renderBundleEncoder, (WGPUBuffer)porth_gpuq_real((void *)a->buffer), a->format, a->offset, a->size); }
static inline void gq_wgpuRenderBundleEncoderSetIndexBuffer(WGPURenderBundleEncoder renderBundleEncoder, WGPUBuffer buffer, WGPUIndexFormat format, uint64_t offset, uint64_t size) {
  if (!porth_gpuq_on) { wgpuRenderBundleEncoderSetIndexBuffer(renderBundleEncoder, buffer, format, offset, size); return; }
  gq_wgpuRenderBundleEncoderSetIndexBuffer_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderBundleEncoderSetIndexBuffer_run, NULL);
  a->renderBundleEncoder = renderBundleEncoder; a->buffer = buffer; a->format = format; a->offset = offset; a->size = size;
  porth_gpuq_commit();
}

typedef struct { WGPURenderBundleEncoder renderBundleEncoder; WGPURenderPipeline pipeline; } gq_wgpuRenderBundleEncoderSetPipeline_t;
static void gq_wgpuRenderBundleEncoderSetPipeline_run(void *p) { gq_wgpuRenderBundleEncoderSetPipeline_t *a = p; (void)a; wgpuRenderBundleEncoderSetPipeline(a->renderBundleEncoder, a->pipeline); }
static inline void gq_wgpuRenderBundleEncoderSetPipeline(WGPURenderBundleEncoder renderBundleEncoder, WGPURenderPipeline pipeline) {
  if (!porth_gpuq_on) { wgpuRenderBundleEncoderSetPipeline(renderBundleEncoder, pipeline); return; }
  gq_wgpuRenderBundleEncoderSetPipeline_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderBundleEncoderSetPipeline_run, NULL);
  a->renderBundleEncoder = renderBundleEncoder; a->pipeline = pipeline;
  porth_gpuq_commit();
}

typedef struct { WGPURenderBundleEncoder renderBundleEncoder; uint32_t slot; WGPUBuffer buffer; uint64_t offset; uint64_t size; } gq_wgpuRenderBundleEncoderSetVertexBuffer_t;
static void gq_wgpuRenderBundleEncoderSetVertexBuffer_run(void *p) { gq_wgpuRenderBundleEncoderSetVertexBuffer_t *a = p; (void)a; wgpuRenderBundleEncoderSetVertexBuffer(a->renderBundleEncoder, a->slot, (WGPUBuffer)porth_gpuq_real((void *)a->buffer), a->offset, a->size); }
static inline void gq_wgpuRenderBundleEncoderSetVertexBuffer(WGPURenderBundleEncoder renderBundleEncoder, uint32_t slot, WGPUBuffer buffer, uint64_t offset, uint64_t size) {
  if (!porth_gpuq_on) { wgpuRenderBundleEncoderSetVertexBuffer(renderBundleEncoder, slot, buffer, offset, size); return; }
  gq_wgpuRenderBundleEncoderSetVertexBuffer_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderBundleEncoderSetVertexBuffer_run, NULL);
  a->renderBundleEncoder = renderBundleEncoder; a->slot = slot; a->buffer = buffer; a->offset = offset; a->size = size;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; uint32_t queryIndex; } gq_wgpuRenderPassEncoderBeginOcclusionQuery_t;
static void gq_wgpuRenderPassEncoderBeginOcclusionQuery_run(void *p) { gq_wgpuRenderPassEncoderBeginOcclusionQuery_t *a = p; (void)a; wgpuRenderPassEncoderBeginOcclusionQuery((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), a->queryIndex); }
static inline void gq_wgpuRenderPassEncoderBeginOcclusionQuery(WGPURenderPassEncoder renderPassEncoder, uint32_t queryIndex) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderBeginOcclusionQuery(renderPassEncoder, queryIndex); return; }
  gq_wgpuRenderPassEncoderBeginOcclusionQuery_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderBeginOcclusionQuery_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->queryIndex = queryIndex;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; uint32_t vertexCount; uint32_t instanceCount; uint32_t firstVertex; uint32_t firstInstance; } gq_wgpuRenderPassEncoderDraw_t;
static void gq_wgpuRenderPassEncoderDraw_run(void *p) { gq_wgpuRenderPassEncoderDraw_t *a = p; (void)a; wgpuRenderPassEncoderDraw((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), a->vertexCount, a->instanceCount, a->firstVertex, a->firstInstance); }
static inline void gq_wgpuRenderPassEncoderDraw(WGPURenderPassEncoder renderPassEncoder, uint32_t vertexCount, uint32_t instanceCount, uint32_t firstVertex, uint32_t firstInstance) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderDraw(renderPassEncoder, vertexCount, instanceCount, firstVertex, firstInstance); return; }
  gq_wgpuRenderPassEncoderDraw_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderDraw_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->vertexCount = vertexCount; a->instanceCount = instanceCount; a->firstVertex = firstVertex; a->firstInstance = firstInstance;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; uint32_t indexCount; uint32_t instanceCount; uint32_t firstIndex; int32_t baseVertex; uint32_t firstInstance; } gq_wgpuRenderPassEncoderDrawIndexed_t;
static void gq_wgpuRenderPassEncoderDrawIndexed_run(void *p) { gq_wgpuRenderPassEncoderDrawIndexed_t *a = p; (void)a; wgpuRenderPassEncoderDrawIndexed((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), a->indexCount, a->instanceCount, a->firstIndex, a->baseVertex, a->firstInstance); }
static inline void gq_wgpuRenderPassEncoderDrawIndexed(WGPURenderPassEncoder renderPassEncoder, uint32_t indexCount, uint32_t instanceCount, uint32_t firstIndex, int32_t baseVertex, uint32_t firstInstance) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderDrawIndexed(renderPassEncoder, indexCount, instanceCount, firstIndex, baseVertex, firstInstance); return; }
  gq_wgpuRenderPassEncoderDrawIndexed_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderDrawIndexed_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->indexCount = indexCount; a->instanceCount = instanceCount; a->firstIndex = firstIndex; a->baseVertex = baseVertex; a->firstInstance = firstInstance;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; WGPUBuffer indirectBuffer; uint64_t indirectOffset; } gq_wgpuRenderPassEncoderDrawIndexedIndirect_t;
static void gq_wgpuRenderPassEncoderDrawIndexedIndirect_run(void *p) { gq_wgpuRenderPassEncoderDrawIndexedIndirect_t *a = p; (void)a; wgpuRenderPassEncoderDrawIndexedIndirect((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), (WGPUBuffer)porth_gpuq_real((void *)a->indirectBuffer), a->indirectOffset); }
static inline void gq_wgpuRenderPassEncoderDrawIndexedIndirect(WGPURenderPassEncoder renderPassEncoder, WGPUBuffer indirectBuffer, uint64_t indirectOffset) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderDrawIndexedIndirect(renderPassEncoder, indirectBuffer, indirectOffset); return; }
  gq_wgpuRenderPassEncoderDrawIndexedIndirect_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderDrawIndexedIndirect_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->indirectBuffer = indirectBuffer; a->indirectOffset = indirectOffset;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; WGPUBuffer indirectBuffer; uint64_t indirectOffset; } gq_wgpuRenderPassEncoderDrawIndirect_t;
static void gq_wgpuRenderPassEncoderDrawIndirect_run(void *p) { gq_wgpuRenderPassEncoderDrawIndirect_t *a = p; (void)a; wgpuRenderPassEncoderDrawIndirect((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), (WGPUBuffer)porth_gpuq_real((void *)a->indirectBuffer), a->indirectOffset); }
static inline void gq_wgpuRenderPassEncoderDrawIndirect(WGPURenderPassEncoder renderPassEncoder, WGPUBuffer indirectBuffer, uint64_t indirectOffset) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderDrawIndirect(renderPassEncoder, indirectBuffer, indirectOffset); return; }
  gq_wgpuRenderPassEncoderDrawIndirect_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderDrawIndirect_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->indirectBuffer = indirectBuffer; a->indirectOffset = indirectOffset;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; } gq_wgpuRenderPassEncoderEnd_t;
static void gq_wgpuRenderPassEncoderEnd_run(void *p) { gq_wgpuRenderPassEncoderEnd_t *a = p; (void)a; wgpuRenderPassEncoderEnd((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder)); }
static inline void gq_wgpuRenderPassEncoderEnd(WGPURenderPassEncoder renderPassEncoder) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderEnd(renderPassEncoder); return; }
  gq_wgpuRenderPassEncoderEnd_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderEnd_run, NULL);
  a->renderPassEncoder = renderPassEncoder;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; } gq_wgpuRenderPassEncoderEndOcclusionQuery_t;
static void gq_wgpuRenderPassEncoderEndOcclusionQuery_run(void *p) { gq_wgpuRenderPassEncoderEndOcclusionQuery_t *a = p; (void)a; wgpuRenderPassEncoderEndOcclusionQuery((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder)); }
static inline void gq_wgpuRenderPassEncoderEndOcclusionQuery(WGPURenderPassEncoder renderPassEncoder) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderEndOcclusionQuery(renderPassEncoder); return; }
  gq_wgpuRenderPassEncoderEndOcclusionQuery_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderEndOcclusionQuery_run, NULL);
  a->renderPassEncoder = renderPassEncoder;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder pass; size_t n; const WGPURenderBundle *list; } gq_bundles_t;
static void gq_bundles_run(void *p) { gq_bundles_t *a = p; wgpuRenderPassEncoderExecuteBundles((WGPURenderPassEncoder)porth_gpuq_real((void *)a->pass), a->n, a->list); }
static inline void gq_wgpuRenderPassEncoderExecuteBundles(WGPURenderPassEncoder pass, size_t n, WGPURenderBundle const *list) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderExecuteBundles(pass, n, list); return; }
  void *data = NULL;
  gq_bundles_t *a = porth_gpuq_reserve(sizeof *a, sizeof *list * n, gq_bundles_run, &data);
  memcpy(data, list, sizeof *list * n);
  a->pass = pass; a->n = n; a->list = data;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; } gq_wgpuRenderPassEncoderRelease_t;
static void gq_wgpuRenderPassEncoderRelease_run(void *p) { gq_wgpuRenderPassEncoderRelease_t *a = p; (void)a; wgpuRenderPassEncoderRelease((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder)); porth_gpuq_proxy_free((void *)a->renderPassEncoder); }
static inline void gq_wgpuRenderPassEncoderRelease(WGPURenderPassEncoder renderPassEncoder) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderRelease(renderPassEncoder); return; }
  gq_wgpuRenderPassEncoderRelease_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderRelease_run, NULL);
  a->renderPassEncoder = renderPassEncoder;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder e; uint32_t at; WGPUBindGroup group; size_t n; const uint32_t *offsets; } gq_wgpuRenderPassEncoderSetBindGroup_t;
static void gq_wgpuRenderPassEncoderSetBindGroup_run(void *p) { gq_wgpuRenderPassEncoderSetBindGroup_t *a = p; wgpuRenderPassEncoderSetBindGroup((WGPURenderPassEncoder)porth_gpuq_real((void *)a->e), a->at, (WGPUBindGroup)porth_gpuq_real((void *)a->group), a->n, a->offsets); }
static inline void gq_wgpuRenderPassEncoderSetBindGroup(WGPURenderPassEncoder e, uint32_t at, WGPUBindGroup group, size_t n, uint32_t const *offsets) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderSetBindGroup(e, at, group, n, offsets); return; }
  void *data = NULL;
  gq_wgpuRenderPassEncoderSetBindGroup_t *a = porth_gpuq_reserve(sizeof *a, n * 4, gq_wgpuRenderPassEncoderSetBindGroup_run, &data);
  if (n) memcpy(data, offsets, n * 4);
  a->e = e; a->at = at; a->group = group; a->n = n; a->offsets = n ? data : NULL;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder pass; WGPUColor color; } gq_blend_t;
static void gq_blend_run(void *p) { gq_blend_t *a = p; wgpuRenderPassEncoderSetBlendConstant((WGPURenderPassEncoder)porth_gpuq_real((void *)a->pass), &a->color); }
static inline void gq_wgpuRenderPassEncoderSetBlendConstant(WGPURenderPassEncoder pass, WGPUColor const *color) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderSetBlendConstant(pass, color); return; }
  gq_blend_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_blend_run, NULL);
  a->pass = pass; a->color = *color;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; WGPUBuffer buffer; WGPUIndexFormat format; uint64_t offset; uint64_t size; } gq_wgpuRenderPassEncoderSetIndexBuffer_t;
static void gq_wgpuRenderPassEncoderSetIndexBuffer_run(void *p) { gq_wgpuRenderPassEncoderSetIndexBuffer_t *a = p; (void)a; wgpuRenderPassEncoderSetIndexBuffer((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), (WGPUBuffer)porth_gpuq_real((void *)a->buffer), a->format, a->offset, a->size); }
static inline void gq_wgpuRenderPassEncoderSetIndexBuffer(WGPURenderPassEncoder renderPassEncoder, WGPUBuffer buffer, WGPUIndexFormat format, uint64_t offset, uint64_t size) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderSetIndexBuffer(renderPassEncoder, buffer, format, offset, size); return; }
  gq_wgpuRenderPassEncoderSetIndexBuffer_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderSetIndexBuffer_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->buffer = buffer; a->format = format; a->offset = offset; a->size = size;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; WGPURenderPipeline pipeline; } gq_wgpuRenderPassEncoderSetPipeline_t;
static void gq_wgpuRenderPassEncoderSetPipeline_run(void *p) { gq_wgpuRenderPassEncoderSetPipeline_t *a = p; (void)a; wgpuRenderPassEncoderSetPipeline((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), a->pipeline); }
static inline void gq_wgpuRenderPassEncoderSetPipeline(WGPURenderPassEncoder renderPassEncoder, WGPURenderPipeline pipeline) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderSetPipeline(renderPassEncoder, pipeline); return; }
  gq_wgpuRenderPassEncoderSetPipeline_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderSetPipeline_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->pipeline = pipeline;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; uint32_t x; uint32_t y; uint32_t width; uint32_t height; } gq_wgpuRenderPassEncoderSetScissorRect_t;
static void gq_wgpuRenderPassEncoderSetScissorRect_run(void *p) { gq_wgpuRenderPassEncoderSetScissorRect_t *a = p; (void)a; wgpuRenderPassEncoderSetScissorRect((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), a->x, a->y, a->width, a->height); }
static inline void gq_wgpuRenderPassEncoderSetScissorRect(WGPURenderPassEncoder renderPassEncoder, uint32_t x, uint32_t y, uint32_t width, uint32_t height) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderSetScissorRect(renderPassEncoder, x, y, width, height); return; }
  gq_wgpuRenderPassEncoderSetScissorRect_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderSetScissorRect_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->x = x; a->y = y; a->width = width; a->height = height;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; uint32_t reference; } gq_wgpuRenderPassEncoderSetStencilReference_t;
static void gq_wgpuRenderPassEncoderSetStencilReference_run(void *p) { gq_wgpuRenderPassEncoderSetStencilReference_t *a = p; (void)a; wgpuRenderPassEncoderSetStencilReference((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), a->reference); }
static inline void gq_wgpuRenderPassEncoderSetStencilReference(WGPURenderPassEncoder renderPassEncoder, uint32_t reference) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderSetStencilReference(renderPassEncoder, reference); return; }
  gq_wgpuRenderPassEncoderSetStencilReference_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderSetStencilReference_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->reference = reference;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; uint32_t slot; WGPUBuffer buffer; uint64_t offset; uint64_t size; } gq_wgpuRenderPassEncoderSetVertexBuffer_t;
static void gq_wgpuRenderPassEncoderSetVertexBuffer_run(void *p) { gq_wgpuRenderPassEncoderSetVertexBuffer_t *a = p; (void)a; wgpuRenderPassEncoderSetVertexBuffer((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), a->slot, (WGPUBuffer)porth_gpuq_real((void *)a->buffer), a->offset, a->size); }
static inline void gq_wgpuRenderPassEncoderSetVertexBuffer(WGPURenderPassEncoder renderPassEncoder, uint32_t slot, WGPUBuffer buffer, uint64_t offset, uint64_t size) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderSetVertexBuffer(renderPassEncoder, slot, buffer, offset, size); return; }
  gq_wgpuRenderPassEncoderSetVertexBuffer_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderSetVertexBuffer_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->slot = slot; a->buffer = buffer; a->offset = offset; a->size = size;
  porth_gpuq_commit();
}

typedef struct { WGPURenderPassEncoder renderPassEncoder; float x; float y; float width; float height; float minDepth; float maxDepth; } gq_wgpuRenderPassEncoderSetViewport_t;
static void gq_wgpuRenderPassEncoderSetViewport_run(void *p) { gq_wgpuRenderPassEncoderSetViewport_t *a = p; (void)a; wgpuRenderPassEncoderSetViewport((WGPURenderPassEncoder)porth_gpuq_real((void *)a->renderPassEncoder), a->x, a->y, a->width, a->height, a->minDepth, a->maxDepth); }
static inline void gq_wgpuRenderPassEncoderSetViewport(WGPURenderPassEncoder renderPassEncoder, float x, float y, float width, float height, float minDepth, float maxDepth) {
  if (!porth_gpuq_on) { wgpuRenderPassEncoderSetViewport(renderPassEncoder, x, y, width, height, minDepth, maxDepth); return; }
  gq_wgpuRenderPassEncoderSetViewport_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuRenderPassEncoderSetViewport_run, NULL);
  a->renderPassEncoder = renderPassEncoder; a->x = x; a->y = y; a->width = width; a->height = height; a->minDepth = minDepth; a->maxDepth = maxDepth;
  porth_gpuq_commit();
}

static inline WGPUBindGroupLayout gq_wgpuRenderPipelineGetBindGroupLayout(WGPURenderPipeline renderPipeline, uint32_t groupIndex) { porth_gpuq_drain(); return wgpuRenderPipelineGetBindGroupLayout(renderPipeline, groupIndex); }

typedef struct { WGPUTexture texture; WGPUTextureViewDescriptor d; int given; void *proxy; } gq_view_t;
static void gq_view_run(void *p) { gq_view_t *a = p; porth_gpuq_fill(a->proxy, wgpuTextureCreateView((WGPUTexture)porth_gpuq_real((void *)a->texture), a->given ? &a->d : NULL)); }
static inline WGPUTextureView gq_wgpuTextureCreateView(WGPUTexture texture, WGPUTextureViewDescriptor const *d) {
  if (!porth_gpuq_on) return wgpuTextureCreateView(texture, d);
  gq_view_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_view_run, NULL);
  a->texture = texture; a->given = d != NULL; a->proxy = porth_gpuq_proxy();
  if (d) { a->d = *d; a->d.nextInChain = NULL; a->d.label = (WGPUStringView){ NULL, WGPU_STRLEN }; }
  porth_gpuq_commit();
  return (WGPUTextureView)a->proxy;
}

typedef struct { WGPUTexture texture; } gq_wgpuTextureDestroy_t;
static void gq_wgpuTextureDestroy_run(void *p) { gq_wgpuTextureDestroy_t *a = p; (void)a; wgpuTextureDestroy((WGPUTexture)porth_gpuq_real((void *)a->texture)); }
static inline void gq_wgpuTextureDestroy(WGPUTexture texture) {
  if (!porth_gpuq_on) { wgpuTextureDestroy(texture); return; }
  gq_wgpuTextureDestroy_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuTextureDestroy_run, NULL);
  a->texture = texture;
  porth_gpuq_commit();
}

typedef struct { WGPUTexture texture; } gq_wgpuTextureRelease_t;
static void gq_wgpuTextureRelease_run(void *p) { gq_wgpuTextureRelease_t *a = p; (void)a; wgpuTextureRelease((WGPUTexture)porth_gpuq_real((void *)a->texture)); porth_gpuq_proxy_free((void *)a->texture); }
static inline void gq_wgpuTextureRelease(WGPUTexture texture) {
  if (!porth_gpuq_on) { wgpuTextureRelease(texture); return; }
  gq_wgpuTextureRelease_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuTextureRelease_run, NULL);
  a->texture = texture;
  porth_gpuq_commit();
}

typedef struct { WGPUTextureView textureView; } gq_wgpuTextureViewRelease_t;
static void gq_wgpuTextureViewRelease_run(void *p) { gq_wgpuTextureViewRelease_t *a = p; (void)a; wgpuTextureViewRelease((WGPUTextureView)porth_gpuq_real((void *)a->textureView)); porth_gpuq_proxy_free((void *)a->textureView); }
static inline void gq_wgpuTextureViewRelease(WGPUTextureView textureView) {
  if (!porth_gpuq_on) { wgpuTextureViewRelease(textureView); return; }
  gq_wgpuTextureViewRelease_t *a = porth_gpuq_reserve(sizeof *a, 0, gq_wgpuTextureViewRelease_run, NULL);
  a->textureView = textureView;
  porth_gpuq_commit();
}

#define porth_gpu_adapter_text gq_porth_gpu_adapter_text
#define porth_gpu_backdrop gq_porth_gpu_backdrop
#define porth_gpu_bind_group gq_porth_gpu_bind_group
#define porth_gpu_bind_group_layout gq_porth_gpu_bind_group_layout
#define porth_gpu_bundle_encoder gq_porth_gpu_bundle_encoder
#define porth_gpu_compose gq_porth_gpu_compose
#define porth_gpu_compute_pipeline gq_porth_gpu_compute_pipeline
#define porth_gpu_configure gq_porth_gpu_configure
#define porth_gpu_copy_image gq_porth_gpu_copy_image
#define porth_gpu_current_texture gq_porth_gpu_current_texture
#define porth_gpu_device gq_porth_gpu_device
#define porth_gpu_event_id gq_porth_gpu_event_id
#define porth_gpu_event_message gq_porth_gpu_event_message
#define porth_gpu_event_status gq_porth_gpu_event_status
#define porth_gpu_events_clear gq_porth_gpu_events_clear
#define porth_gpu_frame gq_porth_gpu_frame
#define porth_gpu_has_feature gq_porth_gpu_has_feature
#define porth_gpu_has_wgsl_feature gq_porth_gpu_has_wgsl_feature
#define porth_gpu_init gq_porth_gpu_init
#define porth_gpu_limits gq_porth_gpu_limits
#define porth_gpu_map gq_porth_gpu_map
#define porth_gpu_mirror gq_porth_gpu_mirror
#define porth_gpu_open gq_porth_gpu_open
#define porth_gpu_pipeline_layout gq_porth_gpu_pipeline_layout
#define porth_gpu_poll gq_porth_gpu_poll
#define porth_gpu_pop_error_scope gq_porth_gpu_pop_error_scope
#define porth_gpu_preferred_format gq_porth_gpu_preferred_format
#define porth_gpu_render_pass gq_porth_gpu_render_pass
#define porth_gpu_render_pipeline gq_porth_gpu_render_pipeline
#define porth_gpu_shader_module gq_porth_gpu_shader_module
#define porth_gpu_string gq_porth_gpu_string
#define porth_gpu_texture gq_porth_gpu_texture
#define porth_gpu_unconfigure gq_porth_gpu_unconfigure
#define porth_gpu_waited gq_porth_gpu_waited
#define porth_gpu_work_done gq_porth_gpu_work_done
#define wgpuBufferDestroy gq_wgpuBufferDestroy
#define wgpuBufferGetConstMappedRange gq_wgpuBufferGetConstMappedRange
#define wgpuBufferGetMappedRange gq_wgpuBufferGetMappedRange
#define wgpuBufferRelease gq_wgpuBufferRelease
#define wgpuBufferUnmap gq_wgpuBufferUnmap
#define wgpuCommandBufferRelease gq_wgpuCommandBufferRelease
#define wgpuCommandEncoderBeginComputePass gq_wgpuCommandEncoderBeginComputePass
#define wgpuCommandEncoderClearBuffer gq_wgpuCommandEncoderClearBuffer
#define wgpuCommandEncoderCopyBufferToBuffer gq_wgpuCommandEncoderCopyBufferToBuffer
#define wgpuCommandEncoderCopyBufferToTexture gq_wgpuCommandEncoderCopyBufferToTexture
#define wgpuCommandEncoderCopyTextureToBuffer gq_wgpuCommandEncoderCopyTextureToBuffer
#define wgpuCommandEncoderCopyTextureToTexture gq_wgpuCommandEncoderCopyTextureToTexture
#define wgpuCommandEncoderFinish gq_wgpuCommandEncoderFinish
#define wgpuCommandEncoderRelease gq_wgpuCommandEncoderRelease
#define wgpuCommandEncoderResolveQuerySet gq_wgpuCommandEncoderResolveQuerySet
#define wgpuComputePassEncoderDispatchWorkgroups gq_wgpuComputePassEncoderDispatchWorkgroups
#define wgpuComputePassEncoderDispatchWorkgroupsIndirect gq_wgpuComputePassEncoderDispatchWorkgroupsIndirect
#define wgpuComputePassEncoderEnd gq_wgpuComputePassEncoderEnd
#define wgpuComputePassEncoderRelease gq_wgpuComputePassEncoderRelease
#define wgpuComputePassEncoderSetBindGroup gq_wgpuComputePassEncoderSetBindGroup
#define wgpuComputePassEncoderSetPipeline gq_wgpuComputePassEncoderSetPipeline
#define wgpuComputePipelineGetBindGroupLayout gq_wgpuComputePipelineGetBindGroupLayout
#define wgpuDeviceCreateBuffer gq_wgpuDeviceCreateBuffer
#define wgpuDeviceCreateCommandEncoder gq_wgpuDeviceCreateCommandEncoder
#define wgpuDeviceCreateQuerySet gq_wgpuDeviceCreateQuerySet
#define wgpuDeviceCreateSampler gq_wgpuDeviceCreateSampler
#define wgpuDeviceDestroy gq_wgpuDeviceDestroy
#define wgpuDeviceGetQueue gq_wgpuDeviceGetQueue
#define wgpuDevicePushErrorScope gq_wgpuDevicePushErrorScope
#define wgpuQuerySetDestroy gq_wgpuQuerySetDestroy
#define wgpuQuerySetRelease gq_wgpuQuerySetRelease
#define wgpuQueueSubmit gq_wgpuQueueSubmit
#define wgpuQueueWriteBuffer gq_wgpuQueueWriteBuffer
#define wgpuQueueWriteTexture gq_wgpuQueueWriteTexture
#define wgpuRenderBundleEncoderDraw gq_wgpuRenderBundleEncoderDraw
#define wgpuRenderBundleEncoderDrawIndexed gq_wgpuRenderBundleEncoderDrawIndexed
#define wgpuRenderBundleEncoderDrawIndexedIndirect gq_wgpuRenderBundleEncoderDrawIndexedIndirect
#define wgpuRenderBundleEncoderDrawIndirect gq_wgpuRenderBundleEncoderDrawIndirect
#define wgpuRenderBundleEncoderFinish gq_wgpuRenderBundleEncoderFinish
#define wgpuRenderBundleEncoderRelease gq_wgpuRenderBundleEncoderRelease
#define wgpuRenderBundleEncoderSetBindGroup gq_wgpuRenderBundleEncoderSetBindGroup
#define wgpuRenderBundleEncoderSetIndexBuffer gq_wgpuRenderBundleEncoderSetIndexBuffer
#define wgpuRenderBundleEncoderSetPipeline gq_wgpuRenderBundleEncoderSetPipeline
#define wgpuRenderBundleEncoderSetVertexBuffer gq_wgpuRenderBundleEncoderSetVertexBuffer
#define wgpuRenderPassEncoderBeginOcclusionQuery gq_wgpuRenderPassEncoderBeginOcclusionQuery
#define wgpuRenderPassEncoderDraw gq_wgpuRenderPassEncoderDraw
#define wgpuRenderPassEncoderDrawIndexed gq_wgpuRenderPassEncoderDrawIndexed
#define wgpuRenderPassEncoderDrawIndexedIndirect gq_wgpuRenderPassEncoderDrawIndexedIndirect
#define wgpuRenderPassEncoderDrawIndirect gq_wgpuRenderPassEncoderDrawIndirect
#define wgpuRenderPassEncoderEnd gq_wgpuRenderPassEncoderEnd
#define wgpuRenderPassEncoderEndOcclusionQuery gq_wgpuRenderPassEncoderEndOcclusionQuery
#define wgpuRenderPassEncoderExecuteBundles gq_wgpuRenderPassEncoderExecuteBundles
#define wgpuRenderPassEncoderRelease gq_wgpuRenderPassEncoderRelease
#define wgpuRenderPassEncoderSetBindGroup gq_wgpuRenderPassEncoderSetBindGroup
#define wgpuRenderPassEncoderSetBlendConstant gq_wgpuRenderPassEncoderSetBlendConstant
#define wgpuRenderPassEncoderSetIndexBuffer gq_wgpuRenderPassEncoderSetIndexBuffer
#define wgpuRenderPassEncoderSetPipeline gq_wgpuRenderPassEncoderSetPipeline
#define wgpuRenderPassEncoderSetScissorRect gq_wgpuRenderPassEncoderSetScissorRect
#define wgpuRenderPassEncoderSetStencilReference gq_wgpuRenderPassEncoderSetStencilReference
#define wgpuRenderPassEncoderSetVertexBuffer gq_wgpuRenderPassEncoderSetVertexBuffer
#define wgpuRenderPassEncoderSetViewport gq_wgpuRenderPassEncoderSetViewport
#define wgpuRenderPipelineGetBindGroupLayout gq_wgpuRenderPipelineGetBindGroupLayout
#define wgpuTextureCreateView gq_wgpuTextureCreateView
#define wgpuTextureDestroy gq_wgpuTextureDestroy
#define wgpuTextureRelease gq_wgpuTextureRelease
#define wgpuTextureViewRelease gq_wgpuTextureViewRelease

#endif
