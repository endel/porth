#include "porth.h"
#include "porth_window.h"
#include <SDL3/SDL.h>
#define SDL_MAIN_HANDLED
#include <SDL3/SDL_main.h>
#include <stdio.h>
#ifdef __APPLE__
#include <TargetConditionals.h>
#include <unistd.h>
#endif
#include <stdlib.h>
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
static unsigned default_framebuffer;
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
  SDL_SetMainReady();
  // iOS draws GLES itself; elsewhere it is ANGLE's or the system's EGL
  if (!PORTH_MOBILE) SDL_SetHint(SDL_HINT_OPENGL_ES_DRIVER, "1");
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

double porth_screen_scale(void) {
  return init() ? display_scale(SDL_GetPrimaryDisplay()) : 1;
}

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

// PORTH_ANGLE=metal: ANGLE's Metal backend instead of its default here, Apple's OpenGL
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

static void shown(void) {
  SDL_SetWindowMinimumSize(window, 160, 120);
  if (!hidden) {
    SDL_RaiseWindow(window);
    stay_awake();
  }
  measure();
}

int porth_open(const char *title, double w, double h, int antialias) {
  if (!init() || window) return 0;
#if defined(__APPLE__) && !PORTH_MOBILE
  find_angle();
  const char *backend = getenv("PORTH_ANGLE");
  if (backend && !strcmp(backend, "metal")) {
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

  // not every driver has a multisampled config: fall back to none
  for (int samples = antialias ? 4 : 0; !window; samples = 0) {
    SDL_GL_SetAttribute(SDL_GL_MULTISAMPLEBUFFERS, samples ? 1 : 0);
    SDL_GL_SetAttribute(SDL_GL_MULTISAMPLESAMPLES, samples);
    window = create_window(title, w, h, SDL_WINDOW_OPENGL);
    if (window && !(context = SDL_GL_CreateContext(window))) {
      SDL_DestroyWindow(window);
      window = NULL;
    }
    if (!window && !samples) {
      fprintf(stderr, "porth: no GLES 3.0 context: %s\n", SDL_GetError());
      return 0;
    }
  }
  SDL_GL_MakeCurrent(window, context);
  const int missing = porth_gl_load(gl_symbol);
  if (missing) {
    fprintf(stderr, "porth: the GL driver lacks %d GLES 3.0 functions\n", missing);
    return 0;
  }
#if PORTH_MOBILE
  default_framebuffer = (unsigned)SDL_GetNumberProperty(SDL_GetWindowProperties(window), SDL_PROP_WINDOW_UIKIT_OPENGL_FRAMEBUFFER_NUMBER, 0);
#endif
  if (getenv("PORTH_DEBUG")) fprintf(stderr, "porth: renderer %s\n", (const char *)glGetString(0x1F01));
  SDL_GL_SetSwapInterval(1);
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

unsigned porth_default_framebuffer(void) { return default_framebuffer; }

double porth_width(void) { return width; }
double porth_height(void) { return height; }
double porth_scale(void) { return scale; }

int porth_on_screen(void) {
  return (SDL_GetWindowFlags(window) & (SDL_WINDOW_MINIMIZED | SDL_WINDOW_HIDDEN | SDL_WINDOW_OCCLUDED)) == 0;
}

void porth_vsync(int on) {
  if (presenter) presenter->vsync(on);
    else SDL_GL_SetSwapInterval(on ? 1 : 0);
}

double porth_max_fps(void) {
  const SDL_DisplayMode *mode = SDL_GetCurrentDisplayMode(SDL_GetDisplayForWindow(window));
  return mode && mode->refresh_rate > 0 ? mode->refresh_rate : 60;
}

unsigned porth_draws;
void porth_present(void) {
  if (presenter) presenter->present();
    else SDL_GL_SwapWindow(window);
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

// PORTH_INPUT="60 down W; 240 up W; 100 move 640 400; 120 press 0; 130 release 0": input posted to SDL's queue at
// those pump counts, so a run can be driven (and checked) with no one at the keyboard
static void scripted_input(void) {
  static const char *script;
  static int pumps, loaded;
  if (!loaded) { script = getenv("PORTH_INPUT"); loaded = 1; }
  pumps++;
  while (script && *script) {
    int at = 0, used = 0;
    char verb[16] = "", arg[32] = "";
    float x = 0, y = 0;
    if (sscanf(script, " %d %15s%n", &at, verb, &used) < 2) { script = NULL; break; }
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
    } else if (!strcmp(verb, "move")) {
      sscanf(script, " %f %f%n", &x, &y, &used);
      script += used;
      ev.type = SDL_EVENT_MOUSE_MOTION;
      ev.motion.x = x * (float)window_units();
      ev.motion.y = y * (float)window_units();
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
    }
    if (ev.type == SDL_EVENT_MOUSE_MOTION) { scripted_x = ev.motion.x; scripted_y = ev.motion.y; }
    if (ev.type) SDL_PushEvent(&ev);
    while (*script == ' ' || *script == ';') script++;
  }
}

int porth_pump(void) {
  event_count = 0;
  scripted_input();
  SDL_Event ev;
  porth_event *e;
  while (SDL_PollEvent(&ev)) {
    switch (ev.type) {
      case SDL_EVENT_QUIT:
      case SDL_EVENT_WINDOW_CLOSE_REQUESTED:
        closed = 1;
        break;
      case SDL_EVENT_MOUSE_BUTTON_DOWN:
      case SDL_EVENT_MOUSE_BUTTON_UP:
        // dom buttons: 0 left, 1 middle, 2 right
        if ((e = queue(ev.type == SDL_EVENT_MOUSE_BUTTON_DOWN ? PORTH_DOWN : PORTH_UP, ev.button.x, ev.button.y))) e->button = ev.button.button - 1;
        break;
      case SDL_EVENT_MOUSE_MOTION:
        queue(PORTH_MOVE, ev.motion.x, ev.motion.y);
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
      case SDL_EVENT_KEY_DOWN:
      case SDL_EVENT_KEY_UP:
        if ((e = queue(ev.type == SDL_EVENT_KEY_DOWN ? PORTH_KEYDOWN : PORTH_KEYUP, 0, 0))) {
          e->key = ev.key.scancode;
          e->repeat = ev.key.repeat;
          key_code(ev.key.scancode, e->code, sizeof(e->code));
          key_chars(ev.key.scancode, e->chars);
        }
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
  glBindFramebuffer(GL_READ_FRAMEBUFFER, default_framebuffer);
  if (!default_framebuffer) glReadBuffer(GL_BACK);
  glPixelStorei(GL_PACK_ALIGNMENT, 4);
  glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, px);
  FILE *f = fopen(path, "wb");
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
int porth_image_width(void) { return image_w; }
int porth_image_height(void) { return image_h; }

int porth_decode_memory(const uint8_t *bytes, size_t size) {
  stbi_image_free(image_px);
  int channels = 0;
  image_px = stbi_load_from_memory(bytes, (int)size, &image_w, &image_h, &channels, 4);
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
