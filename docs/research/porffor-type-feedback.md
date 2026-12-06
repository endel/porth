# Type feedback for porffor: compiling from the types a game showed

Written 2026-12-03 for the speed goal (docs/roadmap.md): birds as a porth build is about 2 times slower than in Edge on
the same scene, and every fix to porffor's runtime and code generation found that day moved birds by a few percent at
most. This note measures what is left and plans the one route big enough for it. Nothing of it is built but the
measuring.

## What is left

The C porffor writes for birds' hottest functions (`Bird.write`, `Beast.write`, `pack.put`, the noise) is not
wasteful in its parts: loops over arrays are index loops, property reads hit an inline cache in place, values travel
unboxed as `{f64, type}` pairs. What it cannot do is know a type it was not told:

- a value read from a property (`pose.peck`, `t.a`, `sp.stand`) can be anything, so the local it lands in is a jsval;
- every operation on such a value checks the type first (`porf_jv_is_num(a) && porf_jv_is_num(b) ? ... : generic`);
- every `+` must allow a string (`p_builtins___Porffor_add`), so a sum of property reads is never a plain double;
- a function's parameters are jsvals unless every call passes numbers it can prove, and methods (`this.f(x)`) never
  get that.

V8 starts the same way and then watches: its inline caches and type feedback vectors record what each site saw, and
its optimizing compiler emits code for those types with guards that deoptimize when a guess is wrong.

## How stable birds' types are (measured)

A training build (`PORF_TYPE_PROFILE=1` at compile time, porffor branch `perf/math-storage`) records, for every
property read site, which types it returned. birds in flight, seeded (`PORF_RANDOM_SEED=7`), counted from 75 s:

| sites whose reads were | share of property reads |
|---|---|
| numbers only (about 4,200 of 9,200 sites) | 49% |
| objects, arrays or functions only | 31% |
| numbers and anything else | 0.3% |
| other (booleans, strings, undefined, mixes without numbers) | 19% |

Half of all reads come from sites that only ever gave numbers, and almost no site mixes numbers with anything else: a
guard on "this read is a number" would essentially never fail. That is the case type feedback is for.

## The constraint: no deoptimization

An ahead-of-time compiler cannot throw away code that guessed wrong and continue in other code with the same state,
which is how V8 recovers. A guess here needs a way out at the point it fails, in C, without repeating side effects:

1. **Two versions of a hot function in one C function**: the specialized one (locals the profile says are numbers held
   as `f64`, operations on them unchecked) and the generic one porffor writes today, each statement of the specialized
   version labelled with the generic statement it corresponds to.
2. **Guards at statement starts, not mid-expression**: the property reads a statement depends on that the profile marks
   number-only are read first (only cache hits on data slots, which have no side effects, and only where nothing earlier
   in the statement could change them) and checked together; the statement then runs specialized.
3. **On a failed guard**: box the specialized version's live `f64` locals into the generic version's jsval locals and
   `goto` the generic version's label for the same statement, which then runs to the end of the function. Nothing is
   repeated: the statement had not started.
4. **The profile as an input**: a training run writes site → types (by unit and source offset, stable across builds of
   the same source); `porth build --profile <file>` passes it to porffor. Without a profile nothing changes.

Parameters of methods the profile shows called with numbers get the same treatment at function entry (a guard on the
arguments, the generic version otherwise), and functions whose returns were always numbers return an `f64` to callers
that were specialized against them.

## Order of work

1. Done: the measuring build (above).
2. The profile file: site ids that survive a rebuild (unit name, function, source offset), written at exit of a
   training run, read by porffor.
3. Specialized locals in straight-line code without calls between the guard and the use: the shape of `noise2`,
   `hash2`, `pack.put`'s arithmetic. Compare with node on the pattern programs in examples/.try first.
4. Statement guards and the jump to the generic version, with loops (the generic version entered at the loop's
   statement with the loop variables transferred).
5. Calls inside specialized statements (their results guarded as reads are), method parameters, number returns.
6. birds against Edge on the seeded scene after each step.

Weeks of work. What decides whether it pays is step 3: if the pattern programs do not get close to node there, the
guards cost what they save.

## First test of the premise (2026-12-03): known parameter types are not enough

`pack.put` (examples/.try/pack: 19 numbers into four typed views, 4M calls) as porth builds it on `perf/math-storage`:

| variant | ms | node |
|---|---|---|
| a method, `w.put(...)` (parameters jsvals) | 718 | 198 |
| a function called directly, `put(w, ...)` (porffor's call-site inference makes the numbers f64) | 570 | 189 |
| the method with TypeScript types trusted (porffor `c` on a .ts; methods keep jsval parameters) | 885 against 935 untyped | |

With every parameter a plain double the function is still 3 times node's time, all of it in its own body (89%): each
of its 25 typed array stores reads the view again through the property cache, dispatches on the array type,
converts and validates the index, checks bounds and converts the value. V8 checks the receiver's shape once and the
views' types once, then stores. So type feedback on values alone would buy about a fifth here; the rest needs what an
optimizing compiler does with those guards: **reads of the same property of the same object reused across
statements while nothing in between can change it** (a typed array store cannot), and **checks hoisted to where the
guard already holds**. That is a second piece of work beside step 3, and likely the larger: redundancy elimination on
porffor's IR, keyed on shapes the profile names.

Then the views hoisted by hand (`const u16 = w.u16` once at the top of `put`): 570 ms to 420 in porth (node 188).
And with every type known as well (the hoisted views and the parameters annotated, porffor `c` on the .ts, both
built the same way): 357 ms against 425 untyped. So on this pattern reads reused buy a quarter, known types a sixth
more, and porth is still 1.9 times node's time: what remains is each typed array store itself, an index computed as
a double (`i * 8` with `i` read from `w.count`) converted and checked to be an integer, a bounds check, and a value
converted with saturation, where V8 keeps `i` an int32 and indexes directly. Integer ranges (int32 locals from int32
reads, `x | 0`, small counters) are the third piece. Each piece is worth a fraction; together they are what
reaching V8 on this code takes.

## Reusing reads: what soundness needs (worked out, not built)

Caching `obj.p` within a function and reusing it is safe only while nothing could have changed it. In porffor's
code generator: entries scoped by `collect` (every branch body, conditional and logical operand goes through it,
so an entry made inside one is dropped at its end), all entries dropped at loop entry (`inferLoopStart`) and after
any call, and per property name after a store to it (a store through an unknown key drops all). The reuse itself
guarded at run time by "the first read was an inline own data hit", so a getter still runs each time. What the code
generator cannot see is user code run from inside an operation: a getter reached through `get_ic`, `valueOf` from
arithmetic on an object, a proxy trap. Any of those can change a cached property. The sound version needs a
run-time counter bumped on entry to every compiled function and checked at reuse, so a reuse costs about two
compares against an inline hit's ten-odd instructions: worth it at megamorphic sites (a whole `get_ic` call each)
and little elsewhere.

## Also tried that night

- Branch hints (porffor `render.js`, `perf/math-storage` 8c9d1088): a select or `if` whose one side calls a builtin
  or a shared dispatch is marked unlikely with `__builtin_expect`. `pack.put` 743 ms to 656; birds about 3% (12.34
  against 12.68 ms a frame, 4 seeded runs each, faster in 3 of 4 pairs).
- Profile-guided optimization of the C, from samples (porth f4b8064: `PORTH_PROFILE_SAMPLES` writes a clang sample
  profile from a --symbols build, `PORTH_PGO` builds with it; zig has no instrumented-PGO runtime): no gain on
  birds. Script 11.7 to 12.3 ms a frame with it against 11.0 to 12.1 without (seeded, the runs that finished). The
  profile drops samples in porf.h's inlined helpers and has no call or branch counts, which is most of what PGO
  uses; instrumented PGO would need an LLVM toolchain beside zig.
- Frame times beyond the mean (the same alternating runs against Edge): p99 19 ms in porth against 9 in Edge,
  worst 55 to 62 against 21 to 25 (porth's look like full collections). porth does not win on consistency either.
- Benchmarks on this machine are shared: other sessions' birds benchmarks (a headless Playwright Edge from
  scripts/bench/bench.mjs) ran during some of these rounds and doubled porth's frames; scratch quiet.sh now waits for
  them, but one starting mid-run still spoils it.
- Where porth might win besides the frame (birds, seeded, same GPU, 2026-12-03 late, porffor with the collector fix):
  software painting is 6.7% of porth's frame (birds' 2D canvas strokes and fills each frame, and the overlay
  composing that canvas), which Edge does on its GPU: the largest item on porth's side, a raster thread for 2D
  canvases would take part of it. Memory: porth 3.2 to 3.3 GB working set across its 7 processes (the page and
  birds' workers, each with its own heap) against Edge's 2.5 GB across its own. Start: the HUD shown 7.0 to 7.5 s
  after porth's process started, 3.9 to 4.9 s after Edge's navigation began (its launch not counted). porth wins
  none of these on this game.

## Built (2026-12-04): steps 2 and 3, and what they did to birds

- **Step 2, the profile file** (porffor d1661ce7, porth 92cd1d7): a training build (`PORF_TYPE_PROFILE=<prefix>`)
  names each property read site by its unit and source offset (`<prefix>.sites.json`); run with
  `PORTH_TYPE_PROFILE=<s> PORTH_TYPE_PROFILE_OUT=<file>` it writes "site mask count" lines; porth's
  `scripts/type-feedback.mjs` joins them into a feedback file a build reads with `PORF_TYPE_FEEDBACK=<file>`. birds,
  seeded, 1500 frames: 12,422 sites, 4,924 of them number-only, 46% of all reads.
- **Step 3, typed consts** (b0899e38, 68be85f4, 8c7da7e4, 2e492ab7): a function whose consts (and lets never written
  again) are initialized by number-only reads, or arithmetic over them, is generated twice into one C function: a fast
  copy that checks each such value once after its declaration and reads it as a double after, then the generic copy,
  entered by a goto to the same statement's end when a check fails (both copies assign the same locals, so nothing
  moves). Functions with closures included; not with classes, try, with, generators, async or arguments, nor for consts
  inside for-of, for-in or switch. A const is kept only with at least two arithmetic uses and no fewer than other uses.
  Every test program gives node's results, also with values turned into strings and undefined mid-run.
- **What it did:** examples/.try/tf1 (arithmetic over a pose's fields) 362 to 330 ms; tf2 (a count, consts from it, a
  let) and tf3 (closures, a map callback) no faster. **birds 4.5% slower** (11.02 against 10.55 ms a frame, 6 of 6
  pairs; 258 checks, 2.9 MB of code more), and 4.4% slower before the cost model (358 checks). The checks hold on birds
  (`PORF_TF_TRACE=1`: no failures to speak of), so the copies themselves cost: a function twice the size with a jump
  from every check into the generic copy, where every local must be in its place, is harder for the C compiler to keep
  in registers than what a typed value saves. Value types were never the large part: the premise tests already put
  them at 5 to 16% on pack.put, and the per-operation checks they remove are well predicted branches.
- **Where that leaves the plan:** step 3 as built does not pay on birds and stays off unless `PORF_TYPE_FEEDBACK` is
  given. Making it pay would need the copies as separate functions (the generic one entered with the fast one's
  locals passed over), which steps 4 and 5 assumed anyway, and even then the ceiling measured is a few percent of
  birds' frame, not the 1.7 times between porth and Chromium.