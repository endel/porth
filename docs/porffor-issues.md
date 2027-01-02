# Porffor issues found while bringing porth to Windows

> Commit hashes and file names are those of the compiler porth used until 30 December 2026. Upstream has since written a new one, whose faults are listed in [research/new-compiler-leads.md](research/new-compiler-leads.md).

Notes from compiling three.js examples natively on Windows 11 (x64, zig 0.17.1, node 26.12.1) in November 2026, and from items 7 on, a pixi.js v8 + `@pixi/3d` + Colyseus game (`~/Projects/birds`: 73 000 lines of TypeScript, 1391 C units) on 2026-12-01.
Each entry says what went wrong, where it stands on the fork's `porth` branch, and what an upstream issue could ask for.
Commit hashes are on `endel/porffor`, branch `porth`.

What it took to bring birds up, in the order it came up:

| | what stopped it or slowed it | worked around in | entry |
|---|---|---|---|
| 1 | a JS local `daylight` read as MinGW's `_daylight` macro: six errors in three units | porth (`platform/win32/porth_win32.h`) | 7 |
| 2 | its chunk painting, generated maps and region search run in Workers: one heap, no second thread | porth (`bin/porth.js`, `runtime/web.js`) | 8 |
| 3 | each link took about 5 minutes: almost every unit changes whatever changed | porffor (fork branch) and porth (`--layout`) | 9 |
| 4 | the chunk painter ran 6 to 12 times slower than V8 (by ring and build), nearly half of it in `Math.imul`, `floor` and `trunc` | porffor (`vendor/porffor`, not committed) | `porffor-performance.md`, items 3 and 14 |

The other faults it met were porth's own and are fixed there: a CommonJS module mirrored as ES (esbuild reports a define as an import of every file), `file:` URLs from `document.baseURI` on Windows, `canPlayType` saying yes to Opus, and no `ConvolverNode`, `DynamicsCompressorNode` or `OfflineAudioContext` constructors.

## Open

### 1. Property reads dominate script-heavy frames

Not specific to Windows.
Profiles of two three.js examples, sampled before the merge with upstream `09fd45a0`:

| example | script per frame | share in `__Porffor_object_get_ic`, `get_icMiss`, `get_icSlow` |
|---|---|---|
| webgl_interactive_cubes (2000 meshes) | about 11 ms | about 45% |
| webgl_instancing_dynamic (1000 instances) | about 35 ms | about 30% |

The hit path is a call into a helper in another C unit, so the C compiler cannot inline it at the read site.
Link-time optimization would let it, but does not link with zig's MinGW C library (undefined `frexpf`, `__isnan`, `pthread_spin_destroy` and others), so it could not be tried on Windows.

Upstream has since reworked this path (`a201b0ad`, "inline caches pass key pointers, slots cache hash").
A back-to-back run of webgl_interactive_cubes built before and after that merge showed no clear change (median script 13 to 16 ms before, 14 to 24 ms after, on a machine busy with other work), so the profile above should be retaken on a quiet machine before filing.

Retaken on 2026-12-01 with `bench/webgl-cubes` at 4000 meshes (68 ms of script a frame): 26.6% in `get_ic`, 6.6% in `get_icSlow`, 3.2% in `__Porffor_object_get`. Where the reads that leave the fast path go is in `porffor-performance.md`, item 7.

What to ask for: an inline fast path for a monomorphic hit (shape compare and slot load emitted at the read site), with the helper kept for misses.

### 2. Precompiled builtins depend on the checkout's line endings

`compiler/precompile.js` emits a different `builtins_precompiled.js` when the builtin sources are checked out with CRLF, which is what git does by default on Windows (`core.autocrlf=true`).
The difference is not cosmetic: the string table loses entries such as `porf_env_new` and `#closure_env_local`, and the file is about 16 KB smaller.
From an LF checkout, Windows reproduces upstream's committed file byte for byte.

The cause: eight builtin files start with `// @porf --closures`, and `precompile.js` takes that line up to its `\n`, so with CRLF the flag read is `--closures\r`, which is no flag. Those files compile without closures.

Status: fixed on the fork's `math-at-the-call` branch on 2026-12-01 (endel/porffor#1) (`precompile.js` reads its sources with `\r\n` as `\n`): a CRLF checkout on Windows now reproduces the committed file byte for byte.

What to ask for: that fix, or a `.gitattributes` with `* text=auto eol=lf`. User programs saved with CRLF were not tested here.

### 3. `builtins_precompiled.js` conflicts on every merge

The file is generated and Huffman-packed, so any change to a builtin rewrites the same four long lines.
A fork that touches one builtin conflicts with every upstream commit that touches another, and the only resolution is to regenerate.

What to ask for: generate the file at install or first run, or mark it `merge=ours`/`binary` and document the regenerate step.

### 4. Every emit rewrites every C unit

Porffor writes all units on each compile, even when their bytes are unchanged.
Build systems that key on modification time, zig's among them, then recompile everything: a rebuild with no source change took 45 to 165 seconds.

Status: worked around in porth. `emitUnits` in `bin/porth.js` has porffor emit into a scratch directory and copies over only the files that differ, which brings a no-change rebuild to 1 or 2 seconds.
It did nothing for a rebuild after a change, however small, until the layout stopped moving: see item 9.

What to ask for: write a unit only when its content changed.

### 5. Stack walks through generated code are unreliable on Windows

After the switch of generated code to the System V calling convention (CanadaHonk/porffor#493), porth's sampling profiler (`platform/win32/porth_profile.c`, `RtlVirtualUnwind` over `.pdata`) often loses the chain inside generated functions.
Self times are correct; caller attribution is not.
The cause was porth's, not the convention: units were compiled with `-fno-unwind-tables`, so generated functions had no entry in `.pdata` and the walk took each for a leaf. Since 2026-12-01 a `--debug` build on Windows keeps the tables, and the chain reaches `main` at the same speed. Nothing to ask upstream.

### 6. The runtime assumes POSIX

The emitted C calls `mmap`, `nanosleep` and friends directly.
porth supplies them for MinGW in `platform/win32/porth_win32.h`, force-included into every unit.
Two things a naive shim gets wrong:

- **Timer granularity:** `nanosleep` over `Sleep` rounds to the 15.6 ms system tick, which capped an idle event loop near 64 frames per second. A high-resolution waitable timer fixes it.
- **Math calls:** without `-fno-math-errno`, `sqrt` is a call into the C library instead of an instruction; about 5% on a math-heavy scene.

What to ask for: a small platform header in porffor itself, and a documented set of recommended C flags.

### 7. A JS name that is also a C one becomes a MinGW macro

Filed as [CanadaHonk/porffor#501](https://github.com/CanadaHonk/porffor/issues/501).

`render.js` keeps a list of names that C or its library already use (`time`, `daylight`, `environ`, `stat`, `inline`, ...) and writes a JS identifier on that list with an underscore in front: a local `daylight` is `_daylight` in C.
MinGW's headers define several of those underscored names as macros, so the identifier is replaced before the compiler sees it:

| macro | MinGW's definition | header |
|---|---|---|
| `_daylight`, `_timezone`, `_tzname` | `(* __daylight())` and the like | `time.h` |
| `_environ` | `(* __p__environ())` | `stdlib.h` |
| `_HUGE` | `(* __MINGW_IMP_SYMBOL(_HUGE))` | `math.h` |
| `_stat`, `_fstat` | `_stat64i32`, `_fstat64i32` | `_mingw_stat64.h` |
| `_inline` | `__inline` | `_mingw.h` |

birds has a variable or parameter named `daylight` in five places across `game/life.ts`, `game/shadows.ts` and `game/surprises/breeze.ts`, and each one became `jsval (* __daylight())`: six errors, "conflicting types" between four functions' prototypes and their definitions, and "illegal initializer" with "conflicting types for '__daylight'" for the variable.
The list above is every name on porffor's list whose underscored form is a macro in zig's MinGW headers, found by checking them all, not only the ones birds used. A few more (`_alloca`, `_nan`) are macros taking arguments, which a variable never triggers; others (`_strdup`, `_snprintf`) are in headers the runtime does not include.

Status: worked around in porth. `platform/win32/porth_win32.h`, which every unit includes first, includes `time.h` and `math.h` itself and then undefines these. The runtime's `process.env` reads `environ`, which MinGW defines as `_environ`. A function reads it before the undefine (`porth_environ()`), and `environ` is defined to that call. Without it the link failed: undefined `_environ` in porffor's `node/process.js` unit.

What to ask for: a mangling outside the names C reserves for its implementation (an underscore and a lowercase letter at file scope), such as a `js_` prefix or a suffix. Until then, the same collision is waiting in any C library that defines underscored macros.

### 8. One heap, so no second thread for a Worker

A Worker cannot be compiled from its URL at run time (no code is), and cannot run on a thread of its own either: the program has one heap arena, one collector and one set of inline caches, all global, so two threads would share them unguarded.
birds starts four kinds of worker: the chunk painter (two to five of them, by core count), the minimap's tiles, the world map's regions, and the map wash's pieces. Without them it stopped at its first `new Worker` with a grey screen.

Status: worked around in porth, since 2026-12-02 with a process per worker. The main-thread version below is what iOS, which starts no processes, and `PORTH_WORKERS=thread` still run.

- `bin/porth.js` finds `new Worker(new URL('./x.ts', import.meta.url))`, which esbuild does not follow, resolves the script, joins its imports to the program's graph, and replaces the URL with the compiled script.
- A module's top level runs once in a compiled program, and each worker needs its own globals. So the worker's entry is rewritten into a function of its scope: imports stay at the top, the rest becomes the body of `export default function porth_worker_chunkWorker(self, postMessage, addEventListener, removeEventListener, close)`.
- `runtime/web.js` calls that function for each `new Worker`. Each instance gets its own `self`, and messages are cloned and delivered in later tasks. The tasks run back to back for up to about 8 ms, then wait for a frame to go by. A single task that takes longer is not cut. `PORTH_DEBUG` names each task longer than 50 ms, with its script and the message's `type`.
- Porffor's own `structuredClone` copies each transferred `ArrayBuffer` (`slice(0)`, then `transfer()`), so the messages use a clone of porth's that hands transferred buffers across as they are: a chunk's paint is megabytes of typed arrays.

What this does not give:

- **Parallelism.** All the work shares the page's thread. birds' chunk paints took 2 to 4 seconds each at first, each one a frozen frame. Made 2.35 times faster since (`porffor-performance.md`, item 14), the near ones still take up to about a second, and loading the island takes 2 to 2.5 minutes at 0.2 to 10 frames a second. In a browser that work is spread over up to five threads.
- **Separate modules.** What a worker imports is the page's own copy of the module. birds' chunk worker calls `setPainterRevival` on the same `world/dead.ts` the page sets it on. Both pass a `Revival` of the same island, so nothing has shown, but in a browser each worker would have had its own.
- **A separate global object.** `globalThis` inside a worker is the page's, and a worker that assigns `onmessage = ...` bare, instead of `self.onmessage`, sets the page's.

What gives parallelism now: the same executable started again as a worker process (`runtime/workers.js`, `platform/porth_workers.c`). The start module imports a module of every worker's script ahead of the page's imports; in a worker's process (`PORTH_WORKER` names the script) it runs that script, turns porffor's event loop itself (`globalThis.__porffor_node_loop`) and ends the process there, so the page's modules never run. Messages cross the child's stdin and a copy of its stdout as a binary structured clone; its stdout itself goes to stderr. Each process has its own heap, collector and module instances, so the separate-modules and separate-globals points above hold for it as in a browser. What it cannot do: share memory (`SharedArrayBuffer`), and a worker's process costs its startup (about 100 ms) and its own memory.
What to ask for: runtime state held per thread, or failing that, the constraint written down where people compile programs that use workers.

### 9. Static data addresses are written into every unit

Filed as [CanadaHonk/porffor#502](https://github.com/CanadaHonk/porffor/issues/502), which offers the fork's layout change as a pull request.

Porffor lays out the program's static data (strings, inline cache slots) at fixed addresses, and each unit has them as numbers:

```c
_2361 = p_builtins___Porffor_object_get_ic(params, (i32)154888u, 4353608u + 168);   // one build
_2361 = p_builtins___Porffor_object_get_ic(params, (i32)154976u, 4353720u + 168);   // the next
```

Anything that adds data moves what comes after it. A few lines changed in porth's runtime (`dom.js`, `resources.js`, `web.js`) rewrote 1312 of birds' 1391 units, compared byte for byte, the unit of the untouched `gamepads.js` among them, so item 4's copy-only-what-changed saves nothing.
Each build of birds took 283 to 344 seconds on the Windows laptop, most of it zig compiling units that differ only in these numbers. The page's modules come after porth's runtime in the program, so a change to the runtime moves all of them.

Status: fixed on the fork's `imul-floor-at-the-call` branch on 2026-12-01 (`d89ee7a5`), and used by porth (`--layout`). It took more than the layout:

- **Blocks per unit.** In split mode each unit's data, zeroed data and function records have blocks of their own with room to grow, ahead of main's.
- **A layout kept from build to build.** With `--layout=<file>` porffor reads the last build's layout and writes this one's. Each item (a segment by its key or its content, a static array by its strings' keys, a record by its function's symbol) keeps its offset, new items go after the block's last, and a block moves only when it outgrows its room. Stateless placements were tried first (blocks of a power of two in order, then hashed by unit, items hashed by content): each still moved shared strings now and then, and a moved string rewrites every unit that names it.
- **Strings in one place.** A string shared with builtins was owned by whichever unit was compiled first, which depended on the rest of the program. Strings are all builtins' now.
- **Names that counted every function in the program.** Computed class keys' globals and function value caches were named by a program-wide function index, and shared dispatch functions were `#anonymous_1`, `#anonymous_1_`, ... in the order made: one function more renamed them in other units. They are named by unit and source offset, and by their source.
- **Main.** It held every module's class constructor and a dynamic-call thunk for every function (17 000, as `porf_thk_<index>`). Constructors are their module's now, and each thunk is in its function's unit, named after it. main went from 22 MB to 13 MB.

Measured on birds after these changes: a string, a global, a class, a function in a small early module, a new module, or a builtin used for the first time rewrites 2 or 3 units (the edited one, main, and builtins when it changed). An edit to one of porth's runtime modules rebuilds in 55 seconds (porffor 21, zig 30) where it took six minutes, and a rebuild with no change takes 27 seconds, nearly all of it porffor compiling the whole program again.

The cost: the static region has room in it (67 MB of address space below the heap for birds, where it was 14), and a build's output depends on the builds before it, so two checkouts of the same source can lay out their data differently.

What to ask for: the layout file or something like it upstream, or addresses fixed by the linker, such as a symbol for each unit's data and offsets from it.

### 10. A closure's environment can be collected while its functions run

porth's worker message decoder was a function whose inner closures (`read`, `u32`, `string`) shared its locals: the bytes, a `DataView`, the position, the list of objects seen. Decoding a nested message (`{ map: Map { k: { deep: [ 1, 'two', null ] } } }`) four levels deep, the page crashed calling a value that was the number 1.0: `#builtin_anonymous14` (the first entry of `porf_invoke_fn`) reading `MEM + 0x3ff00018`, 0x3ff00000 being the high word of 1.0. The likeliest reading: a collection during the decode freed the shared environment, the `new Array(3)` for `[ 1, 'two', null ]` reused its memory, and the `1` landed where `read` was.

It was the same crash at the same address every time with any extra environment variable set (`FOO=1`), and absent without one: the variables' strings move when the collector runs, not what it misses. The heap was small, so every collection was a full mark-sweep with conservative scanning of the stack and registers. The card-marking of minor collections is not involved.

Status: worked around in porth (`e9ef218`). The decoder is a class with fields, like the encoder, which has not crashed in 40 runs. Not reduced to a repro outside porth yet: the workers check (`examples/checks/workers.js`) at `371b532`, built and run with `PORTH_DEBUG=1`, crashes every time; a `--debug` build names the stack (porth prints it on Windows since `e9ef218`).

What to ask for: a look at how an arrow function's environment is kept reachable while the arrows that share it call each other (a tail call from the outer function leaves only the inner frames' `u32 env` parameters on the stack).
