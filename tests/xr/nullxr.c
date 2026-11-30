// A headset that isn't there: an OpenXR runtime for Direct3D 11 with a fixed head and no display, to run a
// session against on a machine with no headset. What it is handed is checked the way a compositor reads it.
//   NULLXR_ADAPTER=n   the headset is on DXGI adapter n (default 0)
//   NULLXR_DUMP=file   the image of frame NULLXR_DUMP_AT (default 10) is written there as a PPM, first row on top
//   NULLXR_TYPED=1     swapchain images are made in the format asked for, not typeless
#define COBJMACROS
#include <windows.h>
#include <d3d11.h>
#include <dxgi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define XR_USE_GRAPHICS_API_D3D11
#include <openxr/openxr.h>
#include <openxr/openxr_platform.h>
#include <openxr/openxr_loader_negotiation.h>

#define EYE_W 1024
#define EYE_H 1024
#define IMAGES 3
#define EYE_HEIGHT 1.6f

static const GUID iid_factory = { 0x770aae78, 0xf26f, 0x4dba, { 0xa8, 0x29, 0x25, 0x3c, 0x83, 0xd1, 0xb3, 0x87 } };

static int instance_token, session_token, swapchain_token;
static ID3D11Device *device;
static ID3D11Texture2D *images[IMAGES];
static unsigned chain_w, chain_h;
static int acquired = -1, last_released = -1, next_image;
static int running, exiting;
static XrSessionState pending[8];
static int pending_count;
static long frames;
static LARGE_INTEGER frequency, next_frame;

typedef struct { XrReferenceSpaceType type; XrVector3f offset; } space;

static void say(const char *what) {
  if (getenv("NULLXR_DEBUG")) fprintf(stderr, "nullxr: %s\n", what);
}

static void push(XrSessionState state) {
  if (pending_count < 8) pending[pending_count++] = state;
}

static XrTime now(void) {
  LARGE_INTEGER t;
  QueryPerformanceCounter(&t);
  return (XrTime)((double)t.QuadPart * 1e9 / (double)frequency.QuadPart);
}

static XRAPI_ATTR XrResult XRAPI_CALL EnumerateInstanceExtensionProperties(const char *layer, uint32_t capacity, uint32_t *count, XrExtensionProperties *out) {
  (void)layer;
  *count = 1;
  if (capacity == 0) return XR_SUCCESS;
  strcpy(out[0].extensionName, XR_KHR_D3D11_ENABLE_EXTENSION_NAME);
  out[0].extensionVersion = 9;
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL CreateInstance(const XrInstanceCreateInfo *info, XrInstance *instance) {
  for (uint32_t i = 0; i < info->enabledExtensionCount; i++)
    if (strcmp(info->enabledExtensionNames[i], XR_KHR_D3D11_ENABLE_EXTENSION_NAME)) return XR_ERROR_EXTENSION_NOT_PRESENT;
  QueryPerformanceFrequency(&frequency);
  *instance = (XrInstance)&instance_token;
  say("instance created");
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL DestroyInstance(XrInstance instance) { (void)instance; return XR_SUCCESS; }

static XRAPI_ATTR XrResult XRAPI_CALL GetInstanceProperties(XrInstance instance, XrInstanceProperties *out) {
  (void)instance;
  out->runtimeVersion = XR_MAKE_VERSION(0, 1, 0);
  strcpy(out->runtimeName, "nullxr");
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL GetSystem(XrInstance instance, const XrSystemGetInfo *info, XrSystemId *system) {
  (void)instance;
  if (info->formFactor != XR_FORM_FACTOR_HEAD_MOUNTED_DISPLAY) return XR_ERROR_FORM_FACTOR_UNSUPPORTED;
  *system = 1;
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL EnumerateViewConfigurationViews(XrInstance instance, XrSystemId system, XrViewConfigurationType type, uint32_t capacity, uint32_t *count, XrViewConfigurationView *out) {
  (void)instance; (void)system;
  if (type != XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO) return XR_ERROR_VIEW_CONFIGURATION_TYPE_UNSUPPORTED;
  *count = 2;
  if (capacity == 0) return XR_SUCCESS;
  if (capacity < 2) return XR_ERROR_SIZE_INSUFFICIENT;
  for (int i = 0; i < 2; i++) {
    out[i].recommendedImageRectWidth = EYE_W;
    out[i].maxImageRectWidth = EYE_W * 2;
    out[i].recommendedImageRectHeight = EYE_H;
    out[i].maxImageRectHeight = EYE_H * 2;
    out[i].recommendedSwapchainSampleCount = out[i].maxSwapchainSampleCount = 1;
  }
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL EnumerateEnvironmentBlendModes(XrInstance instance, XrSystemId system, XrViewConfigurationType type, uint32_t capacity, uint32_t *count, XrEnvironmentBlendMode *out) {
  (void)instance; (void)system; (void)type;
  *count = 1;
  if (capacity == 0) return XR_SUCCESS;
  out[0] = XR_ENVIRONMENT_BLEND_MODE_OPAQUE;
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL GetD3D11GraphicsRequirementsKHR(XrInstance instance, XrSystemId system, XrGraphicsRequirementsD3D11KHR *out) {
  (void)instance; (void)system;
  const char *which = getenv("NULLXR_ADAPTER");
  IDXGIFactory1 *factory = NULL;
  IDXGIAdapter *adapter = NULL;
  DXGI_ADAPTER_DESC about;
  if (FAILED(CreateDXGIFactory1(&iid_factory, (void **)&factory))) return XR_ERROR_RUNTIME_FAILURE;
  const HRESULT found = IDXGIFactory1_EnumAdapters(factory, which ? atoi(which) : 0, &adapter);
  if (SUCCEEDED(found)) {
    IDXGIAdapter_GetDesc(adapter, &about);
    out->adapterLuid = about.AdapterLuid;
    if (getenv("NULLXR_DEBUG")) fprintf(stderr, "nullxr: the headset is on %ls\n", about.Description);
    IDXGIAdapter_Release(adapter);
  }
  IDXGIFactory1_Release(factory);
  out->minFeatureLevel = D3D_FEATURE_LEVEL_11_0;
  return SUCCEEDED(found) ? XR_SUCCESS : XR_ERROR_RUNTIME_FAILURE;
}

static XRAPI_ATTR XrResult XRAPI_CALL CreateSession(XrInstance instance, const XrSessionCreateInfo *info, XrSession *session) {
  (void)instance;
  const XrGraphicsBindingD3D11KHR *binding = info->next;
  if (!binding || binding->type != XR_TYPE_GRAPHICS_BINDING_D3D11_KHR || !binding->device) return XR_ERROR_GRAPHICS_DEVICE_INVALID;
  device = binding->device;
  ID3D11Device_AddRef(device);
  *session = (XrSession)&session_token;
  running = exiting = 0;
  pending_count = 0;
  frames = 0;
  push(XR_SESSION_STATE_IDLE);
  push(XR_SESSION_STATE_READY);
  say("session created");
  return XR_SUCCESS;
}

static void drop_images(void) {
  for (int i = 0; i < IMAGES; i++) {
    if (images[i]) ID3D11Texture2D_Release(images[i]);
    images[i] = NULL;
  }
}

static XRAPI_ATTR XrResult XRAPI_CALL DestroySession(XrSession session) {
  (void)session;
  drop_images();
  if (device) ID3D11Device_Release(device);
  device = NULL;
  say("session destroyed");
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL EnumerateReferenceSpaces(XrSession session, uint32_t capacity, uint32_t *count, XrReferenceSpaceType *out) {
  (void)session;
  *count = 3;
  if (capacity == 0) return XR_SUCCESS;
  if (capacity < 3) return XR_ERROR_SIZE_INSUFFICIENT;
  out[0] = XR_REFERENCE_SPACE_TYPE_VIEW;
  out[1] = XR_REFERENCE_SPACE_TYPE_LOCAL;
  out[2] = XR_REFERENCE_SPACE_TYPE_STAGE;
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL CreateReferenceSpace(XrSession session, const XrReferenceSpaceCreateInfo *info, XrSpace *out) {
  (void)session;
  if (info->referenceSpaceType < XR_REFERENCE_SPACE_TYPE_VIEW || info->referenceSpaceType > XR_REFERENCE_SPACE_TYPE_STAGE) return XR_ERROR_REFERENCE_SPACE_UNSUPPORTED;
  space *s = malloc(sizeof(space));
  s->type = info->referenceSpaceType;
  s->offset = info->poseInReferenceSpace.position;
  *out = (XrSpace)s;
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL DestroySpace(XrSpace s) { free((void *)s); return XR_SUCCESS; }

// where a space's origin is in the room, whose floor is y 0. The head never moves, and nothing is ever turned
static XrVector3f origin(const space *s) {
  const float base = s->type == XR_REFERENCE_SPACE_TYPE_STAGE ? 0 : EYE_HEIGHT;
  return (XrVector3f){ s->offset.x, base + s->offset.y, s->offset.z };
}

static XRAPI_ATTR XrResult XRAPI_CALL LocateSpace(XrSpace s, XrSpace base, XrTime time, XrSpaceLocation *out) {
  (void)time;
  const XrVector3f a = origin((const space *)s), b = origin((const space *)base);
  out->locationFlags = XR_SPACE_LOCATION_ORIENTATION_VALID_BIT | XR_SPACE_LOCATION_POSITION_VALID_BIT | XR_SPACE_LOCATION_ORIENTATION_TRACKED_BIT | XR_SPACE_LOCATION_POSITION_TRACKED_BIT;
  out->pose.orientation = (XrQuaternionf){ 0, 0, 0, 1 };
  out->pose.position = (XrVector3f){ a.x - b.x, a.y - b.y, a.z - b.z };
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL LocateViews(XrSession session, const XrViewLocateInfo *info, XrViewState *state, uint32_t capacity, uint32_t *count, XrView *out) {
  (void)session;
  *count = 2;
  if (capacity == 0) return XR_SUCCESS;
  if (capacity < 2) return XR_ERROR_SIZE_INSUFFICIENT;
  const XrVector3f b = origin((const space *)info->space);
  state->viewStateFlags = XR_VIEW_STATE_ORIENTATION_VALID_BIT | XR_VIEW_STATE_POSITION_VALID_BIT | XR_VIEW_STATE_ORIENTATION_TRACKED_BIT | XR_VIEW_STATE_POSITION_TRACKED_BIT;
  for (int i = 0; i < 2; i++) {
    out[i].pose.orientation = (XrQuaternionf){ 0, 0, 0, 1 };
    out[i].pose.position = (XrVector3f){ (i ? 0.032f : -0.032f) - b.x, EYE_HEIGHT - b.y, -b.z };
    out[i].fov = (XrFovf){ -0.785398f, 0.785398f, 0.785398f, -0.785398f };
  }
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL EnumerateSwapchainFormats(XrSession session, uint32_t capacity, uint32_t *count, int64_t *out) {
  (void)session;
  *count = 2;
  if (capacity == 0) return XR_SUCCESS;
  if (capacity < 2) return XR_ERROR_SIZE_INSUFFICIENT;
  out[0] = DXGI_FORMAT_R8G8B8A8_UNORM_SRGB;
  out[1] = DXGI_FORMAT_R8G8B8A8_UNORM;
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL CreateSwapchain(XrSession session, const XrSwapchainCreateInfo *info, XrSwapchain *out) {
  (void)session;
  if (info->format != DXGI_FORMAT_R8G8B8A8_UNORM_SRGB && info->format != DXGI_FORMAT_R8G8B8A8_UNORM) return XR_ERROR_SWAPCHAIN_FORMAT_UNSUPPORTED;
  D3D11_TEXTURE2D_DESC about = { 0 };
  about.Width = chain_w = info->width;
  about.Height = chain_h = info->height;
  about.MipLevels = about.ArraySize = 1;
  about.Format = getenv("NULLXR_TYPED") ? (DXGI_FORMAT)info->format : DXGI_FORMAT_R8G8B8A8_TYPELESS;
  about.SampleDesc.Count = 1;
  about.BindFlags = D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
  for (int i = 0; i < IMAGES; i++)
    if (FAILED(ID3D11Device_CreateTexture2D(device, &about, NULL, &images[i]))) return XR_ERROR_RUNTIME_FAILURE;
  acquired = last_released = -1;
  next_image = 0;
  *out = (XrSwapchain)&swapchain_token;
  say("swapchain created");
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL DestroySwapchain(XrSwapchain chain) { (void)chain; drop_images(); return XR_SUCCESS; }

static XRAPI_ATTR XrResult XRAPI_CALL EnumerateSwapchainImages(XrSwapchain chain, uint32_t capacity, uint32_t *count, XrSwapchainImageBaseHeader *out) {
  (void)chain;
  *count = IMAGES;
  if (capacity == 0) return XR_SUCCESS;
  if (capacity < IMAGES) return XR_ERROR_SIZE_INSUFFICIENT;
  XrSwapchainImageD3D11KHR *list = (XrSwapchainImageD3D11KHR *)out;
  for (int i = 0; i < IMAGES; i++) {
    if (list[i].type != XR_TYPE_SWAPCHAIN_IMAGE_D3D11_KHR) return XR_ERROR_VALIDATION_FAILURE;
    list[i].texture = images[i];
  }
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL AcquireSwapchainImage(XrSwapchain chain, const XrSwapchainImageAcquireInfo *info, uint32_t *index) {
  (void)chain; (void)info;
  if (acquired >= 0) return XR_ERROR_CALL_ORDER_INVALID;
  *index = acquired = next_image;
  next_image = (next_image + 1) % IMAGES;
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL WaitSwapchainImage(XrSwapchain chain, const XrSwapchainImageWaitInfo *info) {
  (void)chain; (void)info;
  return acquired >= 0 ? XR_SUCCESS : XR_ERROR_CALL_ORDER_INVALID;
}

static XRAPI_ATTR XrResult XRAPI_CALL ReleaseSwapchainImage(XrSwapchain chain, const XrSwapchainImageReleaseInfo *info) {
  (void)chain; (void)info;
  if (acquired < 0) return XR_ERROR_CALL_ORDER_INVALID;
  last_released = acquired;
  acquired = -1;
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL PollEvent(XrInstance instance, XrEventDataBuffer *out) {
  (void)instance;
  if (pending_count == 0) return XR_EVENT_UNAVAILABLE;
  XrEventDataSessionStateChanged *event = (XrEventDataSessionStateChanged *)out;
  event->type = XR_TYPE_EVENT_DATA_SESSION_STATE_CHANGED;
  event->next = NULL;
  event->session = (XrSession)&session_token;
  event->state = pending[0];
  event->time = now();
  memmove(pending, pending + 1, --pending_count * sizeof(pending[0]));
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL BeginSession(XrSession session, const XrSessionBeginInfo *info) {
  (void)session;
  if (info->primaryViewConfigurationType != XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO) return XR_ERROR_VIEW_CONFIGURATION_TYPE_UNSUPPORTED;
  running = 1;
  QueryPerformanceCounter(&next_frame);
  push(XR_SESSION_STATE_SYNCHRONIZED);
  push(XR_SESSION_STATE_VISIBLE);
  push(XR_SESSION_STATE_FOCUSED);
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL RequestExitSession(XrSession session) {
  (void)session;
  if (!running) return XR_ERROR_SESSION_NOT_RUNNING;
  if (!exiting) {
    exiting = 1;
    push(XR_SESSION_STATE_VISIBLE);
    push(XR_SESSION_STATE_SYNCHRONIZED);
    push(XR_SESSION_STATE_STOPPING);
  }
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL EndSession(XrSession session) {
  (void)session;
  if (!running) return XR_ERROR_SESSION_NOT_RUNNING;
  running = 0;
  push(XR_SESSION_STATE_IDLE);
  push(XR_SESSION_STATE_EXITING);
  return XR_SUCCESS;
}

// 90 frames a second
static XRAPI_ATTR XrResult XRAPI_CALL WaitFrame(XrSession session, const XrFrameWaitInfo *info, XrFrameState *out) {
  (void)session; (void)info;
  if (!running) return XR_ERROR_SESSION_NOT_RUNNING;
  LARGE_INTEGER t;
  QueryPerformanceCounter(&t);
  const LONGLONG period = frequency.QuadPart / 90;
  if (t.QuadPart < next_frame.QuadPart) Sleep((DWORD)((next_frame.QuadPart - t.QuadPart) * 1000 / frequency.QuadPart));
  QueryPerformanceCounter(&t);
  next_frame.QuadPart = (next_frame.QuadPart + period > t.QuadPart ? next_frame.QuadPart : t.QuadPart) + period;
  out->predictedDisplayTime = now() + 11111111;
  out->predictedDisplayPeriod = 11111111;
  out->shouldRender = XR_TRUE;
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL BeginFrame(XrSession session, const XrFrameBeginInfo *info) {
  (void)session; (void)info;
  return running ? XR_SUCCESS : XR_ERROR_SESSION_NOT_RUNNING;
}

// the released image as a compositor sees it: the texture's first row is the picture's top one
static void dump(const char *path, ID3D11Texture2D *image) {
  D3D11_TEXTURE2D_DESC about;
  ID3D11Texture2D_GetDesc(image, &about);
  about.BindFlags = 0;
  about.Usage = D3D11_USAGE_STAGING;
  about.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
  ID3D11Texture2D *staging = NULL;
  ID3D11DeviceContext *context = NULL;
  if (FAILED(ID3D11Device_CreateTexture2D(device, &about, NULL, &staging))) return;
  ID3D11Device_GetImmediateContext(device, &context);
  ID3D11DeviceContext_CopyResource(context, (ID3D11Resource *)staging, (ID3D11Resource *)image);
  D3D11_MAPPED_SUBRESOURCE mapped;
  if (SUCCEEDED(ID3D11DeviceContext_Map(context, (ID3D11Resource *)staging, 0, D3D11_MAP_READ, 0, &mapped))) {
    FILE *f = fopen(path, "wb");
    if (f) {
      fprintf(f, "P6\n%u %u\n255\n", about.Width, about.Height);
      for (unsigned y = 0; y < about.Height; y++) {
        const unsigned char *row = (const unsigned char *)mapped.pData + y * mapped.RowPitch;
        for (unsigned x = 0; x < about.Width; x++) fwrite(row + x * 4, 1, 3, f);
      }
      fclose(f);
    }
    ID3D11DeviceContext_Unmap(context, (ID3D11Resource *)staging, 0);
  }
  ID3D11DeviceContext_Release(context);
  ID3D11Texture2D_Release(staging);
}

static XRAPI_ATTR XrResult XRAPI_CALL EndFrame(XrSession session, const XrFrameEndInfo *info) {
  (void)session;
  if (!running) return XR_ERROR_SESSION_NOT_RUNNING;
  if (acquired >= 0) return XR_ERROR_CALL_ORDER_INVALID;
  if (info->environmentBlendMode != XR_ENVIRONMENT_BLEND_MODE_OPAQUE) return XR_ERROR_ENVIRONMENT_BLEND_MODE_UNSUPPORTED;
  if (info->layerCount > 0) {
    const XrCompositionLayerProjection *layer = (const XrCompositionLayerProjection *)info->layers[0];
    if (layer->type != XR_TYPE_COMPOSITION_LAYER_PROJECTION || layer->viewCount != 2 || !layer->space || last_released < 0) return XR_ERROR_LAYER_INVALID;
    for (int i = 0; i < 2; i++) {
      const XrRect2Di r = layer->views[i].subImage.imageRect;
      if (layer->views[i].subImage.swapchain != (XrSwapchain)&swapchain_token) return XR_ERROR_LAYER_INVALID;
      if (r.offset.x < 0 || r.offset.y < 0 || r.offset.x + r.extent.width > (int)chain_w || r.offset.y + r.extent.height > (int)chain_h) return XR_ERROR_SWAPCHAIN_RECT_INVALID;
    }
    frames++;
    const char *path = getenv("NULLXR_DUMP"), *at = getenv("NULLXR_DUMP_AT");
    if (path && frames == (at ? atol(at) : 10)) dump(path, images[last_released]);
  }
  return XR_SUCCESS;
}

static XRAPI_ATTR XrResult XRAPI_CALL GetInstanceProcAddr(XrInstance instance, const char *name, PFN_xrVoidFunction *function);

#define ENTRY(x) { "xr" #x, (PFN_xrVoidFunction)x }
static const struct { const char *name; PFN_xrVoidFunction function; } entries[] = {
  ENTRY(GetInstanceProcAddr), ENTRY(EnumerateInstanceExtensionProperties), ENTRY(CreateInstance), ENTRY(DestroyInstance),
  ENTRY(GetInstanceProperties), ENTRY(GetSystem), ENTRY(EnumerateViewConfigurationViews), ENTRY(EnumerateEnvironmentBlendModes),
  ENTRY(GetD3D11GraphicsRequirementsKHR), ENTRY(CreateSession), ENTRY(DestroySession), ENTRY(EnumerateReferenceSpaces),
  ENTRY(CreateReferenceSpace), ENTRY(DestroySpace), ENTRY(LocateSpace), ENTRY(LocateViews), ENTRY(EnumerateSwapchainFormats),
  ENTRY(CreateSwapchain), ENTRY(DestroySwapchain), ENTRY(EnumerateSwapchainImages), ENTRY(AcquireSwapchainImage),
  ENTRY(WaitSwapchainImage), ENTRY(ReleaseSwapchainImage), ENTRY(PollEvent), ENTRY(BeginSession), ENTRY(RequestExitSession),
  ENTRY(EndSession), ENTRY(WaitFrame), ENTRY(BeginFrame), ENTRY(EndFrame),
};

static XRAPI_ATTR XrResult XRAPI_CALL GetInstanceProcAddr(XrInstance instance, const char *name, PFN_xrVoidFunction *function) {
  (void)instance;
  for (size_t i = 0; i < sizeof(entries) / sizeof(entries[0]); i++) {
    if (!strcmp(entries[i].name, name)) {
      *function = entries[i].function;
      return XR_SUCCESS;
    }
  }
  *function = NULL;
  return XR_ERROR_FUNCTION_UNSUPPORTED;
}

__declspec(dllexport) XRAPI_ATTR XrResult XRAPI_CALL xrNegotiateLoaderRuntimeInterface(const XrNegotiateLoaderInfo *loader, XrNegotiateRuntimeRequest *request) {
  if (!loader || !request || loader->minInterfaceVersion > XR_CURRENT_LOADER_RUNTIME_VERSION || loader->maxInterfaceVersion < XR_CURRENT_LOADER_RUNTIME_VERSION) return XR_ERROR_INITIALIZATION_FAILED;
  request->runtimeInterfaceVersion = XR_CURRENT_LOADER_RUNTIME_VERSION;
  request->runtimeApiVersion = XR_CURRENT_API_VERSION;
  request->getInstanceProcAddr = GetInstanceProcAddr;
  return XR_SUCCESS;
}
