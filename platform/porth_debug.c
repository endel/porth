// debugging aids for programs built with --debug
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>

#if defined(__APPLE__) || defined(__GLIBC__)
#include <execinfo.h>
#define HAVE_BACKTRACE 1
#endif

// Generated code throws with _longjmp. --debug builds route it through here, where PORTH_TRACE_THROWS=1
// prints the call chain of every throw: a JS exception has no stack of its own once it is caught
void porth_longjmp(jmp_buf env, int value) {
#ifdef HAVE_BACKTRACE
  static int trace = -1;
  if (trace < 0) trace = getenv("PORTH_TRACE_THROWS") != NULL;
  if (trace) {
    void *frames[64];
    const int count = backtrace(frames, 64);
    fprintf(stderr, "porth: thrown from\n");
    backtrace_symbols_fd(frames, count, 2);
  }
#endif
  longjmp(env, value);
}
