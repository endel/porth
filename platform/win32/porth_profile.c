// PORTH_PROFILE=1 (or a file to write): where the main thread's CPU time goes, printed when the program exits.
// A second thread stops the main one about two thousand times a second and notes its call stack. Each sample
// weighs what the thread's cycle counter advanced since the last, so time spent waiting counts for nothing.
// Names come from the executable's .pdb (a --debug build has one beside it) and the exports of the libraries.
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dbghelp.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define DEPTH 32
#define MAX_SAMPLES 400000
#define MAX_NAMES 16384
#define SLOTS 262144

typedef struct {
  unsigned long long cycles;
  int depth;
  DWORD64 frames[DEPTH];
} sample;

typedef struct {
  char name[120];
  int in_exe, seen;
  unsigned long long self, inclusive, under, calling;
} entry;

static HANDLE main_thread, sampler;
static DWORD64 stack_top, exe_lo, exe_hi;
static sample *samples;
static volatile LONG taken, stopping;
static const char *destination;

// The unwind tables of every loaded module, read from their headers. The system's own lookup takes a lock, and the
// stopped thread may be the one holding it (it does while a library loads): asking then would wait forever
typedef struct {
  DWORD64 base, end;
  const RUNTIME_FUNCTION *functions;
  unsigned count;
} module;
static module modules[512];
static int module_count;

BOOL WINAPI K32EnumProcessModules(HANDLE process, HMODULE *list, DWORD bytes, DWORD *needed);

// only with the main thread running: this takes the loader's lock
static void list_modules(void) {
  static HMODULE handles[512];
  DWORD bytes = 0;
  if (!K32EnumProcessModules(GetCurrentProcess(), handles, sizeof(handles), &bytes)) return;
  int count = (int)(bytes / sizeof(HMODULE));
  if (count > 512) count = 512;
  module_count = 0;
  for (int i = 0; i < count; i++) {
    const char *base = (const char *)handles[i];
    const IMAGE_NT_HEADERS *headers = (const void *)(base + ((const IMAGE_DOS_HEADER *)base)->e_lfanew);
    const IMAGE_DATA_DIRECTORY *tables = &headers->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_EXCEPTION];
    module *m = &modules[module_count++];
    m->base = (DWORD64)base;
    m->end = m->base + headers->OptionalHeader.SizeOfImage;
    m->functions = (const void *)(base + tables->VirtualAddress);
    m->count = tables->VirtualAddress ? tables->Size / sizeof(RUNTIME_FUNCTION) : 0;
  }
}

static const RUNTIME_FUNCTION *function_at(DWORD64 address, DWORD64 *base) {
  for (int i = 0; i < module_count; i++) {
    const module *m = &modules[i];
    if (address < m->base || address >= m->end) continue;
    const DWORD rva = (DWORD)(address - m->base);
    unsigned lo = 0, hi = m->count;
    while (lo < hi) {
      const unsigned mid = (lo + hi) / 2;
      if (rva < m->functions[mid].BeginAddress) hi = mid;
      else if (rva >= m->functions[mid].EndAddress) lo = mid + 1;
      else {
        *base = m->base;
        return &m->functions[mid];
      }
    }
    return NULL;
  }
  return NULL;
}

// A stack that can't be walked (code without unwind tables, a frame half built) can lead the walk anywhere,
// unmapped memory included: the fault is caught and the sample keeps the frames it had
static DWORD sampler_id;
static CONTEXT walk_start;
static volatile LONG walking, walk_faulted;

static LONG CALLBACK walk_fault(EXCEPTION_POINTERS *info) {
  if (!walking || GetCurrentThreadId() != sampler_id) return EXCEPTION_CONTINUE_SEARCH;
  walk_faulted = 1;
  *info->ContextRecord = walk_start;
  return EXCEPTION_CONTINUE_EXECUTION;
}

// one frame up a stack whose words lie between low and high: whether it climbed and stayed between them (a walk that
// left the stack or stopped climbing has lost its way)
static int unwind_step(CONTEXT *ctx, DWORD64 low, DWORD64 high) {
  DWORD64 base, establisher;
  const DWORD64 before = ctx->Rsp;
  void *handler;
  const RUNTIME_FUNCTION *fn = function_at(ctx->Rip, &base);
  if (fn) RtlVirtualUnwind(0, base, ctx->Rip, (PRUNTIME_FUNCTION)fn, ctx, &handler, &establisher, NULL);
  else {
    // a leaf: its return address is on top of the stack
    if (ctx->Rsp < low || ctx->Rsp + 8 > high) return 0;
    ctx->Rip = *(DWORD64 *)ctx->Rsp;
    ctx->Rsp += 8;
  }
  return ctx->Rsp > before && ctx->Rsp >= low && ctx->Rsp < high;
}

static void walk(sample *s, CONTEXT *ctx) {
  const DWORD64 floor = ctx->Rsp;
  walk_faulted = 0;
  // a fault comes back here, with walk_faulted set
  RtlCaptureContext(&walk_start);
  if (!walk_faulted) {
    walking = 1;
    while (s->depth < DEPTH && ctx->Rip) {
      s->frames[s->depth++] = ctx->Rip;
      if (!unwind_step(ctx, floor, stack_top - 8)) break;
    }
  }
  walking = 0;
}

static DWORD WINAPI sampling(void *unused) {
  (void)unused;
  sampler_id = GetCurrentThreadId();
  AddVectoredExceptionHandler(1, walk_fault);
  HANDLE timer = CreateWaitableTimerExW(NULL, NULL, 2 /* high resolution */, TIMER_ALL_ACCESS);
  ULONG64 last = 0, now = 0;
  QueryThreadCycleTime(main_thread, &last);
  // PORTH_PROFILE_AFTER=3 leaves the first seconds out: loading, when it is the frames that are asked about
  const char *after = getenv("PORTH_PROFILE_AFTER");
  const ULONGLONG begin = GetTickCount64() + (after ? (ULONGLONG)(atof(after) * 1000) : 0);
  for (unsigned round = 0; !stopping && taken < MAX_SAMPLES; round++) {
    // libraries load late (the GL driver with the window): look again a few times a second
    if (round % 512 == 0) list_modules();
    LARGE_INTEGER due;
    due.QuadPart = -5000;
    if (timer && SetWaitableTimer(timer, &due, 0, NULL, NULL, FALSE)) WaitForSingleObject(timer, INFINITE);
    else Sleep(1);
    if (SuspendThread(main_thread) == (DWORD)-1) break;
    CONTEXT ctx;
    ctx.ContextFlags = CONTEXT_CONTROL | CONTEXT_INTEGER;
    QueryThreadCycleTime(main_thread, &now);
    if (now > last && GetTickCount64() >= begin && GetThreadContext(main_thread, &ctx)) {
      sample *s = &samples[taken];
      s->cycles = now - last;
      s->depth = 0;
      walk(s, &ctx);
      InterlockedIncrement(&taken);
    }
    last = now;
    ResumeThread(main_thread);
  }
  return 0;
}

static entry *names;
static int name_count;
static struct { DWORD64 address; int name; } *slots;

// the tables name_of fills: whether there is room for them
static int make_names(void) {
  if (!names) names = calloc(MAX_NAMES, sizeof(entry));
  if (!slots) slots = calloc(SLOTS, sizeof(*slots));
  return names && slots;
}

static int by_self(const void *a, const void *b) { return ((const entry *)b)->self > ((const entry *)a)->self ? 1 : -1; }
static int by_inclusive(const void *a, const void *b) { return ((const entry *)b)->inclusive > ((const entry *)a)->inclusive ? 1 : -1; }
static int by_under(const void *a, const void *b) { return ((const entry *)b)->under > ((const entry *)a)->under ? 1 : -1; }
static int by_calling(const void *a, const void *b) { return ((const entry *)b)->calling > ((const entry *)a)->calling ? 1 : -1; }

static BOOL (WINAPI *sym_from_addr)(HANDLE, DWORD64, DWORD64 *, SYMBOL_INFO *);

static int name_of(DWORD64 address) {
  unsigned slot = (unsigned)((address * 0x9E3779B97F4A7C15ull) >> 46) % SLOTS;
  while (slots[slot].address && slots[slot].address != address) slot = (slot + 1) % SLOTS;
  if (slots[slot].address) return slots[slot].name;

  char text[120], module[MAX_PATH] = "?";
  HMODULE owner = NULL;
  if (GetModuleHandleExA(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, (const char *)address, &owner) && owner) {
    char path[MAX_PATH];
    GetModuleFileNameA(owner, path, sizeof(path));
    const char *slash = strrchr(path, '\\');
    snprintf(module, sizeof(module), "%s", slash ? slash + 1 : path);
  }
  const int in_exe = address >= exe_lo && address < exe_hi;
  union { SYMBOL_INFO info; char room[sizeof(SYMBOL_INFO) + 256]; } symbol;
  memset(&symbol, 0, sizeof(symbol));
  symbol.info.SizeOfStruct = sizeof(SYMBOL_INFO);
  symbol.info.MaxNameLen = 255;
  DWORD64 offset = 0;
  if (sym_from_addr && sym_from_addr(GetCurrentProcess(), address, &offset, &symbol.info)) {
    if (in_exe) snprintf(text, sizeof(text), "%.110s", symbol.info.Name);
    else snprintf(text, sizeof(text), "%.40s!%.70s", module, symbol.info.Name);
  } else snprintf(text, sizeof(text), "%.60s+0x%llx", module, (unsigned long long)(address - (DWORD64)owner));

  int index = 0;
  while (index < name_count && strcmp(names[index].name, text)) index++;
  if (index == name_count) {
    if (name_count == MAX_NAMES) index = 0;
    else {
      memset(&names[index], 0, sizeof(entry));
      snprintf(names[index].name, sizeof(names[index].name), "%s", text);
      names[index].in_exe = in_exe;
      names[index].seen = -1;
      name_count++;
    }
  }
  slots[slot].address = address;
  slots[slot].name = index;
  return index;
}

// PORTH_PROFILE_TOP=200: how many functions each list shows (45), down to a thousandth of the time
static void table(FILE *out, const char *title, int (*order)(const void *, const void *), size_t field, unsigned long long total) {
  qsort(names, name_count, sizeof(entry), order);
  fprintf(out, "\n%s\n", title);
  const char *top_text = getenv("PORTH_PROFILE_TOP");
  const int top = top_text && atoi(top_text) > 0 ? atoi(top_text) : 45;
  for (int i = 0; i < name_count && i < top; i++) {
    const unsigned long long cycles = *(unsigned long long *)((char *)&names[i] + field);
    if (cycles * 1000 < total) break;
    fprintf(out, "  %5.1f%%  %s\n", 100.0 * cycles / total, names[i].name);
  }
}

static void load_symbols(FILE *out) {
  HMODULE dbghelp = LoadLibraryA("dbghelp.dll");
  if (dbghelp) {
    DWORD (WINAPI *options)(DWORD) = (void *)GetProcAddress(dbghelp, "SymSetOptions");
    BOOL (WINAPI *initialize)(HANDLE, const char *, BOOL) = (void *)GetProcAddress(dbghelp, "SymInitialize");
    sym_from_addr = (void *)GetProcAddress(dbghelp, "SymFromAddr");
    BOOL (WINAPI *module_info)(HANDLE, DWORD64, IMAGEHLP_MODULE64 *) = (void *)GetProcAddress(dbghelp, "SymGetModuleInfo64");
    if (options) options(SYMOPT_UNDNAME | SYMOPT_DEFERRED_LOADS | SYMOPT_LOAD_ANYTHING);
    // the .pdb is looked for where the executable is, wherever the program was started from
    char beside[MAX_PATH];
    GetModuleFileNameA(NULL, beside, sizeof(beside));
    char *slash = strrchr(beside, '\\');
    if (slash) *slash = 0;
    if (!initialize || !initialize(GetCurrentProcess(), beside, TRUE)) sym_from_addr = NULL;
    IMAGEHLP_MODULE64 info;
    memset(&info, 0, sizeof(info));
    info.SizeOfStruct = sizeof(info);
    // a lookup first: symbols load when first asked for
    union { SYMBOL_INFO info; char room[sizeof(SYMBOL_INFO) + 256]; } probe;
    memset(&probe, 0, sizeof(probe));
    probe.info.SizeOfStruct = sizeof(SYMBOL_INFO);
    probe.info.MaxNameLen = 255;
    DWORD64 offset;
    if (sym_from_addr) sym_from_addr(GetCurrentProcess(), (DWORD64)(void *)load_symbols, &offset, &probe.info);
    if (!sym_from_addr || !module_info || !module_info(GetCurrentProcess(), exe_lo, &info) || info.SymType != SymPdb)
      fprintf(out, "porth: no symbols for the program's own functions (dbghelp kind %d, %s): build with --debug\n", (int)info.SymType, info.LoadedPdbName);
  }
}

static void program_bounds(void) {
  const HMODULE exe = GetModuleHandleA(NULL);
  const IMAGE_NT_HEADERS *headers = (const void *)((const char *)exe + ((const IMAGE_DOS_HEADER *)exe)->e_lfanew);
  exe_lo = (DWORD64)exe;
  exe_hi = exe_lo + headers->OptionalHeader.SizeOfImage;
}

// PORTH_PROFILE_SAMPLES=<file>: the samples as an LLVM text sample profile, what clang's -fprofile-sample-use reads
// (porth build with PORTH_PGO=<file>): each function's samples by line, counted from the function's first line, from
// a --symbols build of the same source. Lines in another file than the function's (porf.h's inline helpers) are left
// out: the format would need them as inlined callsites
typedef struct { int fn; int offset; unsigned long long count; } line_count;
static void write_sample_profile(int count) {
  const char *path = getenv("PORTH_PROFILE_SAMPLES");
  // the page's process only: workers' processes inherit the variable
  if (!path || !*path || !sym_from_addr || getenv("PORTH_WORKER")) return;
  HMODULE dbghelp = GetModuleHandleA("dbghelp.dll");
  BOOL (WINAPI *line_from_addr)(HANDLE, DWORD64, DWORD *, IMAGEHLP_LINE64 *) = dbghelp ? (void *)GetProcAddress(dbghelp, "SymGetLineFromAddr64") : NULL;
  if (!line_from_addr) return;
  enum { CAP = 1 << 20 };
  line_count *lines = calloc(CAP, sizeof(line_count));
  // a function's first line and file, by name index
  int *first_line = calloc(MAX_NAMES, sizeof(int));
  char (*first_file)[260] = calloc(MAX_NAMES, 260);
  if (!lines || !first_line || !first_file) return;
  unsigned long long kept = 0, dropped = 0;
  for (int i = 0; i < count; i++) {
    const sample *s = &samples[i];
    if (s->depth < 1) continue;
    const DWORD64 at = s->frames[0];
    if (at < exe_lo || at >= exe_hi) continue;
    const int fn = name_of(at);
    if (first_line[fn] == 0) {
      union { SYMBOL_INFO info; char room[sizeof(SYMBOL_INFO) + 256]; } symbol;
      memset(&symbol, 0, sizeof(symbol));
      symbol.info.SizeOfStruct = sizeof(SYMBOL_INFO);
      symbol.info.MaxNameLen = 255;
      DWORD64 off = 0;
      IMAGEHLP_LINE64 start;
      memset(&start, 0, sizeof(start));
      start.SizeOfStruct = sizeof(start);
      DWORD disp = 0;
      first_line[fn] = -1;
      if (sym_from_addr(GetCurrentProcess(), at, &off, &symbol.info) && line_from_addr(GetCurrentProcess(), symbol.info.Address, &disp, &start)) {
        first_line[fn] = (int)start.LineNumber;
        snprintf(first_file[fn], 260, "%s", start.FileName);
      }
    }
    IMAGEHLP_LINE64 line;
    memset(&line, 0, sizeof(line));
    line.SizeOfStruct = sizeof(line);
    DWORD disp = 0;
    if (first_line[fn] <= 0 || !line_from_addr(GetCurrentProcess(), at, &disp, &line) || strcmp(line.FileName, first_file[fn]) != 0 || (int)line.LineNumber < first_line[fn]) {
      dropped++;
      continue;
    }
    const int offset = (int)line.LineNumber - first_line[fn];
    unsigned h = ((unsigned)fn * 2654435761u ^ (unsigned)offset * 40503u) & (CAP - 1);
    while (lines[h].count && (lines[h].fn != fn || lines[h].offset != offset)) h = (h + 1) & (CAP - 1);
    lines[h].fn = fn;
    lines[h].offset = offset;
    lines[h].count++;
    kept++;
  }
  FILE *out = fopen(path, "wb");
  if (!out) return;
  for (int fn = 0; fn < name_count; fn++) {
    if (first_line[fn] <= 0) continue;
    unsigned long long total = 0, head = 0;
    for (unsigned h = 0; h < CAP; h++) if (lines[h].count && lines[h].fn == fn) {
      total += lines[h].count;
      if (lines[h].offset == 0) head = lines[h].count;
    }
    if (total == 0) continue;
    fprintf(out, "%s:%llu:%llu\n", names[fn].name, total, head ? head : 1);
    for (unsigned h = 0; h < CAP; h++) if (lines[h].count && lines[h].fn == fn) fprintf(out, " %d: %llu\n", lines[h].offset, lines[h].count);
  }
  fclose(out);
  fprintf(stderr, "porth: sample profile %s: %llu samples by line, %llu outside their function's file\n", path, kept, dropped);
}

// PORTH_PROFILE_STACKS=<file>: every sample's stack on a line, outermost first, the names joined by ";" and then the
// sample's weight: the "folded" form flame graph tools read, and what answers "which callers reach this helper, and
// through what" for any helper at once (PORTH_PROFILE_CALLERS asks about one name)
static void write_stacks(int count) {
  const char *path = getenv("PORTH_PROFILE_STACKS");
  if (!path || !*path || getenv("PORTH_WORKER")) return;
  FILE *out = fopen(path, "w");
  if (!out) return;
  for (int i = 0; i < count; i++) {
    const sample *s = &samples[i];
    if (s->depth < 1) continue;
    for (int f = s->depth - 1; f >= 0; f--) {
      // a return address belongs to the call before it
      fputs(names[name_of(f ? s->frames[f] - 1 : s->frames[f])].name, out);
      fputc(f ? ';' : ' ', out);
    }
    fprintf(out, "%llu\n", s->cycles);
  }
  fclose(out);
}

static void report(void) {
  stopping = 1;
  WaitForSingleObject(sampler, 2000);
  const int count = taken;
  FILE *out = strcmp(destination, "1") ? fopen(destination, "w") : stderr;
  if (!out) out = stderr;
  load_symbols(out);
  if (!make_names()) return;
  // before the tables sort the names
  write_sample_profile(count);
  write_stacks(count);
  // PORTH_PROFILE_CALLERS=object_get: who called the functions with that in their name, and for how much of the time.
  // PORTH_PROFILE_CALLERS=icSlow,object_get: who called them through others with the second part in theirs
  static char wanted[100];
  const char *callers = getenv("PORTH_PROFILE_CALLERS"), *comma = callers ? strchr(callers, ',') : NULL;
  const char *through = comma ? comma + 1 : "";
  if (callers) snprintf(wanted, sizeof(wanted), "%.*s", comma ? (int)(comma - callers) : 99, callers);
  unsigned long long total = 0, called = 0;
  for (int i = 0; i < count; i++) {
    const sample *s = &samples[i];
    total += s->cycles;
    int innermost_exe = -1, inside = 0;
    for (int f = 0; f < s->depth; f++) {
      // a return address belongs to the call before it
      const int index = name_of(f ? s->frames[f] - 1 : s->frames[f]);
      entry *e = &names[index];
      if (f == 0) e->self += s->cycles;
      if (e->seen != i) {
        e->seen = i;
        e->inclusive += s->cycles;
      }
      if (innermost_exe < 0 && e->in_exe) innermost_exe = index;
      // the first frame past the named ones: a helper that calls another named helper is not the caller asked about
      if (*wanted && inside < 2) {
        if (strstr(e->name, wanted)) inside = 1;
        else if (inside == 1 && !(*through && strstr(e->name, through))) {
          inside = 2;
          e->calling += s->cycles;
          called += s->cycles;
        }
      }
    }
    if (innermost_exe >= 0) names[innermost_exe].under += s->cycles;
  }
  if (total == 0) total = 1;
  fprintf(out, "porth: profile of the main thread, %d samples\n", count);
  table(out, "self: where the thread was", by_self, offsetof(entry, self), total);
  table(out, "the program's own function nearest the top of the stack (libraries it called count for it)", by_under, offsetof(entry, under), total);
  table(out, "inclusive: anywhere on the stack", by_inclusive, offsetof(entry, inclusive), total);
  if (called > 0) {
    char title[200];
    snprintf(title, sizeof(title), "callers of *%.80s*, which is on the stack for %.1f%% of the time: each one's share of that", wanted, 100.0 * called / total);
    table(out, title, by_calling, offsetof(entry, calling), called);
  }
  if (out != stderr) fclose(out);
}

// A crash says what and where before the program goes: the exception, the address it touched, and the faulting
// thread's stack, its frames named from the .pdb of a --debug build (whose code has the unwind tables to walk; an
// optimized build's walk stops early or strays, but its first frame is right)
static DWORD main_id;
int porth_is_worker(void);

// a fault inside the loader (a library loading, which the desktop's window hooks do as a window is made) leaves its
// lock held by this thread: loading dbghelp then faults again, and the system's dispatch of that spins forever
static int loader_locked_here(void) {
  const char *peb = *(const char *const *)((const char *)NtCurrentTeb() + 0x60);
  const RTL_CRITICAL_SECTION *lock = peb ? *(RTL_CRITICAL_SECTION *const *)(peb + 0x110) : NULL;
  return lock && (DWORD)(ULONG_PTR)lock->OwningThread == GetCurrentThreadId();
}

static LONG WINAPI crashed(EXCEPTION_POINTERS *info) {
  static volatile LONG once;
  if (InterlockedExchange(&once, 1)) return EXCEPTION_CONTINUE_SEARCH;
  const EXCEPTION_RECORD *r = info->ExceptionRecord;
  fprintf(stderr, "porth: crashed (exception 0x%08lx", (unsigned long)r->ExceptionCode);
  if (r->ExceptionCode == EXCEPTION_ACCESS_VIOLATION && r->NumberParameters >= 2)
    fprintf(stderr, ", %s 0x%llx", r->ExceptionInformation[0] == 8 ? "executing" : r->ExceptionInformation[0] ? "writing" : "reading", (unsigned long long)r->ExceptionInformation[1]);
  fprintf(stderr, ") on %s thread%s:\n", GetCurrentThreadId() == main_id ? "the main" : "another", porth_is_worker() ? " of a worker's process" : "");
  fflush(stderr);
  program_bounds();
  if (loader_locked_here()) fprintf(stderr, "  (in the loader: frames as offsets in their modules, walked without unwind tables)\n");
  else {
    list_modules();
    load_symbols(stderr);
  }
  const NT_TIB *tib = (NT_TIB *)NtCurrentTeb();
  const DWORD64 low = (DWORD64)tib->StackLimit, high = (DWORD64)tib->StackBase;
  CONTEXT ctx = *info->ContextRecord;
  for (int depth = 0; depth < 48 && ctx.Rip && make_names(); depth++) {
    // a return address belongs to the call before it
    const char *name = names[name_of(depth ? ctx.Rip - 1 : ctx.Rip)].name;
    // a walk without unwind tables reads every word up the stack: only those that point into a module
    if (depth == 0 || name[0] != '?') fprintf(stderr, "  %2d  %s\n", depth, name);
    if (!unwind_step(&ctx, low, high)) break;
  }
  fflush(stderr);
  // gone now, with the exception as its exit code: error reporting would hold the process for seconds (a worker's
  // page waits on it to learn how it ended). A debugger, when there is one, sees the fault before this runs
  TerminateProcess(GetCurrentProcess(), r->ExceptionCode);
  return EXCEPTION_CONTINUE_SEARCH;
}

// a benchmark runs at full speed whatever covers its window: Windows slows a process whose windows are hidden (EcoQoS,
// lower clocks), which made a run behind another window or a screensaver 1.6 times slower, as a browser's flags keep
// its occluded pages from being throttled
static void bench_unthrottled(void) {
  typedef struct { ULONG Version, ControlMask, StateMask; } throttling_state;
  BOOL (WINAPI *set)(HANDLE, int, void *, DWORD) = (void *)GetProcAddress(GetModuleHandleA("kernel32.dll"), "SetProcessInformation");
  // ProcessPowerThrottling, PROCESS_POWER_THROTTLING_EXECUTION_SPEED | IGNORE_TIMER_RESOLUTION, all off
  throttling_state state = { 1, 0x1 | 0x4, 0 };
  if (set) set(GetCurrentProcess(), 4, &state, sizeof(state));
}

// PORTH_CRASH_FIRST=1: a fault reported where it happens, before the faulting code's own handlers run, and whatever
// unhandled-exception filter a library put in porth's place (a crash that otherwise ends the program silently)
static LONG WINAPI first_fault(EXCEPTION_POINTERS *info) {
  const DWORD code = info->ExceptionRecord->ExceptionCode;
  if (code == EXCEPTION_ACCESS_VIOLATION || code == EXCEPTION_STACK_OVERFLOW || code == EXCEPTION_ILLEGAL_INSTRUCTION) return crashed(info);
  return EXCEPTION_CONTINUE_SEARCH;
}

__attribute__((constructor)) static void start(void) {
  main_id = GetCurrentThreadId();
  SetUnhandledExceptionFilter(crashed);
  if (getenv("PORTH_CRASH_FIRST")) AddVectoredExceptionHandler(0, first_fault);
  const char *bench = getenv("PORTH_BENCH");
  if (bench && *bench) bench_unthrottled();
  destination = getenv("PORTH_PROFILE");
  if (!destination || !*destination) return;
  // a worker's process inherits the variable: its profile goes beside the page's, named for its process, not over it
  if (getenv("PORTH_WORKER")) {
    static char named[MAX_PATH];
    snprintf(named, sizeof(named), "%s.worker-%lu.txt", destination, (unsigned long)GetCurrentProcessId());
    destination = named;
  }
  samples = malloc(sizeof(sample) * MAX_SAMPLES);
  if (!samples || !DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &main_thread, 0, FALSE, DUPLICATE_SAME_ACCESS)) return;
  stack_top = (DWORD64)((NT_TIB *)NtCurrentTeb())->StackBase;
  program_bounds();
  sampler = CreateThread(NULL, 0, sampling, NULL, 0, NULL);
  if (sampler) atexit(report);
}
#endif
