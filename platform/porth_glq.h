// GL on a thread of its own (PORTH_GL_THREAD=1), as a browser's GPU process runs a page's WebGL: the page's thread
// writes its GL calls into a queue and goes on; the GL thread owns the context and runs them, then presents.
// See docs/research/gl-thread.md.
#ifndef PORTH_GLQ_H
#define PORTH_GLQ_H
#include <stddef.h>

// nonzero once the GL thread runs the context
extern int porth_glq_on;

// moves the current context (window's, made current on this thread) to a new GL thread; 0 if it could not
int porth_glq_start(void *window, void *context);
// runs fn on the GL thread after every call queued before it, with a copy of the bytes arg points at
void porth_glq_post(void (*fn)(void *), const void *arg, size_t bytes);
// runs fn(arg) on the GL thread after every call queued before it, and waits for it
void porth_glq_call(void (*fn)(void *), void *arg);
// on the page's thread: the GL thread stopped and the context current on the page's thread again (an XR session)
void porth_glq_release(void);
// on the GL thread, after a present
void porth_glq_presented(void);
// on the page's thread, after queueing a present: waits while more frames than allowed are queued
void porth_glq_pace(void);
// on the page's thread: the GL thread is told of every command queued so far (they are told in batches otherwise)
void porth_glq_flush(void);
#endif
