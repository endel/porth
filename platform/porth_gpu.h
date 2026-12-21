// WebGPU over Dawn: the device, the window's surface, and the descriptors runtime/webgpu.js flattens into numbers
#ifndef PORTH_GPU_H
#define PORTH_GPU_H
#include <stddef.h>
#include <stdint.h>
#include <webgpu/webgpu.h>

/** Creates the instance and picks an adapter, once. Returns 0 when the machine has none. */
int porth_gpu_init(void);
WGPUInstance porth_gpu_instance(void);
/** 0 vendor, 1 architecture, 2 device, 3 description. The text stays valid until the next call. */
const char *porth_gpu_adapter_text(int which);
/** Whether the adapter (device NULL) or a device has a feature. */
int porth_gpu_has_feature(WGPUDevice device, int feature);
int porth_gpu_has_wgsl_feature(int feature);
/** The limits of the adapter (device NULL) or a device, in the order of PORTH_GPU_LIMITS. */
void porth_gpu_limits(WGPUDevice device, double *out);
/** A device with these features, and limits in the order of PORTH_GPU_LIMITS (negative: the default). */
WGPUDevice porth_gpu_device(const double *features, int feature_count, const double *limits);

/** Opens the window with a surface for the adapter. Returns 0 on failure. */
int porth_gpu_open(const char *title, double w, double h);
int porth_gpu_preferred_format(void);
void porth_gpu_configure(WGPUDevice device, int format, double usage, int w, int h, int alpha, const double *view_formats, int view_format_count);
void porth_gpu_unconfigure(void);
/** The texture this frame draws into, acquired on first use and handed to the window by porth_present. */
WGPUTexture porth_gpu_current_texture(void);
/** A premultiplied canvas is composited over argb (0xAARRGGBB), the page's background behind it. */
void porth_gpu_backdrop(int premultiplied, uint32_t argb);
/** A canvas in a box of the page (fractions of the window): texture, its own, drawn there as the frame is presented,
 * over the page's background. NULL: the canvas draws into the window's surface. */
/** A canvas that is not the window's read back into 2d canvas `canvas`, a frame late: the reads landed so far. */
unsigned porth_gpu_mirror(WGPUDevice device, WGPUTexture texture, int canvas, int w, int h, int format, int opaque);
void porth_gpu_mirror_drop(int canvas);
void porth_gpu_compose(WGPUDevice device, int format, WGPUTexture texture, double x, double y, double w, double h, int premultiplied);
/** Counts presented frames: a texture from porth_gpu_current_texture is gone once this moves. */
unsigned porth_gpu_frame(void);
/** Milliseconds porth_gpu_current_texture has spent waiting for the display, in all. */
double porth_gpu_waited(void);

/**
 * Completions of what JS started (buffer maps, error scopes, submitted work) and uncaptured errors, queued by
 * Dawn's callbacks. porth_gpu_poll runs the callbacks that are due and returns how many events wait;
 * porth_gpu_events_clear drops them once read.
 */
int porth_gpu_poll(void);
double porth_gpu_event_id(int i);
double porth_gpu_event_status(int i);
const char *porth_gpu_event_message(int i);
void porth_gpu_events_clear(void);
/** Event ids below this are not JS's: 1 is an uncaptured error (status: the WGPUErrorType). */
#define PORTH_GPU_FIRST_ID 16

void porth_gpu_map(WGPUBuffer buffer, double mode, double offset, double size, double id);
void porth_gpu_pop_error_scope(WGPUDevice device, double id);
void porth_gpu_work_done(WGPUQueue queue, double id);

/** Text arguments of the next descriptor: slot i of the string table, which a descriptor names by index. */
void porth_gpu_string(int slot, char *owned);

// descriptors as runtime/webgpu.js writes them: see each function's reader for the order
WGPUBindGroupLayout porth_gpu_bind_group_layout(WGPUDevice device, const double *s);
WGPUPipelineLayout porth_gpu_pipeline_layout(WGPUDevice device, const double *s);
WGPUBindGroup porth_gpu_bind_group(WGPUDevice device, const double *s);
WGPUShaderModule porth_gpu_shader_module(WGPUDevice device, const char *code);
WGPURenderPipeline porth_gpu_render_pipeline(WGPUDevice device, const double *s);
WGPUComputePipeline porth_gpu_compute_pipeline(WGPUDevice device, const double *s);
WGPUTexture porth_gpu_texture(WGPUDevice device, const double *s);
WGPURenderPassEncoder porth_gpu_render_pass(WGPUCommandEncoder encoder, const double *s);
/** How many numbers a render pass descriptor is (to copy it), and the frame's texture as a proxy (porth_gpuq.h). */
size_t porth_gpu_render_pass_length(const double *s);
WGPUTexture porth_gpu_current_texture_queued(void);
WGPURenderBundleEncoder porth_gpu_bundle_encoder(WGPUDevice device, const double *s);

/**
 * Straight rgba8 pixels (a decoded image, a 2d canvas) into a texture: sw x sh is the source, the copy is w x h
 * from (sx, sy). Converted to the texture's format, which must be an 8-bit rgba or bgra one, or rgba16float.
 */
void porth_gpu_copy_image(WGPUQueue queue, const uint8_t *rgba, int sw, int sh, int sx, int sy, int flip, int premultiply,
    WGPUTexture texture, int mip, int dx, int dy, int dz, int w, int h);

#define PORTH_GPU_LIMITS(X) \
  X(maxTextureDimension1D) X(maxTextureDimension2D) X(maxTextureDimension3D) X(maxTextureArrayLayers) X(maxBindGroups) \
  X(maxBindGroupsPlusVertexBuffers) X(maxBindingsPerBindGroup) X(maxDynamicUniformBuffersPerPipelineLayout) \
  X(maxDynamicStorageBuffersPerPipelineLayout) X(maxSampledTexturesPerShaderStage) X(maxSamplersPerShaderStage) \
  X(maxStorageBuffersPerShaderStage) X(maxStorageTexturesPerShaderStage) X(maxUniformBuffersPerShaderStage) \
  X(maxUniformBufferBindingSize) X(maxStorageBufferBindingSize) X(minUniformBufferOffsetAlignment) \
  X(minStorageBufferOffsetAlignment) X(maxVertexBuffers) X(maxBufferSize) X(maxVertexAttributes) X(maxVertexBufferArrayStride) \
  X(maxInterStageShaderVariables) X(maxColorAttachments) X(maxColorAttachmentBytesPerSample) X(maxComputeWorkgroupStorageSize) \
  X(maxComputeInvocationsPerWorkgroup) X(maxComputeWorkgroupSizeX) X(maxComputeWorkgroupSizeY) X(maxComputeWorkgroupSizeZ) \
  X(maxComputeWorkgroupsPerDimension)

#endif
