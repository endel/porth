// Workers as processes: each Worker runs in a process of the program's own executable, started with PORTH_WORKER
// naming its script (runtime/workers.js runs that script there, and nothing of the page). Messages go both ways over
// the child's stdin and a copy of its stdout as frames of a 4-byte length and the message's bytes; the child's stdout
// itself goes to stderr, so that what it logs does not land in the stream. A thread per link reads whole messages into
// a queue, so a process writing a large message never waits on the other to be reading.
#include <SDL3/SDL.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(__APPLE__)
#include <TargetConditionals.h>
#endif

#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#include <windows.h>
typedef HANDLE porth_fd;
#define PORTH_NO_FD NULL
#define PORTH_SPAWN 1
#elif !(defined(__APPLE__) && TARGET_OS_IPHONE)
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#endif
extern char **environ;
typedef int porth_fd;
#define PORTH_NO_FD (-1)
#define PORTH_SPAWN 1
#endif

// whether this process is a worker's (PORTH_WORKER names its script): it has no window, and runs nothing of the page
int porth_is_worker(void) { return getenv("PORTH_WORKER") != NULL; }

#ifdef PORTH_SPAWN

typedef struct message {
  struct message *next;
  uint32_t length;
  unsigned char bytes[];
} message;

// one end of a pipe pair: to a child (in the page's process) or to the parent (in a worker's)
typedef struct worker_link {
  int used;
  porth_fd in, out;
  SDL_Thread *reader;
  SDL_Mutex *lock;
  message *head, *tail;
  int closed;
#if defined(_WIN32)
  HANDLE process;
#else
  pid_t process;
#endif
} worker_link;

#define PORTH_MAX_WORKERS 64
// [0] is the link to the parent in a worker's process; children from 1
static worker_link links[PORTH_MAX_WORKERS + 1];

static int read_all(porth_fd fd, void *to, uint32_t n) {
  unsigned char *p = to;
  while (n > 0) {
#if defined(_WIN32)
    DWORD got = 0;
    if (!ReadFile(fd, p, n, &got, NULL) || got == 0) return 0;
#else
    const ssize_t got = read(fd, p, n);
    if (got <= 0) return 0;
#endif
    p += got;
    n -= (uint32_t)got;
  }
  return 1;
}

static int write_all(porth_fd fd, const void *from, uint32_t n) {
  const unsigned char *p = from;
  while (n > 0) {
#if defined(_WIN32)
    DWORD put = 0;
    if (!WriteFile(fd, p, n, &put, NULL) || put == 0) return 0;
#else
    const ssize_t put = write(fd, p, n);
    if (put <= 0) return 0;
#endif
    p += put;
    n -= (uint32_t)put;
  }
  return 1;
}

static int reader(void *arg) {
  worker_link *l = arg;
  for (;;) {
    uint32_t length;
    if (!read_all(l->in, &length, 4)) break;
    message *m = malloc(sizeof(message) + length);
    if (!m) break;
    m->next = NULL;
    m->length = length;
    if (length > 0 && !read_all(l->in, m->bytes, length)) {
      free(m);
      break;
    }
    SDL_LockMutex(l->lock);
    if (l->tail) l->tail->next = m;
      else l->head = m;
    l->tail = m;
    SDL_UnlockMutex(l->lock);
  }
  SDL_LockMutex(l->lock);
  l->closed = 1;
  SDL_UnlockMutex(l->lock);
  return 0;
}

static void start_reader(worker_link *l) {
  l->lock = SDL_CreateMutex();
  l->reader = SDL_CreateThread(reader, "porth worker link", l);
}

// in a worker's process, before main: its stdin and stdout are the link to the parent, and what it prints goes to
// stderr. The thread that reads the link starts when the runtime first asks for a message
static void setup_child(void) {
  static int done = 0;
  if (done || !porth_is_worker()) return;
  done = 1;
  worker_link *l = &links[0];
  l->used = 1;
#if defined(_WIN32)
  // its own handles to the pipes: the C library's descriptors 0 and 1 close theirs when pointed elsewhere
  const HANDLE self = GetCurrentProcess();
  DuplicateHandle(self, GetStdHandle(STD_INPUT_HANDLE), self, &l->in, 0, FALSE, DUPLICATE_SAME_ACCESS);
  DuplicateHandle(self, GetStdHandle(STD_OUTPUT_HANDLE), self, &l->out, 0, FALSE, DUPLICATE_SAME_ACCESS);
  const int copy = _dup(2);
  if (copy >= 0) _dup2(copy, 1);
  SetStdHandle(STD_OUTPUT_HANDLE, GetStdHandle(STD_ERROR_HANDLE));
#else
  l->in = dup(0);
  l->out = dup(1);
  dup2(2, 1);
  const int null = open("/dev/null", O_RDONLY);
  if (null >= 0) dup2(null, 0);
#endif
}

#if defined(__GNUC__) || defined(__clang__)
__attribute__((constructor)) static void porth_workers_init(void) { setup_child(); }
#endif

#if !defined(_WIN32)
static int self_path(char *out, size_t size) {
#if defined(__APPLE__)
  uint32_t n = (uint32_t)size;
  return _NSGetExecutablePath(out, &n) == 0;
#else
  const ssize_t n = readlink("/proc/self/exe", out, size - 1);
  if (n <= 0) return 0;
  out[n] = 0;
  return 1;
#endif
}
#endif

int porth_worker_spawn(const char *name) {
  int handle = 0;
  for (int i = 1; i <= PORTH_MAX_WORKERS; i++) {
    if (!links[i].used) {
      handle = i;
      break;
    }
  }
  if (!handle || !name || !*name) return -1;
  worker_link *l = &links[handle];
  memset(l, 0, sizeof *l);
#if defined(_WIN32)
  SECURITY_ATTRIBUTES sa = { sizeof sa, NULL, TRUE };
  HANDLE to_child_read, to_child_write, from_child_read, from_child_write;
  if (!CreatePipe(&to_child_read, &to_child_write, &sa, 1 << 16)) return -1;
  if (!CreatePipe(&from_child_read, &from_child_write, &sa, 1 << 16)) {
    CloseHandle(to_child_read);
    CloseHandle(to_child_write);
    return -1;
  }
  // the parent's ends are not the child's
  SetHandleInformation(to_child_write, HANDLE_FLAG_INHERIT, 0);
  SetHandleInformation(from_child_read, HANDLE_FLAG_INHERIT, 0);
  wchar_t exe[MAX_PATH * 2];
  GetModuleFileNameW(NULL, exe, MAX_PATH * 2);
  STARTUPINFOW si;
  memset(&si, 0, sizeof si);
  si.cb = sizeof si;
  si.dwFlags = STARTF_USESTDHANDLES;
  si.hStdInput = to_child_read;
  si.hStdOutput = from_child_write;
  si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  PROCESS_INFORMATION pi;
  // the child inherits the environment, with its script named
  SetEnvironmentVariableA("PORTH_WORKER", name);
  wchar_t *command = _wcsdup(GetCommandLineW());
  const BOOL ok = CreateProcessW(exe, command, NULL, NULL, TRUE, 0, NULL, NULL, &si, &pi);
  free(command);
  SetEnvironmentVariableA("PORTH_WORKER", NULL);
  CloseHandle(to_child_read);
  CloseHandle(from_child_write);
  if (!ok) {
    CloseHandle(to_child_write);
    CloseHandle(from_child_read);
    return -1;
  }
  CloseHandle(pi.hThread);
  l->process = pi.hProcess;
  l->in = from_child_read;
  l->out = to_child_write;
#else
  char exe[4096];
  if (!self_path(exe, sizeof exe)) return -1;
  int to_child[2], from_child[2];
  if (pipe(to_child) != 0) return -1;
  if (pipe(from_child) != 0) {
    close(to_child[0]);
    close(to_child[1]);
    return -1;
  }
  posix_spawn_file_actions_t actions;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_adddup2(&actions, to_child[0], 0);
  posix_spawn_file_actions_adddup2(&actions, from_child[1], 1);
  posix_spawn_file_actions_addclose(&actions, to_child[1]);
  posix_spawn_file_actions_addclose(&actions, from_child[0]);
  // the environment, with the script named
  size_t count = 0;
  while (environ[count]) count++;
  char **env = calloc(count + 2, sizeof(char *));
  size_t k = 0;
  for (size_t i = 0; i < count; i++) if (strncmp(environ[i], "PORTH_WORKER=", 13) != 0) env[k++] = environ[i];
  char *named = malloc(strlen(name) + 14);
  sprintf(named, "PORTH_WORKER=%s", name);
  env[k++] = named;
  env[k] = NULL;
  char *argv[] = { exe, NULL };
  pid_t pid;
  const int failed = posix_spawn(&pid, exe, &actions, NULL, argv, env);
  posix_spawn_file_actions_destroy(&actions);
  free(named);
  free(env);
  close(to_child[0]);
  close(from_child[1]);
  if (failed) {
    close(to_child[1]);
    close(from_child[0]);
    return -1;
  }
  // a child gone is a write that fails, not a signal that ends the page
  signal(SIGPIPE, SIG_IGN);
  l->process = pid;
  l->in = from_child[0];
  l->out = to_child[1];
#endif
  l->used = 1;
  start_reader(l);
  return handle;
}

// the link a handle names: a child's from 1, the parent's (in a worker's process) as 0
static worker_link *find(int handle) {
  if (handle == 0) setup_child();
  if (handle < 0 || handle > PORTH_MAX_WORKERS || !links[handle].used) return NULL;
  if (!links[handle].lock) start_reader(&links[handle]);
  return &links[handle];
}

int porth_worker_send(int handle, const void *bytes, uint32_t length) {
  worker_link *l = find(handle);
  if (!l || l->out == PORTH_NO_FD) return 0;
  return write_all(l->out, &length, 4) && (length == 0 || write_all(l->out, bytes, length));
}

// the length of the next message waiting, -1 for none, -2 once the other process is gone and nothing waits
int porth_worker_next(int handle) {
  worker_link *l = find(handle);
  if (!l) return -2;
  SDL_LockMutex(l->lock);
  const int out = l->head ? (int)l->head->length : l->closed ? -2 : -1;
  SDL_UnlockMutex(l->lock);
  return out;
}

// the next message, into bytes (as long as porth_worker_next said)
int porth_worker_take(int handle, void *bytes, uint32_t capacity) {
  worker_link *l = find(handle);
  if (!l) return 0;
  SDL_LockMutex(l->lock);
  message *m = l->head;
  if (m) {
    l->head = m->next;
    if (!l->head) l->tail = NULL;
  }
  SDL_UnlockMutex(l->lock);
  if (!m) return 0;
  memcpy(bytes, m->bytes, m->length < capacity ? m->length : capacity);
  const int n = (int)m->length;
  free(m);
  return n;
}

// a child ended: its process and its link. The reader thread ends when the pipe closes
void porth_worker_kill(int handle) {
  if (handle <= 0) return;
  worker_link *l = find(handle);
  if (!l) return;
#if defined(_WIN32)
  TerminateProcess(l->process, 0);
  CloseHandle(l->out);
  WaitForSingleObject(l->process, 1000);
  CloseHandle(l->process);
#else
  kill(l->process, SIGTERM);
  close(l->out);
  waitpid(l->process, NULL, 0);
#endif
  l->out = PORTH_NO_FD;
  if (l->reader) SDL_WaitThread(l->reader, NULL);
#if defined(_WIN32)
  CloseHandle(l->in);
#else
  close(l->in);
#endif
  SDL_LockMutex(l->lock);
  for (message *m = l->head; m;) {
    message *next = m->next;
    free(m);
    m = next;
  }
  SDL_UnlockMutex(l->lock);
  SDL_DestroyMutex(l->lock);
  memset(l, 0, sizeof *l);
}

// how a child's process ended: its exit code, or on POSIX 128 and the signal that ended it; -1 while it runs
int porth_worker_status(int handle) {
  worker_link *l = find(handle);
  if (!l || handle <= 0) return -1;
#if defined(_WIN32)
  // its pipe can close a moment before the process has ended (a crash): a little time for that
  if (l->closed) WaitForSingleObject(l->process, 1000);
  DWORD code = 0;
  if (!GetExitCodeProcess(l->process, &code) || code == STILL_ACTIVE) return -1;
  return (int)code;
#else
  int status = 0;
  if (waitpid(l->process, &status, WNOHANG) != l->process) return -1;
  return WIFEXITED(status) ? WEXITSTATUS(status) : WIFSIGNALED(status) ? 128 + WTERMSIG(status) : -1;
#endif
}

int porth_worker_supported(void) { return 1; }

#else

// iOS starts no processes: workers run on the main thread (runtime/web.js)
int porth_worker_spawn(const char *name) { (void)name; return -1; }
int porth_worker_send(int handle, const void *bytes, uint32_t length) { (void)handle; (void)bytes; (void)length; return 0; }
int porth_worker_next(int handle) { (void)handle; return -2; }
int porth_worker_take(int handle, void *bytes, uint32_t capacity) { (void)handle; (void)bytes; (void)capacity; return 0; }
void porth_worker_kill(int handle) { (void)handle; }
int porth_worker_status(int handle) { (void)handle; return -1; }
int porth_worker_supported(void) { return 0; }

#endif

// the logical cores: navigator.hardwareConcurrency, now that workers can use them
int porth_worker_cores(void) { return SDL_GetNumLogicalCPUCores(); }

void porth_worker_exit(int code) {
  fflush(stdout);
  fflush(stderr);
  exit(code);
}
