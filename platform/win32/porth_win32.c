// implementations behind porth_win32.h
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <signal.h>
#include <time.h>
#include <process.h>
#include <direct.h>

#define PROT_READ 1
#define PROT_WRITE 2
#define MAP_FIXED 0x10
#define MAP_FAILED ((void *)-1)

// a GUI program starts without a console: started from a terminal, its output goes to that terminal's.
// Redirected output already has its handle and is left alone
__attribute__((constructor)) static void attach_console(void) {
  const int out = GetFileType(GetStdHandle(STD_OUTPUT_HANDLE)) != FILE_TYPE_UNKNOWN;
  const int err = GetFileType(GetStdHandle(STD_ERROR_HANDLE)) != FILE_TYPE_UNKNOWN;
  if ((out && err) || !AttachConsole(ATTACH_PARENT_PROCESS)) return;
  // the descriptors too: some output is written to 1 and 2 directly
  if (!out && freopen("CONOUT$", "w", stdout)) _dup2(_fileno(stdout), 1);
  if (!err && freopen("CONOUT$", "w", stderr)) {
    _dup2(_fileno(stderr), 2);
    setvbuf(stderr, NULL, _IONBF, 0);
  }
}

// SystemFunction036 is RtlGenRandom
BOOLEAN NTAPI SystemFunction036(PVOID buffer, ULONG length);

static DWORD protection(int prot) {
  return prot & PROT_WRITE ? PAGE_READWRITE : prot & PROT_READ ? PAGE_READONLY : PAGE_NOACCESS;
}

// --- PORTH_LARGE_PAGES=<MB>: the first so many megabytes of the heap arena on 2 MB pages.
// A game's heap is hundreds of megabytes read all over each frame, which is some 100,000 4 KB pages against the
// 2,048 the processor remembers the places of: most reads of memory that is not in the cache also walk the page
// tables. On 2 MB pages the whole heap's places are remembered.
// Windows gives such pages only to an account holding "Lock pages in memory" (SeLockMemoryPrivilege: Local Security
// Policy, User Rights Assignment; it takes effect at the next sign-in), only committed all at once and never paged
// out: so this is asked for, not a default, and without the right the arena is as it always was (said on stderr).
// NOT YET RUN WITH THE RIGHT HELD (2026-12-05: the machine it was written on does not hold it): only the way back
// to ordinary pages has been seen to work.
// The part on large pages stays committed: committing it again does nothing, and what the runtime gives back
// (a decommit, or a fixed mapping over it, which is how it asks for zeroed pages) is zeroed in place.
static uintptr_t large_lo, large_hi;

static int lock_memory_right(void) {
  HANDLE token;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &token)) return 0;
  TOKEN_PRIVILEGES tp;
  memset(&tp, 0, sizeof tp);
  tp.PrivilegeCount = 1;
  tp.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED;
  // (AdjustTokenPrivileges succeeds without giving what the token does not hold: the last error says)
  const int ok = LookupPrivilegeValueW(NULL, L"SeLockMemoryPrivilege", &tp.Privileges[0].Luid)
    && AdjustTokenPrivileges(token, FALSE, &tp, 0, NULL, NULL) && GetLastError() == ERROR_SUCCESS;
  CloseHandle(token);
  return ok;
}

// the arena at one of the 4GB boundaries from `addr` on, its start on large pages; NULL where that cannot be had
static void *arena_on_large_pages(void *addr, size_t length) {
  const char *want = getenv("PORTH_LARGE_PAGES");
  // the page's process only: each worker is a process of its own, and would lock as much memory again
  if (!want || large_hi || getenv("PORTH_WORKER")) return NULL;
  const size_t page = GetLargePageMinimum();
  size_t large = (size_t)strtoull(want, NULL, 10) << 20;
  if (!page || !large) return NULL;
  if (!lock_memory_right()) {
    fprintf(stderr, "porth: PORTH_LARGE_PAGES: this account does not hold \"Lock pages in memory\" (SeLockMemoryPrivilege); the heap is on ordinary pages\n");
    return NULL;
  }
  large = (large + page - 1) & ~(page - 1);
  if (large > length) large = length;
  DWORD why = 0;
  // less where the system has not that much memory in whole 2 MB pieces (it has less the longer it has been up)
  for (; large >= ((size_t)64 << 20); large = (large / 2 + page - 1) & ~(page - 1)) {
    for (uintptr_t base = (uintptr_t)addr; base < (1ull << 46); base += 1ull << 32) {
      // a boundary with the whole arena free behind it
      void *whole = VirtualAlloc((void *)base, length, MEM_RESERVE, PAGE_NOACCESS);
      if (!whole) continue;
      VirtualFree(whole, 0, MEM_RELEASE);
      void *big = VirtualAlloc((void *)base, large, MEM_RESERVE | MEM_COMMIT | MEM_LARGE_PAGES, PAGE_READWRITE);
      if (!big) {
        why = GetLastError();
        break;
      }
      if (large < length && !VirtualAlloc((void *)(base + large), length - large, MEM_RESERVE, PAGE_NOACCESS)) {
        VirtualFree(big, 0, MEM_RELEASE);
        continue;
      }
      large_lo = base;
      large_hi = base + large;
      fprintf(stderr, "porth: PORTH_LARGE_PAGES: the heap's first %llu MB are on %llu KB pages\n", (unsigned long long)(large >> 20), (unsigned long long)(page >> 10));
      return big;
    }
  }
  fprintf(stderr, "porth: PORTH_LARGE_PAGES: no large pages to be had (error %lu); the heap is on ordinary pages\n", (unsigned long)why);
  return NULL;
}

// the part of [addr, addr + length) on large pages is dealt with here (zeroed when `zero`); returns where the
// rest starts and leaves its length in *rest
static void *past_large(void *addr, size_t length, int zero, size_t *rest) {
  const uintptr_t a = (uintptr_t)addr, e = a + length;
  *rest = length;
  if (a >= large_hi || e <= large_lo) return addr;
  const uintptr_t end = e < large_hi ? e : large_hi;
  if (zero) memset(addr, 0, end - a);
  *rest = e - end;
  return (void *)end;
}

// anonymous memory only: a fresh mapping reserves (and commits when accessible), a fixed one inside an
// earlier reservation recommits zeroed pages or decommits them
void *porth_mmap(void *addr, size_t length, int prot, int flags, int fd, long long offset) {
  (void)offset;
  if (fd >= 0) return MAP_FAILED;
  const int accessible = (prot & (PROT_READ | PROT_WRITE)) != 0;
  if (flags & MAP_FIXED) {
    size_t rest;
    void *from = past_large(addr, length, 1, &rest);
    if (!rest) return addr;
    VirtualFree(from, rest, MEM_DECOMMIT);
    if (!accessible) return addr;
    return VirtualAlloc(from, rest, MEM_COMMIT, protection(prot)) ? addr : MAP_FAILED;
  }
  const DWORD type = MEM_RESERVE | (accessible ? MEM_COMMIT : 0);
  if (addr && !accessible && ((uintptr_t)addr & 0xffffffffull) == 0 && length >= (1ull << 32)) {
    void *arena = arena_on_large_pages(addr, length);
    if (arena) return arena;
  }
  void *got = addr ? VirtualAlloc(addr, length, type, protection(prot)) : NULL;
  // a 4GB-aligned hint is the heap arena, which the collector needs on such a boundary (see ../porth_mem.c)
  if (!got && addr && ((uintptr_t)addr & 0xffffffffull) == 0) {
    for (uintptr_t base = (uintptr_t)addr + (1ull << 32); !got && base < (1ull << 46); base += 1ull << 32) {
      got = VirtualAlloc((void *)base, length, type, protection(prot));
    }
  }
  // otherwise the address is only a hint
  if (!got) got = VirtualAlloc(NULL, length, type, protection(prot));
  return got ? got : MAP_FAILED;
}

int porth_munmap(void *addr, size_t length) {
  (void)length;
  return VirtualFree(addr, 0, MEM_RELEASE) ? 0 : -1;
}

// the runtime grows its heap by making reserved pages accessible
int porth_mprotect(void *addr, size_t length, int prot) {
  const int accessible = (prot & (PROT_READ | PROT_WRITE)) != 0;
  addr = past_large(addr, length, !accessible, &length);
  if (!length) return 0;
  if (accessible) return VirtualAlloc(addr, length, MEM_COMMIT, protection(prot)) ? 0 : -1;
  return VirtualFree(addr, length, MEM_DECOMMIT) ? 0 : -1;
}

long porth_sysconf(int name) {
  SYSTEM_INFO info;
  GetSystemInfo(&info);
  // the allocation granularity is what a mapping must align to; it also keeps the runtime from mapping its data from the exe
  if (name == 30) return (long)info.dwAllocationGranularity;
  if (name == 84) return (long)info.dwNumberOfProcessors;
  errno = EINVAL;
  return -1;
}

#ifndef CREATE_WAITABLE_TIMER_HIGH_RESOLUTION
#define CREATE_WAITABLE_TIMER_HIGH_RESOLUTION 0x00000002
#endif

// a high-resolution waitable timer (windows 10 1803 on) wakes within a fraction of a millisecond, without
// raising the whole system's tick as timeBeginPeriod does. Older systems get the plain timer and a 1ms tick
int porth_nanosleep(const struct timespec *request, struct timespec *remaining) {
  static HANDLE timer;
  static int tried;
  (void)remaining;
  if (!tried) {
    tried = 1;
    timer = CreateWaitableTimerExW(NULL, NULL, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS);
    if (!timer) {
      timer = CreateWaitableTimerExW(NULL, NULL, 0, TIMER_ALL_ACCESS);
      HMODULE winmm = LoadLibraryA("winmm.dll");
      unsigned (WINAPI *begin)(unsigned) = winmm ? (void *)GetProcAddress(winmm, "timeBeginPeriod") : NULL;
      if (begin) begin(1);
    }
  }
  // in 100ns units, negative for a relative time
  LARGE_INTEGER due;
  due.QuadPart = -((long long)request->tv_sec * 10000000 + request->tv_nsec / 100);
  if (due.QuadPart == 0) return 0;
  if (timer && SetWaitableTimer(timer, &due, 0, NULL, NULL, FALSE)) WaitForSingleObject(timer, INFINITE);
  else Sleep((DWORD)(request->tv_sec * 1000 + request->tv_nsec / 1000000));
  return 0;
}

int getentropy(void *buf, size_t length) {
  return SystemFunction036(buf, (ULONG)length) ? 0 : -1;
}

struct porth_sigaction {
  void (*handler)(int);
  unsigned long long mask;
  int flags;
};
int porth_sigaction(int sig, const struct porth_sigaction *act, struct porth_sigaction *old) {
  if (old) memset(old, 0, sizeof(*old));
  // only the signals the CRT knows can be caught
  if (act && (sig == SIGINT || sig == SIGTERM || sig == SIGABRT || sig == SIGSEGV || sig == SIGFPE || sig == SIGILL)) signal(sig, act->handler);
  return 0;
}

int kill(int pid, int sig) {
  if (pid == _getpid()) return raise(sig);
  errno = ENOSYS;
  return -1;
}

char *porth_realpath(const char *path, char *resolved) {
  char *out = _fullpath(resolved, path, resolved ? 4096 : 0);
  if (out && GetFileAttributesA(out) == INVALID_FILE_ATTRIBUTES) {
    if (!resolved) free(out);
    errno = ENOENT;
    return NULL;
  }
  return out;
}

long long readlink(const char *path, char *buf, size_t size) {
  (void)path; (void)buf; (void)size;
  errno = EINVAL;
  return -1;
}

int symlink(const char *target, const char *path) {
  (void)target; (void)path;
  errno = ENOSYS;
  return -1;
}

int setenv(const char *name, const char *value, int overwrite) {
  if (!overwrite && getenv(name)) return 0;
  return _putenv_s(name, value) == 0 ? 0 : -1;
}

int unsetenv(const char *name) {
  return _putenv_s(name, "") == 0 ? 0 : -1;
}

unsigned getuid(void) { return 0; }
unsigned geteuid(void) { return 0; }
unsigned getgid(void) { return 0; }
unsigned getegid(void) { return 0; }
int getppid(void) { return 0; }

int fork(void) {
  errno = ENOSYS;
  return -1;
}

int waitpid(int pid, int *status, int options) {
  (void)pid; (void)status; (void)options;
  errno = ECHILD;
  return -1;
}

struct winsize { unsigned short ws_row, ws_col, ws_xpixel, ws_ypixel; };
int ioctl(int fd, unsigned long request, ...) {
  if (request == 0x5413) {
    va_list args;
    va_start(args, request);
    struct winsize *size = va_arg(args, struct winsize *);
    va_end(args);
    CONSOLE_SCREEN_BUFFER_INFO info;
    const HANDLE console = GetStdHandle(fd == 2 ? STD_ERROR_HANDLE : STD_OUTPUT_HANDLE);
    if (GetConsoleScreenBufferInfo(console, &info)) {
      memset(size, 0, sizeof(*size));
      size->ws_col = (unsigned short)(info.srWindow.Right - info.srWindow.Left + 1);
      size->ws_row = (unsigned short)(info.srWindow.Bottom - info.srWindow.Top + 1);
      return 0;
    }
  }
  errno = ENOTTY;
  return -1;
}

struct utsname { char sysname[65], nodename[65], release[65], version[65], machine[65]; };
int uname(struct utsname *out) {
  memset(out, 0, sizeof(*out));
  strcpy(out->sysname, "Windows_NT");
  DWORD size = sizeof(out->nodename);
  GetComputerNameA(out->nodename, &size);
  SYSTEM_INFO info;
  GetNativeSystemInfo(&info);
  strcpy(out->machine, info.wProcessorArchitecture == PROCESSOR_ARCHITECTURE_ARM64 ? "arm64" : "x86_64");
  return 0;
}

struct porth_timeval { long tv_sec, tv_usec; };
struct rusage { struct porth_timeval ru_utime, ru_stime; long ru_maxrss, ru_minflt, ru_majflt, ru_inblock, ru_oublock, ru_nvcsw, ru_nivcsw; };
int getrusage(int who, struct rusage *out) {
  (void)who;
  memset(out, 0, sizeof(*out));
  FILETIME created, exited, kernel, user;
  if (!GetProcessTimes(GetCurrentProcess(), &created, &exited, &kernel, &user)) return -1;
  const unsigned long long u = ((unsigned long long)user.dwHighDateTime << 32 | user.dwLowDateTime) / 10;
  const unsigned long long k = ((unsigned long long)kernel.dwHighDateTime << 32 | kernel.dwLowDateTime) / 10;
  out->ru_utime.tv_sec = (long)(u / 1000000); out->ru_utime.tv_usec = (long)(u % 1000000);
  out->ru_stime.tv_sec = (long)(k / 1000000); out->ru_stime.tv_usec = (long)(k % 1000000);
  return 0;
}
#endif

// the calling thread's CPU time in ms: what a frame cost the page's thread, without the time other programs had its
// core (PORTH_BENCH's "script cpu", steadier than the wall clock on a shared machine). QueryThreadCycleTime counts
// the time-stamp counter; its rate is taken from the performance counter once
double porth_thread_time(void) {
  static double ms_per_cycle;
#if defined(__x86_64__) || defined(_M_X64)
  if (ms_per_cycle == 0) {
    LARGE_INTEGER f, q0, q1;
    QueryPerformanceFrequency(&f);
    QueryPerformanceCounter(&q0);
    const unsigned long long c0 = __builtin_ia32_rdtsc();
    Sleep(20);
    QueryPerformanceCounter(&q1);
    const unsigned long long c1 = __builtin_ia32_rdtsc();
    ms_per_cycle = (double)(q1.QuadPart - q0.QuadPart) * 1000.0 / (double)f.QuadPart / (double)(c1 - c0);
  }
  ULONG64 cycles = 0;
  QueryThreadCycleTime(GetCurrentThread(), &cycles);
  return (double)cycles * ms_per_cycle;
#else
  // elsewhere the kernel's times, in 100 ns units at the scheduler's resolution
  FILETIME created, exited, kernel, user;
  if (!GetThreadTimes(GetCurrentThread(), &created, &exited, &kernel, &user)) return 0;
  const ULONGLONG k = ((ULONGLONG)kernel.dwHighDateTime << 32) | kernel.dwLowDateTime, u = ((ULONGLONG)user.dwHighDateTime << 32) | user.dwLowDateTime;
  (void)ms_per_cycle;
  return (double)(k + u) / 10000.0;
#endif
}
