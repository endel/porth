# Leads in porffor's code generation (2026-12-21)

> About the compiler porth used until 30 December 2026. What comes next is in [new-compiler-leads.md](new-compiler-leads.md).

From two suites of isolated kernels, `examples/bench/micro/kernels-math.js` and `kernels-data.js`: whole small algorithms
with no page around them. Each returns a checksum, compared between the two sides. M1 Pro, porffor `da48fc88`
(`porth-speed`), headless Chrome 158, the desktop in use: read differences under about 15% as noise.

```sh
node scripts/bench.js micro kernels-math kernels-data --bare --browser <chrome-headless-shell>
PORTH_PORFFOR=<checkout> node scripts/bench.js micro kernels-data --bare --only native    # another compiler
```

`--bare` leaves porth's runtime out: about 20 s to build both suites, against 146 s. Its figures match the full build's
on `kernels-math` except spectral norm (5.0 against 2.5 ns) and the two n-bodies (about 30 against 40): confirm a win
there in a full build.

## The shape of it

Arithmetic on locals, calls and the math library are level with Chrome or ahead (mandelbrot 0.94x, fib 0.85x, `atan2`
0.47x). Almost everything that reads memory is 2 to 12 times behind, typed arrays as much as objects.

| kernel | porth ns | Chrome ns | |
|---|---|---|---|
| linked list: build | 39 | 0.99 | 40x (13x with the unlanded fixes) |
| ring buffer (class over an array) | 18 | 1.6 | 11x |
| game of life, `Uint8Array` | 38 | 3.5 | 11x |
| hash of a string, `charCodeAt` | 7.3 | 0.98 | 7.4x |
| matrix multiply, array of arrays / array / `Float64Array` | 8.2 / 4.4 / 3.1 | 1.15 / 0.83 / 0.75 | 7x / 5x / 4x |
| n-body, `Float64Array` / objects | 29 / 31 | 5.4 / 7.9 | 5x / 4x |
| crc32, `Int32Array` table | 11.7 | 2.6 | 4.5x |
| linked list: walk | 6.8 | 1.8 | 3.8x |

## Leads, in the order to take them

**1. Land the fixes that exist. Done, merged into porffor's `porth`** (without the speculation, typed tier
and GC work they were written beside). List build 39 to 14 ns, push from empty 17 to 7, `map/filter/reduce` 63 to 16
(Chrome 26), counting words in a Map 114 to 71, `Set` 41 to 23, LRU cache 185 to 148. It moves little of `kernels-math`.

**2. Integers kept as integers. Counters and typed array elements done, merged into `porth`.** A local only ever given
int32s and steps of up to 16 lives in an `i64`: no range proof, since it would take hours of counting to leave the
integers a double holds exactly. Indexes and comparisons made of such locals stay integers, an element read by `^` or `*`
is not boxed, and a `const` number reads as its literal (what was lead 5). Matrix 3.0 to 1.6 ns (`Float64Array`) and 4.0
to 3.0 (array), crc32 10.8 to 3.7, n-body on a `Float64Array` 28 to 12, fft 17 to 13. Left: a size passed as a parameter
is still a double, and so is a sum of elements under `| 0` (sha-256, 18.6 against 5.1).

**3. Typed array reads where the receiver's type isn't known. Reads in loops done, on `perf/typed-reads`.** Every number
type is read in place behind one bounds check, then a switch over the kinds the program makes. Life on a `Uint8Array` 37
to 22 ns (node 3.0), an `Int32Array` quicksort 14.8 to 11.1 (2.9), sums 3.7 to about 2. No gain on crashcat, whose program
grows by 1.1 MB (3%). What is left is not the read: each value comes back with its type unknown, so every `+` checks it.
Next would be typing locals assigned only from typed arrays, or a loop made twice, once for the type it saw.

**4. References decoded from doubles. Tried 2026-12-22, dropped.** With the heap at 2^30 and a reference's bits shifted
instead of converted, a list walk went from 6.5 to 5.95 ns, and nearly everything else got slower: search tree look-up 85
to 111, object literals 11.7 to 16.5, n-body on a `Float64Array` 12 to 18.8. The processor already hides most of the
conversion; the extra instructions, and the folding clang no longer does, cost more. Sizing it in C alone (6.45 to 3.54)
misled. What is left is a value format that holds references as integers everywhere.

**5. Instructions, not latency.** A property read in a loop is about 60 instructions: a hole check, unpacking, a two-way
cache compare, a type byte, then `+` asking whether either side is a string. `porth-speed`'s speculative versions
(`PORF_SPEC=all`) take spectral norm from 4.6 to 2.2 ns, quicksort 102 to 65, n-body of classes 29 to 21, but make short
loops slower (an empty call 1.0 to 4.0, `for-of` 1.3 to 4.0) and leave allocation alone. Most kernels need more than that:
code compiled for known layouts, as the typed tier does for crashcat, without its hand-run training.

**6. The typed tier without hand-run training (2026-12-22).** The crashcat prototype, driven by one script: method names
from the source, values and callees recorded by running the program once under node, typed C for what it can take, the rest
left to porffor. On the three language suites, unedited, it types 90 functions. With node's training gaps closed (`null` and
`new` were not recorded) and integers kept as integers, level with or ahead of Chrome: math 20 of 34 (15 without), `js` 11
of 50 (4), data 3 of 34 (2). Matrix multiply of arrays 4.0 to 0.84 ns, an FFT 16 to 3.6, a property read 6.3 to 1.7.
What it does not do yet, in order:

- **Leaving when an assumption fails: built the same day.** porffor marks where each source statement, loop test and
  update starts and renders a copy of the function that can be entered at any mark; a failed check hands it the live
  locals. A pass over the C (`exitize.mjs`) refuses any function with a check after a side effect of its statement. With
  exits forced at random the three suites and the random programs give node's results. Level or ahead with exits: 32 of
  118 (21 without the typed code).
- **Statements split at their calls** (`split.mjs`: `const t = f(x); s += t`, evaluation order kept). The kept value stays
  as the call returned it until the next statement's mark, so a wrong kind leaves there. Nothing aborts any more: a
  function where that could happen is refused.
- **Expressions typed code has no form for** (`new Uint8Array(n)`, `list.slice()`, `x => x * x`) are moved to a function of
  their own (`outline.mjs`), so the loop around them is still typed.
- **Integers with a proven bound.** A counter is bounded by its loop's test, a bitwise result by 2^32, a typed array read
  by its element type; sums and products stay integers while the bound is under 2^53. sha-256 22.5 to 5.2 ns, crc32 11.9 to
  3.5, `(product) | 0` 5.9 to 0.64.
- `for-of` over an array can be left and entered mid-loop. Closures and module arrows are candidates too, and a function that
  saw two kinds of container is copied per call site (`clone.mjs`). Literals and simple instances are
  allocated in place, a Map, Set or dictionary key's last position is checked against the entry itself, and
  `instanceof` is cached by prototype. The flags `TJ_KINDS`, `TJ_OBJS` and `TJ_KINDS_ARR` trust field types and only report a
  violation at exit, so a field that changed type late gave a wrong answer: they are off, and counts of 48 to 50
  measured with them don't hold. A program of several modules is bundled first (`bundle.mjs`). Level or ahead of Chrome
  without them: 48 of 118 language rows, 4 of 15 physics, 5 of 21 three.js (2026-12-22). What moved the last two:
  module bindings never assigned again read once at entry (a bundler writes `const` as `var`), a call's method and its
  receiver's layout checked by one compare, small methods inlined, and a caller that leaves typed code when its callee
  did (what clang knows then survives the call). A method written over on a prototype has to move `icEpoch`: the typed
  caches hold the function, porffor's own re-read the slot.
- For normal builds too: `var A = class _A` (bundled code) gets room for 4 fields whatever its constructor sets, so a
  one-off object with more has its values moved apart.
- Small objects that never leave their function are locals now (class instance 43 to 0.93 ns, Chrome 0.94). Escaping ones
  still cost: a list build is 26.7 ns against 0.94. Spread, `for-of` over a `Map`.
- `Map`, `Set`, `Array`, typed array constructors, strings and callbacks: the names most refusals give.
- 2026-12-23: 85 of 118 language rows, 7 of 15 physics, 6 of 21 three.js level or ahead (`(product) | 0` left out: its loop
  is compiled away). `s.slice(a, b)` typed; a joined string of which only the length is read is not built, also under a
  checked sum. Two loads of fields as one (`ldp`) over two fresh stores wait for both to reach the cache on Apple M1, 12.8
  ns against 1.15: `+ldp_aligned_only` takes `Vector3.applyMatrix4` from 11.5 to 4.9 ns, and does nothing for plain builds.
  Behind most: ring buffer and list build 2.5x, a heap of objects and splice 2.2x, `Map` with string keys 1.9x.
- 2026-12-24, whole pages, trained in headless Chrome: script a frame of webgl-cubes at 4,000 cubes 5.4 ms (Chrome 5.5,
  plain porth 14.8), of webgpu-cubes 27.6 (19.6, 51.3), of crashcat at 1,000 bodies 24.4 (20.0, 90.8). Frames and
  physics state equal the plain build's. A page's typed build takes a quarter of an hour and six training runs.
- Trusting recorded field kinds without a check gained 2% on webgl-cubes and made webgpu-cubes five times slower: one
  object that breaks them keeps every user of its layout out of typed code. Pages are built without.

**7. A closure that calls itself.** Each level makes its function value again (`porf_fn_new`), though it was handed that
value as `tcallee`. One line in `buildDirectArgs`.

## Wrong results met on the way (porffor `3d8de224`)

- A method a subclass of a builtin overrides is ignored by a direct call: `l.push(1)` with `class L extends Array { push() }`,
  `e.toString()` with `class E extends Error { toString() }` (`String(e)` is right).
- `a[0] = 9` on a frozen array writes the element, in strict mode too, where it should throw a TypeError.
- An accessor defined on an array's index (`Object.defineProperty(a, '3', { get, set })`) is never called.
- A far index (`a[1e9] = 1`) aborts with out of memory: arrays have no sparse form.
- A `var` in a block that is skipped reads as 0 instead of undefined: `if (x) { var h = 5; } return h;`. Fixed on porffor's
  branch `fix/var-in-block`, not pinned here yet: test262's statement folders come out as before (383 pass, 29 fail), and
  the counters and sums of loops written with `var` become plain numbers.

## Looked at and put aside

- Reading a typed array's length and pointer once a loop: 0.77 to 0.71 ns, for an analysis that has to prove no resize.
- `FJCVTZS` for ToInt32: no gain (6.31 against 6.29 ns).
- Class methods named like array methods (`push`, `shift`): the same speed as other names.
- `(product) | 0` past 2^31, the worst ratio of `kernels-math` (19x): a loop V8 can do wholly in integers. Lead 2 leaves it as it was.

## Not explained yet

- The string hash: not the length read (7.2 against 7.4 ns with it in a local), and not the doubles by themselves, which
  clang folds away in plain C. The checks on `text`'s type inside the loop are the next thing to try.
- The binary heap with a comparator (333 against 55 ns), search tree look-ups and the ring buffer have not been profiled.

## Checking a change

Test x86-64 too, at porth's own level: `zig cc -target x86_64-macos -mcpu=x86_64_v2`, run through Rosetta. A double
converted to an int32 it does not fit is undefined in C: ARM and plain x86-64 hid that, v2 did not, and `${2 ** 31}` came
out as `-2147483648` on Windows only.

## Standing against Chrome, 2026-12-22 (porffor `3d8de224`)

Within 10% of Chrome or ahead: 16 of 34 math kernels, 1 of 34 data kernels, 6 of 50 in `js`, 0 of 21 in `three`,
0 of 15 in `physics`, 14 of 16 in `webgl`, 7 of 9 in `canvas2d`, 11 of 12 in `webgpu`. Pages, script time: minecraft 0.86x, triangle
0.25x, webgpu-triangle 1.22x, webgpu-cubes 2.59x, webgl-cubes 2.61x, webgpu-draws 3.42x, crashcat 3.52x.

The uncapped frame of the light pages (about 8 ms against 0.2) is Metal waiting for the display to give a drawable back,
not work: Chrome drops the frames it will not show.
