#include "porth_gpu.h"
#include "porth_gpuq.h"
#include "porth.h"
#include "porth_window.h"
#include "porth_html.h"
#include "porth_canvas.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static WGPUInstance instance;
static WGPUAdapter adapter;
static WGPUSurface surface;
static WGPUTexture current;
static SDL_Window *gpu_window;
static WGPUSurfaceConfiguration config;
static WGPUTextureFormat view_formats[8];
static unsigned frame;
static double waited;
static int debug;

// a compiled program is its own author's code, not a page from anywhere: an optimized build skips the checks
// that keep a browser safe from one. PORTH_GPU_VALIDATE=1 brings them back, =0 drops them from any build
static int validating(void) {
  const char *env = getenv("PORTH_GPU_VALIDATE");
  if (env && env[0]) return env[0] != '0';
#ifdef PORTH_GPU_FAST
  return 0;
#else
  return 1;
#endif
}

// --- events

typedef struct { double id, status; char *message; } gpu_event;
static gpu_event *events, *taken;
static int event_count, event_capacity, taken_count, taken_capacity;
// Dawn's callbacks push events on the thread that runs it (porth_gpuq.c); the page's thread takes them as a batch
static SDL_SpinLock event_lock;

static void push_event(double id, double status, WGPUStringView message) {
  SDL_LockSpinlock(&event_lock);
  if (event_count == event_capacity) {
    event_capacity = event_capacity ? event_capacity * 2 : 16;
    events = realloc(events, sizeof(*events) * (size_t)event_capacity);
  }
  gpu_event *e = &events[event_count++];
  e->id = id;
  e->status = status;
  e->message = NULL;
  if (message.data && message.length > 0) {
    const size_t n = message.length == WGPU_STRLEN ? strlen(message.data) : message.length;
    e->message = malloc(n + 1);
    memcpy(e->message, message.data, n);
    e->message[n] = 0;
  }
  SDL_UnlockSpinlock(&event_lock);
}

static void process_run(void *unused) {
  (void)unused;
  wgpuInstanceProcessEvents(instance);
}
int porth_gpu_poll(void) {
  // the thread runs the callbacks that are due: what they push is taken at the next poll
  if (porth_gpuq_on) {
    porth_gpuq_reserve(0, 0, process_run, NULL);
    porth_gpuq_commit();
    // a page that draws no frames sends its commands no other way
    porth_gpuq_flush();
  } else if (instance) wgpuInstanceProcessEvents(instance);
  SDL_LockSpinlock(&event_lock);
  if (taken_count + event_count > taken_capacity) {
    taken_capacity = (taken_count + event_count) * 2;
    taken = realloc(taken, sizeof(*taken) * (size_t)taken_capacity);
  }
  memcpy(taken + taken_count, events, sizeof(*events) * (size_t)event_count);
  taken_count += event_count;
  event_count = 0;
  SDL_UnlockSpinlock(&event_lock);
  return taken_count;
}
double porth_gpu_event_id(int i) { return taken[i].id; }
double porth_gpu_event_status(int i) { return taken[i].status; }
const char *porth_gpu_event_message(int i) { return taken[i].message ? taken[i].message : ""; }
void porth_gpu_events_clear(void) {
  for (int i = 0; i < taken_count; i++) free(taken[i].message);
  taken_count = 0;
}

static void on_map(WGPUMapAsyncStatus status, WGPUStringView message, void *id, void *unused) {
  (void)unused;
  push_event((double)(uintptr_t)id, status == WGPUMapAsyncStatus_Success ? 1 : 0, message);
}
void porth_gpu_map(WGPUBuffer buffer, double mode, double offset, double size, double id) {
  wgpuBufferMapAsync(buffer, (WGPUMapMode)mode, (size_t)offset, size < 0 ? WGPU_WHOLE_MAP_SIZE : (size_t)size,
    (WGPUBufferMapCallbackInfo){ .mode = WGPUCallbackMode_AllowProcessEvents, .callback = on_map, .userdata1 = (void *)(uintptr_t)id });
}

static void on_error_scope(WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message, void *id, void *unused) {
  (void)unused;
  push_event((double)(uintptr_t)id, status == WGPUPopErrorScopeStatus_Success ? (double)type : -1, message);
}
void porth_gpu_pop_error_scope(WGPUDevice device, double id) {
  wgpuDevicePopErrorScope(device, (WGPUPopErrorScopeCallbackInfo){ .mode = WGPUCallbackMode_AllowProcessEvents, .callback = on_error_scope, .userdata1 = (void *)(uintptr_t)id });
}

static void on_work_done(WGPUQueueWorkDoneStatus status, WGPUStringView message, void *id, void *unused) {
  (void)unused;
  push_event((double)(uintptr_t)id, (double)status, message);
}
void porth_gpu_work_done(WGPUQueue queue, double id) {
  wgpuQueueOnSubmittedWorkDone(queue, (WGPUQueueWorkDoneCallbackInfo){ .mode = WGPUCallbackMode_AllowProcessEvents, .callback = on_work_done, .userdata1 = (void *)(uintptr_t)id });
}

static void on_uncaptured(WGPUDevice const *device, WGPUErrorType type, WGPUStringView message, void *u1, void *u2) {
  (void)device; (void)u1; (void)u2;
  static const char *kinds[] = { "", "", "validation", "out of memory", "internal", "unknown" };
  fprintf(stderr, "porth: WebGPU %s error: %.*s\n", type < 6 ? kinds[type] : "", (int)message.length, message.data ? message.data : "");
  push_event(1, (double)type, message);
}

static void on_lost(WGPUDevice const *device, WGPUDeviceLostReason reason, WGPUStringView message, void *u1, void *u2) {
  (void)device; (void)u1; (void)u2;
  // a device its page destroyed, or one going away with the process, is not news
  if (reason == WGPUDeviceLostReason_Unknown || reason == WGPUDeviceLostReason_FailedCreation)
    fprintf(stderr, "porth: WebGPU device lost: %.*s\n", (int)message.length, message.data ? message.data : "");
}

// --- instance, adapter, device

static void on_adapter(WGPURequestAdapterStatus status, WGPUAdapter got, WGPUStringView message, void *u1, void *u2) {
  (void)status; (void)message; (void)u1; (void)u2;
  adapter = got;
}

static void request_adapter(void) {
  const WGPURequestAdapterOptions options = { .featureLevel = WGPUFeatureLevel_Core, .powerPreference = WGPUPowerPreference_HighPerformance };
  wgpuInstanceRequestAdapter(instance, &options, (WGPURequestAdapterCallbackInfo){ .mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_adapter });
  // Dawn answers during the request; a backend that doesn't is given the chance to
  for (int i = 0; i < 100 && !adapter; i++) wgpuInstanceProcessEvents(instance);
}

int porth_gpu_init(void) {
  static int done;
  if (done) return done > 0;
  debug = getenv("PORTH_DEBUG") != NULL;
  instance = wgpuCreateInstance(NULL);
  if (instance) request_adapter();
  done = adapter ? 1 : -1;
  if (debug) fprintf(stderr, adapter ? "porth: WebGPU adapter: %s, validation %s\n" : "porth: no WebGPU adapter\n", porth_gpu_adapter_text(3), validating() ? "on" : "off");
  return done > 0;
}

WGPUInstance porth_gpu_instance(void) { return instance; }

const char *porth_gpu_adapter_text(int which) {
  static char text[256];
  WGPUAdapterInfo info = { 0 };
  text[0] = 0;
  if (adapter && wgpuAdapterGetInfo(adapter, &info) == WGPUStatus_Success) {
    const WGPUStringView v = which == 0 ? info.vendor : which == 1 ? info.architecture : which == 2 ? info.device : info.description;
    snprintf(text, sizeof(text), "%.*s", (int)v.length, v.data ? v.data : "");
    wgpuAdapterInfoFreeMembers(info);
  }
  return text;
}

int porth_gpu_has_feature(WGPUDevice device, int feature) {
  return device ? wgpuDeviceHasFeature(device, (WGPUFeatureName)feature) : wgpuAdapterHasFeature(adapter, (WGPUFeatureName)feature);
}

int porth_gpu_has_wgsl_feature(int feature) {
  return wgpuInstanceHasWGSLLanguageFeature(instance, (WGPUWGSLLanguageFeatureName)feature);
}

void porth_gpu_limits(WGPUDevice device, double *out) {
  WGPULimits limits = WGPU_LIMITS_INIT;
  if (device) wgpuDeviceGetLimits(device, &limits);
    else wgpuAdapterGetLimits(adapter, &limits);
#define X(name) *out++ = (double)limits.name;
  PORTH_GPU_LIMITS(X)
#undef X
}

WGPUDevice porth_gpu_device(const double *features, int feature_count, const double *limits) {
  WGPULimits required = WGPU_LIMITS_INIT;
  if (limits) {
#define X(name) if (*limits >= 0) required.name = (__typeof__(required.name))*limits; limits++;
    PORTH_GPU_LIMITS(X)
#undef X
  }
  WGPUFeatureName names[64];
  if (feature_count > 64) feature_count = 64;
  for (int i = 0; i < feature_count; i++) names[i] = (WGPUFeatureName)features[i];

  static const char *const fast[] = { "skip_validation", "disable_robustness" };
  WGPUDawnTogglesDescriptor toggles = { .chain = { .sType = WGPUSType_DawnTogglesDescriptor }, .enabledToggleCount = 2, .enabledToggles = fast };
  const WGPUDeviceDescriptor descriptor = {
    .nextInChain = validating() ? NULL : &toggles.chain,
    .requiredFeatureCount = (size_t)feature_count,
    .requiredFeatures = names,
    .requiredLimits = limits ? &required : NULL,
    .deviceLostCallbackInfo = { .mode = WGPUCallbackMode_AllowSpontaneous, .callback = on_lost },
    .uncapturedErrorCallbackInfo = { .callback = on_uncaptured },
  };
  // an adapter makes one device: a page asking again (a library probing for support, then starting) gets a new one
  static int consumed;
  if (consumed) {
    const WGPUAdapter used = adapter;
    adapter = NULL;
    request_adapter();
    if (adapter) wgpuAdapterRelease(used);
      else adapter = used;
  }
  consumed = 1;
  return wgpuAdapterCreateDevice(adapter, &descriptor);
}

// --- the window's surface

// PORTH_DUMP: a presented texture is gone, and a page that draws on change may not draw the frame that is dumped
static WGPUTexture kept;
static int dumping;

static void keep_frame(void) {
  if (kept && (wgpuTextureGetWidth(kept) != config.width || wgpuTextureGetHeight(kept) != config.height || wgpuTextureGetFormat(kept) != config.format)) {
    wgpuTextureRelease(kept);
    kept = NULL;
  }
  if (!kept) kept = wgpuDeviceCreateTexture(config.device, &(WGPUTextureDescriptor){
    .usage = WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst, .dimension = WGPUTextureDimension_2D,
    .size = { config.width, config.height, 1 }, .format = config.format, .mipLevelCount = 1, .sampleCount = 1,
  });
  const WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(config.device, NULL);
  wgpuCommandEncoderCopyTextureToTexture(encoder,
    &(WGPUTexelCopyTextureInfo){ .texture = current, .aspect = WGPUTextureAspect_All },
    &(WGPUTexelCopyTextureInfo){ .texture = kept, .aspect = WGPUTextureAspect_All },
    &(WGPUExtent3D){ config.width, config.height, 1 });
  const WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
  const WGPUQueue queue = wgpuDeviceGetQueue(config.device);
  wgpuQueueSubmit(queue, 1, &commands);
  wgpuCommandBufferRelease(commands);
  wgpuCommandEncoderRelease(encoder);
  wgpuQueueRelease(queue);
}

// --- the page's elements over the frame: their pixels in a texture, blended over the window's as it is presented

static struct {
  WGPUDevice device;
  WGPUTexture texture;
  WGPUTextureView view;
  WGPUSampler sampler;
  WGPURenderPipeline pipeline;
  WGPUBindGroup group;
  WGPUTextureFormat format;
  int w, h, on, drawn;
} over;

static void over_release(void) {
  if (over.group) wgpuBindGroupRelease(over.group);
  if (over.view) wgpuTextureViewRelease(over.view);
  if (over.texture) wgpuTextureRelease(over.texture);
  over.group = NULL;
  over.view = NULL;
  over.texture = NULL;
}

static void gpu_overlay(const unsigned char *page, int stride, int w, int h, int x, int y, int dw, int dh) {
  porth_gpuq_drain();
  over.on = page != NULL;
  if (!page || !config.device) return;
  if (over.device != config.device) {
    // another device's: left to it (the page lost or destroyed that one)
    memset(&over, 0, sizeof over);
    over.device = config.device;
    over.on = 1;
  }
  if (!over.texture || over.w != w || over.h != h) {
    over_release();
    // plutovg's premultiplied ARGB words are B, G, R, A bytes
    over.texture = wgpuDeviceCreateTexture(config.device, &(WGPUTextureDescriptor){
      .usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst, .dimension = WGPUTextureDimension_2D,
      .size = { (uint32_t)w, (uint32_t)h, 1 }, .format = WGPUTextureFormat_BGRA8Unorm, .mipLevelCount = 1, .sampleCount = 1,
    });
    over.view = wgpuTextureCreateView(over.texture, NULL);
    over.w = w;
    over.h = h;
    x = y = 0;
    dw = w;
    dh = h;
  }
  if (dw <= 0 || dh <= 0) return;
  const WGPUQueue queue = wgpuDeviceGetQueue(config.device);
  wgpuQueueWriteTexture(queue,
    &(WGPUTexelCopyTextureInfo){ .texture = over.texture, .origin = { (uint32_t)x, (uint32_t)y, 0 }, .aspect = WGPUTextureAspect_All },
    page + (size_t)y * stride + (size_t)x * 4, (size_t)(dh - 1) * stride + (size_t)dw * 4,
    &(WGPUTexelCopyBufferLayout){ .bytesPerRow = (uint32_t)stride, .rowsPerImage = (uint32_t)dh },
    &(WGPUExtent3D){ (uint32_t)dw, (uint32_t)dh, 1 });
  wgpuQueueRelease(queue);
}

// --- under a canvas whose alpha is premultiplied: the page's background, where the canvas is not opaque, as a browser
// composites it. The surface stays opaque; the backdrop is drawn behind what the frame holds (one minus its alpha)

static struct {
  WGPUDevice device;
  WGPURenderPipeline pipeline;
  WGPUTextureFormat format;
  uint32_t color, built;
  int premultiplied;
} back;

void porth_gpu_backdrop(int premultiplied, uint32_t argb) {
  back.premultiplied = premultiplied;
  back.color = argb;
}

static float srgb_to_linear(float c) { return c <= 0.04045f ? c / 12.92f : powf((c + 0.055f) / 1.055f, 2.4f); }

static void back_draw(void) {
  if (!back.premultiplied || !config.device) return;
  const WGPUTextureFormat format = wgpuTextureGetFormat(current);
  if (back.device != config.device || back.format != format || back.built != back.color || !back.pipeline) {
    if (back.pipeline && back.device == config.device) wgpuRenderPipelineRelease(back.pipeline);
    back.pipeline = NULL;
    back.device = config.device;
    back.format = format;
    back.built = back.color;
    const float a = (float)(back.color >> 24) / 255.f;
    float rgb[3] = { (float)(back.color >> 16 & 255) / 255.f, (float)(back.color >> 8 & 255) / 255.f, (float)(back.color & 255) / 255.f };
    // an sRGB surface is written linear values
    if (format == WGPUTextureFormat_BGRA8UnormSrgb || format == WGPUTextureFormat_RGBA8UnormSrgb) for (int i = 0; i < 3; i++) rgb[i] = srgb_to_linear(rgb[i]);
    char code[512];
    snprintf(code, sizeof code,
      "@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {\n"
      "  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));\n"
      "  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);\n"
      "}\n"
      "@fragment fn fs() -> @location(0) vec4f { return vec4f(%.6f, %.6f, %.6f, %.6f); }\n",
      rgb[0] * a, rgb[1] * a, rgb[2] * a, a);
    const WGPUShaderModule module = porth_gpu_shader_module(config.device, code);
    const WGPUBlendComponent blend = { .operation = WGPUBlendOperation_Add, .srcFactor = WGPUBlendFactor_OneMinusDstAlpha, .dstFactor = WGPUBlendFactor_One };
    const WGPUBlendState blends = { .color = blend, .alpha = blend };
    const WGPUColorTargetState target = { .format = format, .blend = &blends, .writeMask = WGPUColorWriteMask_All };
    const WGPUFragmentState fragment = { .module = module, .entryPoint = { "fs", WGPU_STRLEN }, .targetCount = 1, .targets = &target };
    back.pipeline = wgpuDeviceCreateRenderPipeline(config.device, &(WGPURenderPipelineDescriptor){
      .vertex = { .module = module, .entryPoint = { "vs", WGPU_STRLEN } },
      .primitive = { .topology = WGPUPrimitiveTopology_TriangleList },
      .multisample = { .count = 1, .mask = 0xffffffff },
      .fragment = &fragment,
    });
    wgpuShaderModuleRelease(module);
  }
  if (!back.pipeline) return;
  const WGPUTextureView view = wgpuTextureCreateView(current, NULL);
  const WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(config.device, NULL);
  const WGPURenderPassColorAttachment color = { .view = view, .depthSlice = WGPU_DEPTH_SLICE_UNDEFINED, .loadOp = WGPULoadOp_Load, .storeOp = WGPUStoreOp_Store };
  const WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &(WGPURenderPassDescriptor){ .colorAttachmentCount = 1, .colorAttachments = &color });
  wgpuRenderPassEncoderSetPipeline(pass, back.pipeline);
  wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
  wgpuRenderPassEncoderEnd(pass);
  const WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
  const WGPUQueue queue = wgpuDeviceGetQueue(config.device);
  wgpuQueueSubmit(queue, 1, &commands);
  wgpuQueueRelease(queue);
  wgpuCommandBufferRelease(commands);
  wgpuRenderPassEncoderRelease(pass);
  wgpuCommandEncoderRelease(encoder);
  wgpuTextureViewRelease(view);
}

// --- a canvas in a box of the page: drawn into a texture of its own, put in its box as the frame is presented, the
// page's background around it (the window's surface is the window's size)

static struct {
  WGPUDevice device;
  WGPUTexture texture;
  WGPUTextureView view;
  WGPUBindGroup group;
  WGPURenderPipeline pipelines[2]; // opaque, premultiplied
  WGPUSampler sampler;
  WGPUTextureFormat format;
  float box[4];
  int premultiplied;
} boxed;

static void boxed_release(int all) {
  if (boxed.group) wgpuBindGroupRelease(boxed.group);
  if (boxed.view) wgpuTextureViewRelease(boxed.view);
  if (boxed.texture) wgpuTextureRelease(boxed.texture);
  boxed.group = NULL;
  boxed.view = NULL;
  boxed.texture = NULL;
  if (!all) return;
  for (int i = 0; i < 2; i++) if (boxed.pipelines[i]) wgpuRenderPipelineRelease(boxed.pipelines[i]);
  if (boxed.sampler) wgpuSamplerRelease(boxed.sampler);
  boxed.pipelines[0] = boxed.pipelines[1] = NULL;
  boxed.sampler = NULL;
}

void porth_gpu_compose(WGPUDevice device, int format, WGPUTexture texture, double x, double y, double w, double h, int premultiplied) {
  if (!texture) {
    boxed_release(0);
    return;
  }
  if (boxed.device != device || boxed.format != (WGPUTextureFormat)format) {
    boxed_release(1);
    boxed.device = device;
    boxed.format = (WGPUTextureFormat)format;
  }
  int pw = 1, ph = 1;
  if (gpu_window) SDL_GetWindowSizeInPixels(gpu_window, &pw, &ph);
  if (config.device != device || config.format != (WGPUTextureFormat)format || config.width != (uint32_t)pw || config.height != (uint32_t)ph)
    porth_gpu_configure(device, format, (double)WGPUTextureUsage_RenderAttachment, pw, ph, (int)WGPUCompositeAlphaMode_Opaque, NULL, 0);
  if (texture != boxed.texture) {
    boxed_release(0);
    wgpuTextureAddRef(texture);
    boxed.texture = texture;
  }
  boxed.box[0] = (float)x;
  boxed.box[1] = (float)y;
  boxed.box[2] = (float)w;
  boxed.box[3] = (float)h;
  boxed.premultiplied = premultiplied != 0;
  back.premultiplied = 0;
}

static void boxed_draw(void) {
  if (!boxed.texture || boxed.device != config.device) return;
  const int k = boxed.premultiplied;
  if (!boxed.pipelines[k]) {
    const WGPUShaderModule module = porth_gpu_shader_module(config.device, k
      ? "@group(0) @binding(0) var page: texture_2d<f32>;\n@group(0) @binding(1) var linear: sampler;\n"
        "struct V { @builtin(position) at: vec4f, @location(0) uv: vec2f }\n"
        "@vertex fn vs(@builtin(vertex_index) i: u32) -> V {\n  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));\n"
        "  return V(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));\n}\n"
        "@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(page, linear, v.uv); }\n"
      : "@group(0) @binding(0) var page: texture_2d<f32>;\n@group(0) @binding(1) var linear: sampler;\n"
        "struct V { @builtin(position) at: vec4f, @location(0) uv: vec2f }\n"
        "@vertex fn vs(@builtin(vertex_index) i: u32) -> V {\n  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));\n"
        "  return V(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));\n}\n"
        "@fragment fn fs(v: V) -> @location(0) vec4f { return vec4f(textureSample(page, linear, v.uv).rgb, 1.0); }\n");
    const WGPUBlendComponent blend = { .operation = WGPUBlendOperation_Add, .srcFactor = WGPUBlendFactor_One, .dstFactor = WGPUBlendFactor_OneMinusSrcAlpha };
    const WGPUBlendState blends = { .color = blend, .alpha = blend };
    const WGPUColorTargetState target = { .format = config.format, .blend = k ? &blends : NULL, .writeMask = WGPUColorWriteMask_All };
    const WGPUFragmentState fragment = { .module = module, .entryPoint = { "fs", WGPU_STRLEN }, .targetCount = 1, .targets = &target };
    boxed.pipelines[k] = wgpuDeviceCreateRenderPipeline(config.device, &(WGPURenderPipelineDescriptor){
      .vertex = { .module = module, .entryPoint = { "vs", WGPU_STRLEN } },
      .primitive = { .topology = WGPUPrimitiveTopology_TriangleList },
      .multisample = { .count = 1, .mask = 0xffffffff },
      .fragment = &fragment,
    });
    wgpuShaderModuleRelease(module);
    if (boxed.group) wgpuBindGroupRelease(boxed.group);
    boxed.group = NULL;
  }
  if (!boxed.sampler) boxed.sampler = wgpuDeviceCreateSampler(config.device, &(WGPUSamplerDescriptor){
    .addressModeU = WGPUAddressMode_ClampToEdge, .addressModeV = WGPUAddressMode_ClampToEdge, .addressModeW = WGPUAddressMode_ClampToEdge,
    .magFilter = WGPUFilterMode_Linear, .minFilter = WGPUFilterMode_Linear, .mipmapFilter = WGPUMipmapFilterMode_Nearest,
    .lodMaxClamp = 32, .maxAnisotropy = 1,
  });
  if (!boxed.pipelines[k]) return;
  if (!boxed.view) boxed.view = wgpuTextureCreateView(boxed.texture, NULL);
  if (!boxed.group) {
    const WGPUBindGroupLayout layout = wgpuRenderPipelineGetBindGroupLayout(boxed.pipelines[k], 0);
    const WGPUBindGroupEntry entries[2] = { { .binding = 0, .textureView = boxed.view }, { .binding = 1, .sampler = boxed.sampler } };
    boxed.group = wgpuDeviceCreateBindGroup(config.device, &(WGPUBindGroupDescriptor){ .layout = layout, .entryCount = 2, .entries = entries });
    wgpuBindGroupLayoutRelease(layout);
  }
  // the page's background, linear on an sRGB surface
  const uint32_t c = porth_html_backdrop();
  double rgb[3] = { (c >> 16 & 255) / 255.0, (c >> 8 & 255) / 255.0, (c & 255) / 255.0 };
  if (config.format == WGPUTextureFormat_BGRA8UnormSrgb || config.format == WGPUTextureFormat_RGBA8UnormSrgb) for (int i = 0; i < 3; i++) rgb[i] = srgb_to_linear((float)rgb[i]);
  const WGPUTextureView view = wgpuTextureCreateView(current, NULL);
  const WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(config.device, NULL);
  const WGPURenderPassColorAttachment color = { .view = view, .depthSlice = WGPU_DEPTH_SLICE_UNDEFINED, .loadOp = WGPULoadOp_Clear, .storeOp = WGPUStoreOp_Store,
    .clearValue = { rgb[0], rgb[1], rgb[2], 1 } };
  const WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &(WGPURenderPassDescriptor){ .colorAttachmentCount = 1, .colorAttachments = &color });
  // the box, kept within the window
  const float W = (float)config.width, H = (float)config.height;
  float x0 = boxed.box[0] * W, y0 = boxed.box[1] * H, x1 = x0 + boxed.box[2] * W, y1 = y0 + boxed.box[3] * H;
  const float cx0 = x0 < 0 ? 0 : x0, cy0 = y0 < 0 ? 0 : y0, cx1 = x1 > W ? W : x1, cy1 = y1 > H ? H : y1;
  if (cx1 > cx0 && cy1 > cy0) {
    wgpuRenderPassEncoderSetViewport(pass, x0, y0, x1 - x0, y1 - y0, 0, 1);
    wgpuRenderPassEncoderSetScissorRect(pass, (uint32_t)cx0, (uint32_t)cy0, (uint32_t)(cx1 - cx0), (uint32_t)(cy1 - cy0));
    wgpuRenderPassEncoderSetPipeline(pass, boxed.pipelines[k]);
    wgpuRenderPassEncoderSetBindGroup(pass, 0, boxed.group, 0, NULL);
    wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
  }
  wgpuRenderPassEncoderEnd(pass);
  const WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
  const WGPUQueue queue = wgpuDeviceGetQueue(config.device);
  wgpuQueueSubmit(queue, 1, &commands);
  wgpuQueueRelease(queue);
  wgpuCommandBufferRelease(commands);
  wgpuRenderPassEncoderRelease(pass);
  wgpuCommandEncoderRelease(encoder);
  wgpuTextureViewRelease(view);
}

static void over_draw(void) {
  // once a frame: a dump of the frame draws it before the present would
  if (over.drawn) return;
  over.drawn = 1;
  boxed_draw();
  back_draw();
  if (!over.on || !over.texture || over.device != config.device) return;
  const WGPUTextureFormat format = wgpuTextureGetFormat(current);
  if (!over.pipeline || over.format != format) {
    if (over.pipeline) wgpuRenderPipelineRelease(over.pipeline);
    if (over.group) wgpuBindGroupRelease(over.group);
    over.group = NULL;
    over.format = format;
    const WGPUShaderModule module = porth_gpu_shader_module(config.device,
      "struct V { @builtin(position) at: vec4f, @location(0) uv: vec2f }\n"
      "@vertex fn vs(@builtin(vertex_index) i: u32) -> V {\n"
      "  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));\n"
      "  return V(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));\n"
      "}\n"
      "@group(0) @binding(0) var page: texture_2d<f32>;\n"
      "@group(0) @binding(1) var linear: sampler;\n"
      "@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(page, linear, v.uv); }\n");
    const WGPUBlendComponent blend = { .operation = WGPUBlendOperation_Add, .srcFactor = WGPUBlendFactor_One, .dstFactor = WGPUBlendFactor_OneMinusSrcAlpha };
    const WGPUBlendState blends = { .color = blend, .alpha = blend };
    const WGPUColorTargetState target = { .format = format, .blend = &blends, .writeMask = WGPUColorWriteMask_All };
    const WGPUFragmentState fragment = { .module = module, .entryPoint = { "fs", WGPU_STRLEN }, .targetCount = 1, .targets = &target };
    over.pipeline = wgpuDeviceCreateRenderPipeline(config.device, &(WGPURenderPipelineDescriptor){
      .vertex = { .module = module, .entryPoint = { "vs", WGPU_STRLEN } },
      .primitive = { .topology = WGPUPrimitiveTopology_TriangleList },
      .multisample = { .count = 1, .mask = 0xffffffff },
      .fragment = &fragment,
    });
    wgpuShaderModuleRelease(module);
    if (!over.sampler) over.sampler = wgpuDeviceCreateSampler(config.device, &(WGPUSamplerDescriptor){
      .addressModeU = WGPUAddressMode_ClampToEdge, .addressModeV = WGPUAddressMode_ClampToEdge, .addressModeW = WGPUAddressMode_ClampToEdge,
      .magFilter = WGPUFilterMode_Linear, .minFilter = WGPUFilterMode_Linear, .mipmapFilter = WGPUMipmapFilterMode_Nearest,
      .lodMaxClamp = 32, .maxAnisotropy = 1,
    });
  }
  if (!over.pipeline || !over.view) return;
  if (!over.group) {
    const WGPUBindGroupLayout layout = wgpuRenderPipelineGetBindGroupLayout(over.pipeline, 0);
    const WGPUBindGroupEntry entries[2] = { { .binding = 0, .textureView = over.view }, { .binding = 1, .sampler = over.sampler } };
    over.group = wgpuDeviceCreateBindGroup(config.device, &(WGPUBindGroupDescriptor){ .layout = layout, .entryCount = 2, .entries = entries });
    wgpuBindGroupLayoutRelease(layout);
  }
  const WGPUTextureView view = wgpuTextureCreateView(current, NULL);
  const WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(config.device, NULL);
  const WGPURenderPassColorAttachment color = { .view = view, .depthSlice = WGPU_DEPTH_SLICE_UNDEFINED, .loadOp = WGPULoadOp_Load, .storeOp = WGPUStoreOp_Store };
  const WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &(WGPURenderPassDescriptor){ .colorAttachmentCount = 1, .colorAttachments = &color });
  wgpuRenderPassEncoderSetPipeline(pass, over.pipeline);
  wgpuRenderPassEncoderSetBindGroup(pass, 0, over.group, 0, NULL);
  wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
  wgpuRenderPassEncoderEnd(pass);
  const WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
  const WGPUQueue queue = wgpuDeviceGetQueue(config.device);
  wgpuQueueSubmit(queue, 1, &commands);
  wgpuQueueRelease(queue);
  wgpuCommandBufferRelease(commands);
  wgpuRenderPassEncoderRelease(pass);
  wgpuCommandEncoderRelease(encoder);
  wgpuTextureViewRelease(view);
}

static void gpu_present_now(void) {
  if (boxed.texture && !current) porth_gpu_current_texture();
  if (current) {
    over_draw();
    over.drawn = 0;
    if (dumping) keep_frame();
    wgpuSurfacePresent(surface);
    wgpuTextureRelease(current);
    current = NULL;
    frame++;
  }
  // Dawn frees what the frame let go of, and runs callbacks, from here
  wgpuInstanceProcessEvents(instance);
}

// the page's thread's count of presents while the thread runs: a frame's texture is new once it moves
static unsigned queued_frame;
static void present_run(void *unused) {
  (void)unused;
  gpu_present_now();
}
static void gpu_present(void) {
  if (!porth_gpuq_on) {
    gpu_present_now();
    return;
  }
  porth_gpuq_reserve(0, 0, present_run, NULL);
  porth_gpuq_commit();
  queued_frame++;
  porth_gpuq_pace();
}

static void gpu_vsync(int on) {
  porth_gpuq_drain();
  const WGPUPresentMode mode = on ? WGPUPresentMode_Fifo : WGPUPresentMode_Immediate;
  if (config.presentMode == mode) return;
  config.presentMode = mode;
  if (config.device && !current) wgpuSurfaceConfigure(surface, &config);
}

static volatile int dump_mapped;
static void on_dump_map(WGPUMapAsyncStatus status, WGPUStringView message, void *u1, void *u2) {
  (void)message; (void)u1; (void)u2;
  dump_mapped = status == WGPUMapAsyncStatus_Success ? 1 : -1;
}

// the frame being drawn, or the last one shown: copied out through a buffer
static void gpu_dump(const char *path) {
  porth_gpuq_drain();
  if (boxed.texture && !current) porth_gpu_current_texture();
  if (current) over_draw();
  const WGPUTexture source = current ? current : kept;
  const WGPUTextureFormat f = config.format;
  const int bgra = f == WGPUTextureFormat_BGRA8Unorm || f == WGPUTextureFormat_BGRA8UnormSrgb;
  if (!source || !(bgra || f == WGPUTextureFormat_RGBA8Unorm || f == WGPUTextureFormat_RGBA8UnormSrgb)) {
    fprintf(stderr, source ? "porth: cannot dump a frame of this canvas format\n" : "porth: no frame was drawn to dump\n");
    return;
  }
  const uint32_t w = config.width, h = config.height, row = (w * 4 + 255) & ~255u;
  const WGPUBuffer buffer = wgpuDeviceCreateBuffer(config.device, &(WGPUBufferDescriptor){ .usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst, .size = (uint64_t)row * h });
  const WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(config.device, NULL);
  wgpuCommandEncoderCopyTextureToBuffer(encoder,
    &(WGPUTexelCopyTextureInfo){ .texture = source, .aspect = WGPUTextureAspect_All },
    &(WGPUTexelCopyBufferInfo){ .layout = { .bytesPerRow = row, .rowsPerImage = h }, .buffer = buffer },
    &(WGPUExtent3D){ w, h, 1 });
  const WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
  const WGPUQueue queue = wgpuDeviceGetQueue(config.device);
  wgpuQueueSubmit(queue, 1, &commands);
  dump_mapped = 0;
  wgpuBufferMapAsync(buffer, WGPUMapMode_Read, 0, (size_t)row * h, (WGPUBufferMapCallbackInfo){ .mode = WGPUCallbackMode_AllowProcessEvents, .callback = on_dump_map });
  for (int i = 0; i < 5000 && !dump_mapped; i++) {
    wgpuInstanceProcessEvents(instance);
    if (!dump_mapped) SDL_Delay(1);
  }
  const uint8_t *px = dump_mapped > 0 ? wgpuBufferGetConstMappedRange(buffer, 0, (size_t)row * h) : NULL;
  FILE *out = px ? fopen(path, "wb") : NULL;
  if (out) {
    fprintf(out, "P6\n%u %u\n255\n", w, h);
    uint8_t *line = malloc((size_t)w * 3);
    for (uint32_t y = 0; y < h; y++) {
      const uint8_t *p = px + (size_t)y * row;
      for (uint32_t x = 0; x < w; x++, p += 4) {
        line[x * 3] = p[bgra ? 2 : 0];
        line[x * 3 + 1] = p[1];
        line[x * 3 + 2] = p[bgra ? 0 : 2];
      }
      fwrite(line, 1, (size_t)w * 3, out);
    }
    free(line);
    fclose(out);
  } else fprintf(stderr, "porth: could not read the frame back\n");
  wgpuBufferRelease(buffer);
  wgpuCommandBufferRelease(commands);
  wgpuCommandEncoderRelease(encoder);
  wgpuQueueRelease(queue);
}

// --- a canvas that is not the window's, shown in the page: its texture read back into a 2d canvas's pixels
// (porth_canvas.c), which the page paints as it paints a 2d canvas. One read in flight a canvas; it lands a frame on

#define MIRRORS 32
typedef struct {
  int canvas, w, h, bgra, opaque, pending;
  unsigned landed;
  uint32_t row;
  WGPUBuffer buffer;
  uint64_t size;
} mirror;
static mirror mirrors[MIRRORS];

static void on_mirror_map(WGPUMapAsyncStatus status, WGPUStringView message, void *u1, void *u2) {
  (void)message; (void)u2;
  mirror *m = u1;
  m->pending = 0;
  if (status != WGPUMapAsyncStatus_Success) return;
  const uint8_t *px = wgpuBufferGetConstMappedRange(m->buffer, 0, (size_t)m->size);
  uint8_t *rgba = px ? malloc((size_t)m->w * m->h * 4) : NULL;
  if (rgba) {
    for (int y = 0; y < m->h; y++) {
      const uint8_t *src = px + (size_t)y * m->row;
      uint8_t *dst = rgba + (size_t)y * m->w * 4;
      for (int x = 0; x < m->w; x++, src += 4, dst += 4) {
        const uint8_t a = m->opaque ? 255 : src[3];
        uint8_t r = src[m->bgra ? 2 : 0], g = src[1], b = src[m->bgra ? 0 : 2];
        // the canvas's pixels are premultiplied; a 2d canvas takes them straight
        if (!m->opaque && a > 0 && a < 255) {
          r = (uint8_t)(r * 255 / a < 255 ? r * 255 / a : 255);
          g = (uint8_t)(g * 255 / a < 255 ? g * 255 / a : 255);
          b = (uint8_t)(b * 255 / a < 255 ? b * 255 / a : 255);
        }
        dst[0] = r;
        dst[1] = g;
        dst[2] = b;
        dst[3] = a;
      }
    }
    porth_canvas_write(m->canvas, rgba, 0, 0, m->w, m->h);
    free(rgba);
    m->landed++;
  }
  wgpuBufferUnmap(m->buffer);
}

static mirror *mirror_of(int canvas) {
  mirror *free_slot = NULL;
  for (int i = 0; i < MIRRORS; i++) {
    if (mirrors[i].canvas == canvas) return &mirrors[i];
    if (!free_slot && mirrors[i].canvas == 0) free_slot = &mirrors[i];
  }
  if (free_slot) free_slot->canvas = canvas;
  return free_slot;
}

/** Reads texture (w x h, format) back into 2d canvas `canvas`: how many reads have landed there so far. */
unsigned porth_gpu_mirror(WGPUDevice device, WGPUTexture texture, int canvas, int w, int h, int format, int opaque) {
  mirror *m = mirror_of(canvas);
  if (!m) return 0;
  const WGPUTextureFormat f = (WGPUTextureFormat)format;
  const int bgra = f == WGPUTextureFormat_BGRA8Unorm || f == WGPUTextureFormat_BGRA8UnormSrgb;
  if (!texture || m->pending || !(bgra || f == WGPUTextureFormat_RGBA8Unorm || f == WGPUTextureFormat_RGBA8UnormSrgb)) return m->landed;
  const uint32_t row = ((uint32_t)w * 4 + 255) & ~255u;
  const uint64_t size = (uint64_t)row * (uint32_t)h;
  if (!m->buffer || m->size != size) {
    if (m->buffer) wgpuBufferRelease(m->buffer);
    m->buffer = wgpuDeviceCreateBuffer(device, &(WGPUBufferDescriptor){ .usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst, .size = size });
    m->size = size;
  }
  if (!m->buffer) return m->landed;
  m->w = w;
  m->h = h;
  m->row = row;
  m->bgra = bgra;
  m->opaque = opaque;
  const WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device, NULL);
  wgpuCommandEncoderCopyTextureToBuffer(encoder,
    &(WGPUTexelCopyTextureInfo){ .texture = texture, .aspect = WGPUTextureAspect_All },
    &(WGPUTexelCopyBufferInfo){ .layout = { .bytesPerRow = row, .rowsPerImage = (uint32_t)h }, .buffer = m->buffer },
    &(WGPUExtent3D){ (uint32_t)w, (uint32_t)h, 1 });
  const WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
  const WGPUQueue queue = wgpuDeviceGetQueue(device);
  wgpuQueueSubmit(queue, 1, &commands);
  wgpuQueueRelease(queue);
  wgpuCommandBufferRelease(commands);
  wgpuCommandEncoderRelease(encoder);
  m->pending = 1;
  wgpuBufferMapAsync(m->buffer, WGPUMapMode_Read, 0, (size_t)size, (WGPUBufferMapCallbackInfo){ .mode = WGPUCallbackMode_AllowProcessEvents, .callback = on_mirror_map, .userdata1 = m });
  return m->landed;
}

/** The canvas's reads let go of, as it is destroyed. */
void porth_gpu_mirror_drop(int canvas) {
  for (int i = 0; i < MIRRORS; i++) if (mirrors[i].canvas == canvas && !mirrors[i].pending) {
    if (mirrors[i].buffer) wgpuBufferRelease(mirrors[i].buffer);
    memset(&mirrors[i], 0, sizeof mirrors[i]);
  }
}

static const porth_presenter presenter = { gpu_present, gpu_vsync, gpu_dump, gpu_overlay };

int porth_gpu_open(const char *title, double w, double h) {
  if (!porth_gpu_init()) return 0;
#ifdef __APPLE__
  const SDL_WindowFlags api = SDL_WINDOW_METAL;
#else
  const SDL_WindowFlags api = 0;
#endif
  SDL_Window *window = porth_open_window(title, w, h, api, &presenter);
  if (!window) return 0;
  gpu_window = window;
  const SDL_PropertiesID props = SDL_GetWindowProperties(window);
  WGPUSurfaceDescriptor descriptor = { 0 };
#if defined(__APPLE__)
  WGPUSurfaceSourceMetalLayer source = { .chain = { .sType = WGPUSType_SurfaceSourceMetalLayer } };
  const SDL_MetalView view = SDL_Metal_CreateView(window);
  source.layer = view ? SDL_Metal_GetLayer(view) : NULL;
  if (source.layer) descriptor.nextInChain = &source.chain;
  (void)props;
#elif defined(_WIN32)
  WGPUSurfaceSourceWindowsHWND source = { .chain = { .sType = WGPUSType_SurfaceSourceWindowsHWND } };
  source.hwnd = SDL_GetPointerProperty(props, SDL_PROP_WINDOW_WIN32_HWND_POINTER, NULL);
  source.hinstance = SDL_GetPointerProperty(props, SDL_PROP_WINDOW_WIN32_INSTANCE_POINTER, NULL);
  if (source.hwnd) descriptor.nextInChain = &source.chain;
#else
  WGPUSurfaceSourceWaylandSurface wayland = { .chain = { .sType = WGPUSType_SurfaceSourceWaylandSurface } };
  WGPUSurfaceSourceXlibWindow x11 = { .chain = { .sType = WGPUSType_SurfaceSourceXlibWindow } };
  wayland.display = SDL_GetPointerProperty(props, SDL_PROP_WINDOW_WAYLAND_DISPLAY_POINTER, NULL);
  wayland.surface = SDL_GetPointerProperty(props, SDL_PROP_WINDOW_WAYLAND_SURFACE_POINTER, NULL);
  x11.display = SDL_GetPointerProperty(props, SDL_PROP_WINDOW_X11_DISPLAY_POINTER, NULL);
  x11.window = (uint64_t)SDL_GetNumberProperty(props, SDL_PROP_WINDOW_X11_WINDOW_NUMBER, 0);
  if (wayland.surface) descriptor.nextInChain = &wayland.chain;
    else if (x11.display) descriptor.nextInChain = &x11.chain;
#endif
  surface = descriptor.nextInChain ? wgpuInstanceCreateSurface(instance, &descriptor) : NULL;
  if (!surface) {
    fprintf(stderr, "porth: no WebGPU surface for the window\n");
    return 0;
  }
  config.presentMode = WGPUPresentMode_Fifo;
  return 1;
}

int porth_gpu_preferred_format(void) {
  int format = WGPUTextureFormat_BGRA8Unorm;
  WGPUSurfaceCapabilities caps = { 0 };
  if (surface && wgpuSurfaceGetCapabilities(surface, adapter, &caps) == WGPUStatus_Success) {
    if (caps.formatCount > 0) format = caps.formats[0];
    wgpuSurfaceCapabilitiesFreeMembers(caps);
  }
  return format;
}

void porth_gpu_configure(WGPUDevice device, int format, double usage, int w, int h, int alpha, const double *formats, int format_count) {
  if (!surface) return;
  if (current) {
    wgpuTextureRelease(current);
    current = NULL;
    frame++;
    queued_frame++;
  }
  if (format_count > 8) format_count = 8;
  for (int i = 0; i < format_count; i++) view_formats[i] = (WGPUTextureFormat)formats[i];
  config.device = device;
  config.format = (WGPUTextureFormat)format;
  // a frame dump reads the texture back
  dumping = getenv("PORTH_DUMP") != NULL;
  config.usage = (WGPUTextureUsage)usage | (dumping ? WGPUTextureUsage_CopySrc : 0);
  config.width = (uint32_t)(w > 0 ? w : 1);
  config.height = (uint32_t)(h > 0 ? h : 1);
  config.viewFormatCount = (size_t)format_count;
  config.viewFormats = view_formats;
  config.alphaMode = (WGPUCompositeAlphaMode)alpha;
  wgpuSurfaceConfigure(surface, &config);
  if (debug) fprintf(stderr, "porth: WebGPU surface %ux%u, format %d, present mode %d\n", config.width, config.height, (int)config.format, (int)config.presentMode);
}

void porth_gpu_unconfigure(void) {
  if (!surface || !config.device) return;
  if (current) {
    wgpuTextureRelease(current);
    current = NULL;
    frame++;
    queued_frame++;
  }
  wgpuSurfaceUnconfigure(surface);
  config.device = NULL;
}

WGPUTexture porth_gpu_current_texture(void) {
  if (current || !surface || !config.device) return current;
  WGPUSurfaceTexture got = { 0 };
  // Metal sleeps here until the display lets go of a drawable, vsync or not
  const Uint64 asked = SDL_GetTicksNS();
  wgpuSurfaceGetCurrentTexture(surface, &got);
  waited += (double)(SDL_GetTicksNS() - asked) / 1e6;
  if (got.status != WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal && got.status != WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal) {
    // the window changed under the surface: once more against what it is now
    if (got.texture) wgpuTextureRelease(got.texture);
    wgpuSurfaceConfigure(surface, &config);
    got = (WGPUSurfaceTexture){ 0 };
    wgpuSurfaceGetCurrentTexture(surface, &got);
  }
  return current = got.texture;
}

// while the thread runs: the frame's texture is a proxy the thread fills when it gets to it. A few proxies taken in
// turn, never given back: the page may hold last frame's after it was presented, as it may Dawn's own
static void *frame_proxies[4];
static unsigned frame_proxy_turn, proxy_frame;
static void *frame_proxy;
static void acquire_run(void *p) { porth_gpuq_fill(*(void **)p, porth_gpu_current_texture()); }
WGPUTexture porth_gpu_current_texture_queued(void) {
  if (!surface || !config.device) return NULL;
  if (frame_proxy && proxy_frame == queued_frame) return frame_proxy;
  void **slot = &frame_proxies[frame_proxy_turn++ & 3];
  if (!*slot) *slot = porth_gpuq_proxy();
  void **a = porth_gpuq_reserve(sizeof *a, 0, acquire_run, NULL);
  *a = *slot;
  porth_gpuq_commit();
  frame_proxy = *slot;
  proxy_frame = queued_frame;
  return frame_proxy;
}

unsigned porth_gpu_frame(void) { return porth_gpuq_on ? queued_frame : frame; }
// the thread waits for the display, not the page's thread, whose script time this is taken from
double porth_gpu_waited(void) { return porth_gpuq_on ? 0 : waited; }

// --- descriptors

static char *strings[64];

void porth_gpu_string(int slot, char *owned) {
  if (slot < 0 || slot >= 64) {
    free(owned);
    return;
  }
  free(strings[slot]);
  strings[slot] = owned;
}

static WGPUStringView text(double slot) {
  if (slot < 0 || slot >= 64 || !strings[(int)slot]) return (WGPUStringView){ NULL, WGPU_STRLEN };
  return (WGPUStringView){ strings[(int)slot], WGPU_STRLEN };
}

// memory for one descriptor's arrays
static void *scratch[256];
static int scratch_count;
static void *temp(size_t count, size_t size) {
  void *p = calloc(count ? count : 1, size);
  if (scratch_count < 256) scratch[scratch_count++] = p;
  return p;
}
static void temp_free(void) {
  while (scratch_count > 0) free(scratch[--scratch_count]);
}

#define NUM(s) (*(s)++)
#define U32(s) ((uint32_t)NUM(s))
#define U64(s) ((uint64_t)NUM(s))
#define PTR(s) porth_gpuq_real((void *)(uintptr_t)NUM(s))
// -1 where the page left a count or index out
#define U32_OR(s, undefined) (*(s) < 0 ? ((s)++, (uint32_t)(undefined)) : U32(s))

// count, then per entry: binding, visibility, array size, kind and its fields
// kinds: 1 buffer (type, dynamic offset, min size), 2 sampler (type), 3 texture (sample type, view dimension,
// multisampled), 4 storage texture (access, format, view dimension)
WGPUBindGroupLayout porth_gpu_bind_group_layout(WGPUDevice device, const double *s) {
  const size_t count = (size_t)NUM(s);
  WGPUBindGroupLayoutEntry *entries = temp(count, sizeof(*entries));
  for (size_t i = 0; i < count; i++) {
    WGPUBindGroupLayoutEntry *e = &entries[i];
    e->binding = U32(s);
    e->visibility = (WGPUShaderStage)NUM(s);
    e->bindingArraySize = U32(s);
    const int kind = (int)NUM(s);
    if (kind == 1) {
      e->buffer.type = (WGPUBufferBindingType)NUM(s);
      e->buffer.hasDynamicOffset = (WGPUBool)NUM(s);
      e->buffer.minBindingSize = U64(s);
    } else if (kind == 2) {
      e->sampler.type = (WGPUSamplerBindingType)NUM(s);
    } else if (kind == 3) {
      e->texture.sampleType = (WGPUTextureSampleType)NUM(s);
      e->texture.viewDimension = (WGPUTextureViewDimension)NUM(s);
      e->texture.multisampled = (WGPUBool)NUM(s);
    } else if (kind == 4) {
      e->storageTexture.access = (WGPUStorageTextureAccess)NUM(s);
      e->storageTexture.format = (WGPUTextureFormat)NUM(s);
      e->storageTexture.viewDimension = (WGPUTextureViewDimension)NUM(s);
    }
  }
  const WGPUBindGroupLayout out = wgpuDeviceCreateBindGroupLayout(device, &(WGPUBindGroupLayoutDescriptor){ .entryCount = count, .entries = entries });
  temp_free();
  return out;
}

// count, then the bind group layouts
WGPUPipelineLayout porth_gpu_pipeline_layout(WGPUDevice device, const double *s) {
  const size_t count = (size_t)NUM(s);
  WGPUBindGroupLayout *layouts = temp(count, sizeof(*layouts));
  for (size_t i = 0; i < count; i++) layouts[i] = PTR(s);
  const WGPUPipelineLayout out = wgpuDeviceCreatePipelineLayout(device, &(WGPUPipelineLayoutDescriptor){ .bindGroupLayoutCount = count, .bindGroupLayouts = layouts });
  temp_free();
  return out;
}

// layout, count, then per entry: binding, kind (1 buffer, 2 sampler, 3 texture view), resource, offset, size (-1 the rest)
WGPUBindGroup porth_gpu_bind_group(WGPUDevice device, const double *s) {
  const WGPUBindGroupLayout layout = PTR(s);
  const size_t count = (size_t)NUM(s);
  WGPUBindGroupEntry *entries = temp(count, sizeof(*entries));
  for (size_t i = 0; i < count; i++) {
    WGPUBindGroupEntry *e = &entries[i];
    e->binding = U32(s);
    const int kind = (int)NUM(s);
    void *resource = PTR(s);
    e->offset = U64(s);
    const double size = NUM(s);
    e->size = size < 0 ? WGPU_WHOLE_SIZE : (uint64_t)size;
    if (kind == 1) e->buffer = resource;
      else if (kind == 2) e->sampler = resource;
      else e->textureView = resource;
  }
  const WGPUBindGroup out = wgpuDeviceCreateBindGroup(device, &(WGPUBindGroupDescriptor){ .layout = layout, .entryCount = count, .entries = entries });
  temp_free();
  return out;
}

WGPUShaderModule porth_gpu_shader_module(WGPUDevice device, const char *code) {
  WGPUShaderSourceWGSL source = { .chain = { .sType = WGPUSType_ShaderSourceWGSL }, .code = { code, WGPU_STRLEN } };
  return wgpuDeviceCreateShaderModule(device, &(WGPUShaderModuleDescriptor){ .nextInChain = &source.chain });
}

// count, then (key string, value) pairs
static const double *read_constants(const double *s, size_t *count, WGPUConstantEntry const **out) {
  *count = (size_t)NUM(s);
  WGPUConstantEntry *entries = temp(*count, sizeof(*entries));
  for (size_t i = 0; i < *count; i++) {
    entries[i].key = text(NUM(s));
    entries[i].value = NUM(s);
  }
  *out = entries;
  return s;
}

static const double *read_stencil_face(const double *s, WGPUStencilFaceState *face) {
  face->compare = (WGPUCompareFunction)NUM(s);
  face->failOp = (WGPUStencilOperation)NUM(s);
  face->depthFailOp = (WGPUStencilOperation)NUM(s);
  face->passOp = (WGPUStencilOperation)NUM(s);
  return s;
}

static const double *read_blend(const double *s, WGPUBlendComponent *c) {
  c->operation = (WGPUBlendOperation)NUM(s);
  c->srcFactor = (WGPUBlendFactor)NUM(s);
  c->dstFactor = (WGPUBlendFactor)NUM(s);
  return s;
}

// layout (0 auto)
// vertex: module, entry point string, constants, buffer count, per buffer: used, stride, step mode, attribute
//   count, per attribute: format, offset, location
// primitive: topology, strip index format, front face, cull mode, unclipped depth
// depth stencil: present, then format, depth write (2 unset), depth compare, front and back faces, read mask,
//   write mask, bias, slope scale, clamp
// multisample: count, mask, alpha to coverage
// fragment: present, then module, entry point string, constants, target count, per target: format (0 none),
//   write mask, blend present, then color and alpha components
WGPURenderPipeline porth_gpu_render_pipeline(WGPUDevice device, const double *s) {
  WGPURenderPipelineDescriptor d = { 0 };
  d.layout = PTR(s);
  d.vertex.module = PTR(s);
  d.vertex.entryPoint = text(NUM(s));
  s = read_constants(s, &d.vertex.constantCount, &d.vertex.constants);
  d.vertex.bufferCount = (size_t)NUM(s);
  WGPUVertexBufferLayout *buffers = temp(d.vertex.bufferCount, sizeof(*buffers));
  d.vertex.buffers = buffers;
  for (size_t i = 0; i < d.vertex.bufferCount; i++) {
    if (NUM(s) == 0) continue;
    buffers[i].arrayStride = U64(s);
    buffers[i].stepMode = (WGPUVertexStepMode)NUM(s);
    buffers[i].attributeCount = (size_t)NUM(s);
    WGPUVertexAttribute *attributes = temp(buffers[i].attributeCount, sizeof(*attributes));
    buffers[i].attributes = attributes;
    for (size_t j = 0; j < buffers[i].attributeCount; j++) {
      attributes[j].format = (WGPUVertexFormat)NUM(s);
      attributes[j].offset = U64(s);
      attributes[j].shaderLocation = U32(s);
    }
  }

  d.primitive.topology = (WGPUPrimitiveTopology)NUM(s);
  d.primitive.stripIndexFormat = (WGPUIndexFormat)NUM(s);
  d.primitive.frontFace = (WGPUFrontFace)NUM(s);
  d.primitive.cullMode = (WGPUCullMode)NUM(s);
  d.primitive.unclippedDepth = (WGPUBool)NUM(s);

  WGPUDepthStencilState depth = { 0 };
  if (NUM(s) != 0) {
    depth.format = (WGPUTextureFormat)NUM(s);
    depth.depthWriteEnabled = (WGPUOptionalBool)NUM(s);
    depth.depthCompare = (WGPUCompareFunction)NUM(s);
    s = read_stencil_face(s, &depth.stencilFront);
    s = read_stencil_face(s, &depth.stencilBack);
    depth.stencilReadMask = U32(s);
    depth.stencilWriteMask = U32(s);
    depth.depthBias = (int32_t)NUM(s);
    depth.depthBiasSlopeScale = (float)NUM(s);
    depth.depthBiasClamp = (float)NUM(s);
    d.depthStencil = &depth;
  }

  d.multisample.count = U32(s);
  d.multisample.mask = U32(s);
  d.multisample.alphaToCoverageEnabled = (WGPUBool)NUM(s);

  WGPUFragmentState fragment = { 0 };
  if (NUM(s) != 0) {
    fragment.module = PTR(s);
    fragment.entryPoint = text(NUM(s));
    s = read_constants(s, &fragment.constantCount, &fragment.constants);
    fragment.targetCount = (size_t)NUM(s);
    WGPUColorTargetState *targets = temp(fragment.targetCount, sizeof(*targets));
    fragment.targets = targets;
    for (size_t i = 0; i < fragment.targetCount; i++) {
      targets[i].format = (WGPUTextureFormat)NUM(s);
      targets[i].writeMask = (WGPUColorWriteMask)NUM(s);
      if (NUM(s) != 0) {
        WGPUBlendState *blend = temp(1, sizeof(*blend));
        s = read_blend(s, &blend->color);
        s = read_blend(s, &blend->alpha);
        targets[i].blend = blend;
      }
    }
    d.fragment = &fragment;
  }
  const WGPURenderPipeline out = wgpuDeviceCreateRenderPipeline(device, &d);
  temp_free();
  return out;
}

// layout (0 auto), module, entry point string, constants
WGPUComputePipeline porth_gpu_compute_pipeline(WGPUDevice device, const double *s) {
  WGPUComputePipelineDescriptor d = { 0 };
  d.layout = PTR(s);
  d.compute.module = PTR(s);
  d.compute.entryPoint = text(NUM(s));
  s = read_constants(s, &d.compute.constantCount, &d.compute.constants);
  const WGPUComputePipeline out = wgpuDeviceCreateComputePipeline(device, &d);
  temp_free();
  return out;
}

// usage, dimension, width, height, depth or layers, format, mip levels, samples, view format count and formats
WGPUTexture porth_gpu_texture(WGPUDevice device, const double *s) {
  WGPUTextureDescriptor d = { 0 };
  d.usage = (WGPUTextureUsage)NUM(s);
  d.dimension = (WGPUTextureDimension)NUM(s);
  d.size.width = U32(s);
  d.size.height = U32(s);
  d.size.depthOrArrayLayers = U32(s);
  d.format = (WGPUTextureFormat)NUM(s);
  d.mipLevelCount = U32(s);
  d.sampleCount = U32(s);
  d.viewFormatCount = (size_t)NUM(s);
  WGPUTextureFormat *formats = temp(d.viewFormatCount, sizeof(*formats));
  for (size_t i = 0; i < d.viewFormatCount; i++) formats[i] = (WGPUTextureFormat)NUM(s);
  d.viewFormats = formats;
  const WGPUTexture out = wgpuDeviceCreateTexture(device, &d);
  temp_free();
  return out;
}

// color count, per attachment: view (0 none), depth slice (-1 none), resolve target, load op, store op, r, g, b, a
// depth stencil: present, then view, depth load and store ops, depth clear (NaN unset), depth read only, stencil
//   load and store ops, stencil clear, stencil read only
// occlusion query set, then timestamps: present, query set, beginning index, end index (-1 none)
// how many numbers the descriptor below is, to copy it into a queued command
size_t porth_gpu_render_pass_length(const double *s) {
  const double *at = s;
  size_t colors = (size_t)*at++;
  if (colors > 8) colors = 8;
  at += 9 * colors;
  if (*at++ != 0) at += 9;
  at++;
  if (*at++ != 0) at += 3;
  return (size_t)(at - s);
}

WGPURenderPassEncoder porth_gpu_render_pass(WGPUCommandEncoder encoder, const double *s) {
  WGPURenderPassColorAttachment colors[8];
  WGPURenderPassDescriptor d = { 0 };
  d.colorAttachmentCount = (size_t)NUM(s);
  if (d.colorAttachmentCount > 8) d.colorAttachmentCount = 8;
  d.colorAttachments = colors;
  for (size_t i = 0; i < d.colorAttachmentCount; i++) {
    WGPURenderPassColorAttachment *c = &colors[i];
    c->nextInChain = NULL;
    c->view = PTR(s);
    c->depthSlice = U32_OR(s, WGPU_DEPTH_SLICE_UNDEFINED);
    c->resolveTarget = PTR(s);
    c->loadOp = (WGPULoadOp)NUM(s);
    c->storeOp = (WGPUStoreOp)NUM(s);
    c->clearValue.r = NUM(s);
    c->clearValue.g = NUM(s);
    c->clearValue.b = NUM(s);
    c->clearValue.a = NUM(s);
  }
  WGPURenderPassDepthStencilAttachment depth = { 0 };
  if (NUM(s) != 0) {
    depth.view = PTR(s);
    depth.depthLoadOp = (WGPULoadOp)NUM(s);
    depth.depthStoreOp = (WGPUStoreOp)NUM(s);
    depth.depthClearValue = (float)NUM(s);
    depth.depthReadOnly = (WGPUBool)NUM(s);
    depth.stencilLoadOp = (WGPULoadOp)NUM(s);
    depth.stencilStoreOp = (WGPUStoreOp)NUM(s);
    depth.stencilClearValue = U32(s);
    depth.stencilReadOnly = (WGPUBool)NUM(s);
    d.depthStencilAttachment = &depth;
  }
  d.occlusionQuerySet = PTR(s);
  WGPUPassTimestampWrites timestamps = { 0 };
  if (NUM(s) != 0) {
    timestamps.querySet = PTR(s);
    timestamps.beginningOfPassWriteIndex = U32_OR(s, WGPU_QUERY_SET_INDEX_UNDEFINED);
    timestamps.endOfPassWriteIndex = U32_OR(s, WGPU_QUERY_SET_INDEX_UNDEFINED);
    d.timestampWrites = &timestamps;
  }
  return wgpuCommandEncoderBeginRenderPass(encoder, &d);
}

// depth stencil format, samples, depth read only, stencil read only, color format count and formats
WGPURenderBundleEncoder porth_gpu_bundle_encoder(WGPUDevice device, const double *s) {
  WGPUTextureFormat formats[8];
  WGPURenderBundleEncoderDescriptor d = { 0 };
  d.depthStencilFormat = (WGPUTextureFormat)NUM(s);
  d.sampleCount = U32(s);
  d.depthReadOnly = (WGPUBool)NUM(s);
  d.stencilReadOnly = (WGPUBool)NUM(s);
  d.colorFormatCount = (size_t)NUM(s);
  if (d.colorFormatCount > 8) d.colorFormatCount = 8;
  for (size_t i = 0; i < d.colorFormatCount; i++) formats[i] = (WGPUTextureFormat)NUM(s);
  d.colorFormats = formats;
  return wgpuDeviceCreateRenderBundleEncoder(device, &d);
}

// --- images

static uint16_t half(float v) {
  // values here are 0..1: no infinities, no negatives
  if (v <= 0) return 0;
  int e = 0;
  const float m = frexpf(v, &e);
  if (e < -13) return 0;
  return (uint16_t)(((e + 14) << 10) | ((int)((m * 2 - 1) * 1024 + 0.5f) & 0x3ff));
}

void porth_gpu_copy_image(WGPUQueue queue, const uint8_t *rgba, int sw, int sh, int sx, int sy, int flip, int premultiply,
    WGPUTexture texture, int mip, int dx, int dy, int dz, int w, int h) {
  if (w > sw - sx) w = sw - sx;
  if (h > sh - sy) h = sh - sy;
  if (w <= 0 || h <= 0 || !rgba) return;
  const WGPUTextureFormat format = wgpuTextureGetFormat(texture);
  const int bgra = format == WGPUTextureFormat_BGRA8Unorm || format == WGPUTextureFormat_BGRA8UnormSrgb;
  const int wide = format == WGPUTextureFormat_RGBA16Float;
  if (!bgra && !wide && format != WGPUTextureFormat_RGBA8Unorm && format != WGPUTextureFormat_RGBA8UnormSrgb) {
    fprintf(stderr, "porth: copyExternalImageToTexture into texture format %d is not supported\n", (int)format);
    return;
  }
  const size_t texel = wide ? 8 : 4;
  uint8_t *out = malloc((size_t)w * h * texel);
  for (int y = 0; y < h; y++) {
    const uint8_t *p = rgba + ((size_t)(flip ? sy + h - 1 - y : sy + y) * sw + sx) * 4;
    uint8_t *o = out + (size_t)y * w * texel;
    for (int x = 0; x < w; x++, p += 4, o += texel) {
      const uint32_t a = premultiply ? p[3] : 255;
      const uint8_t r = (uint8_t)((p[0] * a + 127) / 255), g = (uint8_t)((p[1] * a + 127) / 255), b = (uint8_t)((p[2] * a + 127) / 255);
      if (wide) {
        const uint16_t texels[4] = { half(r / 255.0f), half(g / 255.0f), half(b / 255.0f), half(p[3] / 255.0f) };
        memcpy(o, texels, 8);
      } else {
        o[0] = bgra ? b : r;
        o[1] = g;
        o[2] = bgra ? r : b;
        o[3] = p[3];
      }
    }
  }
  wgpuQueueWriteTexture(queue,
    &(WGPUTexelCopyTextureInfo){ .texture = texture, .mipLevel = (uint32_t)mip, .origin = { (uint32_t)dx, (uint32_t)dy, (uint32_t)dz }, .aspect = WGPUTextureAspect_All },
    out, (size_t)w * h * texel,
    &(WGPUTexelCopyBufferLayout){ .bytesPerRow = (uint32_t)((size_t)w * texel), .rowsPerImage = (uint32_t)h },
    &(WGPUExtent3D){ (uint32_t)w, (uint32_t)h, 1 });
  free(out);
}
