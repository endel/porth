// the GLES host of platform/porth_xr.zig: the context's device becomes the session's, the swapchain's images
// become framebuffers, and each frame the layer's framebuffer is copied into one
#include "porth_xr_gl.h"
#include "porth_xr.h"
#include "porth_gl.h"
#include "porth_glq.h"
#include <SDL3/SDL.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __APPLE__
#include <TargetConditionals.h>
#endif

#define MAX_IMAGES 8

static unsigned eye_width, eye_height;
static int image_count;
static GLuint image_fbo[MAX_IMAGES], image_texture[MAX_IMAGES];
// what the page draws into, and where a multisampled one is resolved before it can be copied upside down
static GLuint layer_fbo, layer_color, layer_depth, resolve_fbo, resolve_color;
static int layer_samples;

#if (defined(__APPLE__) && !TARGET_OS_IPHONE) || defined(_WIN32)
// ANGLE's EGL, by the names its headers give these
#define EGL_DEVICE_EXT 0x322C

static unsigned (*query_display)(void *display, int attribute, intptr_t *value);
static unsigned (*query_device)(void *device, int attribute, intptr_t *value);
static void *(*create_image)(void *display, void *context, unsigned target, void *buffer, const int *attributes);
static unsigned (*destroy_image)(void *display, void *image);
static void (*image_target_texture)(GLenum target, void *image);

static void *egl_image[MAX_IMAGES];

// the device ANGLE draws with, as `attribute` names it for one backend: NULL when the window draws with another
static void *angle_device(int attribute) {
  void *display = SDL_EGL_GetCurrentDisplay();
  query_display = (void *)SDL_EGL_GetProcAddress("eglQueryDisplayAttribEXT");
  query_device = (void *)SDL_EGL_GetProcAddress("eglQueryDeviceAttribEXT");
  create_image = (void *)SDL_EGL_GetProcAddress("eglCreateImageKHR");
  destroy_image = (void *)SDL_EGL_GetProcAddress("eglDestroyImageKHR");
  image_target_texture = (void *)SDL_GL_GetProcAddress("glEGLImageTargetTexture2DOES");
  intptr_t egl_device = 0, device = 0;
  if (!display || !query_display || !query_device || !create_image || !destroy_image || !image_target_texture) return NULL;
  if (!query_display(display, EGL_DEVICE_EXT, &egl_device) || !query_device((void *)egl_device, attribute, &device)) return NULL;
  return (void *)device;
}
#endif

#if defined(__APPLE__) && !TARGET_OS_IPHONE
#include <objc/message.h>
#include <objc/runtime.h>
#define XR_USE_GRAPHICS_API_METAL
#include <openxr/openxr.h>
#include <openxr/openxr_platform.h>

#define EGL_METAL_DEVICE_ANGLE 0x34A6
#define EGL_METAL_TEXTURE_ANGLE 0x34A7
// MTLPixelFormat
enum { RGBA8 = 70, RGBA8_SRGB = 71, BGRA8 = 80, BGRA8_SRGB = 81 };

static id queue;
static id image_view[MAX_IMAGES];

// PORTH_NAME: what the OpenXR runtime knows the program as
int porth_xr_gl_available(void) {
  // no runtime installed is no error here: the loader keeps its complaints unless someone is debugging
  if (!getenv("PORTH_DEBUG")) setenv("XR_LOADER_DEBUG", "none", 0);
  return porth_xr_init(PORTH_NAME, XR_KHR_METAL_ENABLE_EXTENSION_NAME);
}

// the session's graphics: ANGLE's own Metal device, and a queue of ours on it for the runtime to order its work by
static int begin_session(int mode) {
  void *device = angle_device(EGL_METAL_DEVICE_ANGLE);
  if (!device) {
    fprintf(stderr, "porth: xr: the window does not draw with Metal, which a headset here needs\n");
    return 0;
  }
  XrResult (*requirements)(XrInstance, XrSystemId, XrGraphicsRequirementsMetalKHR *) = porth_xr_function("xrGetMetalGraphicsRequirementsKHR");
  XrGraphicsRequirementsMetalKHR wants = { XR_TYPE_GRAPHICS_REQUIREMENTS_METAL_KHR };
  if (!requirements || XR_FAILED(requirements(porth_xr_instance(), porth_xr_system(), &wants))) return 0;
  if (wants.metalDevice != device) {
    fprintf(stderr, "porth: xr: the headset is on another GPU than the window\n");
    return 0;
  }
  if (!queue) queue = ((id (*)(id, SEL))objc_msgSend)((id)device, sel_registerName("newCommandQueue"));
  const XrGraphicsBindingMetalKHR binding = { XR_TYPE_GRAPHICS_BINDING_METAL_KHR, NULL, queue };
  return porth_xr_begin(mode, &binding);
}

// a page writes sRGB-encoded colour into an 8-bit buffer: the runtime is told the image is sRGB, and GL draws
// into a view of it that is not, so nothing is encoded twice
static int64_t pick_format(void) {
  int64_t formats[32];
  const int count = porth_xr_formats(formats, 32);
  static const int64_t wanted[] = { BGRA8_SRGB, RGBA8_SRGB, BGRA8, RGBA8 };
  for (int w = 0; w < 4; w++) for (int i = 0; i < count; i++) if (formats[i] == wanted[w]) return wanted[w];
  return 0;
}

static int wrap_images(int64_t format) {
  XrSwapchainImageMetalKHR images[MAX_IMAGES];
  for (int i = 0; i < image_count; i++) images[i] = (XrSwapchainImageMetalKHR){ XR_TYPE_SWAPCHAIN_IMAGE_METAL_KHR };
  if (!porth_xr_images(images, image_count)) return 0;
  const unsigned long linear = format == BGRA8_SRGB ? BGRA8 : format == RGBA8_SRGB ? RGBA8 : (unsigned long)format;
  void *display = SDL_EGL_GetCurrentDisplay();
  glGenTextures(image_count, image_texture);
  glGenFramebuffers(image_count, image_fbo);
  for (int i = 0; i < image_count; i++) {
    image_view[i] = ((id (*)(id, SEL, unsigned long))objc_msgSend)((id)images[i].texture, sel_registerName("newTextureViewWithPixelFormat:"), linear);
    egl_image[i] = image_view[i] ? create_image(display, NULL, EGL_METAL_TEXTURE_ANGLE, (void *)image_view[i], NULL) : NULL;
    if (!egl_image[i]) return 0;
    glBindTexture(GL_TEXTURE_2D, image_texture[i]);
    image_target_texture(GL_TEXTURE_2D, egl_image[i]);
    glBindFramebuffer(GL_FRAMEBUFFER, image_fbo[i]);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, image_texture[i], 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) return 0;
  }
  return 1;
}

static void free_images(void) {
  void *display = SDL_EGL_GetCurrentDisplay();
  for (int i = 0; i < MAX_IMAGES; i++) {
    if (egl_image[i]) destroy_image(display, egl_image[i]);
    if (image_view[i]) ((void (*)(id, SEL))objc_msgSend)(image_view[i], sel_registerName("release"));
    egl_image[i] = NULL;
    image_view[i] = NULL;
  }
}

// Metal's first row is the top one, GL's the bottom
#define IMAGE_FLIPPED 1
// the runtime reads the image on its own queue: the copy has to be done, not just sent
#define IMAGE_AWAITED 1

#elif defined(_WIN32)
#define COBJMACROS
#include <windows.h>
#include <d3d11.h>
#define XR_USE_GRAPHICS_API_D3D11
#include <openxr/openxr.h>
#include <openxr/openxr_platform.h>

#define EGL_D3D11_DEVICE_ANGLE 0x33A1
#define EGL_D3D11_TEXTURE_ANGLE 0x3484
#define EGL_TEXTURE_INTERNAL_FORMAT_ANGLE 0x345D
#define EGL_NONE 0x3038
#define GL_BGRA_EXT 0x80E1
// DXGI_FORMAT
enum { RGBA8_TYPELESS = 27, RGBA8 = 28, RGBA8_SRGB = 29, BGRA8 = 87, BGRA8_TYPELESS = 90, BGRA8_SRGB = 91 };
// named here, not linked from dxguid
static const GUID dxgi_device = { 0x54ec77fa, 0x1377, 0x44e6, { 0x8c, 0x32, 0x88, 0xfd, 0x5f, 0x44, 0xc8, 0x4c } };

static int asked_adapter, has_adapter;
static XrGraphicsRequirementsD3D11KHR wants;

// PORTH_NAME: what the OpenXR runtime knows the program as
int porth_xr_gl_available(void) {
  // no runtime installed is no error here: the loader keeps its complaints unless someone is debugging
  if (!getenv("PORTH_DEBUG") && !GetEnvironmentVariableA("XR_LOADER_DEBUG", NULL, 0)) SetEnvironmentVariableA("XR_LOADER_DEBUG", "none");
  return porth_xr_init(PORTH_NAME, XR_KHR_D3D11_ENABLE_EXTENSION_NAME);
}

// which GPU the headset hangs off. A runtime has to be asked before a session is made, and is asked once
static int requirements(void) {
  if (asked_adapter) return has_adapter;
  asked_adapter = 1;
  XrResult (*get)(XrInstance, XrSystemId, XrGraphicsRequirementsD3D11KHR *) = porth_xr_function("xrGetD3D11GraphicsRequirementsKHR");
  wants = (XrGraphicsRequirementsD3D11KHR){ XR_TYPE_GRAPHICS_REQUIREMENTS_D3D11_KHR };
  has_adapter = get && XR_SUCCEEDED(get(porth_xr_instance(), porth_xr_system(), &wants));
  return has_adapter;
}

int porth_xr_gl_adapter(int32_t *high, uint32_t *low) {
  if (!porth_xr_gl_available() || !requirements()) return 0;
  *high = wants.adapterLuid.HighPart;
  *low = wants.adapterLuid.LowPart;
  return 1;
}

// the session's graphics: ANGLE's own D3D11 device, which the window was opened on the headset's GPU to have
static int begin_session(int mode) {
  ID3D11Device *device = angle_device(EGL_D3D11_DEVICE_ANGLE);
  if (!device) {
    fprintf(stderr, "porth: xr: the window does not draw with Direct3D 11, which a headset here needs\n");
    return 0;
  }
  if (!requirements()) return 0;
  IDXGIDevice *dxgi = NULL;
  IDXGIAdapter *adapter = NULL;
  DXGI_ADAPTER_DESC about = { 0 };
  if (SUCCEEDED(ID3D11Device_QueryInterface(device, &dxgi_device, (void **)&dxgi)) && SUCCEEDED(IDXGIDevice_GetAdapter(dxgi, &adapter))) IDXGIAdapter_GetDesc(adapter, &about);
  if (adapter) IDXGIAdapter_Release(adapter);
  if (dxgi) IDXGIDevice_Release(dxgi);
  if (about.AdapterLuid.HighPart != wants.adapterLuid.HighPart || about.AdapterLuid.LowPart != wants.adapterLuid.LowPart) {
    fprintf(stderr, "porth: xr: the headset is on another GPU than the window\n");
    return 0;
  }
  if (ID3D11Device_GetFeatureLevel(device) < wants.minFeatureLevel) {
    fprintf(stderr, "porth: xr: the headset needs a newer Direct3D feature level than the window draws with\n");
    return 0;
  }
  const XrGraphicsBindingD3D11KHR binding = { XR_TYPE_GRAPHICS_BINDING_D3D11_KHR, NULL, device };
  return porth_xr_begin(mode, &binding);
}

// a page writes sRGB-encoded colour into an 8-bit buffer: the runtime is told the image is sRGB, and GL draws
// into it as one that is not, so nothing is encoded twice
static int64_t pick_format(void) {
  int64_t formats[32];
  const int count = porth_xr_formats(formats, 32);
  static const int64_t wanted[] = { RGBA8_SRGB, BGRA8_SRGB, RGBA8, BGRA8 };
  for (int w = 0; w < 4; w++) for (int i = 0; i < count; i++) if (formats[i] == wanted[w]) return wanted[w];
  return 0;
}

static int wrap_images(int64_t format) {
  XrSwapchainImageD3D11KHR images[MAX_IMAGES];
  for (int i = 0; i < image_count; i++) images[i] = (XrSwapchainImageD3D11KHR){ XR_TYPE_SWAPCHAIN_IMAGE_D3D11_KHR };
  if (!porth_xr_images(images, image_count)) return 0;
  void *display = SDL_EGL_GetCurrentDisplay();
  glGenTextures(image_count, image_texture);
  glGenFramebuffers(image_count, image_fbo);
  for (int i = 0; i < image_count; i++) {
    // runtimes make these typeless, to be drawn into as sRGB or not: ANGLE is told which. One that is sRGB and
    // nothing else gets the page's colours encoded a second time
    D3D11_TEXTURE2D_DESC about;
    ID3D11Texture2D_GetDesc(images[i].texture, &about);
    const int typeless = about.Format == RGBA8_TYPELESS || about.Format == BGRA8_TYPELESS;
    const int as[] = { EGL_TEXTURE_INTERNAL_FORMAT_ANGLE, about.Format == BGRA8_TYPELESS ? GL_BGRA_EXT : GL_RGBA, EGL_NONE };
    if (i == 0 && getenv("PORTH_DEBUG")) {
      fprintf(stderr, "porth: xr: %d images, DXGI format %d asked for and %d made\n", image_count, (int)format, (int)about.Format);
      if (about.Format == RGBA8_SRGB || about.Format == BGRA8_SRGB) fprintf(stderr, "porth: xr: the headset's images are sRGB only: colours will show too light\n");
    }
    egl_image[i] = create_image(display, NULL, EGL_D3D11_TEXTURE_ANGLE, images[i].texture, typeless ? as : NULL);
    if (!egl_image[i]) return 0;
    glBindTexture(GL_TEXTURE_2D, image_texture[i]);
    image_target_texture(GL_TEXTURE_2D, egl_image[i]);
    glBindFramebuffer(GL_FRAMEBUFFER, image_fbo[i]);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, image_texture[i], 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) return 0;
  }
  return 1;
}

static void free_images(void) {
  void *display = SDL_EGL_GetCurrentDisplay();
  for (int i = 0; i < MAX_IMAGES; i++) {
    if (egl_image[i]) destroy_image(display, egl_image[i]);
    egl_image[i] = NULL;
  }
}

// Direct3D's first row is the top one, GL's the bottom
#define IMAGE_FLIPPED 1
// the runtime is on the window's own device, and orders its reading after what was sent to it
#define IMAGE_AWAITED 0

#else
// no headset on this target yet: GLES itself on Android goes here
int porth_xr_gl_available(void) { return 0; }
static int begin_session(int mode) { (void)mode; return 0; }
static int64_t pick_format(void) { return 0; }
static int wrap_images(int64_t format) { (void)format; return 0; }
static void free_images(void) {}
#define IMAGE_FLIPPED 0
#define IMAGE_AWAITED 0
#endif

int porth_xr_gl_begin(int mode) {
  // the runtime and the page share the context on the page's thread
  porth_glq_release();
  if (!begin_session(mode)) return 0;
  GLint texture = 0, draw = 0, read = 0;
  glGetIntegerv(GL_TEXTURE_BINDING_2D, &texture);
  glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
  glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &read);
  const int64_t format = pick_format();
  porth_xr_view_size(&eye_width, &eye_height);
  image_count = format ? porth_xr_swapchain(format, eye_width * 2, eye_height) : 0;
  const int made = image_count > 0 && image_count <= MAX_IMAGES && wrap_images(format);
  glBindTexture(GL_TEXTURE_2D, texture);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, draw);
  glBindFramebuffer(GL_READ_FRAMEBUFFER, read);
  if (!made) {
    fprintf(stderr, "porth: xr: the headset's images could not be drawn into\n");
    porth_xr_end();
    return 0;
  }
  return 1;
}

static void free_layer(void) {
  glDeleteFramebuffers(1, &layer_fbo);
  glDeleteFramebuffers(1, &resolve_fbo);
  glDeleteRenderbuffers(1, &layer_color);
  glDeleteRenderbuffers(1, &layer_depth);
  glDeleteRenderbuffers(1, &resolve_color);
  layer_fbo = resolve_fbo = layer_color = layer_depth = resolve_color = 0;
}

unsigned porth_xr_gl_layer(int antialias, unsigned *width, unsigned *height) {
  if (image_count == 0) return 0;
  free_layer();
  const GLsizei w = eye_width * 2, h = eye_height;
  GLint draw = 0, read = 0, renderbuffer = 0, most = 0;
  glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
  glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &read);
  glGetIntegerv(GL_RENDERBUFFER_BINDING, &renderbuffer);
  glGetIntegerv(GL_MAX_SAMPLES, &most);
  layer_samples = antialias ? (most < 4 ? most : 4) : 0;

  glGenFramebuffers(1, &layer_fbo);
  glGenRenderbuffers(1, &layer_color);
  glGenRenderbuffers(1, &layer_depth);
  glBindRenderbuffer(GL_RENDERBUFFER, layer_color);
  glRenderbufferStorageMultisample(GL_RENDERBUFFER, layer_samples, GL_RGBA8, w, h);
  glBindRenderbuffer(GL_RENDERBUFFER, layer_depth);
  glRenderbufferStorageMultisample(GL_RENDERBUFFER, layer_samples, GL_DEPTH24_STENCIL8, w, h);
  glBindFramebuffer(GL_FRAMEBUFFER, layer_fbo);
  glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, layer_color);
  glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_STENCIL_ATTACHMENT, GL_RENDERBUFFER, layer_depth);
  int complete = glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
  // a multisampled buffer resolves only into the same rectangle: this one takes it, and is then copied as any other
  if (layer_samples > 0 && IMAGE_FLIPPED) {
    glGenFramebuffers(1, &resolve_fbo);
    glGenRenderbuffers(1, &resolve_color);
    glBindRenderbuffer(GL_RENDERBUFFER, resolve_color);
    glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, w, h);
    glBindFramebuffer(GL_FRAMEBUFFER, resolve_fbo);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, resolve_color);
    complete = complete && glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
  }
  glBindRenderbuffer(GL_RENDERBUFFER, renderbuffer);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, draw);
  glBindFramebuffer(GL_READ_FRAMEBUFFER, read);
  if (!complete) {
    free_layer();
    return 0;
  }
  *width = w;
  *height = h;
  return layer_fbo;
}

void porth_xr_gl_submit(void) {
  if (!layer_fbo) return;
  const int index = porth_xr_acquire();
  if (index < 0 || index >= image_count) return;
  const GLsizei w = eye_width * 2, h = eye_height;
  GLint draw = 0, read = 0;
  glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
  glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &read);
  // a copy between framebuffers is clipped by the scissor like any drawing
  const GLboolean scissor = glIsEnabled(GL_SCISSOR_TEST);
  if (scissor) glDisable(GL_SCISSOR_TEST);

  GLuint from = layer_fbo;
  if (resolve_fbo) {
    glBindFramebuffer(GL_READ_FRAMEBUFFER, layer_fbo);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, resolve_fbo);
    glBlitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_NEAREST);
    from = resolve_fbo;
  }
  glBindFramebuffer(GL_READ_FRAMEBUFFER, from);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, image_fbo[index]);
  if (IMAGE_FLIPPED) glBlitFramebuffer(0, 0, w, h, 0, h, w, 0, GL_COLOR_BUFFER_BIT, GL_NEAREST);
    else glBlitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_NEAREST);

  if (scissor) glEnable(GL_SCISSOR_TEST);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, draw);
  glBindFramebuffer(GL_READ_FRAMEBUFFER, read);
  if (IMAGE_AWAITED) glFinish();
    else glFlush();
  porth_xr_release();
}

void porth_xr_gl_ended(void) {
  free_layer();
  glDeleteFramebuffers(image_count, image_fbo);
  glDeleteTextures(image_count, image_texture);
  free_images();
  image_count = 0;
}
