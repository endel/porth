// CanvasRenderingContext2D's drawing, on plutovg. The JS side keeps the DOM's state model (styles, fonts,
// alignment) and calls in here with numbers; pixels come back as straight RGBA for texture uploads.
#include "porth_canvas.h"
#include "porth_html.h"
#include "porth_ab.h"
#include <plutovg.h>
#include <SDL3/SDL.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <math.h>

#define MAX_CANVASES 1024
static struct {
  plutovg_surface_t *surface;
  plutovg_canvas_t *canvas;
  // how many save()s are open, and how many were when the clip in force was set (-1 with none): plutovg does not
  // say whether there is one. Only the restore of that save takes it away.
  int saves, clip_at;
  // nothing drawn since the surface was made or wholly cleared: clearing it again changes nothing
  int blank;
} canvases[MAX_CANVASES];

#define C(id) (canvases[id].canvas)

// --- the drawing on a thread of its own (PORTH_CANVAS_THREAD=0 keeps it on the page's), as a browser rasterizes a canvas off the page's
// thread: the page's calls that only draw go into a queue (with copies of what they point at) and the page goes on;
// a call that answers or reads the pixels (create, read, copy, the overlay's surface, a cached image) waits for the
// queue to empty and runs on the page's thread. Fonts are looked up on the page's thread (the faces are the
// overlay's too) and measured there from the face and size each canvas has, kept here through save and restore.
// One producer: the thread that started the queue (the page's); a worker's thread draws its own canvases itself.

#define CQ_RING (16u << 20)
#define CQ_HEAD 16
// a call carrying more than this waits for the queue and runs on the page's thread instead
#define CQ_LARGEST (CQ_RING / 8)
typedef void (*cq_fn)(void *);
typedef struct { cq_fn run; uint32_t size; } cq_head;
static unsigned char *cq_ring;
static uint32_t cq_at, cq_seen, cq_pending, cq_published;
// calls are told to the canvas thread in batches, as GL commands are to the GL thread (porth_glq.c): once this many
// bytes are queued, and when the page's thread waits for the canvas thread, gives it a job (porth_canvas_post) or
// takes its turn at the events (porth_canvas_flush). PORTH_CANVAS_PUBLISH=<bytes>; 0 tells every call, as it was.
// PORTH_CANVAS_SPINS=<n>: how many times the canvas thread looks for work before it sleeps.
#define CQ_IDLE_SPINS 4000
static uint32_t cq_publish_bytes = 4096;
static unsigned cq_idle_spins = CQ_IDLE_SPINS;
static int cq_ab_publish, cq_ab_spins;
static SDL_AtomicU32 cq_written, cq_read;
static SDL_AtomicInt cq_sleeping, cq_draining;
static SDL_Semaphore *cq_wake, *cq_drained;
static int cq_state = -1;
static _Thread_local int cq_here, cq_producer;

static int SDLCALL cq_main(void *unused) {
  (void)unused;
  cq_here = 1;
  uint32_t r = 0;
  for (;;) {
    uint32_t end = SDL_GetAtomicU32(&cq_written);
    if (end == r) {
      const unsigned looks = cq_ab_spins && porth_ab_off ? CQ_IDLE_SPINS : cq_idle_spins;
      for (unsigned spins = 0; spins < looks && (end = SDL_GetAtomicU32(&cq_written)) == r; spins++) SDL_CPUPauseInstruction();
      if (end == r) {
        SDL_SetAtomicInt(&cq_sleeping, 1);
        // the page's thread wakes only a sleeper it sees: it saw this one if it cleared the flag
        if (SDL_GetAtomicU32(&cq_written) == r || !SDL_CompareAndSwapAtomicInt(&cq_sleeping, 1, 0)) SDL_WaitSemaphore(cq_wake);
        continue;
      }
    }
    while (r != end) {
      cq_head *h = (cq_head *)(cq_ring + (r & (CQ_RING - 1)));
      const uint32_t size = h->size;
      if (h->run) h->run((unsigned char *)h + CQ_HEAD);
      r += size;
      SDL_SetAtomicU32(&cq_read, r);
    }
    // a page's thread waiting for all of it is woken, as this thread is (cq_publish)
    if (SDL_GetAtomicInt(&cq_draining) && SDL_CompareAndSwapAtomicInt(&cq_draining, 1, 0)) SDL_SignalSemaphore(cq_drained);
  }
  return 0;
}

// on the page's thread, with the canvas thread running: the call is queued (nonzero) or runs here
static int cq_queued(void) {
  if (cq_state < 0) {
    cq_state = 0;
    const char *env = SDL_getenv("PORTH_CANVAS_THREAD");
    const char *publish = SDL_getenv("PORTH_CANVAS_PUBLISH"), *spins = SDL_getenv("PORTH_CANVAS_SPINS");
    if (publish && atoi(publish) >= 0) cq_publish_bytes = (uint32_t)atoi(publish);
    if (spins && atoi(spins) >= 0) cq_idle_spins = (unsigned)atoi(spins);
    cq_ab_publish = porth_ab_is("publish");
    cq_ab_spins = porth_ab_is("spins");
    if (!(env && env[0] == '0')) {
      cq_ring = malloc(CQ_RING);
      cq_wake = SDL_CreateSemaphore(0);
      cq_drained = SDL_CreateSemaphore(0);
      if (cq_ring && cq_wake && cq_drained && SDL_CreateThread(cq_main, "porth canvas", NULL)) {
        cq_state = 1;
        cq_producer = 1;
      }
    }
  }
  return cq_state == 1 && cq_producer;
}

static void cq_spin(unsigned *spins) {
  if (++*spins < 20000) SDL_CPUPauseInstruction();
    else SDL_Delay(1);
}
static void cq_publish(void) {
  cq_published = cq_at;
  SDL_SetAtomicU32(&cq_written, cq_at);
  if (SDL_GetAtomicInt(&cq_sleeping) && SDL_CompareAndSwapAtomicInt(&cq_sleeping, 1, 0)) SDL_SignalSemaphore(cq_wake);
}
static void cq_room(uint32_t bytes) {
  if (cq_at + bytes - cq_seen <= CQ_RING) return;
  if (cq_published != cq_at) cq_publish();
  for (unsigned spins = 0;; cq_spin(&spins)) {
    cq_seen = SDL_GetAtomicU32(&cq_read);
    if (cq_at + bytes - cq_seen <= CQ_RING) return;
  }
}
// where the call's `bytes` of arguments go; cq_commit() sends it
static void *cq_post(cq_fn run, size_t bytes) {
  const uint32_t size = (uint32_t)((CQ_HEAD + bytes + 15) & ~(size_t)15);
  uint32_t off = cq_at & (CQ_RING - 1);
  if (off + size > CQ_RING) {
    // the ring's end is skipped, read by the canvas thread with the call after it
    const uint32_t skip = CQ_RING - off;
    cq_room(skip + size);
    cq_head *h = (cq_head *)(cq_ring + off);
    h->run = NULL;
    h->size = skip;
    cq_at += skip;
    off = 0;
  } else cq_room(size);
  cq_head *h = (cq_head *)(cq_ring + off);
  h->run = run;
  h->size = size;
  cq_pending = size;
  return (unsigned char *)h + CQ_HEAD;
}
// PORTH_CANVAS_THREAD_STATS=1: every 600 turns of the loop, what a turn queued and how long the page's thread
// waited for the canvas thread to have drawn it
static int cq_counting = -1;
static unsigned cq_calls, cq_waits, cq_turns;
static Uint64 cq_bytes, cq_waited;
static void cq_commit(void) {
  if (cq_counting > 0) cq_calls++, cq_bytes += cq_pending;
  cq_at += cq_pending;
  if (cq_at - cq_published >= (cq_ab_publish && porth_ab_off ? 0u : cq_publish_bytes)) cq_publish();
}
// everything queued drawn: the canvases are the page's thread's until it queues again
static void cq_drain(void) {
  if (cq_state != 1 || !cq_producer) return;
  if (cq_published != cq_at) cq_publish();
  const Uint64 t0 = cq_counting > 0 ? SDL_GetPerformanceCounter() : 0;
  // a short spin, then asleep until the canvas thread has caught up: not SDL_Delay's whole millisecond
  for (unsigned spins = 0; SDL_GetAtomicU32(&cq_read) != cq_at; spins++) {
    if (spins < 20000) { SDL_CPUPauseInstruction(); continue; }
    SDL_SetAtomicInt(&cq_draining, 1);
    // the canvas thread signals only a waiter it sees: it saw this one if it cleared the flag
    if (SDL_GetAtomicU32(&cq_read) != cq_at || !SDL_CompareAndSwapAtomicInt(&cq_draining, 1, 0)) SDL_WaitSemaphore(cq_drained);
  }
  cq_seen = cq_at;
  if (cq_counting > 0) cq_waits++, cq_waited += SDL_GetPerformanceCounter() - t0;
}

// each canvas's font as the page's thread last set it, through save and restore: the faces its text is drawn with and
// measured from
#define CQ_SAVES 32
typedef struct { struct porth_font_list *list; plutovg_font_face_t *face; float size; } canvas_font;
static struct { canvas_font now; int depth, lost; canvas_font saved[CQ_SAVES]; } cq_font[MAX_CANVASES];
static void cq_font_reset(int id) {
  if (id <= 0 || id >= MAX_CANVASES) return;
  cq_font[id].now = (canvas_font){ NULL, NULL, 12 };
  cq_font[id].depth = 0;
  cq_font[id].lost = 0;
}
static void cq_font_save(int id) {
  if (id <= 0 || id >= MAX_CANVASES) return;
  if (cq_font[id].depth < CQ_SAVES) cq_font[id].saved[cq_font[id].depth] = cq_font[id].now;
  cq_font[id].depth++;
}
static void cq_font_restore(int id) {
  if (id <= 0 || id >= MAX_CANVASES || cq_font[id].depth == 0) return;
  // past the saves kept, the font is no longer known here
  if (--cq_font[id].depth >= CQ_SAVES) cq_font[id].lost = 1;
  else cq_font[id].now = cq_font[id].saved[cq_font[id].depth];
}

// for the overlay (porth_html.cpp): a canvas's pixels as an image in the page
plutovg_surface_t *porth_canvas_surface(int id) {
  if (cq_queued()) cq_drain();
  return id > 0 && id < MAX_CANVASES ? canvases[id].surface : NULL;
}

// For the overlay too, so that a canvas drawn on each frame need not be waited for by the page's thread: each
// canvas's size as the page's thread last made it (a resize is queued, so the surface may not be that yet), a job
// run on the canvas thread after everything queued before it, and the pixels as they are for such a job.
static struct { int w, h; } cq_size[MAX_CANVASES];
static void cq_sized(int id, int w, int h) {
  if (id <= 0 || id >= MAX_CANVASES) return;
  cq_size[id].w = w > 0 ? w : 1;
  cq_size[id].h = h > 0 ? h : 1;
}
// 0 when the calling thread has no canvas thread drawing for it
int porth_canvas_queued_size(int id, int *w, int *h) {
  if (!cq_queued() || id <= 0 || id >= MAX_CANVASES || cq_size[id].w <= 0) return 0;
  *w = cq_size[id].w;
  *h = cq_size[id].h;
  return 1;
}
// fn with a copy of the bytes at arg, in its turn on the canvas thread; 0 when the calling thread has none
int porth_canvas_post(void (*fn)(void *), const void *arg, size_t bytes) {
  if (!cq_queued()) return 0;
  void *a = cq_post(fn, bytes);
  if (bytes) memcpy(a, arg, bytes);
  cq_commit();
  if (cq_published != cq_at) cq_publish();
  return 1;
}
// on the page's thread: the canvas thread is told of every call queued so far
void porth_canvas_flush(void) {
  if (cq_state == 1 && cq_producer && cq_published != cq_at) cq_publish();
  if (cq_counting < 0) cq_counting = SDL_getenv("PORTH_CANVAS_THREAD_STATS") != NULL;
  if (cq_counting > 0 && ++cq_turns == 600) {
    fprintf(stderr, "porth: canvas thread, a turn of the loop: %.1f calls and %.1f KB queued, %.2f waits for it of %.3f ms together\n",
      cq_calls / 600.0, cq_bytes / 600.0 / 1024, cq_waits / 600.0, cq_waited * 1000.0 / SDL_GetPerformanceFrequency() / 600.0);
    cq_turns = cq_calls = cq_waits = 0;
    cq_bytes = cq_waited = 0;
  }
}
plutovg_surface_t *porth_canvas_surface_queued(int id) { return id > 0 && id < MAX_CANVASES ? canvases[id].surface : NULL; }

static void attach(int id, int w, int h) {
  canvases[id].surface = plutovg_surface_create(w > 0 ? w : 1, h > 0 ? h : 1);
  canvases[id].canvas = plutovg_canvas_create(canvases[id].surface);
  canvases[id].saves = 0;
  canvases[id].clip_at = -1;
  canvases[id].blank = 1;
}

int porth_canvas_create(int w, int h) {
  // a slot freed by a destroy still in the queue is not free yet
  if (cq_queued()) cq_drain();
  for (int id = 1; id < MAX_CANVASES; id++) {
    if (canvases[id].canvas) continue;
    attach(id, w, h);
    cq_font_reset(id);
    cq_sized(id, w, h);
    return id;
  }
  return 0;
}

void porth_canvas_destroy(int id) {
  if (!C(id)) return;
  plutovg_canvas_destroy(canvases[id].canvas);
  plutovg_surface_destroy(canvases[id].surface);
  canvases[id].canvas = NULL;
  canvases[id].surface = NULL;
}

// resizing clears the canvas and resets its state, as in the DOM
void porth_canvas_resize(int id, int w, int h) {
  porth_canvas_destroy(id);
  attach(id, w, h);
}

// the surface is never smaller than 1x1, a canvas can be 0x0: only what fits the caller's buffer is written
void porth_canvas_read(int id, uint8_t *rgba, size_t capacity) {
  if (cq_queued()) cq_drain();
  plutovg_surface_t *s = canvases[id].surface;
  const int w = plutovg_surface_get_width(s), h = plutovg_surface_get_height(s);
  if ((size_t)w * (size_t)h * 4 > capacity) return;
  plutovg_convert_argb_to_rgba(rgba, plutovg_surface_get_data(s), w, h, plutovg_surface_get_stride(s));
}

// putImageData: straight RGBA in, replacing what is there
typedef struct { int id, x, y, w, h; } cq_write;
static void run_write(void *p) {
  const cq_write *a = p;
  porth_canvas_write(a->id, (const uint8_t *)(a + 1), a->x, a->y, a->w, a->h);
}
void porth_canvas_write(int id, const uint8_t *rgba, int x, int y, int w, int h) {
  if (cq_queued()) {
    const size_t bytes = w > 0 && h > 0 ? (size_t)w * (size_t)h * 4 : 0;
    if (bytes <= CQ_LARGEST) {
      cq_write *a = cq_post(run_write, sizeof *a + bytes);
      *a = (cq_write){ id, x, y, w, h };
      if (bytes) memcpy(a + 1, rgba, bytes);
      cq_commit();
      return;
    }
    cq_drain();
  }
  canvases[id].blank = 0;
  plutovg_surface_t *s = canvases[id].surface;
  const int sw = plutovg_surface_get_width(s), sh = plutovg_surface_get_height(s), stride = plutovg_surface_get_stride(s);
  uint8_t *data = plutovg_surface_get_data(s);
  for (int row = 0; row < h; row++) {
    const int py = y + row;
    if (py < 0 || py >= sh) continue;
    for (int col = 0; col < w; col++) {
      const int px = x + col;
      if (px < 0 || px >= sw) continue;
      const uint8_t *p = rgba + ((size_t)row * w + col) * 4;
      const uint32_t a = p[3];
      const uint32_t r = (p[0] * a + 127) / 255, g = (p[1] * a + 127) / 255, b = (p[2] * a + 127) / 255;
      *(uint32_t *)(data + (size_t)py * stride + (size_t)px * 4) = a << 24 | r << 16 | g << 8 | b;
    }
  }
}

void porth_canvas_save(int id) {
  plutovg_canvas_save(C(id));
  canvases[id].saves++;
}
void porth_canvas_restore(int id) {
  plutovg_canvas_restore(C(id));
  if (canvases[id].saves > 0 && --canvases[id].saves < canvases[id].clip_at) canvases[id].clip_at = -1;
}

void porth_canvas_set_matrix(int id, float a, float b, float c, float d, float e, float f) {
  const plutovg_matrix_t m = { a, b, c, d, e, f };
  plutovg_canvas_set_matrix(C(id), &m);
}

void porth_canvas_color(int id, float r, float g, float b, float a) { plutovg_canvas_set_rgba(C(id), r, g, b, a); }

// geometry: x1 y1 x2 y2 for linear, x1 y1 r1 x2 y2 r2 for radial; stops are offset r g b a each
typedef struct { int id, radial, count; float g[6]; } cq_gradient;
static void run_gradient(void *p) {
  const cq_gradient *a = p;
  porth_canvas_gradient(a->id, a->radial, a->g, (const float *)(a + 1), a->count);
}
void porth_canvas_gradient(int id, int radial, const float *g, const float *stops, int count) {
  if (cq_queued()) {
    const size_t bytes = (size_t)(count > 0 ? count : 0) * 5 * sizeof(float);
    cq_gradient *a = cq_post(run_gradient, sizeof *a + bytes);
    a->id = id; a->radial = radial; a->count = count;
    memcpy(a->g, g, (radial ? 6 : 4) * sizeof(float));
    if (bytes) memcpy(a + 1, stops, bytes);
    cq_commit();
    return;
  }
  plutovg_gradient_stop_t *list = malloc(sizeof(plutovg_gradient_stop_t) * (count > 0 ? count : 1));
  for (int i = 0; i < count; i++) {
    list[i].offset = stops[i * 5];
    list[i].color = (plutovg_color_t){ stops[i * 5 + 1], stops[i * 5 + 2], stops[i * 5 + 3], stops[i * 5 + 4] };
  }
  // plutovg's radial gradient is (end circle, start circle)
  if (radial) plutovg_canvas_set_radial_gradient(C(id), g[3], g[4], g[5], g[0], g[1], g[2], PLUTOVG_SPREAD_METHOD_PAD, list, count, NULL);
    else plutovg_canvas_set_linear_gradient(C(id), g[0], g[1], g[2], g[3], PLUTOVG_SPREAD_METHOD_PAD, list, count, NULL);
  free(list);
}

static plutovg_surface_t *surface_of(const uint8_t *rgba, int w, int h) {
  plutovg_surface_t *s = plutovg_surface_create(w, h);
  plutovg_convert_rgba_to_argb(plutovg_surface_get_data(s), rgba, w, h, plutovg_surface_get_stride(s));
  return s;
}

// an image's pixels converted once: drawImage and patterns of an <img> or ImageBitmap, whose pixels never change,
// converted their whole source on every call (a sprite drawn from a sheet converted the sheet). Kept by the key the
// runtime gives each pixel buffer (never reused, so a freed buffer's address can't match), least recently used out
// past the budget; an image larger than a quarter of it is converted each time, as before
#define KEPT_SLOTS 64
#define KEPT_BUDGET ((size_t)256 << 20)
static struct { double key; int w, h; plutovg_surface_t *s; unsigned long long used; } kept[KEPT_SLOTS];
static unsigned long long kept_clock;
static size_t kept_bytes;
static plutovg_surface_t *kept_surface(const uint8_t *rgba, int w, int h, double key) {
  for (int i = 0; i < KEPT_SLOTS; i++) {
    if (kept[i].s && kept[i].key == key && kept[i].w == w && kept[i].h == h) {
      kept[i].used = ++kept_clock;
      return kept[i].s;
    }
  }
  const size_t bytes = (size_t)w * (size_t)h * 4;
  if (bytes > KEPT_BUDGET / 4) return NULL;
  int slot = -1;
  for (;;) {
    int free_slot = -1, oldest = -1;
    for (int i = 0; i < KEPT_SLOTS; i++) {
      if (!kept[i].s) { if (free_slot < 0) free_slot = i; }
      else if (oldest < 0 || kept[i].used < kept[oldest].used) oldest = i;
    }
    if (free_slot >= 0 && kept_bytes + bytes <= KEPT_BUDGET) { slot = free_slot; break; }
    if (oldest < 0) break;
    kept_bytes -= (size_t)kept[oldest].w * (size_t)kept[oldest].h * 4;
    plutovg_surface_destroy(kept[oldest].s);
    kept[oldest].s = NULL;
  }
  if (slot < 0) return NULL;
  kept[slot].s = surface_of(rgba, w, h);
  kept[slot].key = key;
  kept[slot].w = w;
  kept[slot].h = h;
  kept[slot].used = ++kept_clock;
  kept_bytes += bytes;
  return kept[slot].s;
}

void porth_canvas_pattern(int id, const uint8_t *rgba, int w, int h) {
  if (cq_queued()) cq_drain();
  plutovg_surface_t *s = surface_of(rgba, w, h);
  plutovg_canvas_set_texture(C(id), s, PLUTOVG_TEXTURE_TYPE_TILED, 1, NULL);
  plutovg_surface_destroy(s);
}
void porth_canvas_pattern_kept(int id, const uint8_t *rgba, int w, int h, double key) {
  if (cq_queued()) cq_drain();
  plutovg_surface_t *s = kept_surface(rgba, w, h, key);
  if (!s) {
    porth_canvas_pattern(id, rgba, w, h);
    return;
  }
  plutovg_canvas_set_texture(C(id), s, PLUTOVG_TEXTURE_TYPE_TILED, 1, NULL);
}

void porth_canvas_alpha(int id, float alpha) { plutovg_canvas_set_opacity(C(id), alpha); }

static const plutovg_operator_t operators[] = {
  PLUTOVG_OPERATOR_SRC_OVER, PLUTOVG_OPERATOR_SRC, PLUTOVG_OPERATOR_CLEAR, PLUTOVG_OPERATOR_DST_OVER, PLUTOVG_OPERATOR_SRC_IN,
  PLUTOVG_OPERATOR_DST_IN, PLUTOVG_OPERATOR_SRC_OUT, PLUTOVG_OPERATOR_DST_OUT, PLUTOVG_OPERATOR_SRC_ATOP, PLUTOVG_OPERATOR_DST_ATOP,
  PLUTOVG_OPERATOR_XOR,
};
void porth_canvas_operator(int id, int op) { plutovg_canvas_set_operator(C(id), operators[op >= 0 && op < 11 ? op : 0]); }

void porth_canvas_line(int id, float width, int cap, int join, float miter) {
  plutovg_canvas_set_line_width(C(id), width);
  plutovg_canvas_set_line_cap(C(id), cap == 1 ? PLUTOVG_LINE_CAP_ROUND : cap == 2 ? PLUTOVG_LINE_CAP_SQUARE : PLUTOVG_LINE_CAP_BUTT);
  plutovg_canvas_set_line_join(C(id), join == 1 ? PLUTOVG_LINE_JOIN_ROUND : join == 2 ? PLUTOVG_LINE_JOIN_BEVEL : PLUTOVG_LINE_JOIN_MITER);
  plutovg_canvas_set_miter_limit(C(id), miter);
}

typedef struct { int id, count; float offset; } cq_dash;
static void run_dash(void *p) {
  const cq_dash *a = p;
  porth_canvas_dash(a->id, a->offset, (const float *)(a + 1), a->count);
}
void porth_canvas_dash(int id, float offset, const float *dashes, int count) {
  if (cq_queued()) {
    const size_t bytes = (size_t)(count > 0 ? count : 0) * sizeof(float);
    cq_dash *a = cq_post(run_dash, sizeof *a + bytes);
    *a = (cq_dash){ id, count, offset };
    if (bytes) memcpy(a + 1, dashes, bytes);
    cq_commit();
    return;
  }
  plutovg_canvas_set_dash(C(id), offset, dashes, count);
}

// --- the current path

void porth_canvas_begin(int id) { plutovg_canvas_new_path(C(id)); }
void porth_canvas_move_to(int id, float x, float y) { plutovg_canvas_move_to(C(id), x, y); }
void porth_canvas_line_to(int id, float x, float y) { plutovg_canvas_line_to(C(id), x, y); }
void porth_canvas_quad_to(int id, float x1, float y1, float x, float y) { plutovg_canvas_quad_to(C(id), x1, y1, x, y); }
void porth_canvas_cubic_to(int id, float x1, float y1, float x2, float y2, float x, float y) { plutovg_canvas_cubic_to(C(id), x1, y1, x2, y2, x, y); }
void porth_canvas_arc(int id, float cx, float cy, float r, float a0, float a1, int ccw) { plutovg_canvas_arc(C(id), cx, cy, r, a0, a1, ccw != 0); }
void porth_canvas_rect(int id, float x, float y, float w, float h) { plutovg_canvas_rect(C(id), x, y, w, h); }
void porth_canvas_round_rect(int id, float x, float y, float w, float h, float r) { plutovg_canvas_round_rect(C(id), x, y, w, h, r, r); }
void porth_canvas_close(int id) { plutovg_canvas_close_path(C(id)); }

// fill, stroke and clip leave the path in place, as the DOM's do
void porth_canvas_fill(int id, int even_odd) {
  plutovg_canvas_set_fill_rule(C(id), even_odd ? PLUTOVG_FILL_RULE_EVEN_ODD : PLUTOVG_FILL_RULE_NON_ZERO);
  canvases[id].blank = 0;
  plutovg_canvas_fill_preserve(C(id));
}
void porth_canvas_stroke(int id) {
  canvases[id].blank = 0;
  plutovg_canvas_stroke_preserve(C(id));
}
void porth_canvas_clip(int id, int even_odd) {
  plutovg_canvas_set_fill_rule(C(id), even_odd ? PLUTOVG_FILL_RULE_EVEN_ODD : PLUTOVG_FILL_RULE_NON_ZERO);
  plutovg_canvas_clip_preserve(C(id));
  if (canvases[id].clip_at < 0) canvases[id].clip_at = canvases[id].saves;
}

// --- Path2D: a path of its own, as commands of 7 numbers (an op's code, as porth_canvas_op's, then its 6 numbers)

static plutovg_path_t *build_path(const float *ops, int count) {
  plutovg_path_t *path = plutovg_path_create();
  for (int i = 0; i < count; i++) {
    const float *o = ops + (size_t)i * 7;
    switch ((int)o[0]) {
      case 8: plutovg_path_move_to(path, o[1], o[2]); break;
      case 9: plutovg_path_line_to(path, o[1], o[2]); break;
      case 10: plutovg_path_quad_to(path, o[1], o[2], o[3], o[4]); break;
      case 11: plutovg_path_cubic_to(path, o[1], o[2], o[3], o[4], o[5], o[6]); break;
      case 12: plutovg_path_add_arc(path, o[1], o[2], o[3], o[4], o[5], o[6] != 0); break;
      case 13: plutovg_path_add_rect(path, o[1], o[2], o[3], o[4]); break;
      case 14: plutovg_path_add_round_rect(path, o[1], o[2], o[3], o[4], o[5], o[5]); break;
      case 15: plutovg_path_close(path); break;
    }
  }
  return path;
}

// a Path2D filled (mode 0), stroked (1) or made the clip (2): the current path is left as it was
typedef struct { int id, mode, even_odd, count; } cq_path;
static void run_path(void *p) {
  const cq_path *a = p;
  porth_canvas_path(a->id, a->mode, a->even_odd, (const float *)(a + 1), a->count);
}
void porth_canvas_path(int id, int mode, int even_odd, const float *ops, int count) {
  if (cq_queued()) {
    const size_t bytes = (size_t)(count > 0 ? count : 0) * 7 * sizeof(float);
    if (bytes <= CQ_LARGEST) {
      cq_path *a = cq_post(run_path, sizeof *a + bytes);
      *a = (cq_path){ id, mode, even_odd, count };
      if (bytes) memcpy(a + 1, ops, bytes);
      cq_commit();
      return;
    }
    cq_drain();
  }
  plutovg_path_t *path = build_path(ops, count);
  plutovg_canvas_set_fill_rule(C(id), even_odd ? PLUTOVG_FILL_RULE_EVEN_ODD : PLUTOVG_FILL_RULE_NON_ZERO);
  canvases[id].blank = 0;
  if (mode == 0) plutovg_canvas_fill_path(C(id), path);
  else if (mode == 1) plutovg_canvas_stroke_path(C(id), path);
  else {
    plutovg_canvas_clip_path(C(id), path);
    if (canvases[id].clip_at < 0) canvases[id].clip_at = canvases[id].saves;
  }
  plutovg_path_destroy(path);
}

// SVG path data (new Path2D("M0 0L10 10Z")) as commands into out, capacity of them at most: how many there are
int porth_canvas_parse_path(const char *data, float *out, int capacity) {
  plutovg_path_t *path = plutovg_path_create();
  plutovg_path_parse(path, data, -1);
  plutovg_path_iterator_t it;
  plutovg_path_iterator_init(&it, path);
  int n = 0;
  plutovg_point_t p[3];
  while (plutovg_path_iterator_has_next(&it)) {
    const plutovg_path_command_t command = plutovg_path_iterator_next(&it, p);
    if (n < capacity) {
      float *o = out + (size_t)n * 7;
      memset(o, 0, 7 * sizeof(float));
      switch (command) {
        case PLUTOVG_PATH_COMMAND_MOVE_TO: o[0] = 8, o[1] = p[0].x, o[2] = p[0].y; break;
        case PLUTOVG_PATH_COMMAND_LINE_TO: o[0] = 9, o[1] = p[0].x, o[2] = p[0].y; break;
        case PLUTOVG_PATH_COMMAND_CUBIC_TO: o[0] = 11, o[1] = p[0].x, o[2] = p[0].y, o[3] = p[1].x, o[4] = p[1].y, o[5] = p[2].x, o[6] = p[2].y; break;
        case PLUTOVG_PATH_COMMAND_CLOSE: o[0] = 15; break;
      }
    }
    n++;
  }
  plutovg_path_destroy(path);
  return n;
}

// the rectangle calls draw outside the current path: set it aside and put it back
static plutovg_path_t *park(int id) {
  plutovg_path_t *kept = plutovg_path_clone(plutovg_canvas_get_path(C(id)));
  plutovg_canvas_new_path(C(id));
  return kept;
}
static void unpark(int id, plutovg_path_t *kept) {
  plutovg_canvas_new_path(C(id));
  plutovg_canvas_add_path(C(id), kept);
  plutovg_path_destroy(kept);
}

// a solid source-over fill of whole pixels, blended here as plutovg blends one (plutovg-blend.c) without making the
// rectangle's cells first; 0 for what this does not cover
static uint32_t byte_mul(uint32_t x, uint32_t a) {
  uint32_t t = (x & 0xff00ff) * a;
  t = ((t + ((t >> 8) & 0xff00ff) + 0x800080) >> 8) & 0xff00ff;
  x = ((x >> 8) & 0xff00ff) * a;
  x = (x + ((x >> 8) & 0xff00ff) + 0x800080) & 0xff00ff00;
  return x | t;
}
static int fill_rect_fast(int id, float x, float y, float w, float h) {
  if (canvases[id].clip_at >= 0) return 0;
  plutovg_canvas_t *canvas = C(id);
  plutovg_color_t color;
  if (plutovg_canvas_get_paint(canvas, &color) || plutovg_canvas_get_operator(canvas) != PLUTOVG_OPERATOR_SRC_OVER) return 0;
  plutovg_matrix_t m;
  plutovg_canvas_get_matrix(canvas, &m);
  if (m.b != 0 || m.c != 0) return 0;
  float x0 = m.a * x + m.e, x1 = m.a * (x + w) + m.e, y0 = m.d * y + m.f, y1 = m.d * (y + h) + m.f;
  if (x0 > x1) { const float t = x0; x0 = x1; x1 = t; }
  if (y0 > y1) { const float t = y0; y0 = y1; y1 = t; }
  if (x0 != floorf(x0) || x1 != floorf(x1) || y0 != floorf(y0) || y1 != floorf(y1)) return 0;
  plutovg_surface_t *s = plutovg_canvas_get_surface(canvas);
  const int sw = plutovg_surface_get_width(s), sh = plutovg_surface_get_height(s), stride = plutovg_surface_get_stride(s);
  const int ix0 = x0 < 0 ? 0 : x0 > sw ? sw : (int)x0, ix1 = x1 < 0 ? 0 : x1 > sw ? sw : (int)x1;
  const int iy0 = y0 < 0 ? 0 : y0 > sh ? sh : (int)y0, iy1 = y1 < 0 ? 0 : y1 > sh ? sh : (int)y1;
  if (ix1 <= ix0 || iy1 <= iy0) return 1;
  const uint32_t alpha = (uint32_t)lroundf(color.a * plutovg_canvas_get_opacity(canvas) * 255);
  const uint32_t solid = alpha << 24 | (uint32_t)lroundf(color.r * alpha) << 16 | (uint32_t)lroundf(color.g * alpha) << 8 | (uint32_t)lroundf(color.b * alpha);
  if (alpha == 0) return 1;
  canvases[id].blank = 0;
  unsigned char *data = plutovg_surface_get_data(s);
  const uint32_t ialpha = 255 - alpha;
  for (int r = iy0; r < iy1; r++) {
    uint32_t *row = (uint32_t *)(data + (size_t)r * stride);
    if (alpha == 255) for (int i = ix0; i < ix1; i++) row[i] = solid;
      else for (int i = ix0; i < ix1; i++) row[i] = solid + byte_mul(row[i], ialpha);
  }
  return 1;
}

void porth_canvas_fill_rect(int id, float x, float y, float w, float h) {
  static int fast = -1;
  if (fast < 0) fast = !getenv("PORTH_NO_FAST_FILL");
  if (fast && fill_rect_fast(id, x, y, w, h)) return;
  plutovg_path_t *kept = park(id);
  canvases[id].blank = 0;
  plutovg_canvas_fill_rect(C(id), x, y, w, h);
  unpark(id, kept);
}
void porth_canvas_stroke_rect(int id, float x, float y, float w, float h) {
  plutovg_path_t *kept = park(id);
  canvases[id].blank = 0;
  plutovg_canvas_stroke_rect(C(id), x, y, w, h);
  unpark(id, kept);
}
// cleared rows zeroed in place: no clip, no rotation or skew, and the rectangle on whole device pixels (as a clear
// of the whole canvas each frame is), which plutovg would otherwise rasterize and composite pixel by pixel
static int clear_rect_fast(int id, float x, float y, float w, float h) {
  if (canvases[id].clip_at >= 0) return 0;
  plutovg_matrix_t m;
  plutovg_canvas_get_matrix(C(id), &m);
  if (m.b != 0 || m.c != 0) return 0;
  float x0 = m.a * x + m.e, x1 = m.a * (x + w) + m.e, y0 = m.d * y + m.f, y1 = m.d * (y + h) + m.f;
  if (x0 > x1) { const float t = x0; x0 = x1; x1 = t; }
  if (y0 > y1) { const float t = y0; y0 = y1; y1 = t; }
  if (x0 != floorf(x0) || x1 != floorf(x1) || y0 != floorf(y0) || y1 != floorf(y1)) return 0;
  plutovg_surface_t *s = plutovg_canvas_get_surface(C(id));
  const int sw = plutovg_surface_get_width(s), sh = plutovg_surface_get_height(s), stride = plutovg_surface_get_stride(s);
  const int ix0 = x0 < 0 ? 0 : x0 > sw ? sw : (int)x0, ix1 = x1 < 0 ? 0 : x1 > sw ? sw : (int)x1;
  const int iy0 = y0 < 0 ? 0 : y0 > sh ? sh : (int)y0, iy1 = y1 < 0 ? 0 : y1 > sh ? sh : (int)y1;
  if (ix1 <= ix0 || iy1 <= iy0) return 1;
  const int whole = ix0 == 0 && iy0 == 0 && ix1 == sw && iy1 == sh;
  if (whole && canvases[id].blank) return 1;
  unsigned char *data = plutovg_surface_get_data(s);
  if (ix0 == 0 && ix1 == sw && stride == sw * 4) memset(data + (size_t)iy0 * stride, 0, (size_t)(iy1 - iy0) * stride);
  else for (int r = iy0; r < iy1; r++) memset(data + (size_t)r * stride + (size_t)ix0 * 4, 0, (size_t)(ix1 - ix0) * 4);
  if (whole) canvases[id].blank = 1;
  return 1;
}

void porth_canvas_clear_rect(int id, float x, float y, float w, float h) {
  static int fast = -1;
  if (fast < 0) fast = !getenv("PORTH_NO_FAST_CLEAR");
  if (fast && clear_rect_fast(id, x, y, w, h)) return;
  plutovg_path_t *kept = park(id);
  plutovg_canvas_save(C(id));
  plutovg_canvas_set_operator(C(id), PLUTOVG_OPERATOR_CLEAR);
  plutovg_canvas_set_opacity(C(id), 1);
  plutovg_canvas_set_rgba(C(id), 0, 0, 0, 1);
  canvases[id].blank = 0;
  plutovg_canvas_fill_rect(C(id), x, y, w, h);
  plutovg_canvas_restore(C(id));
  unpark(id, kept);
}

// drawImage: the source rectangle of a surface onto the destination rectangle
static void draw_surface(int id, plutovg_surface_t *s, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh) {
  plutovg_path_t *parked = park(id);
  plutovg_canvas_save(C(id));
  plutovg_matrix_t m;
  plutovg_matrix_init_translate(&m, dx - sx * dw / sw, dy - sy * dh / sh);
  plutovg_matrix_scale(&m, dw / sw, dh / sh);
  plutovg_canvas_set_texture(C(id), s, PLUTOVG_TEXTURE_TYPE_PLAIN, 1, &m);
  canvases[id].blank = 0;
  plutovg_canvas_fill_rect(C(id), dx, dy, dw, dh);
  plutovg_canvas_restore(C(id));
  unpark(id, parked);
}
// of straight RGBA pixels, converted for this call
typedef struct { int id, w, h; float box[8]; } cq_image;
static void run_image(void *p) {
  const cq_image *a = p;
  porth_canvas_draw_image(a->id, (const uint8_t *)(a + 1), a->w, a->h, a->box[0], a->box[1], a->box[2], a->box[3], a->box[4], a->box[5], a->box[6], a->box[7]);
}
void porth_canvas_draw_image(int id, const uint8_t *rgba, int w, int h, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh) {
  if (sw == 0 || sh == 0) return;
  if (cq_queued()) {
    const size_t bytes = w > 0 && h > 0 ? (size_t)w * (size_t)h * 4 : 0;
    if (bytes <= CQ_LARGEST) {
      cq_image *a = cq_post(run_image, sizeof *a + bytes);
      *a = (cq_image){ id, w, h, { sx, sy, sw, sh, dx, dy, dw, dh } };
      if (bytes) memcpy(a + 1, rgba, bytes);
      cq_commit();
      return;
    }
    cq_drain();
  }
  plutovg_surface_t *s = surface_of(rgba, w, h);
  draw_surface(id, s, sx, sy, sw, sh, dx, dy, dw, dh);
  plutovg_surface_destroy(s);
}
// of an image's pixels, converted once (kept_surface)
void porth_canvas_draw_image_kept(int id, const uint8_t *rgba, int w, int h, double key, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh) {
  if (sw == 0 || sh == 0) return;
  // the image cache is the page's thread's: the queue drawn first
  if (cq_queued()) cq_drain();
  plutovg_surface_t *s = kept_surface(rgba, w, h, key);
  if (!s) {
    porth_canvas_draw_image(id, rgba, w, h, sx, sy, sw, sh, dx, dy, dw, dh);
    return;
  }
  draw_surface(id, s, sx, sy, sw, sh, dx, dy, dw, dh);
}
// of another 2d canvas: its own surface, nothing read back or converted (a canvas drawn onto itself draws a copy of
// what it was)
typedef struct { int id, src; float box[8]; } cq_canvas;
static void run_canvas(void *p) {
  const cq_canvas *a = p;
  porth_canvas_draw_canvas(a->id, a->src, a->box[0], a->box[1], a->box[2], a->box[3], a->box[4], a->box[5], a->box[6], a->box[7]);
}
void porth_canvas_draw_canvas(int id, int src, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh) {
  if (cq_queued()) {
    cq_canvas *a = cq_post(run_canvas, sizeof *a);
    *a = (cq_canvas){ id, src, { sx, sy, sw, sh, dx, dy, dw, dh } };
    cq_commit();
    return;
  }
  if (sw == 0 || sh == 0 || src <= 0 || src >= MAX_CANVASES || !canvases[src].surface) return;
  plutovg_surface_t *s = canvases[src].surface;
  if (src != id) {
    draw_surface(id, s, sx, sy, sw, sh, dx, dy, dw, dh);
    return;
  }
  const int w = plutovg_surface_get_width(s), h = plutovg_surface_get_height(s);
  plutovg_surface_t *copy = plutovg_surface_create(w, h);
  memcpy(plutovg_surface_get_data(copy), plutovg_surface_get_data(s), (size_t)plutovg_surface_get_stride(s) * (size_t)h);
  draw_surface(id, copy, sx, sy, sw, sh, dx, dy, dw, dh);
  plutovg_surface_destroy(copy);
}

// --- text

typedef struct { int id; float size; plutovg_font_face_t *face; } cq_font_set;
static void run_font(void *p) {
  const cq_font_set *a = p;
  if (!C(a->id)) return;
  plutovg_canvas_set_font_size(C(a->id), a->size);
  if (a->face) plutovg_canvas_set_font_face(C(a->id), a->face);
}
static void set_font(int id, plutovg_font_face_t *face, float size) {
  cq_font_set a = { id, size, face };
  if (!cq_queued()) {
    run_font(&a);
    return;
  }
  *(cq_font_set *)cq_post(run_font, sizeof a) = a;
  cq_commit();
}
void porth_canvas_font(int id, struct porth_font_list *list, float size) {
  if (id <= 0 || id >= MAX_CANVASES) return;
  plutovg_font_face_t *face = porth_font_list_face(list, ' ');
  cq_font[id].now = (canvas_font){ list, face ? face : cq_font[id].now.face, size };
  cq_font[id].lost = 0;
  set_font(id, face, size);
}

// --- glyphs: fillText's usual case (a plain colour drawn over what is there, upright and unclipped) blends each
// glyph's coverage from a cache. plutovg would rasterize the whole string's outline on every call.

typedef struct {
  const plutovg_font_face_t *face;  /* NULL in an empty slot */
  float size;                 /* in device pixels */
  uint32_t codepoint;
  uint8_t sub;                /* the pen's quarter-pixel offset: x in the low two bits, y above them */
  int16_t left, top, w, h;    /* the mask's place from the pen's whole pixel */
  float advance;
  uint8_t *mask;
} glyph;

#define GLYPH_SLOTS 4096
#define GLYPH_BUDGET ((size_t)8 << 20)
#define GLYPH_LARGEST 96.f
static glyph glyphs[GLYPH_SLOTS];
static size_t glyph_count, glyph_bytes;

static void glyph_fill(glyph *g) {
  static plutovg_path_t *path;
  if (!path) path = plutovg_path_create();
  plutovg_path_reset(path);
  plutovg_font_face_t *face = (plutovg_font_face_t *)g->face;
  g->advance = plutovg_font_face_get_glyph_path(face, g->size, (float)(g->sub & 3) / 4, (float)(g->sub >> 2) / 4, g->codepoint, path);
  plutovg_rect_t box = { 0, 0, 0, 0 };
  plutovg_path_extents(path, &box, true);
  if (!(box.w > 0 && box.h > 0)) return;
  const int x0 = (int)floorf(box.x), y0 = (int)floorf(box.y);
  const int w = (int)ceilf(box.x + box.w) - x0, h = (int)ceilf(box.y + box.h) - y0;
  plutovg_surface_t *surface = plutovg_surface_create(w, h);
  plutovg_canvas_t *canvas = plutovg_canvas_create(surface);
  plutovg_canvas_translate(canvas, (float)-x0, (float)-y0);
  plutovg_canvas_set_rgba(canvas, 1, 1, 1, 1);
  plutovg_canvas_fill_path(canvas, path);
  const uint8_t *data = plutovg_surface_get_data(surface);
  const int stride = plutovg_surface_get_stride(surface);
  g->mask = malloc((size_t)w * (size_t)h);
  for (int row = 0; row < h; row++) {
    const uint32_t *from = (const uint32_t *)(data + (size_t)row * stride);
    for (int col = 0; col < w; col++) g->mask[(size_t)row * w + col] = (uint8_t)(from[col] >> 24);
  }
  plutovg_canvas_destroy(canvas);
  plutovg_surface_destroy(surface);
  g->left = (int16_t)x0; g->top = (int16_t)y0; g->w = (int16_t)w; g->h = (int16_t)h;
  glyph_bytes += (size_t)w * (size_t)h;
}

static glyph *glyph_get(const plutovg_font_face_t *face, float size, uint32_t codepoint, uint8_t sub) {
  // full, or holding too much: start over. What is on screen comes back within a frame.
  if (glyph_count >= GLYPH_SLOTS * 3 / 4 || glyph_bytes > GLYPH_BUDGET) {
    for (int i = 0; i < GLYPH_SLOTS; i++) free(glyphs[i].mask);
    memset(glyphs, 0, sizeof glyphs);
    glyph_count = glyph_bytes = 0;
  }
  uint32_t bits;
  memcpy(&bits, &size, sizeof bits);
  uint64_t hash = ((uint64_t)(uintptr_t)face ^ (uint64_t)bits << 32 ^ (uint64_t)codepoint << 4 ^ sub) * 0x9e3779b97f4a7c15ull;
  for (uint32_t at = (uint32_t)(hash >> 40);; at++) {
    glyph *g = &glyphs[at & (GLYPH_SLOTS - 1)];
    if (g->face) {
      if (g->face == face && g->size == size && g->codepoint == codepoint && g->sub == sub) return g;
      continue;
    }
    g->face = face; g->size = size; g->codepoint = codepoint; g->sub = sub;
    glyph_count++;
    glyph_fill(g);
    return g;
  }
}

// each channel of a premultiplied pixel times a / 255, rounded as plutovg's blends round
static inline uint32_t scaled(uint32_t x, uint32_t a) {
  uint32_t t = (x & 0xff00ff) * a;
  t = ((t + ((t >> 8) & 0xff00ff) + 0x800080) >> 8) & 0xff00ff;
  x = ((x >> 8) & 0xff00ff) * a;
  x = (x + ((x >> 8) & 0xff00ff) + 0x800080) & 0xff00ff00;
  return x | t;
}

// 0 when the canvas's state is not the cache's case, and plutovg has to draw the text
static int fill_text_cached(int id, const char *utf8, float x, float y) {
  plutovg_canvas_t *canvas = C(id);
  if (canvases[id].clip_at >= 0) return 0;
  plutovg_color_t color;
  if (plutovg_canvas_get_paint(canvas, &color) || plutovg_canvas_get_operator(canvas) != PLUTOVG_OPERATOR_SRC_OVER) return 0;
  plutovg_matrix_t m;
  plutovg_canvas_get_matrix(canvas, &m);
  if (m.b != 0 || m.c != 0 || m.a != m.d || !(m.a > 0)) return 0;
  const float size = plutovg_canvas_get_font_size(canvas) * m.a;
  float pen = x * m.a + m.e;
  const float line = y * m.d + m.f;
  if (!(size > 0 && size <= GLYPH_LARGEST) || !(fabsf(pen) < 1e6f) || !(fabsf(line) < 1e6f)) return 0;

  const uint32_t alpha = (uint32_t)lroundf(color.a * plutovg_canvas_get_opacity(canvas) * 255);
  if (alpha == 0) return 1;
  const uint32_t solid = alpha << 24 | (uint32_t)lroundf(color.r * (float)alpha) << 16 | (uint32_t)lroundf(color.g * (float)alpha) << 8 | (uint32_t)lroundf(color.b * (float)alpha);
  canvases[id].blank = 0;
  plutovg_surface_t *surface = canvases[id].surface;
  const int width = plutovg_surface_get_width(surface), height = plutovg_surface_get_height(surface), stride = plutovg_surface_get_stride(surface);
  uint8_t *data = plutovg_surface_get_data(surface);
  const plutovg_font_face_t *face = plutovg_canvas_get_font_face(canvas);
  const int qy = (int)floorf(line * 4 + 0.5f), py = qy >> 2;

  plutovg_text_iterator_t it;
  plutovg_text_iterator_init(&it, utf8, -1, PLUTOVG_TEXT_ENCODING_UTF8);
  while (plutovg_text_iterator_has_next(&it)) {
    const plutovg_codepoint_t codepoint = plutovg_text_iterator_next(&it);
    const int qx = (int)floorf(pen * 4 + 0.5f), px = qx >> 2;
    const glyph *g = glyph_get(face, size, codepoint, (uint8_t)((qx & 3) | (qy & 3) << 2));
    pen += g->advance;
    if (!g->mask) continue;
    const int left = px + g->left, top = py + g->top;
    const int first = left < 0 ? -left : 0, last = left + g->w > width ? width - left : g->w;
    for (int row = top < 0 ? -top : 0; row < g->h && top + row < height; row++) {
      uint32_t *to = (uint32_t *)(data + (size_t)(top + row) * stride) + left;
      const uint8_t *from = g->mask + (size_t)row * g->w;
      for (int col = first; col < last; col++) {
        const uint32_t cover = from[col];
        if (cover == 0) continue;
        const uint32_t source = cover == 255 ? solid : scaled(solid, cover);
        to[col] = source + scaled(to[col], 255 - (source >> 24));
      }
    }
  }
  return 1;
}

typedef struct { int id, stroke; float x, y; } cq_text;
static void run_text(void *p) {
  const cq_text *a = p;
  const char *utf8 = (const char *)(a + 1);
  const int id = a->id;
  if (!plutovg_canvas_get_font_face(C(id))) return;
  if (!a->stroke && fill_text_cached(id, utf8, a->x, a->y)) return;
  plutovg_path_t *kept = park(id);
  canvases[id].blank = 0;
  if (a->stroke) plutovg_canvas_stroke_text(C(id), utf8, -1, PLUTOVG_TEXT_ENCODING_UTF8, a->x, a->y);
    else plutovg_canvas_fill_text(C(id), utf8, -1, PLUTOVG_TEXT_ENCODING_UTF8, a->x, a->y);
  unpark(id, kept);
}
static void draw_text(int id, const char *utf8, size_t bytes, float x, float y, int stroke) {
  const int queued = cq_queued() && bytes < CQ_LARGEST;
  if (!queued && cq_queued()) cq_drain();
  cq_text *a = queued ? cq_post(run_text, sizeof *a + bytes + 1) : malloc(sizeof *a + bytes + 1);
  *a = (cq_text){ id, stroke, x, y };
  memcpy(a + 1, utf8, bytes);
  ((char *)(a + 1))[bytes] = 0;
  if (queued) {
    cq_commit();
    return;
  }
  run_text(a);
  free(a);
}

// the start of a text one face draws: which, and how many bytes
static plutovg_font_face_t *face_run(struct porth_font_list *list, const char *text, size_t *bytes) {
  plutovg_font_face_t *face = NULL;
  size_t at = 0;
  for (size_t n; text[at]; at += n) {
    const unsigned char *s = (const unsigned char *)text + at;
    for (n = 1; (s[n] & 0xc0) == 0x80 && n < 4; n++) {}
    const uint32_t codepoint = n == 1 ? s[0] : n == 2 ? (s[0] & 0x1fu) << 6 | (s[1] & 0x3fu) : n == 3 ? (s[0] & 0x0fu) << 12 | (s[1] & 0x3fu) << 6 | (s[2] & 0x3fu)
      : (s[0] & 0x07u) << 18 | (s[1] & 0x3fu) << 12 | (s[2] & 0x3fu) << 6 | (s[3] & 0x3fu);
    plutovg_font_face_t *want = porth_font_list_face(list, codepoint);
    if (at > 0 && want != face) break;
    face = want;
  }
  *bytes = at;
  return face;
}
// whether the canvas's face draws all of a text, as it does nearly all text
static int one_face(const canvas_font *font, const char *text) {
  if (!font->list) return 1;
  if (porth_font_list_ascii(font->list)) {
    const char *p = text;
    while (*p && (unsigned char)*p < 0x80) p++;
    if (!*p) return 1;
  }
  size_t bytes;
  return face_run(font->list, text, &bytes) == font->face && !text[bytes];
}

void porth_canvas_text(int id, const char *utf8, float x, float y, int stroke) {
  if (id <= 0 || id >= MAX_CANVASES) return;
  const canvas_font font = cq_font[id].now;
  if (cq_font[id].lost || one_face(&font, utf8)) {
    draw_text(id, utf8, strlen(utf8), x, y, stroke);
    return;
  }
  for (size_t bytes; *utf8; utf8 += bytes) {
    plutovg_font_face_t *face = face_run(font.list, utf8, &bytes);
    set_font(id, face, font.size);
    draw_text(id, utf8, bytes, x, y, stroke);
    x += plutovg_font_face_text_extents(face, font.size, utf8, (int)bytes, PLUTOVG_TEXT_ENCODING_UTF8, NULL);
  }
  set_font(id, font.face, font.size);
}

// out: advance, font ascent, font descent (positive down), ink box x y w h
void porth_canvas_measure(int id, const char *utf8, float *out) {
  memset(out, 0, sizeof(float) * 7);
  if (id <= 0 || id >= MAX_CANVASES) return;
  canvas_font font = cq_font[id].now;
  if (cq_font[id].lost) {
    // the canvas's own, after the queue
    if (cq_queued()) cq_drain();
    font = (canvas_font){ NULL, plutovg_canvas_get_font_face(C(id)), plutovg_canvas_get_font_size(C(id)) };
  }
  if (!font.face || !(font.size > 0.f)) return;
  const int whole = one_face(&font, utf8);
  float x0 = 0, y0 = 0, x1 = 0, y1 = 0;
  int ink = 0;
  for (size_t bytes = strlen(utf8); *utf8; utf8 += bytes) {
    plutovg_font_face_t *face = whole ? font.face : face_run(font.list, utf8, &bytes);
    plutovg_rect_t box = { 0, 0, 0, 0 };
    const float pen = out[0];
    out[0] += plutovg_font_face_text_extents(face, font.size, utf8, (int)bytes, PLUTOVG_TEXT_ENCODING_UTF8, &box);
    if (!whole && !(box.w > 0 && box.h > 0)) continue;
    x0 = ink ? fminf(x0, pen + box.x) : pen + box.x;
    y0 = ink ? fminf(y0, box.y) : box.y;
    x1 = ink ? fmaxf(x1, pen + box.x + box.w) : pen + box.x + box.w;
    y1 = ink ? fmaxf(y1, box.y + box.h) : box.y + box.h;
    ink = 1;
  }
  float ascent = 0, descent = 0, gap = 0;
  plutovg_font_face_get_metrics(font.face, font.size, &ascent, &descent, &gap, NULL);
  out[1] = ascent;
  out[2] = -descent;
  out[3] = x0; out[4] = y0; out[5] = x1 - x0; out[6] = y1 - y0;
}

// one entry for the calls that take only numbers, so the JS side needs a single binding for them
typedef struct { int id, op; float v[6]; } cq_op;
static void run_op(void *p) {
  const cq_op *o = p;
  porth_canvas_op(o->id, o->op, o->v[0], o->v[1], o->v[2], o->v[3], o->v[4], o->v[5]);
}
void porth_canvas_op(int id, int op, float a, float b, float c, float d, float e, float f) {
  // the font kept here follows save, restore and a resize's reset
  if (!cq_here) {
    if (op == 0) cq_font_save(id);
    else if (op == 1) cq_font_restore(id);
    else if (op == 22 || op == 23) cq_font_reset(id);
  }
  if (cq_queued()) {
    if (op == 22) cq_sized(id, (int)a, (int)b);
    else if (op == 23 && id > 0 && id < MAX_CANVASES) cq_size[id].w = cq_size[id].h = 0;
    cq_op *o = cq_post(run_op, sizeof *o);
    *o = (cq_op){ id, op, { a, b, c, d, e, f } };
    cq_commit();
    return;
  }
  switch (op) {
    case 0: porth_canvas_save(id); break;
    case 1: porth_canvas_restore(id); break;
    case 2: porth_canvas_set_matrix(id, a, b, c, d, e, f); break;
    case 3: porth_canvas_color(id, a, b, c, d); break;
    case 4: porth_canvas_alpha(id, a); break;
    case 5: porth_canvas_operator(id, (int)a); break;
    case 6: porth_canvas_line(id, a, (int)b, (int)c, d); break;
    case 7: porth_canvas_begin(id); break;
    case 8: porth_canvas_move_to(id, a, b); break;
    case 9: porth_canvas_line_to(id, a, b); break;
    case 10: porth_canvas_quad_to(id, a, b, c, d); break;
    case 11: porth_canvas_cubic_to(id, a, b, c, d, e, f); break;
    case 12: porth_canvas_arc(id, a, b, c, d, e, (int)f); break;
    case 13: porth_canvas_rect(id, a, b, c, d); break;
    case 14: porth_canvas_round_rect(id, a, b, c, d, e); break;
    case 15: porth_canvas_close(id); break;
    case 16: porth_canvas_fill(id, (int)a); break;
    case 17: porth_canvas_stroke(id); break;
    case 18: porth_canvas_clip(id, (int)a); break;
    case 19: porth_canvas_fill_rect(id, a, b, c, d); break;
    case 20: porth_canvas_stroke_rect(id, a, b, c, d); break;
    case 21: porth_canvas_clear_rect(id, a, b, c, d); break;
    case 22: porth_canvas_resize(id, (int)a, (int)b); break;
    case 23: porth_canvas_destroy(id); break;
  }
}

// the canvas as RGBA for a texture upload, in one pass: premultiplied or straight, rows bottom-up when flipped
void porth_canvas_copy(int id, uint8_t *rgba, size_t capacity, int premultiplied, int flip) {
  if (cq_queued()) cq_drain();
  plutovg_surface_t *s = canvases[id].surface;
  const int w = plutovg_surface_get_width(s), h = plutovg_surface_get_height(s), stride = plutovg_surface_get_stride(s);
  if ((size_t)w * (size_t)h * 4 > capacity) return;
  const uint8_t *data = plutovg_surface_get_data(s);
  for (int y = 0; y < h; y++) {
    const uint32_t *row = (const uint32_t *)(data + (size_t)(flip ? h - 1 - y : y) * stride);
    uint8_t *out = rgba + (size_t)y * w * 4;
    for (int x = 0; x < w; x++, out += 4) {
      const uint32_t p = row[x], a = p >> 24;
      uint32_t r = (p >> 16) & 255, g = (p >> 8) & 255, b = p & 255;
      if (!premultiplied && a != 0 && a != 255) { r = r * 255 / a; g = g * 255 / a; b = b * 255 / a; }
      out[0] = (uint8_t)r; out[1] = (uint8_t)g; out[2] = (uint8_t)b; out[3] = (uint8_t)a;
    }
  }
}
