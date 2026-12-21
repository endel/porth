#include "porth.h"
#include "porth_window.h"
#include "porth_audio.h"
#include "porth_html.h"
#include "porth_glq.h"
#include "porth_canvas.h"
#include "porth_ab.h"
#ifdef PORTH_XR
#include "porth_xr_gl.h"
#endif
#include <SDL3/SDL.h>
#define SDL_MAIN_HANDLED
#include <SDL3/SDL_main.h>
#include <stdio.h>
#ifdef __APPLE__
#include <TargetConditionals.h>
#include <unistd.h>
#endif
#include <stdlib.h>
#include <math.h>
#include <string.h>

#define STB_IMAGE_IMPLEMENTATION
#define STBI_NO_STDIO
#define STBI_NO_HDR
#define STBI_NO_LINEAR
#include "vendor/stb_image.h"

#if defined(__APPLE__) && TARGET_OS_IPHONE
// UIKit owns the process's main: SDL runs porffor's (renamed at compile time) inside the app's run loop
extern int porf_main(int argc, char **argv);
static int app_main(int argc, char **argv) {
  // page-relative asset paths resolve inside the bundle
  const char *base = SDL_GetBasePath();
  if (base) chdir(base);
  return porf_main(argc, argv);
}
int main(int argc, char **argv) { return SDL_RunApp(argc, argv, app_main, NULL); }
#define PORTH_MOBILE 1
#else
#define PORTH_MOBILE 0
#endif

#ifdef _WIN32
// on a laptop with two GPUs, ask the drivers for the fast one: a game left on the integrated one draws at a fraction of the speed
__declspec(dllexport) unsigned long NvOptimusEnablement = 1;
__declspec(dllexport) int AmdPowerXpressRequestHighPerformance = 1;
#endif

static SDL_Window *window;
static unsigned default_framebuffer, system_framebuffer, system_renderbuffer;
// multisampling done here, in the canvas's own buffer, where the system's framebuffer has none
static int own_samples;
static SDL_GLContext context;
static double width, height, scale = 1;
static int closed;

#if defined(__APPLE__) && !PORTH_MOBILE
#include <objc/message.h>
#include <objc/runtime.h>
// macOS naps an app whose window isn't in front: its timers slip by tens of milliseconds, and with them the
// sockets and the frame pacing. A program with a window open asks not to be, as a browser does for a playing tab.
static void stay_awake(void) {
  const uint64_t user_initiated_allowing_idle_sleep = 0x00FFFFFFull & ~(1ull << 20), latency_critical = 0xFF00000000ull;
  id info = ((id (*)(Class, SEL))objc_msgSend)(objc_getClass("NSProcessInfo"), sel_registerName("processInfo"));
  id reason = ((id (*)(Class, SEL, const char *))objc_msgSend)(objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), "a window is open");
  id activity = ((id (*)(id, SEL, uint64_t, id))objc_msgSend)(info, sel_registerName("beginActivityWithOptions:reason:"), user_initiated_allowing_idle_sleep | latency_critical, reason);
  // held for the life of the process
  ((id (*)(id, SEL))objc_msgSend)(activity, sel_registerName("retain"));
}
#else
static void stay_awake(void) {}
#endif

static int init(void) {
  static int done;
  if (done) return done > 0;
  // a worker's process (platform/porth_workers.c) has no window, and starting the video subsystem makes one: on
  // Windows a hidden window whose creation loads the desktop's hook libraries, which now and then fault in a
  // process the page started a moment before (the worker never ran). Its screen is the page's: devicePixelRatio 1
  if (porth_is_worker()) {
    done = -1;
    return 0;
  }
  SDL_SetMainReady();
  // iOS draws GLES itself; elsewhere it is ANGLE's or the system's EGL
  if (!PORTH_MOBILE) SDL_SetHint(SDL_HINT_OPENGL_ES_DRIVER, "1");
  // fingers are reported as themselves, and the page's mouse events for a tap are made in the runtime
  SDL_SetHint(SDL_HINT_TOUCH_MOUSE_EVENTS, "0");
#ifdef _WIN32
  // SDL on Windows picks between WGL and EGL as it starts: left with WGL, every window first loads the desktop OpenGL
  // driver and makes a context with it, only to find the program wanted EGL
  SDL_SetHint(SDL_HINT_VIDEO_FORCE_EGL, "1");
#endif
  done = SDL_Init(SDL_INIT_VIDEO) ? 1 : -1;
  if (done < 0) fprintf(stderr, "porth: SDL_Init failed: %s\n", SDL_GetError());
  return done > 0;
}

// device pixels per CSS pixel: backing density times the user's display scaling
static double display_scale(SDL_DisplayID display) {
  const SDL_DisplayMode *mode = SDL_GetDesktopDisplayMode(display);
  const float content = SDL_GetDisplayContentScale(display);
  const double s = (mode && mode->pixel_density > 0 ? mode->pixel_density : 1) * (content > 0 ? content : 1);
  return s > 0 ? s : 1;
}

// a hidden window is one pixel per point (create_window): a page asking before it opens is told so too
double porth_screen_scale(void) {
  const char *hidden_env = getenv("PORTH_HIDDEN");
  if (hidden_env && hidden_env[0] && hidden_env[0] != '0') return 1;
  return init() ? display_scale(SDL_GetPrimaryDisplay()) : 1;
}

#ifndef _WIN32
#include <time.h>
// the calling thread's CPU time in ms: what a frame cost the page's thread, without the time other programs had it
double porth_thread_time(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t) != 0) return 0;
  return (double)t.tv_sec * 1000.0 + (double)t.tv_nsec / 1e6;
}
#endif

// window coordinates per CSS pixel
static double window_units(void) {
  const float density = window ? SDL_GetWindowPixelDensity(window) : 1;
  return scale / (density > 0 ? density : 1);
}

static int hidden;

static void measure(void) {
  int pw = 0, ph = 0;
  SDL_GetWindowSizeInPixels(window, &pw, &ph);
  const float s = SDL_GetWindowDisplayScale(window);
  scale = s > 0 && !hidden ? s : 1;
  width = pw / scale;
  height = ph / scale;
}

static void *gl_symbol(const char *name) { return (void *)SDL_GL_GetProcAddress(name); }

// the context is current on the GL thread when there is one (PORTH_GL_THREAD=1)
static void interval_run(void *on) { SDL_GL_SetSwapInterval(*(int *)on); }
static void swap_interval(int on) {
  if (porth_glq_on) porth_glq_call(interval_run, &on);
    else SDL_GL_SetSwapInterval(on);
}

#if defined(__APPLE__) && !PORTH_MOBILE
// ANGLE ships beside the executable (or in the bundle's Frameworks), not on any dlopen search path
static void find_angle(void) {
  const char *base = SDL_GetBasePath();
  if (!base) return;
  static const char *dirs[] = { "", "../Frameworks/", "Frameworks/" };
  for (int i = 0; i < 3; i++) {
    char egl[1024], gles[1024];
    snprintf(egl, sizeof(egl), "%s%slibEGL.dylib", base, dirs[i]);
    snprintf(gles, sizeof(gles), "%s%slibGLESv2.dylib", base, dirs[i]);
    FILE *f = fopen(egl, "rb");
    if (!f) continue;
    fclose(f);
    SDL_SetHint(SDL_HINT_EGL_LIBRARY, egl);
    SDL_SetHint(SDL_HINT_OPENGL_LIBRARY, gles);
    return;
  }
}

// ANGLE's Metal backend, porth's default here; PORTH_ANGLE=gl: Apple's OpenGL, ANGLE's own default
static SDL_EGLAttrib *angle_platform(void *userdata) {
  (void)userdata;
  SDL_EGLAttrib *attribs = SDL_malloc(3 * sizeof(*attribs));
  if (!attribs) return NULL;
  attribs[0] = 0x3203; // EGL_PLATFORM_ANGLE_TYPE_ANGLE
  attribs[1] = 0x3489; // EGL_PLATFORM_ANGLE_TYPE_METAL_ANGLE
  attribs[2] = 0x3038; // EGL_NONE
  return attribs;
}
#endif

#if defined(_WIN32) && defined(PORTH_XR)
static int32_t headset_luid_high;
static uint32_t headset_luid_low;

// ANGLE's Direct3D 11 backend on the GPU the headset is on, not the one Windows would pick
static SDL_EGLAttrib *angle_platform(void *userdata) {
  (void)userdata;
  SDL_EGLAttrib *attribs = SDL_malloc(7 * sizeof(*attribs));
  if (!attribs) return NULL;
  attribs[0] = 0x3203; // EGL_PLATFORM_ANGLE_TYPE_ANGLE
  attribs[1] = 0x3208; // EGL_PLATFORM_ANGLE_TYPE_D3D11_ANGLE
  attribs[2] = 0x34A0; // EGL_PLATFORM_ANGLE_D3D_LUID_HIGH_ANGLE
  attribs[3] = headset_luid_high;
  attribs[4] = 0x34A1; // EGL_PLATFORM_ANGLE_D3D_LUID_LOW_ANGLE
  attribs[5] = headset_luid_low;
  attribs[6] = 0x3038; // EGL_NONE
  return attribs;
}
#endif

static SDL_Window *create_window(const char *title, double w, double h, SDL_WindowFlags api) {
  const SDL_DisplayID display = SDL_GetPrimaryDisplay();
  const SDL_DisplayMode *mode = SDL_GetDesktopDisplayMode(display);
  const double units = display_scale(display) / (mode && mode->pixel_density > 0 ? mode->pixel_density : 1);
  // PORTH_HIDDEN=1 never shows the window: unattended runs that only dump frames
  const char *hidden_env = getenv("PORTH_HIDDEN");
  hidden = hidden_env && hidden_env[0] && hidden_env[0] != '0';
  // a hidden window is one pixel per point: it has no backing at its display's density to measure
  const SDL_WindowFlags flags = api | SDL_WINDOW_RESIZABLE | (hidden ? SDL_WINDOW_HIDDEN : SDL_WINDOW_HIGH_PIXEL_DENSITY) | (PORTH_MOBILE ? SDL_WINDOW_FULLSCREEN : 0);
  return SDL_CreateWindow(title, (int)(w * (hidden ? 1 : units) + 0.5), (int)(h * (hidden ? 1 : units) + 0.5), flags);
}

// where the page's window was, for the one that replaces it
static int placed, placed_x, placed_y;
static void shown(void) {
  SDL_SetWindowMinimumSize(window, 160, 120);
  if (placed) SDL_SetWindowPosition(window, placed_x, placed_y);
  placed = 0;
  if (!hidden) {
    SDL_RaiseWindow(window);
    stay_awake();
  }
  measure();
}

static void resolve_reads(void);
int porth_open(const char *title, double w, double h, int antialias) {
  if (!init() || window) return 0;
#if defined(__APPLE__) && !PORTH_MOBILE
  find_angle();
  const char *backend = getenv("PORTH_ANGLE");
  const int metal = !(backend && !strcmp(backend, "gl"));
  if (metal) {
    SDL_GL_SetAttribute(SDL_GL_EGL_PLATFORM, 0x3202); // EGL_PLATFORM_ANGLE_ANGLE
    SDL_EGL_SetAttributeCallbacks(angle_platform, NULL, NULL, NULL);
  }
#endif
#if defined(_WIN32) && defined(PORTH_XR)
  // a headset's images are textures of the GPU it is plugged into: with one to be had, the window draws there too
  if (porth_xr_gl_adapter(&headset_luid_high, &headset_luid_low)) {
    SDL_GL_SetAttribute(SDL_GL_EGL_PLATFORM, 0x3202); // EGL_PLATFORM_ANGLE_ANGLE
    SDL_EGL_SetAttributeCallbacks(angle_platform, NULL, NULL, NULL);
  }
#endif
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 0);
  SDL_GL_SetAttribute(SDL_GL_RED_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_GREEN_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_BLUE_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_ALPHA_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_DEPTH_SIZE, 24);
  SDL_GL_SetAttribute(SDL_GL_STENCIL_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_DOUBLEBUFFER, 1);
  // PORTH_GL_NO_ERROR=1: a context that does not check calls (KHR_no_error): ANGLE skips validating each one, and
  // getError says nothing is wrong
  if (getenv("PORTH_GL_NO_ERROR")) SDL_GL_SetAttribute(SDL_GL_CONTEXT_NO_ERROR, 1);

  // the window's framebuffer is single-sampled, and an antialiased canvas has a multisampled buffer of its own:
  // a canvas at another size than the window (any page that leaves devicePixelRatio alone on a scaled display)
  // is scaled into it, and nothing can be scaled into a multisampled one
  own_samples = antialias ? 4 : 0;
  SDL_GL_SetAttribute(SDL_GL_MULTISAMPLEBUFFERS, 0);
  SDL_GL_SetAttribute(SDL_GL_MULTISAMPLESAMPLES, 0);
  window = create_window(title, w, h, SDL_WINDOW_OPENGL);
  if (window && !(context = SDL_GL_CreateContext(window))) {
    SDL_DestroyWindow(window);
    window = NULL;
  }
#if defined(__APPLE__) && !PORTH_MOBILE
  // no Metal context (a virtual machine without a Metal device): Apple's OpenGL, unless Metal was asked for
  if (!window && metal && !backend) {
    fprintf(stderr, "porth: no Metal context (%s), drawing with OpenGL\n", SDL_GetError());
    SDL_GL_UnloadLibrary();
    SDL_EGL_SetAttributeCallbacks(NULL, NULL, NULL, NULL);
    SDL_GL_SetAttribute(SDL_GL_EGL_PLATFORM, 0);
    window = create_window(title, w, h, SDL_WINDOW_OPENGL);
    if (window && !(context = SDL_GL_CreateContext(window))) {
      SDL_DestroyWindow(window);
      window = NULL;
    }
  }
#endif
  if (!window) {
    fprintf(stderr, "porth: no GLES 3.0 context: %s\n", SDL_GetError());
    return 0;
  }
  SDL_GL_MakeCurrent(window, context);
  const int missing = porth_gl_load(gl_symbol);
  if (missing) {
    fprintf(stderr, "porth: the GL driver lacks %d GLES 3.0 functions\n", missing);
    return 0;
  }
#if PORTH_MOBILE
  system_framebuffer = (unsigned)SDL_GetNumberProperty(SDL_GetWindowProperties(window), SDL_PROP_WINDOW_UIKIT_OPENGL_FRAMEBUFFER_NUMBER, 0);
  system_renderbuffer = (unsigned)SDL_GetNumberProperty(SDL_GetWindowProperties(window), SDL_PROP_WINDOW_UIKIT_OPENGL_RENDERBUFFER_NUMBER, 0);
#endif
  default_framebuffer = system_framebuffer;
  porth_gl_stage_uploads();
  resolve_reads();
  if (getenv("PORTH_DEBUG")) fprintf(stderr, "porth: renderer %s\n", (const char *)glGetString(0x1F01));
  // GL calls queued for a thread of their own, as a browser's GPU process runs them: the default on Windows and macOS
  // (where it has run), PORTH_GL_THREAD=1 elsewhere, PORTH_GL_THREAD=0 not at all. An XR session takes the context back
  // (porth_glq_release)
  const char *gl_thread = getenv("PORTH_GL_THREAD");
#if defined(_WIN32) || (defined(__APPLE__) && !PORTH_MOBILE)
  const int gl_threaded = !(gl_thread && strcmp(gl_thread, "0") == 0);
#else
  const int gl_threaded = gl_thread && strcmp(gl_thread, "0") != 0;
#endif
  if (gl_threaded && !porth_glq_start(window, context)) fprintf(stderr, "porth: no GL thread, GL stays on the main thread\n");
  swap_interval(1);
  shown();
  return 1;
}

static const porth_presenter *presenter;

SDL_Window *porth_open_window(const char *title, double w, double h, SDL_WindowFlags api, const porth_presenter *with) {
  if (!init() || window) return NULL;
  window = create_window(title, w, h, api);
  if (!window) {
    fprintf(stderr, "porth: no window: %s\n", SDL_GetError());
    return NULL;
  }
  presenter = with;
  shown();
  return window;
}

// --- a page with no canvas: its window drawn by SDL's renderer, the page's background under its elements. Closed for
// the graphics API a canvas asks for later, which a window keeps for its life

static int overlay_w, overlay_h, overlay_on; // defined with the overlay, below
static SDL_Renderer *page_renderer;
static SDL_Texture *page_texture;

static void page_draw(void) {
  const uint32_t c = porth_html_backdrop();
  SDL_SetRenderDrawColor(page_renderer, c >> 16 & 255, c >> 8 & 255, c & 255, 255);
  SDL_RenderClear(page_renderer);
  if (page_texture && overlay_on) SDL_RenderTexture(page_renderer, page_texture, NULL, NULL);
}
static void page_present(void) {
  page_draw();
  SDL_RenderPresent(page_renderer);
}
static void page_vsync(int on) { SDL_SetRenderVSync(page_renderer, on ? 1 : 0); }
static void page_dump(const char *path) {
  page_draw();
  SDL_Surface *shot = SDL_RenderReadPixels(page_renderer, NULL);
  SDL_Surface *rgb = shot ? SDL_ConvertSurface(shot, SDL_PIXELFORMAT_RGB24) : NULL;
  FILE *out = rgb ? fopen(path, "wb") : NULL;
  if (out) {
    fprintf(out, "P6\n%d %d\n255\n", rgb->w, rgb->h);
    for (int y = 0; y < rgb->h; y++) fwrite((const uint8_t *)rgb->pixels + (size_t)y * rgb->pitch, 1, (size_t)rgb->w * 3, out);
    fclose(out);
  } else fprintf(stderr, "porth: could not read the frame back\n");
  SDL_DestroySurface(rgb);
  SDL_DestroySurface(shot);
}
static void page_overlay(const unsigned char *px, int stride, int w, int h, int x, int y, int dw, int dh) {
  if (!px) return;
  if (!page_texture || page_texture->w != w || page_texture->h != h) {
    if (page_texture) SDL_DestroyTexture(page_texture);
    // premultiplied ARGB words: B, G, R, A bytes
    page_texture = SDL_CreateTexture(page_renderer, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_STREAMING, w, h);
    if (!page_texture) return;
    SDL_SetTextureBlendMode(page_texture, SDL_BLENDMODE_BLEND_PREMULTIPLIED);
    x = y = 0;
    dw = w;
    dh = h;
  }
  if (dw > 0 && dh > 0) SDL_UpdateTexture(page_texture, &(SDL_Rect){ x, y, dw, dh }, px + (size_t)y * stride + (size_t)x * 4, stride);
}
static const porth_presenter page_presenter = { page_present, page_vsync, page_dump, page_overlay };

int porth_page_open(const char *title, double w, double h) {
  if (!porth_open_window(title, w, h, 0, &page_presenter)) return 0;
  page_renderer = SDL_CreateRenderer(window, NULL);
  if (!page_renderer) {
    fprintf(stderr, "porth: no renderer for the page: %s\n", SDL_GetError());
    porth_page_close();
    return 0;
  }
  SDL_SetRenderVSync(page_renderer, 1);
  return 1;
}

void porth_page_close(void) {
  if (page_texture) SDL_DestroyTexture(page_texture);
  if (page_renderer) SDL_DestroyRenderer(page_renderer);
  page_texture = NULL;
  page_renderer = NULL;
  if (window) {
    placed = SDL_GetWindowPosition(window, &placed_x, &placed_y);
    SDL_DestroyWindow(window);
  }
  window = NULL;
  presenter = NULL;
  // the next window is sent all of the page
  overlay_w = overlay_h = 0;
}

unsigned porth_default_framebuffer(void) { return default_framebuffer; }

// --- the canvas's drawing buffer, when it isn't the window's: another size (a page drawing below the screen's
// density), or antialiased where the window's cannot be. Shown by scaling it into the window, as CSS sizes a canvas.

static unsigned back, back_color, back_depth, resolved, resolved_color;
static int back_w, back_h;

static void drop_back(void) {
  glDeleteFramebuffers(1, &back);
  glDeleteFramebuffers(1, &resolved);
  glDeleteRenderbuffers(1, &back_color);
  glDeleteRenderbuffers(1, &back_depth);
  glDeleteRenderbuffers(1, &resolved_color);
  back = back_color = back_depth = resolved = resolved_color = 0;
}

// Reads from the canvas's multisampled buffer (readPixels, copyTex*Image*) go through its resolved copy, as a
// browser's do: GLES refuses them from a multisampled framebuffer. Installed in the GL table, so they run where the
// context is current, the GL thread included
static porth_gl_api unresolved;

static int resolve_for_read(void) {
  if (!resolved) return 0;
  GLint read = 0, draw = 0;
  glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &read);
  if ((GLuint)read != back) return 0;
  glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
  const GLboolean scissor = glIsEnabled(GL_SCISSOR_TEST);
  glDisable(GL_SCISSOR_TEST);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, resolved);
  glBlitFramebuffer(0, 0, back_w, back_h, 0, 0, back_w, back_h, GL_COLOR_BUFFER_BIT, GL_NEAREST);
  if (scissor) glEnable(GL_SCISSOR_TEST);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, (GLuint)draw);
  glBindFramebuffer(GL_READ_FRAMEBUFFER, resolved);
  return 1;
}

static void GL_APIENTRY resolved_ReadPixels(GLint x, GLint y, GLsizei w, GLsizei h, GLenum format, GLenum type, void *pixels) {
  const int r = resolve_for_read();
  unresolved.ReadPixels(x, y, w, h, format, type, pixels);
  if (r) glBindFramebuffer(GL_READ_FRAMEBUFFER, back);
}
static void GL_APIENTRY resolved_CopyTexImage2D(GLenum target, GLint level, GLenum internal, GLint x, GLint y, GLsizei w, GLsizei h, GLint border) {
  const int r = resolve_for_read();
  unresolved.CopyTexImage2D(target, level, internal, x, y, w, h, border);
  if (r) glBindFramebuffer(GL_READ_FRAMEBUFFER, back);
}
static void GL_APIENTRY resolved_CopyTexSubImage2D(GLenum target, GLint level, GLint dx, GLint dy, GLint x, GLint y, GLsizei w, GLsizei h) {
  const int r = resolve_for_read();
  unresolved.CopyTexSubImage2D(target, level, dx, dy, x, y, w, h);
  if (r) glBindFramebuffer(GL_READ_FRAMEBUFFER, back);
}
static void GL_APIENTRY resolved_CopyTexSubImage3D(GLenum target, GLint level, GLint dx, GLint dy, GLint dz, GLint x, GLint y, GLsizei w, GLsizei h) {
  const int r = resolve_for_read();
  unresolved.CopyTexSubImage3D(target, level, dx, dy, dz, x, y, w, h);
  if (r) glBindFramebuffer(GL_READ_FRAMEBUFFER, back);
}

static void resolve_reads(void) {
  unresolved = porth_gl;
  porth_gl.ReadPixels = resolved_ReadPixels;
  porth_gl.CopyTexImage2D = resolved_CopyTexImage2D;
  porth_gl.CopyTexSubImage2D = resolved_CopyTexSubImage2D;
  porth_gl.CopyTexSubImage3D = resolved_CopyTexSubImage3D;
}

// where in the window the canvas's buffer goes: its CSS box, as fractions of the window (0, 0, 1, 1 when it fills it)
static float canvas_box[4] = { 0, 0, 1, 1 };
static double asked_w, asked_h;

void porth_canvas_size(double cw, double ch) {
  asked_w = cw;
  asked_h = ch;
  if (!window || !context) return;
  int pw = 0, ph = 0;
  SDL_GetWindowSizeInPixels(window, &pw, &ph);
  const int w = cw >= 1 ? (int)cw : pw, h = ch >= 1 ? (int)ch : ph;
  // a canvas in a box of the page draws apart from the window, put there as the frame ends
  const int boxed = !(canvas_box[0] == 0 && canvas_box[1] == 0 && canvas_box[2] == 1 && canvas_box[3] == 1);
  int wanted = own_samples > 0 || boxed;
  if (!wanted && (w != pw || h != ph)) {
    // a multisampled window cannot be scaled into: there the canvas keeps drawing in its corner
    GLint bound = 0, multisampled = 0;
    glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &bound);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, system_framebuffer);
    glGetIntegerv(GL_SAMPLE_BUFFERS, &multisampled);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, (GLuint)bound);
    wanted = !multisampled;
  }
  if (wanted ? back && w == back_w && h == back_h : !back) return;

  GLint draw = 0, read = 0, renderbuffer = 0;
  glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
  glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &read);
  glGetIntegerv(GL_RENDERBUFFER_BINDING, &renderbuffer);
  const unsigned was = default_framebuffer;
  drop_back();
  if (wanted) {
    GLint most = 0;
    glGetIntegerv(GL_MAX_SAMPLES, &most);
    const int samples = own_samples < most ? own_samples : most;
    glGenFramebuffers(1, &back);
    glGenRenderbuffers(1, &back_color);
    glGenRenderbuffers(1, &back_depth);
    glBindFramebuffer(GL_FRAMEBUFFER, back);
    glBindRenderbuffer(GL_RENDERBUFFER, back_color);
    glRenderbufferStorageMultisample(GL_RENDERBUFFER, samples, GL_RGBA8, w, h);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, back_color);
    glBindRenderbuffer(GL_RENDERBUFFER, back_depth);
    glRenderbufferStorageMultisample(GL_RENDERBUFFER, samples, GL_DEPTH24_STENCIL8, w, h);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_STENCIL_ATTACHMENT, GL_RENDERBUFFER, back_depth);
    if (samples > 0) {
      // a multisampled buffer is resolved at its own size before it can be scaled
      glGenFramebuffers(1, &resolved);
      glGenRenderbuffers(1, &resolved_color);
      glBindFramebuffer(GL_FRAMEBUFFER, resolved);
      glBindRenderbuffer(GL_RENDERBUFFER, resolved_color);
      glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, w, h);
      glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, resolved_color);
    }
    back_w = w;
    back_h = h;
    if (getenv("PORTH_DEBUG")) fprintf(stderr, "porth: canvas buffer %dx%d (%d samples) shown in a %dx%d window\n", w, h, samples, pw, ph);
  }
  default_framebuffer = back ? back : system_framebuffer;
  glBindRenderbuffer(GL_RENDERBUFFER, (GLuint)renderbuffer);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, (unsigned)draw == was ? default_framebuffer : (GLuint)draw);
  glBindFramebuffer(GL_READ_FRAMEBUFFER, (unsigned)read == was ? default_framebuffer : (GLuint)read);
}

// --- the page's HTML and CSS, laid out and painted by porth_html.cpp: a texture over the window, drawn after the canvas

static GLuint overlay_tex, overlay_prog, overlay_vao;
static int overlay_w, overlay_h, overlay_on;
// the texture's size as it was last uploaded whole: read where uploads run (the GL thread, when there is one)
static int overlay_tex_w, overlay_tex_h;

// px is the first pixel to upload, across pixels to a row: the whole w by h page, or the part x, y, dw, dh painted
typedef struct { const unsigned char *px; int across, whole, w, h, x, y, dw, dh; } overlay_pixels;

static void overlay_upload(const overlay_pixels *o) {
  // the page's unpack state and bindings stay as it set them
  GLint unit = 0, tex = 0, unpack_buffer = 0, align = 0, row = 0, skip_px = 0, skip_rows = 0;
  glGetIntegerv(GL_ACTIVE_TEXTURE, &unit);
  glActiveTexture(GL_TEXTURE0);
  glGetIntegerv(GL_TEXTURE_BINDING_2D, &tex);
  glGetIntegerv(GL_PIXEL_UNPACK_BUFFER_BINDING, &unpack_buffer);
  glGetIntegerv(GL_UNPACK_ALIGNMENT, &align);
  glGetIntegerv(GL_UNPACK_ROW_LENGTH, &row);
  glGetIntegerv(GL_UNPACK_SKIP_PIXELS, &skip_px);
  glGetIntegerv(GL_UNPACK_SKIP_ROWS, &skip_rows);
  glBindBuffer(GL_PIXEL_UNPACK_BUFFER, 0);
  glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
  glPixelStorei(GL_UNPACK_ROW_LENGTH, o->across);
  glPixelStorei(GL_UNPACK_SKIP_PIXELS, 0);
  glPixelStorei(GL_UNPACK_SKIP_ROWS, 0);
  if (!overlay_tex) {
    glGenTextures(1, &overlay_tex);
    glBindTexture(GL_TEXTURE_2D, overlay_tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
  }
  glBindTexture(GL_TEXTURE_2D, overlay_tex);
  // plutovg's premultiplied ARGB words are B, G, R, A bytes here: uploaded as they are, swizzled when drawn
  if (o->whole) {
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, o->w, o->h, 0, GL_RGBA, GL_UNSIGNED_BYTE, o->px);
    overlay_tex_w = o->w;
    overlay_tex_h = o->h;
  } else glTexSubImage2D(GL_TEXTURE_2D, 0, o->x, o->y, o->dw, o->dh, GL_RGBA, GL_UNSIGNED_BYTE, o->px);
  glPixelStorei(GL_UNPACK_ALIGNMENT, align);
  glPixelStorei(GL_UNPACK_ROW_LENGTH, row);
  glPixelStorei(GL_UNPACK_SKIP_PIXELS, skip_px);
  glPixelStorei(GL_UNPACK_SKIP_ROWS, skip_rows);
  glBindBuffer(GL_PIXEL_UNPACK_BUFFER, (GLuint)unpack_buffer);
  glBindTexture(GL_TEXTURE_2D, (GLuint)tex);
  glActiveTexture((GLenum)unit);
}

static void overlay_upload_run(void *p) {
  overlay_pixels *o = p;
  overlay_upload(o);
  free((void *)o->px);
}

// a premultiplied WebGL canvas with alpha shows the page behind it: its background, read on the page's thread
static int backdrop_on;
static volatile uint32_t backdrop_argb = 0xffffffffu;
static GLuint backdrop_prog, backdrop_color_at;
void porth_gl_backdrop(int on) { backdrop_on = on; }

void porth_overlay_update(void) {
  backdrop_argb = porth_html_backdrop();
  int w = 0, h = 0, stride = 0;
  const unsigned char *px = porth_html_pixels(&w, &h, &stride);
  overlay_on = px != NULL;
  if (presenter) {
    int x = 0, y = 0, dw = w, dh = h;
    if (px && !porth_html_dirty(&x, &y, &dw, &dh) && w == overlay_w && h == overlay_h) return;
    overlay_w = w;
    overlay_h = h;
    if (presenter->overlay) presenter->overlay(px, stride, w, h, x, y, dw, dh);
    return;
  }
  if (!px || !context) return;
  // only the part painted since the last upload goes up again
  overlay_pixels o = { px, stride / 4, w != overlay_w || h != overlay_h, w, h, 0, 0, w, h };
  if (!o.whole) {
    if (!porth_html_dirty(&o.x, &o.y, &o.dw, &o.dh)) return;
    o.px = px + (size_t)o.y * stride + (size_t)o.x * 4;
  } else porth_html_dirty(&o.x, &o.y, &o.dw, &o.dh);
  overlay_w = w;
  overlay_h = h;
  if (!porth_glq_on) {
    overlay_upload(&o);
    return;
  }
  // the GL thread uploads a copy: porth_html paints the next frame meanwhile
  const int cw = o.whole ? w : o.dw, ch = o.whole ? h : o.dh;
  unsigned char *copy = malloc((size_t)cw * ch * 4);
  if (!copy) return;
  for (int r = 0; r < ch; r++) memcpy(copy + (size_t)r * cw * 4, o.px + (size_t)r * stride, (size_t)cw * 4);
  o.px = copy;
  o.across = cw;
  porth_glq_post(overlay_upload_run, &o, sizeof o);
}

// --- a part of the overlay whose pixels are made on another thread than the page's (porth_html.cpp composes a
// canvas's square of the page on the canvas thread): they go from there to the GL thread and never through the page's
// thread, which only queues the place among the GL thread's commands where they are uploaded. The GL thread waits
// there for them, so a frame shows what it would have with the page's thread doing the waiting, as it did.
// One thread hands parts over, in the order the places were queued.

#define OVERLAY_PARTS 64
typedef struct { unsigned char *px; int x, y, w, h; } overlay_part;
static overlay_part overlay_parts[OVERLAY_PARTS];
static SDL_AtomicU32 overlay_parts_made, overlay_parts_taken;

static void overlay_wait(unsigned *spins) {
  if (++*spins < 20000) SDL_CPUPauseInstruction();
    else SDL_Delay(1);
}

static void overlay_part_run(void *unused) {
  (void)unused;
  const Uint32 taken = SDL_GetAtomicU32(&overlay_parts_taken);
  for (unsigned spins = 0; SDL_GetAtomicU32(&overlay_parts_made) == taken; overlay_wait(&spins)) {}
  overlay_part *p = &overlay_parts[taken % OVERLAY_PARTS];
  if (p->px && overlay_tex && p->x >= 0 && p->y >= 0 && p->x + p->w <= overlay_tex_w && p->y + p->h <= overlay_tex_h) {
    const overlay_pixels o = { p->px, p->w, 0, 0, 0, p->x, p->y, p->w, p->h };
    overlay_upload(&o);
  }
  free(p->px);
  SDL_SetAtomicU32(&overlay_parts_taken, taken + 1);
}

int porth_overlay_part_expect(int x, int y, int w, int h) {
  if (!porth_glq_on || !context || presenter || !overlay_on) return 0;
  if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > overlay_w || y + h > overlay_h) return 0;
  porth_glq_post(overlay_part_run, NULL, 0);
  return 1;
}

void porth_overlay_part(unsigned char *px, int x, int y, int w, int h) {
  const Uint32 made = SDL_GetAtomicU32(&overlay_parts_made);
  for (unsigned spins = 0; made - SDL_GetAtomicU32(&overlay_parts_taken) >= OVERLAY_PARTS; overlay_wait(&spins)) {}
  overlay_parts[made % OVERLAY_PARTS] = (overlay_part){ px, x, y, w, h };
  SDL_SetAtomicU32(&overlay_parts_made, made + 1);
}

static GLuint overlay_shader(GLenum type, const char *source) {
  const GLuint s = glCreateShader(type);
  glShaderSource(s, 1, &source, NULL);
  glCompileShader(s);
  return s;
}

// the overlay over the window's buffer, every piece of GL state it touches put back as the page left it
static void overlay_draw(int pw, int ph, int on) {
  on = on && overlay_tex;
  if (!on && !backdrop_on) return;
  if (backdrop_on && !backdrop_prog) {
    const GLuint vs = overlay_shader(GL_VERTEX_SHADER, "#version 300 es\nvoid main() {\n"
      "  vec2 p = vec2(float((gl_VertexID & 1) << 1), float(gl_VertexID & 2));\n  gl_Position = vec4(p - 1.0, 0.0, 1.0);\n}\n");
    const GLuint fs = overlay_shader(GL_FRAGMENT_SHADER, "#version 300 es\nprecision mediump float;\nuniform vec4 backdrop;\nout vec4 color;\n"
      "void main() { color = backdrop; }\n");
    backdrop_prog = glCreateProgram();
    glAttachShader(backdrop_prog, vs);
    glAttachShader(backdrop_prog, fs);
    glLinkProgram(backdrop_prog);
    glDeleteShader(vs);
    glDeleteShader(fs);
    backdrop_color_at = (GLuint)glGetUniformLocation(backdrop_prog, "backdrop");
  }
  if (!overlay_prog && !overlay_vao) glGenVertexArrays(1, &overlay_vao);
  if (on && !overlay_prog) {
    // a quad from the vertex ids, no buffers
    const GLuint vs = overlay_shader(GL_VERTEX_SHADER, "#version 300 es\nout vec2 uv;\nvoid main() {\n"
      "  vec2 p = vec2(float((gl_VertexID & 1) << 1), float(gl_VertexID & 2));\n"
      "  uv = vec2(p.x * 0.5, 1.0 - p.y * 0.5);\n  gl_Position = vec4(p - 1.0, 0.0, 1.0);\n}\n");
    const GLuint fs = overlay_shader(GL_FRAGMENT_SHADER, "#version 300 es\nprecision mediump float;\nin vec2 uv;\n"
      "uniform sampler2D tex;\nout vec4 color;\nvoid main() { color = texture(tex, uv).bgra; }\n");
    overlay_prog = glCreateProgram();
    glAttachShader(overlay_prog, vs);
    glAttachShader(overlay_prog, fs);
    glLinkProgram(overlay_prog);
    glDeleteShader(vs);
    glDeleteShader(fs);
    GLint program = 0;
    glGetIntegerv(GL_CURRENT_PROGRAM, &program);
    glUseProgram(overlay_prog);
    glUniform1i(glGetUniformLocation(overlay_prog, "tex"), 0);
    glUseProgram((GLuint)program);
  }
  GLint program = 0, vao = 0, unit = 0, tex = 0, sampler = 0, draw = 0, viewport[4];
  GLint src_rgb = 0, dst_rgb = 0, src_a = 0, dst_a = 0, eq_rgb = 0, eq_a = 0;
  GLboolean mask[4];
  glGetIntegerv(GL_CURRENT_PROGRAM, &program);
  glGetIntegerv(GL_VERTEX_ARRAY_BINDING, &vao);
  glGetIntegerv(GL_ACTIVE_TEXTURE, &unit);
  glActiveTexture(GL_TEXTURE0);
  glGetIntegerv(GL_TEXTURE_BINDING_2D, &tex);
  glGetIntegerv(GL_SAMPLER_BINDING, &sampler);
  glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
  glGetIntegerv(GL_VIEWPORT, viewport);
  glGetIntegerv(GL_BLEND_SRC_RGB, &src_rgb);
  glGetIntegerv(GL_BLEND_DST_RGB, &dst_rgb);
  glGetIntegerv(GL_BLEND_SRC_ALPHA, &src_a);
  glGetIntegerv(GL_BLEND_DST_ALPHA, &dst_a);
  glGetIntegerv(GL_BLEND_EQUATION_RGB, &eq_rgb);
  glGetIntegerv(GL_BLEND_EQUATION_ALPHA, &eq_a);
  glGetBooleanv(GL_COLOR_WRITEMASK, mask);
  const GLenum caps[] = { GL_BLEND, GL_DEPTH_TEST, GL_STENCIL_TEST, GL_CULL_FACE, GL_SCISSOR_TEST, GL_SAMPLE_ALPHA_TO_COVERAGE, GL_RASTERIZER_DISCARD, GL_POLYGON_OFFSET_FILL };
  GLboolean was[sizeof caps / sizeof caps[0]];
  for (size_t i = 0; i < sizeof caps / sizeof caps[0]; i++) {
    was[i] = glIsEnabled(caps[i]);
    if (i == 0) glEnable(caps[i]);
      else glDisable(caps[i]);
  }
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, system_framebuffer);
  glViewport(0, 0, pw, ph);
  glBlendEquationSeparate(GL_FUNC_ADD, GL_FUNC_ADD);
  glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
  glBindVertexArray(overlay_vao);
  if (backdrop_on && backdrop_prog) {
    // behind what the canvas left: one minus its alpha of the page's background (premultiplied)
    const uint32_t c = backdrop_argb;
    const float a = (float)(c >> 24) / 255.f;
    glBlendFuncSeparate(GL_ONE_MINUS_DST_ALPHA, GL_ONE, GL_ONE_MINUS_DST_ALPHA, GL_ONE);
    glUseProgram(backdrop_prog);
    glUniform4f((GLint)backdrop_color_at, (float)(c >> 16 & 255) / 255.f * a, (float)(c >> 8 & 255) / 255.f * a, (float)(c & 255) / 255.f * a, a);
    glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
  }
  glBlendFuncSeparate(GL_ONE, GL_ONE_MINUS_SRC_ALPHA, GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
  glUseProgram(overlay_prog);
  glBindTexture(GL_TEXTURE_2D, overlay_tex);
  glBindSampler(0, 0);
  if (on) glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
  glBindSampler(0, (GLuint)sampler);
  glBindTexture(GL_TEXTURE_2D, (GLuint)tex);
  glActiveTexture((GLenum)unit);
  glBindVertexArray((GLuint)vao);
  glUseProgram((GLuint)program);
  glColorMask(mask[0], mask[1], mask[2], mask[3]);
  glBlendEquationSeparate((GLenum)eq_rgb, (GLenum)eq_a);
  glBlendFuncSeparate((GLenum)src_rgb, (GLenum)dst_rgb, (GLenum)src_a, (GLenum)dst_a);
  glViewport(viewport[0], viewport[1], viewport[2], viewport[3]);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, (GLuint)draw);
  for (size_t i = 0; i < sizeof caps / sizeof caps[0]; i++) {
    if (was[i]) glEnable(caps[i]);
      else glDisable(caps[i]);
  }
}

// the canvas's buffer into the window's, filling it, and the page's HTML over it
static void compose_canvas(int pw, int ph);
static const float *compose_box;
static void compose(int pw, int ph, int overlay) {
  compose_canvas(pw, ph);
  overlay_draw(pw, ph, overlay);
}

// a frame's end, the window's size in pixels and whether the overlay is drawn taken when it was queued
typedef struct { int w, h, overlay; float box[4]; } frame_end;
static void compose_run(void *p) {
  const frame_end *f = p;
  compose_box = f->box;
  compose(f->w, f->h, f->overlay);
}
// UIKit presents whichever renderbuffer is bound, and SDL expects its own to be: the page's last one
// (a renderer's depth or multisample buffer) would be shown instead, the screen left on an old frame
static void swap_window(void) {
#if PORTH_MOBILE
  GLint bound = 0;
  glGetIntegerv(GL_RENDERBUFFER_BINDING, &bound);
  if (system_renderbuffer && (GLuint)bound != system_renderbuffer) glBindRenderbuffer(GL_RENDERBUFFER, system_renderbuffer);
  SDL_GL_SwapWindow(window);
  if (system_renderbuffer && (GLuint)bound != system_renderbuffer) glBindRenderbuffer(GL_RENDERBUFFER, (GLuint)bound);
#else
  SDL_GL_SwapWindow(window);
#endif
}
// PORTH_FPS=1: frames a second and the longest gap between two, printed each second
static void fps_count(void) {
  static int fps = -1;
  static Uint64 second, last, worst;
  static unsigned shown_frames;
  if (fps < 0) fps = getenv("PORTH_FPS") != NULL;
  if (fps) {
    const Uint64 now = SDL_GetTicksNS();
    if (last && now - last > worst) worst = now - last;
    last = now;
    shown_frames++;
    if (!second) second = now;
    if (now - second >= 1000000000ull) {
      fprintf(stderr, "porth: %u fps, longest frame %.1f ms\n", shown_frames, worst / 1e6);
      second = now; shown_frames = 0; worst = 0;
    }
  }
}
static void present_run(void *p) {
  compose_run(p);
  // What a present costs the page's thread, which does not make it: PORTH_PRESENT_EVERY=<n> presents one frame in
  // n, and PORTH_AB=skip-present one in four when on. Not for a program anyone looks at.
  static int every = -1, skip;
  static unsigned presents;
  if (every < 0) {
    const char *env = getenv("PORTH_PRESENT_EVERY");
    every = env && atoi(env) > 1 ? atoi(env) : 1;
    skip = porth_ab_is("skip-present");
  }
  if (++presents % (unsigned)(skip && !porth_ab_off ? 4 : every) == 0) swap_window();
  porth_glq_presented();
}

static void compose_canvas(int pw, int ph) {
  if (!back) return;
  GLint draw = 0, read = 0;
  glGetIntegerv(GL_DRAW_FRAMEBUFFER_BINDING, &draw);
  glGetIntegerv(GL_READ_FRAMEBUFFER_BINDING, &read);
  // a blit is clipped by the page's scissor
  const GLboolean scissor = glIsEnabled(GL_SCISSOR_TEST);
  glDisable(GL_SCISSOR_TEST);
  if (resolved) {
    glBindFramebuffer(GL_READ_FRAMEBUFFER, back);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, resolved);
    glBlitFramebuffer(0, 0, back_w, back_h, 0, 0, back_w, back_h, GL_COLOR_BUFFER_BIT, GL_NEAREST);
  }
  glBindFramebuffer(GL_READ_FRAMEBUFFER, resolved ? resolved : back);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, system_framebuffer);
  const float *box = compose_box ? compose_box : canvas_box;
  if (box[0] == 0 && box[1] == 0 && box[2] == 1 && box[3] == 1) glBlitFramebuffer(0, 0, back_w, back_h, 0, 0, pw, ph, GL_COLOR_BUFFER_BIT, GL_LINEAR);
  else {
    // in its box, the page's background around it (GL's rows go up)
    const uint32_t c = backdrop_argb;
    GLfloat clear[4];
    glGetFloatv(GL_COLOR_CLEAR_VALUE, clear);
    GLboolean mask[4];
    glGetBooleanv(GL_COLOR_WRITEMASK, mask);
    glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
    glClearColor((float)(c >> 16 & 255) / 255.f, (float)(c >> 8 & 255) / 255.f, (float)(c & 255) / 255.f, 1);
    glClear(GL_COLOR_BUFFER_BIT);
    glClearColor(clear[0], clear[1], clear[2], clear[3]);
    glColorMask(mask[0], mask[1], mask[2], mask[3]);
    const int x0 = (int)lroundf(box[0] * pw), x1 = (int)lroundf((box[0] + box[2]) * pw);
    const int y0 = (int)lroundf((1 - box[1] - box[3]) * ph), y1 = (int)lroundf((1 - box[1]) * ph);
    glBlitFramebuffer(0, 0, back_w, back_h, x0, y0, x1, y1, GL_COLOR_BUFFER_BIT, GL_LINEAR);
  }
  if (scissor) glEnable(GL_SCISSOR_TEST);
  glBindFramebuffer(GL_DRAW_FRAMEBUFFER, (GLuint)draw);
  glBindFramebuffer(GL_READ_FRAMEBUFFER, (GLuint)read);
}

/** The window's canvas's box in the page, as fractions of the window: its buffer is drawn there, and the page's
 * background around it. */
void porth_canvas_box(double x, double y, double w, double h) {
  const int was = !(canvas_box[0] == 0 && canvas_box[1] == 0 && canvas_box[2] == 1 && canvas_box[3] == 1);
  // within half a pixel of the window's edges, it fills the window
  int pw = 1, ph = 1;
  if (window) SDL_GetWindowSizeInPixels(window, &pw, &ph);
  const double ex = 0.5 / pw, ey = 0.5 / ph;
  const int full = fabs(x) < ex && fabs(y) < ey && fabs(x + w - 1) < ex && fabs(y + h - 1) < ey;
  canvas_box[0] = full ? 0 : (float)x;
  canvas_box[1] = full ? 0 : (float)y;
  canvas_box[2] = full ? 1 : (float)w;
  canvas_box[3] = full ? 1 : (float)h;
  if (was == full && presenter == NULL) porth_canvas_size(asked_w, asked_h);
}

/** Insets of the part of the window clear of notches and system bars, in CSS pixels: top, right, bottom, left. */
void porth_safe_area(double *out) {
  out[0] = out[1] = out[2] = out[3] = 0;
  SDL_Rect safe;
  int w = 0, h = 0;
  if (!window || !SDL_GetWindowSafeArea(window, &safe) || !SDL_GetWindowSize(window, &w, &h)) return;
  const double units = window_units();
  out[0] = safe.y / units;
  out[1] = (w - safe.x - safe.w) / units;
  out[2] = (h - safe.y - safe.h) / units;
  out[3] = safe.x / units;
}

/** How many fingers the screen follows: 0 without a touch screen. */
int porth_touch_points(void) {
#if defined(__APPLE__) && !PORTH_MOBILE
  // a Mac's trackpad is never a touch screen, and asking SDL starts the window system
  return 0;
#else
  if (!init()) return 0;
  int count = 0, direct = PORTH_MOBILE;
  SDL_TouchID *devices = SDL_GetTouchDevices(&count);
  for (int i = 0; devices && i < count; i++) direct |= SDL_GetTouchDeviceType(devices[i]) == SDL_TOUCH_DEVICE_DIRECT;
  SDL_free(devices);
  return direct ? PORTH_TOUCHES : 0;
#endif
}

/** Whether a finger, not a mouse, is how this device is pointed at. */
int porth_touch_primary(void) { return PORTH_MOBILE; }

double porth_width(void) { return width; }
double porth_height(void) { return height; }
double porth_scale(void) { return scale; }

int porth_on_screen(void) {
  return (SDL_GetWindowFlags(window) & (SDL_WINDOW_MINIMIZED | SDL_WINDOW_HIDDEN | SDL_WINDOW_OCCLUDED)) == 0;
}

// as the window's focus events left it: a run nobody watches, opened behind other windows, isn't told it lost any
static int focused = 1;
int porth_has_focus(void) { return focused; }

void porth_vsync(int on) {
  if (presenter) presenter->vsync(on);
    else swap_interval(on ? 1 : 0);
}

double porth_max_fps(void) {
  const SDL_DisplayMode *mode = SDL_GetCurrentDisplayMode(SDL_GetDisplayForWindow(window));
  return mode && mode->refresh_rate > 0 ? mode->refresh_rate : 60;
}

// --- one run that measures a switch both ways
// PORTH_AB=<switch>[:<frames>] turns the run-time switch named off for a block of <frames> frames (16) and on for
// the next, in the order off on on off, and times every frame from present to present on the page's thread. Two
// runs of one build differ by more than most switches change (the clock's speed, where the heap's objects lie, what
// else the machine does); blocks a tenth of a second apart do not. A block's first frame is left out, and a block
// counts as its middle frame: one frame in twenty of birds is two fifths longer than the middle one (a collection,
// a chunk arriving), and a mean over 15 frames is mostly those. At exit: each side's mean over all its frames, and the mean
// and the middle of the differences between neighbouring blocks. PORTH_AB_AFTER=<frames> (1200) leaves loading out.
// The switches: publish, spins and restart (porth_glq.c, porth_canvas.c), canvas-compose (porth_html.cpp), and
// burn, which keeps the page's thread busy for 50 millionths of a second a frame when off: what a run of this
// length can tell.
// It tells nothing once the frames wait for the GL thread (in a long run of birds the frame goes from 5.5 ms to
// 9.6 while its script stays at 6): keep runs short and rest the machine between them.
int porth_ab_off;
static const char *ab_name;
#define AB_BLOCK 256
static unsigned ab_block = 16, ab_after = 1200;
#define AB_PAIRS 16384
static float ab_diffs[AB_PAIRS];
static unsigned ab_pairs, ab_count[2];
static double ab_sum[2];
static void ab_read(void) {
  static bool read;
  if (read) return;
  read = true;
  const char *env = getenv("PORTH_AB"), *after = getenv("PORTH_AB_AFTER");
  if (!env || !env[0]) return;
  static char name[48];
  snprintf(name, sizeof name, "%s", env);
  char *colon = strchr(name, ':');
  if (colon) {
    *colon = 0;
    if (atoi(colon + 1) > 1 && atoi(colon + 1) <= AB_BLOCK) ab_block = (unsigned)atoi(colon + 1);
  }
  if (after && atoi(after) >= 0) ab_after = (unsigned)atoi(after);
  ab_name = name;
}
int porth_ab_is(const char *name) {
  ab_read();
  return ab_name && !strcmp(ab_name, name);
}
static int ab_order(const void *a, const void *b) {
  const float x = *(const float *)a, y = *(const float *)b;
  return x < y ? -1 : x > y;
}
static void ab_report(void) {
  if (!ab_pairs || !ab_count[0] || !ab_count[1]) return;
  double sum = 0, squares = 0;
  for (unsigned i = 0; i < ab_pairs; i++) sum += ab_diffs[i], squares += (double)ab_diffs[i] * ab_diffs[i];
  const double mean = sum / ab_pairs, on = ab_sum[0] / ab_count[0], off = ab_sum[1] / ab_count[1];
  const double error = ab_pairs > 1 ? sqrt((squares - sum * mean) / (ab_pairs - 1) / ab_pairs) : 0;
  qsort(ab_diffs, ab_pairs, sizeof *ab_diffs, ab_order);
  const double middle = ab_diffs[ab_pairs / 2];
  fprintf(stderr, "porth: %s on %.4f ms a frame over %u frames, off %.4f over %u; off less on, the middle frames of %u pairs of blocks of %u: mean %+.4f ms (%+.2f%%, give or take %.2f%%), middle %+.4f ms (%+.2f%%)\n",
    ab_name, on, ab_count[0], off, ab_count[1], ab_pairs, ab_block, mean, 100 * mean / on, 100 * error / on, middle, 100 * middle / on);
}
static void ab_frame(void) {
  static Uint64 last;
  static unsigned frames, blocks, in_block, timed;
  static double sum, before;
  static float times[AB_BLOCK];
  static bool started;
  const Uint64 now = SDL_GetPerformanceCounter();
  if (!started) {
    if (++frames > ab_after) {
      started = true;
      porth_ab_off = 1;
      atexit(ab_report);
    }
    last = now;
    return;
  }
  if (in_block > 0) {
    const double ms = (double)(now - last) * 1000.0 / (double)SDL_GetPerformanceFrequency();
    sum += ms;
    times[timed++] = (float)ms;
  }
  last = now;
  if (++in_block < ab_block) return;
  qsort(times, timed, sizeof *times, ab_order);
  const double mean = times[timed / 2];
  ab_sum[porth_ab_off] += sum;
  ab_count[porth_ab_off] += timed;
  // neighbours make a pair: off on, then on off
  if (!(blocks & 1)) before = mean;
  else if (ab_pairs < AB_PAIRS) ab_diffs[ab_pairs++] = (float)(porth_ab_off ? mean - before : before - mean);
  blocks++;
  in_block = 0, timed = 0, sum = 0;
  porth_ab_off = (blocks & 3) == 0 || (blocks & 3) == 3;
}

unsigned porth_draws;
void porth_present(void) {
  ab_read();
  if (ab_name) {
    ab_frame();
    static int burn = -1;
    if (burn < 0) burn = porth_ab_is("burn");
    if (burn && porth_ab_off) for (const Uint64 until = SDL_GetPerformanceCounter() + SDL_GetPerformanceFrequency() / 20000; SDL_GetPerformanceCounter() < until;) {}
  }
  fps_count();
  if (presenter) presenter->present();
  else {
    frame_end f = { 0, 0, overlay_on, { canvas_box[0], canvas_box[1], canvas_box[2], canvas_box[3] } };
    SDL_GetWindowSizeInPixels(window, &f.w, &f.h);
    if (porth_glq_on) {
      porth_glq_post(present_run, &f, sizeof f);
      porth_glq_pace();
      return;
    }
    compose_box = f.box;
    compose(f.w, f.h, f.overlay);
    swap_window();
  }
}

// --- gamepads

static SDL_Gamepad *pads[PORTH_GAMEPADS];

void porth_gamepads_start(void) {
  static bool started;
  if (started) return;
  started = true;
  // a system without them still gets its window
  if (!SDL_InitSubSystem(SDL_INIT_GAMEPAD) && getenv("PORTH_DEBUG")) fprintf(stderr, "porth: no gamepads: %s\n", SDL_GetError());
}

// the standard mapping's button order; its two triggers are axes to SDL
#define PAD_TRIGGER SDL_GAMEPAD_BUTTON_INVALID
#define PAD_FIRST_TRIGGER 6
static const SDL_GamepadButton pad_buttons[PORTH_GAMEPAD_BUTTONS] = {
  SDL_GAMEPAD_BUTTON_SOUTH, SDL_GAMEPAD_BUTTON_EAST, SDL_GAMEPAD_BUTTON_WEST, SDL_GAMEPAD_BUTTON_NORTH,
  SDL_GAMEPAD_BUTTON_LEFT_SHOULDER, SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER, PAD_TRIGGER, PAD_TRIGGER,
  SDL_GAMEPAD_BUTTON_BACK, SDL_GAMEPAD_BUTTON_START, SDL_GAMEPAD_BUTTON_LEFT_STICK, SDL_GAMEPAD_BUTTON_RIGHT_STICK,
  SDL_GAMEPAD_BUTTON_DPAD_UP, SDL_GAMEPAD_BUTTON_DPAD_DOWN, SDL_GAMEPAD_BUTTON_DPAD_LEFT, SDL_GAMEPAD_BUTTON_DPAD_RIGHT,
  SDL_GAMEPAD_BUTTON_GUIDE,
};

static void pad_added(SDL_JoystickID id) {
  for (int i = 0; i < PORTH_GAMEPADS; i++) if (pads[i] && SDL_GetGamepadID(pads[i]) == id) return;
  for (int i = 0; i < PORTH_GAMEPADS; i++) {
    if (pads[i]) continue;
    pads[i] = SDL_OpenGamepad(id);
    return;
  }
}

static void pad_removed(SDL_JoystickID id) {
  for (int i = 0; i < PORTH_GAMEPADS; i++) {
    if (!pads[i] || SDL_GetGamepadID(pads[i]) != id) continue;
    SDL_CloseGamepad(pads[i]);
    pads[i] = NULL;
  }
}

static SDL_Gamepad *pad_at(int slot) { return slot >= 0 && slot < PORTH_GAMEPADS ? pads[slot] : NULL; }
static SDL_GamepadAxis pad_trigger(int button) { return SDL_GAMEPAD_AXIS_LEFT_TRIGGER + (button - PAD_FIRST_TRIGGER); }

static double pad_axis(SDL_Gamepad *pad, SDL_GamepadAxis axis) {
  const double v = SDL_GetGamepadAxis(pad, axis) / 32767.0;
  return v < -1 ? -1 : v;
}

void porth_gamepads_read(double *out) {
  memset(out, 0, sizeof(double) * PORTH_GAMEPADS * PORTH_GAMEPAD_FIELDS);
  for (int i = 0; i < PORTH_GAMEPADS; i++, out += PORTH_GAMEPAD_FIELDS) {
    SDL_Gamepad *pad = pads[i];
    if (!pad) continue;
    out[0] = SDL_GetGamepadID(pad);
    for (int b = 0; b < PORTH_GAMEPAD_BUTTONS; b++) {
      out[1 + b] = pad_buttons[b] != PAD_TRIGGER ? SDL_GetGamepadButton(pad, pad_buttons[b]) : pad_axis(pad, pad_trigger(b));
    }
    for (int a = 0; a < PORTH_GAMEPAD_AXES; a++) out[1 + PORTH_GAMEPAD_BUTTONS + a] = pad_axis(pad, SDL_GAMEPAD_AXIS_LEFTX + a);
  }
}

const char *porth_gamepad_id(int slot) {
  static char id[160];
  SDL_Gamepad *pad = pad_at(slot);
  if (!pad) return "";
  const char *name = SDL_GetGamepadName(pad);
  snprintf(id, sizeof(id), "%s (STANDARD GAMEPAD Vendor: %04x Product: %04x)", name ? name : "Gamepad", SDL_GetGamepadVendor(pad), SDL_GetGamepadProduct(pad));
  return id;
}

void porth_gamepad_rumble(int slot, double strong, double weak, double ms) {
  SDL_Gamepad *pad = pad_at(slot);
  if (pad) SDL_RumbleGamepad(pad, (Uint16)(strong * 0xffff), (Uint16)(weak * 0xffff), (Uint32)ms);
}

int porth_pointer_lock(int on) {
  return window && SDL_SetWindowRelativeMouseMode(window, on != 0);
}

void porth_text_input(int on) {
  if (!window) return;
  if (on) SDL_StartTextInput(window);
  else SDL_StopTextInput(window);
}

int porth_fullscreen(int on) {
  return !PORTH_MOBILE && window && SDL_SetWindowFullscreen(window, on != 0);
}

// a phone's window always is, which is no state a page asked for or can leave
int porth_is_fullscreen(void) {
  return !PORTH_MOBILE && window && (SDL_GetWindowFlags(window) & SDL_WINDOW_FULLSCREEN) != 0;
}

// CSS cursor keywords the system has a cursor for; the rest get the arrow
static const struct { const char *keyword; SDL_SystemCursor cursor; } cursors[] = {
  { "pointer", SDL_SYSTEM_CURSOR_POINTER }, { "text", SDL_SYSTEM_CURSOR_TEXT }, { "crosshair", SDL_SYSTEM_CURSOR_CROSSHAIR },
  { "move", SDL_SYSTEM_CURSOR_MOVE }, { "all-scroll", SDL_SYSTEM_CURSOR_MOVE }, { "grab", SDL_SYSTEM_CURSOR_POINTER },
  { "grabbing", SDL_SYSTEM_CURSOR_MOVE }, { "wait", SDL_SYSTEM_CURSOR_WAIT }, { "progress", SDL_SYSTEM_CURSOR_PROGRESS },
  { "not-allowed", SDL_SYSTEM_CURSOR_NOT_ALLOWED }, { "no-drop", SDL_SYSTEM_CURSOR_NOT_ALLOWED },
  { "ew-resize", SDL_SYSTEM_CURSOR_EW_RESIZE }, { "col-resize", SDL_SYSTEM_CURSOR_EW_RESIZE },
  { "ns-resize", SDL_SYSTEM_CURSOR_NS_RESIZE }, { "row-resize", SDL_SYSTEM_CURSOR_NS_RESIZE },
  { "nwse-resize", SDL_SYSTEM_CURSOR_NWSE_RESIZE }, { "nesw-resize", SDL_SYSTEM_CURSOR_NESW_RESIZE },
  { "n-resize", SDL_SYSTEM_CURSOR_N_RESIZE }, { "e-resize", SDL_SYSTEM_CURSOR_E_RESIZE }, { "s-resize", SDL_SYSTEM_CURSOR_S_RESIZE },
  { "w-resize", SDL_SYSTEM_CURSOR_W_RESIZE }, { "nw-resize", SDL_SYSTEM_CURSOR_NW_RESIZE }, { "ne-resize", SDL_SYSTEM_CURSOR_NE_RESIZE },
  { "se-resize", SDL_SYSTEM_CURSOR_SE_RESIZE }, { "sw-resize", SDL_SYSTEM_CURSOR_SW_RESIZE },
};

void porth_cursor(const char *keyword) {
  static SDL_Cursor *made[SDL_SYSTEM_CURSOR_COUNT];
  if (!strcmp(keyword, "none")) {
    SDL_HideCursor();
    return;
  }
  SDL_SystemCursor which = SDL_SYSTEM_CURSOR_DEFAULT;
  for (size_t i = 0; i < SDL_arraysize(cursors); i++) {
    if (strcmp(keyword, cursors[i].keyword)) continue;
    which = cursors[i].cursor;
    break;
  }
  if (!made[which]) made[which] = SDL_CreateSystemCursor(which);
  SDL_SetCursor(made[which]);
  SDL_ShowCursor();
}

// PORTH_INPUT's pad: one SDL makes up, plugged in by the script's first use of it
static void scripted_pad(int stick, int n, float value) {
  static SDL_Joystick *pad;
  if (!pad) {
    porth_gamepads_start();
    SDL_VirtualJoystickDesc desc;
    SDL_INIT_INTERFACE(&desc);
    desc.type = SDL_JOYSTICK_TYPE_GAMEPAD;
    desc.naxes = SDL_GAMEPAD_AXIS_COUNT;
    desc.nbuttons = SDL_GAMEPAD_BUTTON_COUNT;
    desc.name = "Scripted gamepad";
    pad = SDL_OpenJoystick(SDL_AttachVirtualJoystick(&desc));
    if (!pad) return;
    // pads report to the focused window, which an unattended run's may not be
    SDL_SetHint(SDL_HINT_JOYSTICK_ALLOW_BACKGROUND_EVENTS, "1");
  }
  if (n < 0 || n >= (stick ? PORTH_GAMEPAD_AXES : PORTH_GAMEPAD_BUTTONS)) return;
  if (stick) SDL_SetJoystickVirtualAxis(pad, SDL_GAMEPAD_AXIS_LEFTX + n, (Sint16)(value * 32767));
  // a made-up pad's trigger rests at the bottom of its axis
  else if (pad_buttons[n] == PAD_TRIGGER) SDL_SetJoystickVirtualAxis(pad, pad_trigger(n), (Sint16)(value * 65535 - 32768));
  else SDL_SetJoystickVirtualButton(pad, pad_buttons[n], value > 0);
}

// --- input: pump() queues what js needs from each event

static float scripted_x, scripted_y;
static porth_event events[512];
static int event_count;

int porth_event_count(void) { return event_count; }
const porth_event *porth_event_at(int i) { return &events[i]; }

static double mods(void) {
  const SDL_Keymod m = SDL_GetModState();
  return (m & SDL_KMOD_SHIFT ? 1 : 0) | (m & SDL_KMOD_CTRL ? 2 : 0) | (m & SDL_KMOD_ALT ? 4 : 0) | (m & SDL_KMOD_GUI ? 8 : 0);
}

static const struct { SDL_Scancode scancode; const char *code; } codes[] = {
  { SDL_SCANCODE_RETURN, "Enter" }, { SDL_SCANCODE_ESCAPE, "Escape" }, { SDL_SCANCODE_BACKSPACE, "Backspace" },
  { SDL_SCANCODE_TAB, "Tab" }, { SDL_SCANCODE_SPACE, "Space" }, { SDL_SCANCODE_MINUS, "Minus" },
  { SDL_SCANCODE_EQUALS, "Equal" }, { SDL_SCANCODE_LEFTBRACKET, "BracketLeft" }, { SDL_SCANCODE_RIGHTBRACKET, "BracketRight" },
  { SDL_SCANCODE_BACKSLASH, "Backslash" }, { SDL_SCANCODE_SEMICOLON, "Semicolon" }, { SDL_SCANCODE_APOSTROPHE, "Quote" },
  { SDL_SCANCODE_GRAVE, "Backquote" }, { SDL_SCANCODE_COMMA, "Comma" }, { SDL_SCANCODE_PERIOD, "Period" },
  { SDL_SCANCODE_SLASH, "Slash" }, { SDL_SCANCODE_CAPSLOCK, "CapsLock" }, { SDL_SCANCODE_PRINTSCREEN, "PrintScreen" },
  { SDL_SCANCODE_SCROLLLOCK, "ScrollLock" }, { SDL_SCANCODE_PAUSE, "Pause" }, { SDL_SCANCODE_INSERT, "Insert" },
  { SDL_SCANCODE_HOME, "Home" }, { SDL_SCANCODE_PAGEUP, "PageUp" }, { SDL_SCANCODE_DELETE, "Delete" },
  { SDL_SCANCODE_END, "End" }, { SDL_SCANCODE_PAGEDOWN, "PageDown" }, { SDL_SCANCODE_RIGHT, "ArrowRight" },
  { SDL_SCANCODE_LEFT, "ArrowLeft" }, { SDL_SCANCODE_DOWN, "ArrowDown" }, { SDL_SCANCODE_UP, "ArrowUp" },
  { SDL_SCANCODE_NUMLOCKCLEAR, "NumLock" }, { SDL_SCANCODE_KP_DIVIDE, "NumpadDivide" }, { SDL_SCANCODE_KP_MULTIPLY, "NumpadMultiply" },
  { SDL_SCANCODE_KP_MINUS, "NumpadSubtract" }, { SDL_SCANCODE_KP_PLUS, "NumpadAdd" }, { SDL_SCANCODE_KP_ENTER, "NumpadEnter" },
  { SDL_SCANCODE_KP_PERIOD, "NumpadDecimal" }, { SDL_SCANCODE_NONUSBACKSLASH, "IntlBackslash" }, { SDL_SCANCODE_APPLICATION, "ContextMenu" },
  { SDL_SCANCODE_LCTRL, "ControlLeft" }, { SDL_SCANCODE_LSHIFT, "ShiftLeft" }, { SDL_SCANCODE_LALT, "AltLeft" },
  { SDL_SCANCODE_LGUI, "MetaLeft" }, { SDL_SCANCODE_RCTRL, "ControlRight" }, { SDL_SCANCODE_RSHIFT, "ShiftRight" },
  { SDL_SCANCODE_RALT, "AltRight" }, { SDL_SCANCODE_RGUI, "MetaRight" },
};

static void key_code(SDL_Scancode s, char *out, size_t n) {
  if (s >= SDL_SCANCODE_A && s <= SDL_SCANCODE_Z) snprintf(out, n, "Key%c", 'A' + (int)(s - SDL_SCANCODE_A));
  else if (s >= SDL_SCANCODE_1 && s <= SDL_SCANCODE_0) snprintf(out, n, "Digit%d", (int)(s - SDL_SCANCODE_1 + 1) % 10);
  else if (s >= SDL_SCANCODE_F1 && s <= SDL_SCANCODE_F12) snprintf(out, n, "F%d", (int)(s - SDL_SCANCODE_F1) + 1);
  else if (s >= SDL_SCANCODE_KP_1 && s <= SDL_SCANCODE_KP_0) snprintf(out, n, "Numpad%d", (int)(s - SDL_SCANCODE_KP_1 + 1) % 10);
  else {
    for (size_t i = 0; i < sizeof(codes) / sizeof(codes[0]); i++) {
      if (codes[i].scancode == s) { snprintf(out, n, "%s", codes[i].code); return; }
    }
    snprintf(out, n, "Unidentified");
  }
}

static void key_chars(SDL_Scancode s, char *out) {
  const Uint32 c = SDL_GetKeyFromScancode(s, SDL_KMOD_NONE, false);
  if (c < 0x20 || c == 0x7f || c >= 0x110000 || (c & (SDLK_SCANCODE_MASK | SDLK_EXTENDED_MASK))) return;
  if (c < 0x80) *out++ = (char)c;
  else if (c < 0x800) { *out++ = (char)(0xc0 | c >> 6); *out++ = (char)(0x80 | (c & 63)); }
  else if (c < 0x10000) { *out++ = (char)(0xe0 | c >> 12); *out++ = (char)(0x80 | (c >> 6 & 63)); *out++ = (char)(0x80 | (c & 63)); }
  else { *out++ = (char)(0xf0 | c >> 18); *out++ = (char)(0x80 | (c >> 12 & 63)); *out++ = (char)(0x80 | (c >> 6 & 63)); *out++ = (char)(0x80 | (c & 63)); }
  *out = 0;
}

static porth_event *queue(int type, double x, double y) {
  if (event_count == 512) return NULL;
  porth_event *e = &events[event_count++];
  memset(e, 0, sizeof(*e));
  const double units = window_units();
  e->type = type;
  e->x = x / units;
  e->y = y / units;
  e->mods = mods();
  return e;
}

// PORTH_INPUT="60 down W; 240 up W; 100 move 640 400; 120 press 0; 130 release 0; 135 rel 8 -2; 140 pad 0 1; 150 stick 1 -0.5; 160 blur; 170 focus; 180 type hi; 190 wheel 0 -12":
// input posted to SDL's queue at those pump counts, so a run can be driven (and checked) with no one at the keyboard.
// rel moves the pointer by that much, pad sets a standard-mapping button's value, stick an axis's
static void scripted_input(void) {
  static const char *script;
  static int pumps, loaded;
  if (!loaded) { script = getenv("PORTH_INPUT"); loaded = 1; }
  pumps++;
  while (script && *script) {
    int at = 0, used = 0;
    char verb[16] = "", arg[32] = "";
    float x = 0, y = 0;
    if (sscanf(script, " %d %15[a-z]%n", &at, verb, &used) < 2) { script = NULL; break; }
    if (at > pumps) break;
    script += used;
    SDL_Event ev;
    SDL_zero(ev);
    if (!strcmp(verb, "down") || !strcmp(verb, "up")) {
      sscanf(script, " %31[^;]%n", arg, &used);
      script += used;
      ev.type = verb[0] == 'd' ? SDL_EVENT_KEY_DOWN : SDL_EVENT_KEY_UP;
      ev.key.scancode = SDL_GetScancodeFromName(arg);
      ev.key.down = verb[0] == 'd';
    } else if (!strcmp(verb, "move") || !strcmp(verb, "rel")) {
      sscanf(script, " %f %f%n", &x, &y, &used);
      script += used;
      x *= (float)window_units();
      y *= (float)window_units();
      // rel: motion with nowhere to arrive, as a locked pointer's is
      const int rel = verb[0] == 'r';
      ev.type = SDL_EVENT_MOUSE_MOTION;
      ev.motion.xrel = rel ? x : x - scripted_x;
      ev.motion.yrel = rel ? y : y - scripted_y;
      ev.motion.x = rel ? scripted_x : x;
      ev.motion.y = rel ? scripted_y : y;
    } else if (!strcmp(verb, "press") || !strcmp(verb, "release")) {
      int button = 0;
      sscanf(script, " %d%n", &button, &used);
      script += used;
      float mx = 0, my = 0;
      SDL_GetMouseState(&mx, &my);
      ev.type = verb[0] == 'p' ? SDL_EVENT_MOUSE_BUTTON_DOWN : SDL_EVENT_MOUSE_BUTTON_UP;
      ev.button.button = (Uint8)(button + 1);
      ev.button.down = verb[0] == 'p';
      ev.button.x = scripted_x;
      ev.button.y = scripted_y;
    } else if (!strcmp(verb, "wheel")) {
      // (in SDL's units: a notch, or a tenth of a pixel on a Mac's trackpad; up is positive)
      sscanf(script, " %f %f%n", &x, &y, &used);
      script += used;
      ev.type = SDL_EVENT_MOUSE_WHEEL;
      ev.wheel.x = x;
      ev.wheel.y = y;
      ev.wheel.mouse_x = scripted_x;
      ev.wheel.mouse_y = scripted_y;
    } else if (!strcmp(verb, "type")) {
      // text as a keyboard's, typed whether or not the page asked for any
      static char typed[8][32];
      static int next;
      char *text = typed[next++ & 7];
      text[0] = 0;
      sscanf(script, " %31[^;]%n", text, &used);
      script += used;
      ev.type = SDL_EVENT_TEXT_INPUT;
      ev.text.text = text;
    } else if (!strcmp(verb, "blur") || !strcmp(verb, "focus")) {
      ev.type = verb[0] == 'b' ? SDL_EVENT_WINDOW_FOCUS_LOST : SDL_EVENT_WINDOW_FOCUS_GAINED;
    } else if (!strcmp(verb, "pad") || !strcmp(verb, "stick")) {
      int n = 0;
      sscanf(script, " %d %f%n", &n, &x, &used);
      script += used;
      scripted_pad(verb[0] == 's', n, x);
    }
    if (ev.type == SDL_EVENT_MOUSE_MOTION) { scripted_x = ev.motion.x; scripted_y = ev.motion.y; }
    if (ev.type) SDL_PushEvent(&ev);
    while (*script == ' ' || *script == ';') script++;
  }
}

// fingers down, by the small number the page knows each by
static SDL_FingerID fingers[PORTH_TOUCHES];
static bool finger_down[PORTH_TOUCHES];
static int finger_slot(SDL_FingerID id, bool claim) {
  for (int i = 0; i < PORTH_TOUCHES; i++) if (finger_down[i] && fingers[i] == id) return i;
  for (int i = 0; claim && i < PORTH_TOUCHES; i++) if (!finger_down[i]) {
    finger_down[i] = true;
    fingers[i] = id;
    return i;
  }
  return -1;
}

int porth_pump(void) {
  // each turn of the loop: what was queued for the GL thread and the canvas thread since their last batch
  porth_glq_flush();
  porth_canvas_flush();
  event_count = 0;
  scripted_input();
  SDL_Event ev;
  porth_event *e;
  while (SDL_PollEvent(&ev)) {
    switch (ev.type) {
      case SDL_EVENT_QUIT:
      case SDL_EVENT_TERMINATING:
      case SDL_EVENT_WINDOW_CLOSE_REQUESTED:
        closed = 1;
        break;
      case SDL_EVENT_MOUSE_BUTTON_DOWN:
      case SDL_EVENT_MOUSE_BUTTON_UP:
        // dom buttons: 0 left, 1 middle, 2 right
        if ((e = queue(ev.type == SDL_EVENT_MOUSE_BUTTON_DOWN ? PORTH_DOWN : PORTH_UP, ev.button.x, ev.button.y))) e->button = ev.button.button - 1;
        break;
      case SDL_EVENT_MOUSE_MOTION:
        if ((e = queue(PORTH_MOVE, ev.motion.x, ev.motion.y))) {
          const double units = window_units();
          e->dx = ev.motion.xrel / units;
          e->dy = ev.motion.yrel / units;
        }
        break;
      case SDL_EVENT_MOUSE_WHEEL:
        if ((e = queue(PORTH_WHEEL, ev.wheel.mouse_x, ev.wheel.mouse_y))) {
#ifdef __APPLE__
          // SDL scales precise pixel deltas by 0.1
          const double step = 10;
#else
          const double step = 100;
#endif
          e->dx = ev.wheel.x * step;
          e->dy = -ev.wheel.y * step;
        }
        break;
      case SDL_EVENT_FINGER_DOWN:
      case SDL_EVENT_FINGER_MOTION:
      case SDL_EVENT_FINGER_UP:
      case SDL_EVENT_FINGER_CANCELED: {
        // a trackpad's fingers move the mouse, which reports them
        if (SDL_GetTouchDeviceType(ev.tfinger.touchID) != SDL_TOUCH_DEVICE_DIRECT) break;
        const int slot = finger_slot(ev.tfinger.fingerID, ev.type == SDL_EVENT_FINGER_DOWN);
        if (slot < 0) break;
        const int type = ev.type == SDL_EVENT_FINGER_DOWN ? PORTH_TOUCH_DOWN : ev.type == SDL_EVENT_FINGER_MOTION ? PORTH_TOUCH_MOVE : ev.type == SDL_EVENT_FINGER_UP ? PORTH_TOUCH_UP : PORTH_TOUCH_CANCEL;
        if (type == PORTH_TOUCH_UP || type == PORTH_TOUCH_CANCEL) finger_down[slot] = false;
        if ((e = queue(type, 0, 0))) {
          // a finger's place is a fraction of the window
          e->x = ev.tfinger.x * width;
          e->y = ev.tfinger.y * height;
          e->button = slot;
          e->dx = ev.tfinger.pressure;
        }
        break;
      }
      case SDL_EVENT_KEY_DOWN:
      case SDL_EVENT_KEY_UP:
        if ((e = queue(ev.type == SDL_EVENT_KEY_DOWN ? PORTH_KEYDOWN : PORTH_KEYUP, 0, 0))) {
          e->key = ev.key.scancode;
          e->repeat = ev.key.repeat;
          key_code(ev.key.scancode, e->code, sizeof(e->code));
          key_chars(ev.key.scancode, e->chars);
        }
        break;
      case SDL_EVENT_TEXT_INPUT:
        // an event's chars hold 15 bytes: longer text (a paste, an input method's) as several, cut between characters
        for (const char *text = ev.text.text; text && *text;) {
          size_t n = strlen(text);
          if (n > 15) for (n = 15; n > 0 && ((unsigned char)text[n] & 0xc0) == 0x80;) n--;
          if (n == 0 || !(e = queue(PORTH_TEXT, 0, 0))) break;
          memcpy(e->chars, text, n);
          text += n;
        }
        break;
      case SDL_EVENT_WINDOW_FOCUS_GAINED:
      case SDL_EVENT_WINDOW_FOCUS_LOST:
        focused = ev.type == SDL_EVENT_WINDOW_FOCUS_GAINED;
        break;
      // a phone putting the app away: SDL minimizes the window and takes its focus, the device is left to stop here
      case SDL_EVENT_DID_ENTER_BACKGROUND:
      case SDL_EVENT_WILL_ENTER_FOREGROUND:
        porth_audio_background(ev.type == SDL_EVENT_DID_ENTER_BACKGROUND);
        break;
      case SDL_EVENT_GAMEPAD_ADDED:
        pad_added(ev.gdevice.which);
        break;
      case SDL_EVENT_GAMEPAD_REMOVED:
        pad_removed(ev.gdevice.which);
        break;
    }
  }
  if (closed) return 0;
  const double w = width, h = height, s = scale;
  measure();
  return w != width || h != height || s != scale ? 2 : 1;
}

// rows are bottom-up in gl: flip them so row 0 is the top
void porth_dump(const char *path) {
  if (presenter) {
    presenter->dump(path);
    return;
  }
  int w = 0, h = 0;
  SDL_GetWindowSizeInPixels(window, &w, &h);
  uint8_t *px = malloc((size_t)w * h * 4);
  frame_end end = { w, h, overlay_on, { canvas_box[0], canvas_box[1], canvas_box[2], canvas_box[3] } };
  if (porth_glq_on) porth_glq_call(compose_run, &end);
    else compose_run(&end);
  glBindFramebuffer(GL_READ_FRAMEBUFFER, system_framebuffer);
  if (!system_framebuffer) glReadBuffer(GL_BACK);
  glPixelStorei(GL_PACK_ALIGNMENT, 4);
  glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, px);
  // the bundle a phone runs from is read-only: a relative path lands in the app's own data
  char *in_data = NULL;
  if (PORTH_MOBILE && path[0] != '/' && SDL_asprintf(&in_data, "%s%s", porth_data_path(), path) > 0) path = in_data;
  FILE *f = fopen(path, "wb");
  SDL_free(in_data);
  if (f) {
    fprintf(f, "P6\n%d %d\n255\n", w, h);
    for (int y = h - 1; y >= 0; y--) for (int x = 0; x < w; x++) fwrite(px + ((size_t)y * w + x) * 4, 1, 3, f);
    fclose(f);
  }
  free(px);
}

// --- images

static uint8_t *image_px;
static int image_w, image_h;

const uint8_t *porth_image_pixels(void) { return image_px; }

// --- PNG out (canvas.toDataURL, toBlob): SDL writes it into memory, kept until the next one

static uint8_t *png_out;
static size_t png_size;

size_t porth_encode_png(const uint8_t *rgba, int w, int h) {
  SDL_free(png_out);
  png_out = NULL;
  png_size = 0;
  SDL_Surface *surface = w > 0 && h > 0 ? SDL_CreateSurfaceFrom(w, h, SDL_PIXELFORMAT_RGBA32, (void *)rgba, w * 4) : NULL;
  SDL_IOStream *io = surface ? SDL_IOFromDynamicMem() : NULL;
  if (io && SDL_SavePNG_IO(surface, io, false)) {
    const Sint64 size = SDL_TellIO(io);
    const void *bytes = SDL_GetPointerProperty(SDL_GetIOProperties(io), SDL_PROP_IOSTREAM_DYNAMIC_MEMORY_POINTER, NULL);
    if (bytes && size > 0 && (png_out = SDL_malloc((size_t)size))) {
      memcpy(png_out, bytes, (size_t)size);
      png_size = (size_t)size;
    }
  }
  if (io) SDL_CloseIO(io);
  SDL_DestroySurface(surface);
  return png_size;
}
const uint8_t *porth_encoded_png(void) { return png_out; }

// the last PNG as a data: URL, until the next one
const char *porth_encoded_png_url(void) {
  static char *url;
  static const char digits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  static const char head[] = "data:image/png;base64,";
  SDL_free(url);
  url = SDL_malloc(sizeof head + (png_size + 2) / 3 * 4);
  if (!url) return "data:,";
  memcpy(url, head, sizeof head - 1);
  char *out = url + sizeof head - 1;
  for (size_t i = 0; i < png_size; i += 3) {
    const unsigned a = png_out[i], b = i + 1 < png_size ? png_out[i + 1] : 0, c = i + 2 < png_size ? png_out[i + 2] : 0;
    *out++ = digits[a >> 2];
    *out++ = digits[((a & 3) << 4) | (b >> 4)];
    *out++ = i + 1 < png_size ? digits[((b & 15) << 2) | (c >> 6)] : '=';
    *out++ = i + 2 < png_size ? digits[c & 63] : '=';
  }
  *out = 0;
  return url;
}
int porth_image_width(void) { return image_w; }
int porth_image_height(void) { return image_h; }

#ifdef __APPLE__
#include <ImageIO/ImageIO.h>
#include <CoreGraphics/CoreGraphics.h>
// what stb_image cannot read (WebP, AVIF, HEIC), as the system decodes it: straight-alpha RGBA in sRGB, malloc'd
static unsigned char *decode_system(const uint8_t *bytes, size_t size, int *w, int *h) {
  CFDataRef data = CFDataCreateWithBytesNoCopy(NULL, bytes, (CFIndex)size, kCFAllocatorNull);
  CGImageSourceRef source = data ? CGImageSourceCreateWithData(data, NULL) : NULL;
  CGImageRef image = source ? CGImageSourceCreateImageAtIndex(source, 0, NULL) : NULL;
  unsigned char *px = NULL;
  if (image) {
    const size_t iw = CGImageGetWidth(image), ih = CGImageGetHeight(image);
    px = iw > 0 && ih > 0 && iw < 65536 && ih < 65536 ? calloc(iw * ih, 4) : NULL;
    CGColorSpaceRef srgb = px ? CGColorSpaceCreateWithName(kCGColorSpaceSRGB) : NULL;
    CGContextRef context = srgb ? CGBitmapContextCreate(px, iw, ih, 8, iw * 4, srgb, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big) : NULL;
    if (context) {
      CGContextSetBlendMode(context, kCGBlendModeCopy);
      CGContextDrawImage(context, CGRectMake(0, 0, (CGFloat)iw, (CGFloat)ih), image);
      CGContextRelease(context);
      // CoreGraphics draws premultiplied only
      for (size_t i = 0; i < iw * ih * 4; i += 4) {
        const unsigned a = px[i + 3];
        if (a != 0 && a != 255) for (int c = 0; c < 3; c++) {
          const unsigned v = (px[i + c] * 255u + a / 2) / a;
          px[i + c] = (unsigned char)(v > 255 ? 255 : v);
        }
      }
      *w = (int)iw, *h = (int)ih;
    } else {
      free(px);
      px = NULL;
    }
    if (srgb) CGColorSpaceRelease(srgb);
    CGImageRelease(image);
  }
  if (source) CFRelease(source);
  if (data) CFRelease(data);
  return px;
}
#endif

int porth_decode_memory(const uint8_t *bytes, size_t size) {
  stbi_image_free(image_px);
  int channels = 0;
  image_px = stbi_load_from_memory(bytes, (int)size, &image_w, &image_h, &channels, 4);
#ifdef __APPLE__
  if (!image_px) image_px = decode_system(bytes, size, &image_w, &image_h);
#endif
  // an SVG (<img src="logo.svg">): drawn at its own size by nanosvg, in platform/porth_html.cpp
  if (!image_px) {
    unsigned char *rgba = NULL;
    if (porth_html_decode_svg(bytes, size, &image_w, &image_h, &rgba)) image_px = rgba;
  }
  return image_px != NULL;
}

int porth_decode(const char *path) {
  size_t size = 0;
  void *bytes = SDL_LoadFile(path, &size);
  if (!bytes) return 0;
  const int ok = porth_decode_memory(bytes, size);
  SDL_free(bytes);
  return ok;
}

// --- files and the system

const char *porth_base_path(void) {
  const char *base = SDL_GetBasePath();
  return base ? base : "";
}

const char *porth_data_path(void) {
  static char *path;
  if (path) return path;
  const char *dir = getenv("PORTH_DATA");
  if (dir && dir[0]) {
    SDL_CreateDirectory(dir);
    SDL_asprintf(&path, "%s/", dir);
  } else path = SDL_GetPrefPath(NULL, PORTH_NAME);
  return path ? path : "";
}

int porth_write_file(const char *path, const uint8_t *bytes, size_t size) {
  char *partial = NULL;
  const int ok = SDL_asprintf(&partial, "%s.partial", path) > 0 && SDL_SaveFile(partial, bytes, size) && SDL_RenamePath(partial, path);
  SDL_free(partial);
  return ok;
}

const uint8_t *porth_read_file(const char *path, size_t *size) {
  static void *last;
  SDL_free(last);
  return last = SDL_LoadFile(path, size);
}

#ifdef _WIN32
unsigned char __stdcall SystemFunction036(void *buffer, unsigned long size);
void porth_random(void *buffer, size_t size) { SystemFunction036(buffer, (unsigned long)size); }
#elif defined(__APPLE__)
void porth_random(void *buffer, size_t size) { arc4random_buf(buffer, size); }
#else
#include <unistd.h>
// getentropy takes at most 256 bytes a call
void porth_random(void *buffer, size_t size) {
  for (size_t at = 0; at < size; at += 256) getentropy((char *)buffer + at, size - at < 256 ? size - at : 256);
}
#endif
