// GL on a thread of its own: see porth_glq.h and docs/research/gl-thread.md. One producer (the page's thread), one
// consumer (the GL thread), a ring of commands between them: each a function to run and its arguments, with any
// memory the call reads copied after them.
#include "porth_gl.h"
#include "porth_glq.h"
#include "porth_ab.h"
#include <SDL3/SDL.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

porth_gl_api porth_gl_real;
int porth_glq_on;

#define RING_BYTES (16u << 20)
// a copy larger than this goes in an allocation of its own, freed once the call ran
#define INLINE_MAX (1u << 20)
#define HEAD 16
// how long the GL thread looks for more work before it sleeps
#define IDLE_SPINS 4000
// how many bytes are written between two looks at whether the ring can start again from its beginning
#define RESTART_LOOK (64u << 10)

typedef void (*glq_fn)(void *);
typedef struct { glq_fn run; uint32_t size; } glq_head;

static unsigned char *ring;
// Each thread's part of the ring's state on cache lines of its own: side by side (as they were, 24 bytes in one
// line) every command had the line taken from the page's thread by the GL thread's write of where it had read to,
// and taken back by the next command's writes
static struct {
  // the page's thread's own. to: where its next command goes. until: how far commands may go without glq_more, the one
  // compare of nearly every command. round: the position of the ring's first byte (positions only grow, and wrap at 4 GB)
  _Alignas(64) unsigned char *to, *until;
  uint32_t round, seen_read, look_at, published;
  // how far the page's thread has written: read by the GL thread
  _Alignas(64) SDL_AtomicU32 written;
  // how far the GL thread has read: read by the page's thread only when the ring looks full
  _Alignas(64) SDL_AtomicU32 read_to;
  // the GL thread going to sleep, seen by the page's thread at each command
  _Alignas(64) SDL_AtomicInt sleeping;
  // PORTH_GL_THREAD_STATS: commands and their bytes since the last report (the page's thread's)
  _Alignas(64) Uint64 commands, bytes;
} q;
static SDL_Semaphore *wake, *frames, *started;
// the page's thread asleep on a call's answer, woken as the GL thread answers it
static SDL_Semaphore *answered;
static SDL_Thread *thread;
static SDL_Window *glq_window;
static SDL_GLContext glq_context;
static int start_ok;
// whether this is the GL thread, asked by every command. A thread-local is a call into the loader on macOS; the register
// that call starts from tells threads apart too (its low bits are not the thread's)
#if defined(__APPLE__) && defined(__aarch64__)
static uintptr_t glq_thread;
static inline uintptr_t this_thread(void) {
  uintptr_t t;
  __asm__("mrs %0, tpidrro_el0" : "=r"(t));
  return t & ~(uintptr_t)7;
}
#define glq_here (this_thread() == glq_thread)
#define GLQ_HERE(yes) (glq_thread = (yes) ? this_thread() : 0)
#else
static _Thread_local int glq_here;
#define GLQ_HERE(yes) (glq_here = (yes))
#endif

// --- how long the page's thread waited, and on which calls (PORTH_GL_THREAD_STATS=1)

static int counting;
static unsigned waits[256];
static Uint64 waited, paced, restarts, reached;

// Commands are written to the ring one by one and told to the GL thread in batches: telling it is a locked write to
// a line the GL thread reads while it looks for work, so each one takes that line back from the other core, and
// birds makes 1,880 GL calls a frame (the write alone was 0.5% of the page's thread in a profile). A batch is told
// as the next command would take it past PUBLISH_BYTES, a large copy at once, and whenever the page's thread is about
// to wait for the GL thread, has a job for it (porth_glq_post), ends a frame or takes its turn at the events
// (porth_glq_flush). birds' frame is 0.5% shorter for it (eight runs measured both ways, PORTH_AB=publish: 0.17%
// either way), and no shorter at 16 KB.
// PORTH_GL_PUBLISH=<bytes>; 0 tells every command as the next one is written.
// PORTH_GL_SPINS=<n>: how many times the GL thread looks for work before it sleeps (IDLE_SPINS). At 200 it burns a
// third fewer cycles and birds' frame is no shorter.
#define PUBLISH_BYTES 4096
static uint32_t publish_bytes = PUBLISH_BYTES;
static unsigned idle_spins = IDLE_SPINS;
// PORTH_AB=publish, spins or restart: one run both ways (porth.c): when off every command is told, the GL thread
// looks IDLE_SPINS times, the ring starts again only once the GL thread has run everything
static int ab_publish, ab_spins, ab_restart;
static inline uint32_t glq_at(void) { return q.round + (uint32_t)(q.to - ring); }
static void glq_publish(void) {
  q.published = glq_at();
  SDL_SetAtomicU32(&q.written, q.published);
  if (SDL_GetAtomicInt(&q.sleeping) && SDL_CompareAndSwapAtomicInt(&q.sleeping, 1, 0)) SDL_SignalSemaphore(wake);
}
void porth_glq_flush(void) {
  if (porth_glq_on && !glq_here && q.published != glq_at()) glq_publish();
}

#define SPINS 20000
// waits until the next `bytes` are free, or ROOM_BYTES once the ring is full. Looks seldom: each look takes the line the
// GL thread writes its progress to after every command. After half a millisecond a sleep costs less than it saves
#define ROOM_BYTES (RING_BYTES / 8)
static void room(uint32_t bytes) {
  const uint32_t at = glq_at();
  if (at + bytes - q.seen_read <= RING_BYTES) return;
  q.seen_read = SDL_GetAtomicU32(&q.read_to);
  if (at + bytes - q.seen_read <= RING_BYTES) return;
  // what waits here for room is read first
  if (q.published != at) glq_publish();
  bytes = SDL_max(bytes, ROOM_BYTES);
  const Uint64 t0 = SDL_GetPerformanceCounter(), tired = SDL_GetPerformanceFrequency() / 2000;
  do {
    if (SDL_GetPerformanceCounter() - t0 > tired) SDL_Delay(1);
      else for (int i = 0; i < 1000; i++) SDL_CPUPauseInstruction();
    q.seen_read = SDL_GetAtomicU32(&q.read_to);
  } while (at + bytes - q.seen_read > RING_BYTES);
  if (counting) waited += SDL_GetPerformanceCounter() - t0;
}

// what the last frame put through the ring, and where this one began (moved on by what is skipped)
static uint32_t frame_bytes, frame_from;

// on to the ring's beginning, the rest of it skipped by the GL thread as it gets there
static void glq_turn(void) {
  const uint32_t rest = (uint32_t)(ring + RING_BYTES - q.to);
  if (rest) {
    glq_head *h = (glq_head *)q.to;
    h->run = NULL;
    h->size = rest;
  }
  frame_from += rest;
  q.round += RING_BYTES;
  q.to = ring;
  q.look_at = q.round + RESTART_LOOK;
}

// The ring is 16 MB and a frame of birds puts 340 KB through it. Left to run on, each frame's commands are written
// to memory last touched 47 frames before, cold in every cache, and as much of the game's own data is pushed out of
// the last-level cache to hold them. So when the GL thread has run nearly all there is, the rest of the ring is
// skipped (the marker that wraps it at its end, written early) and writing starts again from the beginning: the same
// few hundred KB every frame, which stay in the two threads' own caches. Looked at with a frame's first command and
// then every RESTART_LOOK bytes, not with each command: the look reads the line the GL thread writes its progress to.
// What the GL thread has yet to run lies just behind where writing stands, so the ring's beginning is free up to
// there: the command and what is yet to run must each be a quarter of it at most. (Waiting for the GL thread to have
// run everything seldom holds at a frame's first command: the GL thread is still presenting.)
// While the GL thread is still at the last frame, whose present may take until the display's next refresh, the rest of
// this one (taken to be as large as the last and a quarter more) has to fit there too, or the page's thread waits for
// room at the end of every frame.
// PORTH_GL_RING_RESTART=0 turns it off.
static int restarting = 1;
static void glq_again(uint32_t size) {
  const uint32_t at = glq_at(), off = (uint32_t)(q.to - ring);
  if (!restarting) {
    q.look_at = at + (1u << 30);
    return;
  }
  q.look_at = at + RESTART_LOOK;
  if (off < RESTART_LOOK) return;
  q.seen_read = SDL_GetAtomicU32(&q.read_to);
  const uint32_t unread = at - q.seen_read, written = at - frame_from, most = frame_bytes + frame_bytes / 4;
  const uint32_t coming = unread > written && most > written ? most - written : 0;
  if (ab_restart && porth_ab_off ? unread || size > off : unread > off / 4 || size > off / 4 || coming > off - unread) return;
  glq_turn();
  if (counting) {
    restarts++;
    if (off > reached) reached = off;
  }
}

// what glq_look leaves out, every few dozen commands: tells the batch so far when this command would fill it, starts
// the ring again or goes on from its beginning, waits for room, and sets how far to go from here (this command at least)
#define GLQ_COLD static __attribute__((noinline, cold))
GLQ_COLD void glq_more(uint32_t size) {
  const uint32_t batch = ab_publish && porth_ab_off ? 0 : publish_bytes, untold = glq_at() - q.published;
  if (untold && untold + size > batch) glq_publish();
  if ((int32_t)(glq_at() - q.look_at) >= 0) glq_again(size);
  const uint32_t rest = (uint32_t)(ring + RING_BYTES - q.to);
  if (size > rest) {
    room(rest + size);
    glq_turn();
  } else room(size);
  // the nearest of: the ring's end, what the GL thread has yet to read, the next look, a full batch
  const uint32_t at = glq_at(), waiting = at - q.published;
  uint32_t far = (uint32_t)(ring + RING_BYTES - q.to);
  far = SDL_min(far, q.seen_read + RING_BYTES - at);
  far = SDL_min(far, q.look_at - at);
  far = SDL_min(far, waiting < batch ? batch - waiting : 0);
  // counted here, so each comes here
  if (counting) q.commands++, q.bytes += size, far = 0;
  q.until = q.to + SDL_max(far, size);
}

// A command is written in two steps, so that a stub's common path needs no stack frame: glq_look says whether glq_more
// has to run first (the stub then goes through a function of its own that calls it), glq_put takes the place
static inline uint32_t glq_size(size_t args, size_t n) { return (uint32_t)((HEAD + ((args + 15) & ~(size_t)15) + n + 15) & ~(size_t)15); }
static inline int glq_look(uint32_t size) { return __builtin_expect(q.to + size > q.until, 0); }
static inline void *glq_put(uint32_t size, glq_fn run) {
  glq_head *h = (glq_head *)q.to;
  q.to += size;
  h->run = run;
  h->size = size;
  return (unsigned char *)h + HEAD;
}

// both, with n bytes the call reads behind the arguments
static inline void *glq_reserve(size_t args, size_t n, glq_fn run, void **data, void **heap) {
  const uint32_t size = glq_size(args, n <= INLINE_MAX ? n : 0);
  if (glq_look(size)) glq_more(size);
  unsigned char *a = glq_put(size, run);
  if (n > INLINE_MAX) *data = *heap = malloc(n);
    else if (n) *data = a + ((args + 15) & ~(size_t)15);
  return a;
}

// a large copy is told at once: the GL thread is at it for a while, and the page's next command may be far off
static inline void glq_copied(size_t n) {
  if (n >= PUBLISH_BYTES) glq_publish();
}

// done: 0 while the call runs, 1 answered, 2 while the page's thread sleeps on it
typedef struct { glq_fn fn; void *arg; SDL_AtomicInt *done; } glq_waiting;
static void wait_run(void *p) {
  glq_waiting *w = p;
  w->fn(w->arg);
  if (SDL_SetAtomicInt(w->done, 1) == 2) SDL_SignalSemaphore(answered);
}

static void glq_wait(glq_fn fn, void *arg, int which) {
  SDL_AtomicInt done;
  SDL_SetAtomicInt(&done, 0);
  glq_waiting *w = glq_reserve(sizeof *w, 0, wait_run, NULL, NULL);
  w->fn = fn;
  w->arg = arg;
  w->done = &done;
  glq_publish();
  const Uint64 t0 = counting ? SDL_GetPerformanceCounter() : 0;
  // a short spin, then sleep until woken: backoff()'s 1 ms sleeps last ~1.3 ms on macOS, and every call that
  // takes longer than the spin (a shader compile, a uniform's location) paid that in full
  for (unsigned spins = 0; !SDL_GetAtomicInt(&done) && spins < SPINS; spins++) SDL_CPUPauseInstruction();
  if (SDL_CompareAndSwapAtomicInt(&done, 0, 2)) SDL_WaitSemaphore(answered);
  if (counting) {
    waited += SDL_GetPerformanceCounter() - t0;
    if (which >= 0 && which < 256) waits[which]++;
  }
}

// --- state the queue answers from, without waiting: what texture uploads read

static GLint unpack_alignment = 4, unpack_row_length, unpack_skip_rows, unpack_skip_pixels, unpack_image_height, unpack_skip_images;
static GLuint glq_unpack_buffer;

static void glq_pixel_store(GLenum pname, GLint v) {
  switch (pname) {
    case GL_UNPACK_ALIGNMENT: unpack_alignment = v; break;
    case GL_UNPACK_ROW_LENGTH: unpack_row_length = v; break;
    case GL_UNPACK_SKIP_ROWS: unpack_skip_rows = v; break;
    case GL_UNPACK_SKIP_PIXELS: unpack_skip_pixels = v; break;
    case GL_UNPACK_IMAGE_HEIGHT: unpack_image_height = v; break;
    case GL_UNPACK_SKIP_IMAGES: unpack_skip_images = v; break;
  }
}

static int glq_local_integer(GLenum pname, GLint *out) {
  switch (pname) {
    case GL_UNPACK_ALIGNMENT: *out = unpack_alignment; return 1;
    case GL_UNPACK_ROW_LENGTH: *out = unpack_row_length; return 1;
    case GL_UNPACK_SKIP_ROWS: *out = unpack_skip_rows; return 1;
    case GL_UNPACK_SKIP_PIXELS: *out = unpack_skip_pixels; return 1;
    case GL_UNPACK_IMAGE_HEIGHT: *out = unpack_image_height; return 1;
    case GL_UNPACK_SKIP_IMAGES: *out = unpack_skip_images; return 1;
    case GL_PIXEL_UNPACK_BUFFER_BINDING: *out = (GLint)glq_unpack_buffer; return 1;
  }
  return 0;
}

static void glq_deleted_buffers(GLsizei n, const GLuint *ids) {
  for (GLsizei i = 0; ids && i < n; i++) if (ids[i] == glq_unpack_buffer) glq_unpack_buffer = 0;
}

static size_t pixel_bytes(GLenum format, GLenum type) {
  size_t parts = 4;
  switch (format) {
    case GL_RED: case GL_RED_INTEGER: case GL_ALPHA: case GL_LUMINANCE: case GL_DEPTH_COMPONENT: parts = 1; break;
    case GL_RG: case GL_RG_INTEGER: case GL_LUMINANCE_ALPHA: case GL_DEPTH_STENCIL: parts = 2; break;
    case GL_RGB: case GL_RGB_INTEGER: parts = 3; break;
  }
  switch (type) {
    case GL_UNSIGNED_BYTE: case GL_BYTE: return parts;
    case GL_UNSIGNED_SHORT: case GL_SHORT: case GL_HALF_FLOAT: case 0x8D61: return parts * 2;
    case GL_UNSIGNED_INT: case GL_INT: case GL_FLOAT: return parts * 4;
    case GL_UNSIGNED_SHORT_5_6_5: case GL_UNSIGNED_SHORT_4_4_4_4: case GL_UNSIGNED_SHORT_5_5_5_1: return 2;
    case GL_FLOAT_32_UNSIGNED_INT_24_8_REV: return 8;
  }
  return 4;
}

// the bytes a 2D upload reads from its pointer under the unpack state: the last row unpadded, as GL reads it
static size_t row_bytes(GLsizei w, GLenum format, GLenum type) {
  const size_t px = pixel_bytes(format, type), a = unpack_alignment > 0 ? (size_t)unpack_alignment : 1;
  const size_t across = unpack_row_length > 0 ? (size_t)unpack_row_length : (size_t)w;
  return (across * px + a - 1) / a * a;
}

static size_t glq_image_bytes(GLsizei w, GLsizei h, GLenum format, GLenum type) {
  if (w <= 0 || h <= 0) return 0;
  return (size_t)(unpack_skip_rows + h - 1) * row_bytes(w, format, type) + (size_t)(unpack_skip_pixels + w) * pixel_bytes(format, type);
}

static size_t glq_volume_bytes(GLsizei w, GLsizei h, GLsizei d, GLenum format, GLenum type) {
  if (w <= 0 || h <= 0 || d <= 0) return 0;
  const size_t rows = unpack_image_height > 0 ? (size_t)unpack_image_height : (size_t)h;
  return (size_t)(unpack_skip_images + d - 1) * rows * row_bytes(w, format, type) + glq_image_bytes(w, h, format, type);
}

#include "porth_glq_stubs.h"

// --- what porth's own code runs there

typedef struct { void (*fn)(void *); void *data, *heap; } glq_posted;
static void post_run(void *p) {
  glq_posted *q = p;
  q->fn(q->data);
  free(q->heap);
}

void porth_glq_post(void (*fn)(void *), const void *arg, size_t bytes) {
  void *data = NULL, *heap = NULL;
  glq_posted *post = glq_reserve(sizeof *post, bytes, post_run, &data, &heap);
  if (bytes) memcpy(data, arg, bytes);
  post->fn = fn;
  post->data = data;
  post->heap = heap;
  // told at once: another thread may be waiting for what it does (a canvas square's pixels, porth.c)
  glq_publish();
}

void porth_glq_call(void (*fn)(void *), void *arg) {
  if (glq_here) fn(arg);
    else glq_wait(fn, arg, -1);
}

// --- frames: the page's thread may run this many ahead of the last present the GL thread finished

static int in_flight, most_in_flight = 1, frames_seen;

void porth_glq_presented(void) { SDL_SignalSemaphore(frames); }

static void report(void) {
  const double ms = 1000.0 / (double)SDL_GetPerformanceFrequency() / 600;
  fprintf(stderr, "porth: gl thread, a frame: %.0f commands, %.0f KB through the ring, which started again %.1f times and reached %.0f KB; waited %.3f ms on calls, %.3f ms on frames queued; calls waited on:",
    q.commands / 600.0, q.bytes / 600.0 / 1024, restarts / 600.0, reached / 1024.0, waited * ms, paced * ms);
  q.commands = q.bytes = 0;
  restarts = reached = 0;
  for (int shown = 0; shown < 8; shown++) {
    int top = -1;
    for (int i = 0; i < 256; i++) if (waits[i] && (top < 0 || waits[i] > waits[top])) top = i;
    if (top < 0) break;
    fprintf(stderr, " %s %.1f", glq_names[top], waits[top] / 600.0);
    waits[top] = 0;
  }
  fprintf(stderr, "\n");
  memset(waits, 0, sizeof waits);
  waited = paced = 0;
}

void porth_glq_pace(void) {
  // the frame's last commands and its present
  const uint32_t at = glq_at();
  if (q.published != at) glq_publish();
  frame_bytes = at - frame_from;
  frame_from = at;
  // the next command looks whether the ring can start again (glq_again)
  if (restarting) {
    q.look_at = at;
    q.until = q.to;
  }
  if (counting && (Uint64)(q.to - ring) > reached) reached = (Uint64)(q.to - ring);
  in_flight++;
  while (in_flight > 0 && SDL_TryWaitSemaphore(frames)) in_flight--;
  if (in_flight > most_in_flight) {
    const Uint64 t0 = counting ? SDL_GetPerformanceCounter() : 0;
    while (in_flight > most_in_flight) {
      SDL_WaitSemaphore(frames);
      in_flight--;
    }
    if (counting) paced += SDL_GetPerformanceCounter() - t0;
  }
  if (counting && ++frames_seen % 600 == 0) report();
}

// --- the GL thread

static SDL_AtomicInt stopping;

static int SDLCALL glq_main(void *unused) {
  (void)unused;
  GLQ_HERE(1);
  start_ok = SDL_GL_MakeCurrent(glq_window, glq_context);
  SDL_SignalSemaphore(started);
  if (!start_ok) return 0;
  uint32_t r = 0;
  while (!SDL_GetAtomicInt(&stopping)) {
    uint32_t end = SDL_GetAtomicU32(&q.written);
    if (end == r) {
      const unsigned looks = ab_spins && porth_ab_off ? IDLE_SPINS : idle_spins;
      for (unsigned spins = 0; spins < looks && (end = SDL_GetAtomicU32(&q.written)) == r; spins++) SDL_CPUPauseInstruction();
      if (end == r) {
        SDL_SetAtomicInt(&q.sleeping, 1);
        // the page's thread wakes only a sleeper it sees: it saw this one if it cleared the flag
        if (SDL_GetAtomicU32(&q.written) == r || !SDL_CompareAndSwapAtomicInt(&q.sleeping, 1, 0)) SDL_WaitSemaphore(wake);
        continue;
      }
    }
    while (r != end) {
      glq_head *h = (glq_head *)(ring + (r & (RING_BYTES - 1)));
      const uint32_t size = h->size;
      if (h->run) h->run((unsigned char *)h + HEAD);
      r += size;
      // a plain store: the page's thread only polls this, nothing is decided by its order with another read
      __atomic_store_n(&q.read_to.value, r, __ATOMIC_RELEASE);
    }
  }
  SDL_GL_MakeCurrent(glq_window, NULL);
  GLQ_HERE(0);
  return 0;
}

static void stop_run(void *unused) {
  (void)unused;
  SDL_SetAtomicInt(&stopping, 1);
}

// at exit: the context let go of before the GL driver unloads
static void glq_stop(void) {
  if (!porth_glq_on) return;
  porth_glq_on = 0;
  porth_glq_post(stop_run, NULL, 0);
  SDL_WaitThread(thread, NULL);
}

// an XR session (porth_xr_gl.c) shares the context's textures with the headset's runtime on the page's thread:
// everything queued is run, the GL thread stops, and the context is current here again, called directly from now on
void porth_glq_release(void) {
  if (!porth_glq_on) return;
  glq_stop();
  porth_gl = porth_gl_real;
  SDL_GL_MakeCurrent(glq_window, glq_context);
}

int porth_glq_start(void *window, void *context) {
  ring = SDL_aligned_alloc(64, RING_BYTES);
  wake = SDL_CreateSemaphore(0);
  answered = SDL_CreateSemaphore(0);
  frames = SDL_CreateSemaphore(0);
  started = SDL_CreateSemaphore(0);
  if (!ring || !wake || !answered || !frames || !started) return 0;
  q.to = q.until = ring;
  const char *queued = getenv("PORTH_GL_FRAMES");
  if (queued && atoi(queued) >= 0) most_in_flight = atoi(queued);
  counting = getenv("PORTH_GL_THREAD_STATS") != NULL;
  const char *publish = getenv("PORTH_GL_PUBLISH"), *spins = getenv("PORTH_GL_SPINS");
  if (publish && atoi(publish) >= 0) publish_bytes = (uint32_t)atoi(publish);
  if (spins && atoi(spins) >= 0) idle_spins = (unsigned)atoi(spins);
  ab_publish = porth_ab_is("publish");
  ab_spins = porth_ab_is("spins");
  ab_restart = porth_ab_is("restart");
  const char *again = getenv("PORTH_GL_RING_RESTART");
  if (again && atoi(again) == 0) restarting = 0;
  glq_window = window;
  glq_context = context;
  porth_gl_real = porth_gl;
  SDL_GL_MakeCurrent(glq_window, NULL);
  thread = SDL_CreateThread(glq_main, "porth GL", NULL);
  if (thread) SDL_WaitSemaphore(started);
  if (!thread || !start_ok) {
    SDL_GL_MakeCurrent(glq_window, glq_context);
    return 0;
  }
  glq_use_stubs();
  porth_glq_on = 1;
  atexit(glq_stop);
  return 1;
}
