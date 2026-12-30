// the POSIX surface porffor's C runtime expects, for Windows (mingw): force-included into every generated unit
#ifndef PORTH_WIN32_H
#define PORTH_WIN32_H
#ifdef _WIN32
// everything windows the runtime's headers (uv.h, openssl) would pull in comes in here, once, so the macros
// that collide with js names can be dropped before any generated code is read
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define NOGDI
#define NOUSER
#include <winsock2.h>
#include <mswsock.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <process.h>
#undef near
#undef far
#undef small
#undef hyper
#undef interface
#undef cdecl
#undef pascal
#undef NEAR
#undef FAR
#define NEAR
#define FAR
#undef ERROR
#undef NO_ERROR
#undef DELETE
#undef IN
#undef OUT
#undef OPTIONAL
#undef IGNORE
#undef STRICT
#undef DIFFERENCE
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <errno.h>
#include <signal.h>
#include <setjmp.h>
#include <time.h>
#include <math.h>
#include <sys/types.h>
#include <sys/stat.h>
// porffor writes a js name that is also a C one with a '_' before it (daylight is _daylight): mingw's headers
// define these to expressions or other names, so a js variable `daylight` would read as (* __daylight())
#undef _daylight
#undef _timezone
#undef _tzname
// the runtime's process.env reads environ, which mingw spells _environ: kept, through a function that reads it
// while the macro still stands
static inline char **porth_environ(void) { return _environ; }
#undef environ
#define environ porth_environ()
#undef _environ
#undef _HUGE
#undef _stat
#undef _fstat
#undef _inline

// --- memory: mmap over VirtualAlloc
#define PROT_NONE 0
#define PROT_READ 1
#define PROT_WRITE 2
#define MAP_PRIVATE 0x02
#define MAP_FIXED 0x10
#define MAP_ANONYMOUS 0x20
#define MAP_FAILED ((void *)-1)
#define MADV_DONTNEED 4
#define MADV_FREE 8
#define MADV_NOHUGEPAGE 15
void *porth_mmap(void *addr, size_t length, int prot, int flags, int fd, long long offset);
int porth_munmap(void *addr, size_t length);
int porth_mprotect(void *addr, size_t length, int prot);
#define mmap porth_mmap
#define munmap porth_munmap
#define mprotect porth_mprotect
#define madvise(addr, length, advice) 0

#define _SC_PAGESIZE 30
#define _SC_NPROCESSORS_ONLN 84
long porth_sysconf(int name);
#define sysconf porth_sysconf

// the event loop's sleep between timers: the system's own wakes on a 15.6ms tick, which is 64 frames a second at best
int porth_nanosleep(const struct timespec *request, struct timespec *remaining);
#define nanosleep porth_nanosleep

// aligned(16384) data: COFF sections stop at 8192, and nothing maps that data on windows
#define aligned(n) aligned((n) > 8192 ? 8192 : (n))

// --- setjmp: a null frame makes longjmp a plain jump, generated code has no unwind tables to walk
#undef _setjmp
#define _setjmp(buf) _setjmp((buf), NULL)
#define _longjmp longjmp

// --- signals: posix numbers for the ones windows lacks, so tables of them still compile
#define SIGHUP 1
#define SIGQUIT 3
#define SIGTRAP 5
#define SIGBUS 7
#define SIGKILL 9
#define SIGUSR1 10
#define SIGUSR2 12
#define SIGPIPE 13
#define SIGALRM 14
#define SIGCHLD 17
#define SIGCONT 18
#define SIGSTOP 19
#define SIGTSTP 20
#define SIGTTIN 21
#define SIGTTOU 22
#define SIGURG 23
#define SIGXCPU 24
#define SIGXFSZ 25
#define SIGVTALRM 26
#define SIGPROF 27
#define SIGWINCH 28
#define SIGIO 29
#define SIGSYS 31
typedef struct { void *si_addr; int si_signo, si_code; } siginfo_t;
typedef unsigned long long sigset_t;
struct sigaction {
  union { void (*sa_handler)(int); void (*sa_sigaction)(int, siginfo_t *, void *); };
  sigset_t sa_mask;
  int sa_flags;
};
#define SA_SIGINFO 4
#define SA_RESTART 0x10000000
#define SA_ONSTACK 0x08000000
#define SA_NODEFER 0x40000000
#define SA_RESETHAND 0x80000000
#define sigemptyset(set) (*(set) = 0, 0)
#define sigfillset(set) (*(set) = ~0ull, 0)
#define sigaddset(set, n) (*(set) |= 1ull << (n), 0)
int porth_sigaction(int sig, const struct sigaction *act, struct sigaction *old);
#define sigaction(sig, act, old) porth_sigaction(sig, act, old)
int kill(int pid, int sig);

#ifndef ESOCKTNOSUPPORT
#define ESOCKTNOSUPPORT 94
#endif
#ifndef ESHUTDOWN
#define ESHUTDOWN 108
#endif
#ifndef EHOSTDOWN
#define EHOSTDOWN 112
#endif

// --- files and process
#define lstat stat
#define mkdir(path, mode) _mkdir(path)
int _mkdir(const char *path);
char *porth_realpath(const char *path, char *resolved);
#define realpath porth_realpath
long long readlink(const char *path, char *buf, size_t size);
int symlink(const char *target, const char *path);
int setenv(const char *name, const char *value, int overwrite);
int unsetenv(const char *name);
int getentropy(void *buf, size_t length);
unsigned getuid(void);
unsigned geteuid(void);
unsigned getgid(void);
unsigned getegid(void);
int getppid(void);
int fork(void);
int waitpid(int pid, int *status, int options);
#define WNOHANG 1
#define WIFEXITED(s) (((s) & 0x7f) == 0)
#define WEXITSTATUS(s) (((s) >> 8) & 0xff)
#define WIFSIGNALED(s) (((s) & 0x7f) != 0)
#define WTERMSIG(s) ((s) & 0x7f)

struct winsize { unsigned short ws_row, ws_col, ws_xpixel, ws_ypixel; };
#define TIOCGWINSZ 0x5413
int ioctl(int fd, unsigned long request, ...);

// the runtime waits so for room in a pipe it writes to, and a write waits by itself here
static inline int poll(struct pollfd *fds, unsigned long count, int timeout) { (void)fds; (void)count; (void)timeout; Sleep(1); return 1; }
// a flush that fails has already dropped what it could not write
#define __fpurge(file) ((void)(file))

struct utsname { char sysname[65], nodename[65], release[65], version[65], machine[65]; };
int uname(struct utsname *out);

struct rusage { struct timeval ru_utime, ru_stime; long ru_maxrss, ru_minflt, ru_majflt, ru_inblock, ru_oublock, ru_nvcsw, ru_nivcsw; };
#define RUSAGE_SELF 0
int getrusage(int who, struct rusage *out);

struct rlimit { unsigned long long rlim_cur, rlim_max; };
#define RLIMIT_STACK 3
#define RLIM_INFINITY (~0ull)
// the stack only, as what is left of it: a thread's size counts from its top, which the caller doesn't know
static inline int getrlimit(int what, struct rlimit *out) {
  ULONG_PTR low, high;
  if (what != RLIMIT_STACK) return -1;
  GetCurrentThreadStackLimits(&low, &high);
  out->rlim_cur = out->rlim_max = (uintptr_t)__builtin_frame_address(0) - low;
  return 0;
}

#endif
#endif
