// WebGPU on a thread of its own: see porth_gpuq.h. One producer (the page's thread), one consumer (the GPU thread),
// a ring of commands between them, each a function to run and its arguments with what the call reads copied after
// them; the same ring as GL's (porth_glq.c), without its stubs and statistics.
#include "porth_gpuq.h"
#include <SDL3/SDL.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __APPLE__
#include <TargetConditionals.h>
#endif

int porth_gpuq_on;

#define RING_BYTES (32u << 20)
// a copy larger than this goes in an allocation of its own, freed once the call ran
#define INLINE_MAX (2u << 20)
#define HEAD 32
#define IDLE_SPINS 4000
// commands are told to the thread in batches of this many bytes (and before any wait, at a frame's end, and at a poll)
#ifndef PUBLISH_BYTES
#define PUBLISH_BYTES 65536
#endif

typedef struct { porth_gpuq_fn run; uint32_t size; void *heap; } gpuq_head;
_Static_assert(sizeof(gpuq_head) <= HEAD, "head");

static unsigned char *ring;
static struct {
  _Alignas(64) uint32_t at, pending, seen_read, published;
  _Alignas(64) SDL_AtomicU32 written;
  _Alignas(64) SDL_AtomicU32 read_to;
  _Alignas(64) SDL_AtomicInt sleeping;
} q;
static SDL_Semaphore *wake, *frames;
static SDL_Thread *thread;

static inline void publish(void) {
  q.published = q.at;
  SDL_SetAtomicU32(&q.written, q.at);
  if (SDL_GetAtomicInt(&q.sleeping) && SDL_CompareAndSwapAtomicInt(&q.sleeping, 1, 0)) SDL_SignalSemaphore(wake);
}

static void backoff(unsigned *spins) {
  if (++*spins < 20000) SDL_CPUPauseInstruction();
    else SDL_Delay(1);
}

static void room(uint32_t bytes) {
  if (q.at + bytes - q.seen_read <= RING_BYTES) return;
  if (q.published != q.at) publish();
  for (unsigned spins = 0;; backoff(&spins)) {
    q.seen_read = SDL_GetAtomicU32(&q.read_to);
    if (q.at + bytes - q.seen_read <= RING_BYTES) break;
  }
}

void *porth_gpuq_reserve(size_t args, size_t n, porth_gpuq_fn run, void **data) {
  const size_t padded = (args + 15) & ~(size_t)15, inline_n = n <= INLINE_MAX ? n : 0;
  const uint32_t size = (uint32_t)((HEAD + padded + inline_n + 15) & ~(size_t)15);
  uint32_t off = q.at & (RING_BYTES - 1);
  if (off + size > RING_BYTES) {
    // the rest of the ring is skipped
    const uint32_t skip = RING_BYTES - off;
    room(skip + size);
    gpuq_head *h = (gpuq_head *)(ring + off);
    h->run = NULL;
    h->size = skip;
    h->heap = NULL;
    q.at += skip;
    off = 0;
  } else room(size);
  gpuq_head *h = (gpuq_head *)(ring + off);
  h->run = run;
  h->size = size;
  h->heap = NULL;
  unsigned char *a = (unsigned char *)h + HEAD;
  if (n) {
    if (inline_n) *data = a + padded;
      else *data = h->heap = malloc(n);
  }
  q.pending = size;
  return a;
}

void porth_gpuq_commit(void) {
  q.at += q.pending;
  if (q.at - q.published >= PUBLISH_BYTES) publish();
}

void porth_gpuq_flush(void) {
  if (q.published != q.at) publish();
}

// PORTH_GPU_THREAD_STATS=1: every 600 frames, how often and how long the page's thread waited for the thread
static int counting;
static Uint64 drains, drained, paced;

static void done_run(void *p) { SDL_SetAtomicInt(*(SDL_AtomicInt **)p, 1); }

void porth_gpuq_drain(void) {
  if (!porth_gpuq_on) return;
  SDL_AtomicInt done;
  SDL_SetAtomicInt(&done, 0);
  SDL_AtomicInt **a = porth_gpuq_reserve(sizeof *a, 0, done_run, NULL);
  *a = &done;
  porth_gpuq_commit();
  if (q.published != q.at) publish();
  const Uint64 t0 = counting ? SDL_GetPerformanceCounter() : 0;
  for (unsigned spins = 0; !SDL_GetAtomicInt(&done); backoff(&spins)) {}
  if (counting) {
    drains++;
    drained += SDL_GetPerformanceCounter() - t0;
    if (getenv("PORTH_GPU_THREAD_WHO")) {
      Dl_info info;
      void *at = __builtin_return_address(0);
      fprintf(stderr, "porth: gpu drain from %s\n", dladdr(at, &info) && info.dli_sname ? info.dli_sname : "?");
    }
  }
}

// --- frames: the page's thread runs at most this many presents ahead of the thread

static int in_flight, most_in_flight = 1;

static void presented_run(void *unused) {
  (void)unused;
  SDL_SignalSemaphore(frames);
}

void porth_gpuq_pace(void) {
  porth_gpuq_reserve(0, 0, presented_run, NULL);
  porth_gpuq_commit();
  if (q.published != q.at) publish();
  in_flight++;
  while (in_flight > 0 && SDL_TryWaitSemaphore(frames)) in_flight--;
  const Uint64 t0 = counting ? SDL_GetPerformanceCounter() : 0;
  while (in_flight > most_in_flight) {
    SDL_WaitSemaphore(frames);
    in_flight--;
  }
  static unsigned seen;
  if (counting) {
    paced += SDL_GetPerformanceCounter() - t0;
    if (++seen % 600 == 0) {
      const double ms = 1000.0 / (double)SDL_GetPerformanceFrequency() / 600;
      fprintf(stderr, "porth: gpu thread, a frame: %.2f waits for everything queued (%.3f ms), %.3f ms waiting for presents\n", drains / 600.0, drained * ms, paced * ms);
      drains = drained = paced = 0;
    }
  }
}

// --- proxies: taken on the page's thread, given back on the GPU thread, so the free list is locked

typedef union gpuq_proxy { void *object; union gpuq_proxy *next; } gpuq_proxy;
static gpuq_proxy *free_proxies;
static SDL_SpinLock proxy_lock;

void *porth_gpuq_proxy(void) {
  SDL_LockSpinlock(&proxy_lock);
  gpuq_proxy *p = free_proxies;
  if (p) free_proxies = p->next;
  SDL_UnlockSpinlock(&proxy_lock);
  if (!p) {
    // a slab at a time: aligned, so the tag bit is free
    enum { SLAB = 1024 };
    gpuq_proxy *slab = SDL_aligned_alloc(16, sizeof *slab * SLAB);
    if (!slab) abort();
    SDL_LockSpinlock(&proxy_lock);
    for (int i = 1; i < SLAB - 1; i++) slab[i].next = &slab[i + 1];
    slab[SLAB - 1].next = free_proxies;
    free_proxies = &slab[1];
    SDL_UnlockSpinlock(&proxy_lock);
    p = &slab[0];
  }
  p->object = NULL;
  return (void *)((uintptr_t)p | 1);
}

void porth_gpuq_proxy_free(void *h) {
  if (!((uintptr_t)h & 1)) return;
  gpuq_proxy *p = (gpuq_proxy *)((uintptr_t)h - 1);
  SDL_LockSpinlock(&proxy_lock);
  p->next = free_proxies;
  free_proxies = p;
  SDL_UnlockSpinlock(&proxy_lock);
}

// --- the thread

static int SDLCALL gpuq_main(void *unused) {
  (void)unused;
  uint32_t r = 0;
  for (;;) {
    uint32_t end = SDL_GetAtomicU32(&q.written);
    if (end == r) {
      for (unsigned spins = 0; spins < IDLE_SPINS && (end = SDL_GetAtomicU32(&q.written)) == r; spins++) SDL_CPUPauseInstruction();
      if (end == r) {
        SDL_SetAtomicInt(&q.sleeping, 1);
        if (SDL_GetAtomicU32(&q.written) == r || !SDL_CompareAndSwapAtomicInt(&q.sleeping, 1, 0)) SDL_WaitSemaphore(wake);
        continue;
      }
    }
    while (r != end) {
      gpuq_head *h = (gpuq_head *)(ring + (r & (RING_BYTES - 1)));
      const uint32_t size = h->size;
      if (h->run) h->run((unsigned char *)h + HEAD);
      free(h->heap);
      r += size;
      __atomic_store_n(&q.read_to.value, r, __ATOMIC_RELEASE);
    }
  }
  return 0;
}

void porth_gpuq_start(void) {
  // the default on desktop macOS (where it has run), PORTH_GPU_THREAD=1 elsewhere, PORTH_GPU_THREAD=0 not at all
  const char *on = getenv("PORTH_GPU_THREAD");
#if defined(__APPLE__) && !TARGET_OS_IPHONE
  const int threaded = !(on && on[0] == '0');
#else
  const int threaded = on && on[0] && on[0] != '0';
#endif
  if (porth_gpuq_on || !threaded) return;
  ring = SDL_aligned_alloc(64, RING_BYTES);
  wake = SDL_CreateSemaphore(0);
  frames = SDL_CreateSemaphore(0);
  if (!ring || !wake || !frames) return;
  const char *ahead = getenv("PORTH_GPU_FRAMES");
  if (ahead && atoi(ahead) >= 0) most_in_flight = atoi(ahead);
  counting = getenv("PORTH_GPU_THREAD_STATS") != NULL;
  thread = SDL_CreateThread(gpuq_main, "porth GPU", NULL);
  if (!thread) return;
  SDL_DetachThread(thread);
  porth_gpuq_on = 1;
}
