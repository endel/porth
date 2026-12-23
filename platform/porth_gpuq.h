// WebGPU on a thread of its own (the default on desktop macOS): see docs/research/gpu-thread.md. The page's thread
// queues what a frame records (passes, their draws, buffer writes, submits, the present) and goes on; a thread of
// Dawn's own runs it. Anything else waits until that thread has run everything queued, then calls Dawn where it is.
#ifndef PORTH_GPUQ_H
#define PORTH_GPUQ_H
#include <stddef.h>
#include <stdint.h>

/** The thread runs: set once, before the first queued command. */
extern int porth_gpuq_on;
typedef void (*porth_gpuq_fn)(void *);

/** Starts the thread, unless PORTH_GPU_THREAD says otherwise. Called once, before the window opens. */
void porth_gpuq_start(void);
/**
 * Room for a command: `args` bytes of its own arguments (returned) and `n` bytes it reads, which *data points at,
 * in the ring or in an allocation freed once the command ran. porth_gpuq_commit makes it visible.
 */
void *porth_gpuq_reserve(size_t args, size_t n, porth_gpuq_fn run, void **data);
void porth_gpuq_commit(void);
/** Everything committed told to the thread now, not at the next batch or frame end: for a page waiting on its answer. */
void porth_gpuq_flush(void);
/** Returns once the thread has run everything queued: Dawn may be called from here until the next command. */
void porth_gpuq_drain(void);
/** A frame's present queued: waits while the thread is more than PORTH_GPU_FRAMES presents behind. */
void porth_gpuq_pace(void);

/**
 * A handle the page gets before the object exists: the thread puts the object in it. Tagged (bit 0) so the thread
 * tells it from Dawn's own; porth_gpuq_real gives the object either way.
 */
void *porth_gpuq_proxy(void);
static inline void *porth_gpuq_real(void *h) { return ((uintptr_t)h & 1) ? *(void **)((uintptr_t)h - 1) : h; }
static inline void porth_gpuq_fill(void *h, void *object) { *(void **)((uintptr_t)h - 1) = object; }
/** A proxy let go of once its object is released (nothing for one of Dawn's). */
void porth_gpuq_proxy_free(void *h);

#endif
