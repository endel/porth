# Porffor issues found while bringing porth to Windows

Notes from compiling three.js examples natively on Windows 11 (x64, zig 0.17.1, node 26.12.1) in November 2026.
Each entry says what went wrong, where it stands on the fork's `porth` branch, and what an upstream issue could ask for.
Commit hashes are on `endel/porffor`, branch `porth`.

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

What to ask for: an inline fast path for a monomorphic hit (shape compare and slot load emitted at the read site), with the helper kept for misses.

### 2. Precompiled builtins depend on the checkout's line endings

`compiler/precompile.js` emits a different `builtins_precompiled.js` when the builtin sources are checked out with CRLF, which is what git does by default on Windows (`core.autocrlf=true`).
The difference is not cosmetic: the string table loses entries such as `porf_env_new` and `#closure_env_local`, and the file is about 16 KB smaller.
From an LF checkout, Windows reproduces upstream's committed file byte for byte.

Status: worked around by regenerating from an LF worktree (`72f584c3`). The cause inside the compiler was not traced.

What to ask for: a `.gitattributes` with `* text=auto eol=lf`, or a parser that treats `\r\n` as `\n`. The second also covers user programs saved with CRLF, which were not tested here.

### 3. `builtins_precompiled.js` conflicts on every merge

The file is generated and Huffman-packed, so any change to a builtin rewrites the same four long lines.
A fork that touches one builtin conflicts with every upstream commit that touches another, and the only resolution is to regenerate.

What to ask for: generate the file at install or first run, or mark it `merge=ours`/`binary` and document the regenerate step.

### 4. Every emit rewrites every C unit

Porffor writes all units on each compile, even when their bytes are unchanged.
Build systems that key on modification time, zig's among them, then recompile everything: a rebuild with no source change took 45 to 165 seconds.

Status: worked around in porth. `emitUnits` in `bin/porth.js` has porffor emit into a scratch directory and copies over only the files that differ, which brings a no-change rebuild to 1 or 2 seconds.

What to ask for: write a unit only when its content changed.

### 5. Stack walks through generated code are unreliable on Windows

After the switch of generated code to the System V calling convention (CanadaHonk/porffor#493), porth's sampling profiler (`platform/win32/porth_profile.c`, `RtlVirtualUnwind` over `.pdata`) often loses the chain inside generated functions.
Self times are correct; caller attribution is not.
The cause was not isolated: porth also compiles units with `-fno-unwind-tables`, which may matter as much as the convention.

### 6. The runtime assumes POSIX

The emitted C calls `mmap`, `nanosleep` and friends directly.
porth supplies them for MinGW in `platform/win32/porth_win32.h`, force-included into every unit.
Two things a naive shim gets wrong:

- **Timer granularity:** `nanosleep` over `Sleep` rounds to the 15.6 ms system tick, which capped an idle event loop near 64 frames per second. A high-resolution waitable timer fixes it.
- **Math calls:** without `-fno-math-errno`, `sqrt` is a call into the C library instead of an instruction; about 5% on a math-heavy scene.

What to ask for: a small platform header in porffor itself, and a documented set of recommended C flags.
