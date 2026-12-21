# crashcat against Chrome on macOS (2026-12-07)

`examples/crashcat` (1000 cubes, `seed=7&fixed=1`) on an M1 Pro, porffor `perf/math-storage` (ce7b899e) with the
uncommitted switches below. Chrome 158: 19.3 ms of script a frame. porth: 97.6 ms with the default flags, about
86-94 ms with the best switches, so still about 4.5 times slower. The machine was shared during these runs: wall
times moved by ±10% between rounds, so the comparisons below use instructions retired (`/usr/bin/time -l`, frames
400 minus frames 100, whole process).

## Where the time goes

- Collision detection (GJK/EPA in `narrowphase`) is about half of the main thread, the contact solver
  (`solveVelocityConstraintsForIsland`) about 28%; three.js and the lil-gui panel a few percent.
- Runtime builtins are negligible (inline cache misses about 7 samples in 9,300). The time is in the generated code,
  spread thin: with line tables (`PORTH_CFLAGS=-gline-tables-only`, `--symbols`, `sample` gives file:line) no line of
  the generated C has more than 0.5% of the self time.
- Each untyped element read is about 15 instructions (two length checks, the entries pointer, the NaN-box decode, a
  hole check), a property read about 7 dependent loads, arithmetic checks types before every operation. The hot
  functions are large enough that clang reloads from the stack before nearly every access.

## Tried

| build | M instructions a frame |
|---|---|
| default | 985 |
| `--compact-elements` | 975 |
| + `--cold-slow-paths` | 963 |
| + `--bigint-by-function` (with `--bigint-by-unit`) | 904 |
| + type feedback (`PORF_TYPE_FEEDBACK`, trained on seed 11) | 987 |
| + small functions `always_inline` (source of 300 characters or less) | 979, and 22% slower |

All three switches kept are porffor flags, off by default, given as `--porffor=--<flag>`:

- `--compact-elements`: at sites that do not know the receiver, only Array, Float32Array and Float64Array element
  accesses inline; the rest go through the shared call, also for stores in loops. Halves the crashcat unit's C
  (621K lines to 384K, gjkClosestPoints 44K to 23K) and its build time. Not tried on birds, whose vertex buffers
  are why every typed array was inlined.
- `--cold-slow-paths`: the runtime's slow paths (inline cache misses, generic get and set, the shared dispatches,
  ToNumber, typed array calls, iterator steps) declared `cold` where they are called. `-mllvm -hot-cold-split` on top
  of it changed nothing.
- `--bigint-by-function`: what `--bigint-by-unit` says of a unit, said of each top-level function that names no
  BigInt. crashcat's bundle names `0n` once (a `userData` default), which keeps its whole unit out of
  `--bigint-by-unit`. Not JS in the same way: a BigInt handed to such a function throws.

Frame 300 of every build is the same picture (`PORTH_DUMP`).

Type feedback: 3,451 property read sites, 963 number-only, 32% of the reads (birds: 46%). The fast copies cost more
than they save, as on birds. Inlining costs more for the same reason: what grows is every operation's generic path.

## Ruled out

- Instrumented PGO with LLVM 22.1.8's `libclang_rt.profile_osx.a` (`~/.cache/porth/tools/llvm-pgo-22.1.8-macos`):
  the instrumented build runs, but `llvm-profdata` rejects its profile ("counter offset ... is greater than the
  maximum counter offset"), most likely zig's Mach-O link laying out the profile sections. Not followed further:
  shipped builds are to stay on the zig toolchain.
- Building crashcat from its TypeScript (the source map holds every source): the published bundle was inlined at
  build time (`contact-constraint-part.ts` in the map lacks functions others call, `assert` is gone), so that would
  not be the program Chrome runs.

## The premise of type feedback, tested

The micro suite's hottest patterns (`vec3.length`, the scratch vectors, the solver) written as TypeScript with every
type said (`Vec3 = number[]`, interfaces for bodies, parts, constraints) and built with `PORTH_KEEP_TYPES=1`, so
porffor trusts them: 7.8, 51.2 and 308 ns against 8.4, 51.7 and 316 without, Chrome 1.52, 5.31 and 71. Knowing the
types is worth 2 to 7%. What is left is each element read itself (length and capacity checks, the entries pointer,
the NaN-box decode, a hole check, the element still a jsval: `number[]` does not make its elements numbers) and
every argument passed as a jsval. Seen in the C: a parameter typed through an alias in a function declaration
(`length(a: Vec3)`) is still dispatched on, the same in an arrow function is not.

## The representation's own cost, measured by hand

The scratch vector benchmark written by hand in C over porffor's array layout (`[len][ent][cap]`, NaN-boxed entries),
built by zig cc at -O3: 28.0 ns an iteration with the helpers as calls taking jsvals and every check porffor needs
(porffor: 51, Chrome: 5.3). Inlining the helpers: 19.6. Then without the capacity check 18.0, without the hole and
number check on reads 13.0, without NaN canonicalisation on stores 11.6, without the length update on stores 11.2.
Strict aliasing makes no difference (typed stores 27.6, `-fno-strict-aliasing` 28.3). So even ideal C, checks gone,
is twice V8's time on this pattern: the rest is V8 forwarding a just-stored element instead of reloading it and
dropping checks it has proven, which takes knowledge an ahead-of-time compiler does not have for this code
(an array that is never holey nor resized).

## What would close it

Not type feedback alone (above): the representation. Arrays whose elements are all numbers held as raw doubles, as
V8's double elements are, read without a hole check; numbers and arrays passed to calls in their own registers, not
as jsvals; then reads of the same property reused across statements. Each of these is a change to porffor's runtime
and calling convention, larger than `porffor-type-feedback.md`'s plan.

## The first seconds (2026-12-08)

With no warm-up frames left out, the first 60 frames: Chrome 20.0 ms of script a frame at the median (p99 55.6, its
JIT's first frames), porth with `--fast-leaves` and the three switches 76 ms (p99 91). V8 is warm within the first
frames, so there is no early window where porth leads frame by frame. What porth does lead is the first frame:
297-411 ms against Chrome's 624 ms here and 1,850 ms in the earlier run.

## Loops made fast (2026-12-08)

`compiler/fastloop.js`, under `--fast-leaves`: a loop body runs as a fast copy (numbers in locals of their own, own
data properties read through their slots, arrays of numbers read and written at constant indexes, one-return functions
inlined), guarded at the start of each block and after each statement it leaves generic. A failed guard resumes the
original body at the statement it stood before. On a solver-shaped test it matches node, getters, read-only and holey
cases included, and retires 8% fewer instructions.

On crashcat, frame 300 is the same picture. With the solver's loops only (six fast statements or more to an opaque
one, `PORF_FAST_LOOPS_RATIO`): 804 M instructions a frame against 829, but 70.3 ms of script against 68.8, so slower.
With the collision loops too (GJK, EPA, clipping: one to three fast statements an opaque one): 846 M. No guard fails
in either. What it cost to learn:

- `x += y` on a local typed by itself stays a jsval in porffor's inference; `x - -y` (the same to the bit) is a double.
- A store's probe went to the full lookup every time; a shape fixes its keys' flags, so a hit on a site only the
  writable probe fills is writable.
- Code copied twice (an inner fast loop inside an outer one's generic copy) split the one key node a guard and its
  reads share into several inline cache sites: the read then took a slot from an empty entry. Sites are now named.

The instructions saved do not show as time: the fast copy doubles the hot functions' code and keeps every property's
value behind a slot address, reloaded after each store. The gap to Chrome (19.3 ms) is still 3.6 times.

Then the numbers fast code reads from elements and slots kept in locals, loaded once and stored back before generic
code, a failed guard or the iteration's end, with guards that the arrays and objects written are none of the others
read (`PORF_FAST_LOOPS_MEM=0` turns it off). Frame 300 is the same; 803 M instructions a frame against 806 without,
70.3 ms against 70.5, and the build without fast loops 68.9. Reloads after stores were not what made the fast copy
slow. Two things porffor's local typing needed on the way: a load as a statement of its own (it does not type
`x = y = z`), and `+x` where two locals are copied into each other (it types them in one pass, in source order).

## A headless bench, and porth against V8 bit for bit (2026-12-08)

The example's world without three.js (`main.js`'s scene, its own seeded random, stepped at 1/60) runs in node and
builds with porth as a plain script, so V8 and porth can be profiled on the same steps. The two drift apart from the
third step, because about 4% of `Math.sin`/`Math.cos` results differ by one ulp from V8's (allowed: they are
implementation-approximated) and the heap is chaotic. With crashcat's 42 trig calls rewritten to one pure-JS fdlibm
kernel in both, porth's release build matches node bit for bit over 200 steps.

Found on the way: porffor ignores `Math.sin = f` (builtins are bound at compile time), so a page that patches a Math
function keeps the original.

## Where V8's lead is, phase by phase (headless bench, instructions retired)

V8 retires 181 M instructions a step, porth 739 M (best switches) and 602 M (24 functions speculated). Split by
inclusive time share (V8's profile, porth's `sample`):

| phase | V8 M | porth M | |
|---|---|---|---|
| collision (`narrowphase`) | 40 | 231 | 5.8× |
| of it GJK (`gjkClosestPoints`, 4,650 calls a step) | 9 | 81 | 9.4× |
| of it EPA, face clipping (`manifoldBetweenTwoFaces`) | 4 | 33 | 7.6× |
| contact solver (`solveVelocityConstraintsForIsland`) | 91 | 197 | 2.2× |
| position solver | 22 | 62 | 2.8× |
| adding contacts (`addContactConstraint`) | 18 | 73 | 4.0× |
| broadphase pairs (`findCollidingPairs`) | 4 | 19 | 4.7× |

(porth built with frame pointers for this: without them `sample` loses frames and the tree is wrong.) Collision is
45% of the instructions porth retires beyond V8's, the contact solver 25%.

GJK is 1,850 instructions a call in V8 and about 17,500 in porth. It is one 950-line function (inlined by the bundler)
working on module-level scratch objects (`_closestPointToSimplex.point[0]`, `_simplex.y[off]`): every access is a
TDZ check of the binding (723 in its fast version), a type and shape check, the slot, then the array's type, bounds
and hole checks. Its fast version is 35,000 lines of C.

The same pattern as a micro bench (`ms.js`: scratch vectors and result objects, a support function), then written by
hand in C over porffor's layout, one cost removed at a time. Instructions an iteration; all give the same result:

| build | instructions |
|---|---|
| V8 | 95 |
| porth, speculated | 1,021 |
| hand C, porffor's representation and every check porth makes | 652 |
| + the support function inlined | 544 |
| + pointers as u32 instead of f64 in a jsval | 490 |
| + no array type or bounds checks (what inference proves) | 265 |
| + doubles stored raw (+0.0 not boxed, so no zero test on reads or writes) | 123 |

So on this pattern: 370 instructions are porth's code generation over its own representation, 225 the checks
inference would remove, 142 the boxed zero and the number check on each read (a hole is bits 0, so +0.0 is stored
boxed), 54 f64 pointers, 108 the call. Of the 142, 68 is the boxed zero alone (raw doubles, each read still checking
it holds a number: 197) and 75 the read's number check, which only proof of the array's contents removes. The boxed
zero could go without inference: a packed flag in the array header (set for literals, cleared when a hole is made)
lets bits 0 mean +0.0 in packed arrays, with generic code consulting the flag only on bits 0.

What the rest of the 370 is, found by editing porth's C for the micro bench and linking it back
(`PORTH_UNIT_OBJECTS`): the undefined check after each element read, the array type checks of locals that only
ever hold arrays, and the number checks before arithmetic come to 55 together. What costs is aliasing: an element
store may update the array's length (an i32 store into the same memory as every header and slot) or call
`porf_arr_grow`, so after each store clang reloads and rechecks everything (`res.point[0]`, `[1]`, `[2]` each redo
the shape check, the slot, the f64 to pointer conversion and the array's header). Stores that cannot extend or grow
take 1,034 down to 805.

Built that way: in a speculative version an element store whose operands have no effects exits when the index is
not below both the length and the capacity, and otherwise writes the entry alone (`porf_arr_set_in`). Resuming at the
statement's start is safe: nothing was written. `PORF_SPEC_NOARRSET=1` turns it off. Micro bench: 1,019 to 790
(local scratch), 1,356 to 1,127 (module scratch). A store test (appends, growth, a length past the capacity, holes,
frozen arrays, objects, -0, NaN) with forced exits at random (`PORF_SPEC_STRESS` 3 and 13) gives what porth gives
without speculation.

Two porth gaps found on the way: writing an element of a frozen array succeeds (strict code must throw, sloppy must
ignore it); and a `.js` run by node is sloppy CommonJS while porth compiles it as a strict module, so the stress test
from before (`t2.js`, a read-only property written) matches node only run as `.mjs`.

Module-level scratch costs on its own: the micro bench with its scratch at module level retired 1,127 against 790
with the same scratch as locals. Each read of a top-level `const` is its TDZ check and a load of a C global jsval,
whose u64 type word may alias any u64 element store, so it is reloaded after each. A top-level const keeps its value
once set, so a speculative version now checks each such const it reads once at entry (not yet set: the call runs the
generic copy, which throws where the source reads it) and reads a copy made there (`PORF_SPEC_NOCONST=1` turns it
off). Module scratch: 1,127 to 754. The flag comes from the resolver (codegen's own metadata is missing for a const
declared after the functions that read it). A test reading consts before and after their initialization, the
object behind one mutated, matches node with forced exits at 1, 3 and 13.

A bug met on the way, worth knowing for the next change of this kind: statements are numbered as they render, and
the generic copy's resume points must number the same, so a statement a speculative version leaves out must still
be rendered (into nothing) for its children's numbers.

On crashcat (headless bench, 24 functions speculated, frame-pointer-free release build), instructions a step:

| build | M |
|---|---|
| V8 | 181 |
| porth, best switches | 739 |
| + 24 functions speculated | 593-602 |
| + in-bounds stores and top-level consts read from copies | 557 |

Still the same as node bit for bit over 200 steps. The first try gave 572 and `addContactConstraint` given up after
1,000 exits: an array literal's (or a push's) stores fill a fresh array past its length and set it after, so they
always left. Only a source's stores (those that may grow, `FX.call` on the node) are speculated now. Tracing exits
(`-DPORF_SPEC_TRACE`) is worth doing after every change of this kind: a function given up shows only as a smaller
gain.

## The contact solver's remaining cost (standalone `sl.js`, instructions a constraint)

With in-bounds stores and const snapshots: 2,413 (from 2,588); V8 724; the hand-written ceiling 1,164 with element
kinds, about 1,450 without. Edited out of `solve`'s fast version (measurement only, relinked): shape checks 269, the
undefined check after reads 81, object type checks 38, number checks nothing (removing them made it slower: layout);
all checks together leave 2,011. So checks are a sixth of it; the rest is the representation (every value a 16-byte
jsval, a property read loading its type byte and boxing, the NaN-box decode on element reads). Writing a value's type
byte through `unsigned _BitInt(8)` instead of `u8` (a char store aliases everything; `PORF_SPEC_TB8=1`) is worth 22
here: the solver writes elements, not properties. What closes the solver is the typed representation the inference
prototype proves (property values as doubles, arrays of a number kind), not more speculation.

## Wider speculation, and correcting its guesses with a run

The 60 hottest crashcat functions speculated (from the profile; the old list had `clipPoly` for `clipPolyVsPlane`):
544 M a step, from 557, still the same as node bit for bit. Two of them are given up: the version guesses statically
which arm of a check is rare, and guesses wrong for `collideShapeVsShape` (`collisionDispatch.collideFns` is a Map,
not a plain object: the arm taken as the slow path is the only one run) and `findCollidingPairs` (an Array arm that
calls a builtin taken as the rare one). `PORF_SPEC_KEEPAT=fn:point,...` keeps statements a traced run left the version
at (and those nested in them) as plain joins; a statement kept just moves the exit to the next one making the same
guess, so it is iterated: trace, keep each point left 100 times or more, rebuild (`keeploop.sh`).

The loop converged in two rounds (four points kept, no function given up, still the same as node bit for bit), but
gained nothing: 552 M against 553 in the same run (544 in an earlier one: counts move by about 2% between runs on
this loaded machine). The two functions are cheap in themselves (a Map dispatch, a broadphase loop), so running them
generic cost little. Exit profiles matter for correctness of the guess, not for this bench's speed.

## A typed tier from a training run (2026-12-09)

Prototype in `docs/research/tj-prototype/` (untracked; `porffor-render.diff` is porffor's side). `train.mjs`
instruments crashcat's bundle and records, at every read, call and declaration, the kinds of value seen (number,
boolean, object layout by key order, array by element kind, null/undefined), runs `cc.js` in node for 120 frames
(about 4 minutes), and writes those facts. `tj.mjs` writes C for every function it can type from them, over
porffor's own objects (a field at the slot its key order gives, its type byte checked; elements decoded from their
NaN box): numbers as doubles, references as `u32`, null 0 and undefined 1. porffor calls `tj_<name>` at a typed
function's entry (`PORF_TJ`, `PORF_TJ_FNS`), which checks the arguments' types and returns 0 to run porffor's own
code when they differ. Calls between typed functions pass unboxed values and return C types. Code training never
ran, and an assumption that fails (a field's type byte, an index out of range), aborts: there is no way back into
porffor's code mid-function yet.

| Build | M instructions a step | ms a step |
|---|---|---|
| 60 functions speculated (porffor) | 553 | 46.8 |
| + 46 of them typed | 497 | 40.3 |
| 181 functions typed (every one that ran and types) | 449 | 36.6 |
| + module consts read once at entry | 424 | 34.8 |
| + stores training saw stay in bounds have no growing path | 383 | 32.9 |
| + `push`, `pop`, `length =`, method calls (206 typed) | 357 | — |
| + objects' shapes checked against training's layouts (205 typed) | 362 | — |
| + typed `sort` with a comparator (206 typed) | 350 | 36.5 |
| + element reads bounded by the capacity alone | 333 | 35.9 |
| + arrow functions bound to `const` (210 typed) | 329 | |
| + one capacity check per array and group of constant indices | 315 | |
| + one type-byte compare per object for two or more fields | 304 | |
| + the same for arrays held in fields | 301 | |
| node (V8) | 181 | 20.8 |

Each build gives node's checksum over 300 frames, bit for bit. Field type checks cost 31 M: building with them off
(`-DTJ_TRUST`) gave 466 against 497.

The velocity solver now costs what it does in V8: 27% of 36.6 ms, about 9.8 ms a step, against V8's 48% of
20.8 ms. Typed code is 78% of the samples and untyped porffor code the rest. Typed code alone is still more than
V8's whole step, so the remaining gap is the typed code's quality away from the solver: `gjkClosestPoints` was 5×
V8's before its module consts were hoisted. Every element read loads the array's length, capacity and entries and
decodes a NaN box. Every store canonicalizes, and its growing path is a call that clobbers memory, so headers
reload after it.

The 111 functions that ran but are refused allocate (object and array literals, `new`), call methods (`x.setup()`,
`shapeDefs[t].getSupportingFace()`), take functions as values, or use typed arrays and `for…in`.
`addContactConstraint` (3.8%), the comparator `mergeSort` calls (1.9%), `narrowphase` and `findCollidingPairs` are
the largest of them.

A store with a growing path calls porffor's `porf_arr_set` when it falls outside the array. That call clobbers
memory, so every array header is loaded again after it. Training records, for each `o[i] = v`, whether it ever stored
past the end. The 936 store sites that never did fail instead of growing, which made 424 → 383. With no calls in
the way, clang already shares header loads between element accesses (strict aliasing keeps `u64` entry stores apart
from `u32` header loads), so an element read is 5–6 instructions.

Reading elements against the length alone (`-DTJ_LENCAP`) gives 357 → about 331 (measured 383 → 357 before method
calls). It needs porffor to keep length ≤ capacity, which `a.length = n` breaks today (`porf_arr_set_len` doesn't
grow). With 206 functions typed, untyped code is 15% of the samples. Its largest items are `mergeSort` calling a JS
comparator (2.4%), object-literal methods (`addHit`, anonymous functions), and calls on `shapeDefs[type]` (a computed
key).

A layout from training is a key order seen there, not a proof. Without a check, an object of another layout reaching
a typed function would be read at the trained slots, guarded only by each slot's type byte. Every object reference
entering typed code is now checked against the layouts training saw at that place. This covers parameters,
references read from fields and elements, globals, and call results. The object's `u16` shape id is compared with a
small cache. On a miss, the shape's descriptors in porffor's shape table are compared key by key with each layout,
requiring plain writable data properties, and the id is cached. This costs about 3 M a step. A field read off a
checked reference needs only its type byte. What remains unchecked is an object turning into a dictionary
(`delete`) after its check, inside the same typed function.

Code training never ran is compiled from guesses where it can be: a property's kind from other reads of that name,
an element's from the array's kind. Every read is checked, so a wrong guess fails loudly. The training run (frames
0–120) never saw two contacts with equal sort keys, but the bench (frames 180–480) does; that comparator tail now
runs typed. Where a field is in only some of the layouts a value may have, the read checks the object against those
layouts first. `sortContactIndices`'s comparator compiles to a typed function given the variables it captures, with a
stable merge sort over the numbers: 362 → 350 M, bit for bit.

An element read checks the index against the capacity alone. porffor keeps every slot between an array's length and
its capacity a hole: `porf_arr_set_len` clears what a truncation drops (pop, shift and splice go through it), and
`porf_arr_grow` and `porf_arr_new` zero what they add. A read past the length then finds a hole, which fails the read's
decode exactly as the length check would have. Stores still check both. This needs no change to porffor: 350 → 333 M.

### Where the typed tier stands, and what would close the rest

At 333 M a step against V8's 181 M (35.9 ms against 20.8; the time ratio follows the instruction ratio, both run at
about 9 G instructions a second). Typed code is 89% of the samples. Measured pieces:

- Field type checks: 25 M (308 with `-DTJ_TRUST`). V8 has none because a map records each field's representation.
  porffor's shapes could do the same: a shape node noting that a field has only held numbers, demoted by any store of
  another kind. Then a typed read off a shape-checked object needs no type byte.
- In the standalone solver, the generated code is 1,528 instructions a constraint (1,350 without field type checks).
  The hand-written version over the same layout (`pl.c`) is 986 with every check inference proves away removed: no
  shape checks, no type bytes, elements decoded without a test. V8 is 705. The difference between 1,350 and 986 is
  per-value checks: element decodes, reference kinds and shapes. V8 makes them once per object or array, through its
  map and elements kind.
- Untyped code: 11% of samples (object-literal methods, `shapeDefs[t].fn()` calls, allocation-heavy setup).
- Integer loop counters (i64 where only integer literals and steps of one reach them): no measurable change; crashcat's
  hot loops run over contact points (≤ 4) and use few indexes.

Closing the gap needs porffor to carry kinds as V8 does: field kinds on shapes, and an elements kind on arrays (a
header byte any non-number store clears). A typed read then checks the shape or the array's kind once and loads
directly. Both touch every store path in porffor (inline caches, generic sets, builtins). Exits instead of aborts are
the other piece the tier needs before it can be used outside a bench.

### Checks grouped by facts (2026-12-09)

Measured by believing checks (unsafe builds, for sizing only), at 329 M a step:

| Build | M/step |
|---|---|
| as generated | 329 |
| value checks believed (type bytes, element decodes, references, shapes) | 268 |
| bounds and index checks also off | 194 |

The layout is not the gap: without checks, typed code over porffor's objects is close to V8's 181. Index checks were
11 M of the bounds; capacity checks 63 M.

The generator now proves what it can and checks the rest once per group:

- A capacity only grows (`porf_arr_grow` is its only writer). So within a statement list, for an array variable that is
  never reassigned, the constant-index accesses that run whenever the run's first statement does share one check of
  the largest index, and the fact lasts to the end of the list, across calls.
- Stores need the length, which calls can shrink: they share a length check only within call-free runs, and only for
  stores training saw within the array (a store that grew it in training keeps its growing path).
- Field type bytes of slots 8g..8g+7 lie together: a call-free run that reads two or more fields of one object compares
  them with one masked 32- or 64-bit load. A store to that field name, or a call, ends the fact. One field alone is
  cheaper checked where it is read (a group of one cost 5 M).
- Arrays held in fields (`mp.lv[0..2]`) get the same capacity facts within call-free runs that do not store the field.
- Checking an object field's shape once when a run reads it twice changed nothing (302) and was dropped.

At 301 M, value checks are 69 M (232 with them believed), element decodes and element reference tags 28 M of those.
The rest are field types not grouped, shape checks on loaded objects and null checks. What is left needs porffor to
carry kinds: a numbers-only flag on arrays, cleared by any other store, and field kinds on shapes.

Every array entry store porffor makes goes through `porf_arr_set_in`, `porf_arr_set` or `porf_arr_push`. The
exceptions are `porf_arr_delete` (a hole), `porf_arr_set_len` and `LenSet` (lengthening leaves holes),
`porf_arr_clone_static`, and `Array.prototype.reverse`'s raw swaps. So an elements flag is a contained change. It still
needs a home: the header's four words are all used (length, entries, capacity, underlying object).

### A numbers-only flag on porffor arrays (tried, 2026-12-09)

`porffor-numbers-flag.diff` in `tj-prototype/` adds the flag as the low bit of the array header's underlying-object
word. Pointers there are 8-aligned, and `__Porffor_object_underlyingPtr` is the one reader, so it masks. Every writer
that can break "each entry below the length is a number" clears it: `porf_arr_set_in`, `porf_arr_set` (another kind,
or a store past the length), `porf_arr_push`, `porf_arr_delete`, `porf_arr_set_len` (lengthening), `unshift` and
`splice` inserts, and the two raw index stores in the object set paths. Typed code sets the flag after one scan the
first time a group needs it; a run takes about 800 scans a step, of 3 entries on average.

Typed reads under the flag skip decoding, but the boxed `+0` still needs a select. So the saving per read is one or two
instructions per read, and the check is once per group. Measured back to back, 306 → 295 M; the first version lost
most of that until the scan was declared pure, so values held in registers across it stay there. Element reference
checks (tag, null, shape) are what remains of element costs, 15 M. The patch is not applied (another session builds
from this checkout); `TJ_NUMS=1` makes the generator use it.

Instruction counts drift by about 5 M a step with machine state (GC idle work runs on time): the same 301 M binary
measured 306 later under load. Compare builds back to back:

| Build | M/step, one session |
|---|---|
| arrows typed | 328 |
| capacity groups | 313 |
| field type groups | 308 |
| field arrays | 306 |
| numbers-only flag | 295 |

### What the remaining 120 M are (2026-12-09)

Self time by symbol: typed code is 89% of a step (74% in `tj_` symbols, 15% inlined into porffor's wrappers, which is
why `p__…solvePositionConstraintsForIsland` and the like show up though they are typed), untyped crashcat 8%, porffor's
runtime 3%. So the gap is mostly in typed code, not in what is left untyped.

Which checks it pays for, each kind believed on its own (unsafe builds, back to back, base 300):

| Believed | M/step | saves |
|---|---|---|
| field type bytes (`TJ_TRUST`) | 289 | 11 |
| element checks (`TJ_PROVED_E`) | 276 | 24 |
| both | 260 | 40 |
| all value checks (adds shape and null) | 235 | 65 |
| field types, and shapes of objects read from fields (base 307) | 280 | 27 |

The last row is the most porffor-side field kinds could give: shapes recording what kind each field holds, as V8's field
types do, so an object read from a field needs neither its type byte nor its shape checked. Shape checks rarely take the
slow path (about 190 a step, one set), so their cost is the compare itself, not polymorphism.

Generator changes this round, all bit-exact, now on by default (off with `TJ_NOVALS`, `TJ_NOTABLES`, `TJ_NOSCOPES`):

- Field values held in locals: a call-free run that reads `x.f` twice reads it once, until a store of any kind to `f`,
  a call, or the list's end. It halves the field reference reads in the C (1025 → 535), but clang was already reusing
  most of them on the hot paths: 306 → 303.
- Constant tables: a module `const` object literal of number values, only ever read as `T[x]`, becomes a chain of
  compares (`combineMaterial`'s `modePriority`): 303 → 302.
- Variables typed by their own scope, not by name across the function, and `do … while`: `penetrationDepthStepEPA` had
  an object `distSq` and a number `distSq` in different blocks. 302 → 301, 212 functions typed.

Still untyped and hot: `addHit` (an object literal's method), `getShapeSupportingFace` (`shapeDefs[shape.type]`),
`pruneContactPoints` (a `Float64Array`), `updateAABB` (`shape.aabb` at slot 4 or 5 by shape class), about 5% between
them. Below the checks is representation: a reference in a field is a double behind the values block, so each hop is a
load of the block, a load of the double, and a convert, where V8 has one load and an add.

### Facts for module constants, loop ranges, and time instead of instructions (2026-12-09, late)

Porffor changes now build from a private copy (`PORTH_PORFFOR=<copy>`), so the shared checkout stays untouched: the
numbers-only flag (`porffor-numbers-flag.diff`) applied there, with `TJ_NUMS=1`, takes 301 → 290.

Counting checked element reads by source line showed most of the hottest were constant indexes the capacity groups
should have covered, on module-level scratch objects and arrays (`_closestPointToSimplex.point[0]`, `_solvePos_rotA[4]`,
`_w[0]`): facts only keyed on local variables. Keying them on module consts too (their `g_` locals, set at entry):
291 → 278. Two smaller ones, both bit-exact: constant-index reads behind `&&` and `?:` (where training saw them run and
the statement reads no `.length`), and counted loops `for (let i = k; i < B; i++)` with a call-free body that leaves
`i`, `B` and the arrays alone, checked once against `B` before the loop (`for … of` reads need no bound at all): 277.

Sizing again on that base (back to back, 271): field kinds' upper bound 253, every check and bound believed 224.

Instructions are not time. Cycles a step (`cpf.sh`, `/usr/bin/time -l`), best of several runs under load: node 42, porth
96. Node retires 4.3 instructions a cycle, porth 2.9, and the time profile's hot spots in the solver sat after dependent
loads. A pointer chase through a reference held as a double (`chase.c`, L1-resident) costs 4.3 ns a hop with `fcvtzu`,
2.8 ns decoding the double's bits with integer ops, 1.7 ns for a raw u32. The typed tier now decodes field references,
and number fields and variables used as indexes, from their bits (`tj_dref`, `tj_fidx`, `tj_ix`; `TJ_FCVT` and
`TJ_NOFIDX` turn them off). Medians of seven alternating runs (`ab.sh`): 105 → 101 for references (with 14 M more
instructions), → 92 for field indexes. Noise between rounds is ±10%, so small steps need repeating.

Reading fields at `object + 16` with the stored pointer checked apart (`TJ_VALS16`) removes a dependent load but costs
four instructions a read as written: 38 M more, no clear cycle change. It wants one check per object per run.

The solver's hottest instructions are now its own: the friction clamp's `fsqrt` and divide, and `deltaLambda === 0`
waiting on the lambda chain.

### Holes apart from zeros, and loads hoisted past the slow paths (2026-12-10)

Earlier "wins" of 13–19 M cycles from a stored-pointer check (OKV) were noise. Quiet medians: base 89, OKV 89, values
bases (`tj_vb`, one values pointer an object a run of call-free code) 86, every bound believed 83. Every check together
costs ~6 M cycles. They cost little in time; what does is in the loads they sit between.

`PORF_HOLE_NAN` (`porffor-hole-nan.diff`) boxes array holes as their own NaN instead of zero bits, so +0 is stored raw
and a number element tests in one compare. Holes, `delete`, sparse lengths, spread and `sort` match node (`holes.js`):
259 M instructions (−36), median 83 → 79 M cycles.

The time profile then showed the contact loop reloading `constraint.numContactPoints` and its arrays every iteration.
Clang could not hoist any of it: the shape check's slow path is a call that may write memory. Its only write is its own
cache, which only these checks read, so it is declared `pure` (`TJ_SLOWATTR`). A check whose result is unused is kept
by an empty asm (`tj_keep`). 238 M instructions, median 79 → 64. Element stores canonicalize NaN in FP registers
(`fcmp`/`fcsel`/`str d`): −1 M.

Per function, from the time profiles: the velocity solver is at parity (~20.6 M cycles a step both). GJK takes 3.8
against 2.5, `addContactConstraint` 2.4 against 1.5, and the rest is a tail. GJK has no hot spot: 7,500 instructions,
825 of them stack accesses, its calls all cold paths.

A heap from 2^30 (`PORF_HEAP_HIGH`) makes a reference's double decode in one shift. From 2^31 it crashes, because
porffor turns pointers into signed i32s. Neutral: 71 against 72.

Medians of seven, the same rounds: porth 71–72, node 69 (min 54). Under load the medians drift together.

Cycles from `cpf.sh` misled about node: they count the whole process (JIT and GC threads) and difference two runs, so
node read bimodal (48–54 or 67–70). Wall time a step, alternating (frames 180–480): porth 21.1–21.5 ms, node 21.0–23.3
(median 22.8); frames 600–1800: porth 22.5–22.8, node 22.5–23.9. Porth is ahead of node.

Chrome is not node. The same `cc.js` in headless Chrome (`chrome.sh`, an import map and a `process.env` shim; no
`--virtual-time-budget`, which virtualizes `performance.now`) gives the same checksum and 19.6–20.1 ms against porth's
21.3–21.7: 7% behind Chrome, which beats node by 13% (pointer compression, likely).

### Against Chrome: what the checks cost (2026-12-10, early morning)

Wall ms a step, alternating (`wall.sh`), frames 180–480:
- Typed table dispatch: `shapeDefs[shape.type].getSupportingFace(...)` now reads its slot by key through a per-key
  shape cache, and calls the method through a slot that can sit at different places by layout. That types
  `getShapeSupportingFace` and `setShapeSupport`: 21.41 → 21.08 (Chrome 19.82 in the same rounds).
- Every check and bound believed: 19.37 against Chrome's 20.16. The checks are the whole gap.
- Split (another round, base 23.00): field types believed −0.93, bounds −0.61, every value check −1.56.

Chrome's tick profile (`--js-flags=--prof`, `node --prof-process`) spreads time like ours: velocity solver 39%,
position solver 6%, GJK 5%, `addContactConstraint` 4.5%, `getSupport` 4%. No single function is the gap.

Field types checked once per base (`TJ_VBK`: eight type bytes a load where the values base is taken, for reads every
path makes): neutral, 234 → 233 M instructions. The hot field reads sit under branches, in loops, or on objects of
several layouts. Taking field-type checks off for real wants porffor to keep field kinds per shape: a store that
changes a slot's kind marks the shape, so a validated shape answers for its fields.

### Field kinds in porffor (2026-12-10, morning)

Porffor keeps, per shape, two u64s: the slots (to 63) that have held anything but a number, and anything but an array,
in an object of that shape (`shapeKinds`, 16 bytes a shape, a GC root by name in render.js). Every write that can
change a slot's type marks it:
- the builtins' slot writes, accessors and cached-transition stores;
- shape transitions, which inherit the old shape's bits;
- literals and prototype swaps, which rescan;
- with `PORF_KINDS`, an inline-cache store that would change a slot's type, which goes the builtin's way;
- typed stores that change a type (`tj_kmark`).

`porffor-kinds-*.diff`; the builtins need `node --experimental-import-text compiler/precompile.js`.

The typed tier (`TJ_KINDS`) reads a field whose training read only numbers (or arrays) without its type check. The
layouts it may be read from need that slot clear: a validator checks the shape's bits when it first takes the shape,
and aborts if they are set (45, 46). The bits relied on are kept, and a later mark on them is reported at exit.
Bit-exact, nothing reported. 472 number reads and 657 array reads unchecked: 234 → 228 M instructions, 20.98 →
20.63 ms (numbers) and 20.57 (both); Chrome 19.38 in the same rounds, and 21.63 against 22.48 in another.

### Correction: the validators had been compiled away (2026-12-10, late morning)

Declaring the shape check's slow path `pure` let clang see that it returns its argument. It dropped every call, then
the whole check (`o = miss ? o : o`). From `tjps` on, no object was validated and no shape cache was filled. The
field-kinds checks, which sit in that slow path, never ran either. The checksum stayed exact because crashcat's
assumptions hold; the runs proved nothing about the checks.

The slow path's result is now opaque (an empty asm on `o`), so the call stays and its loads can still move. With
checks live:
- Array kinds fail (46): an array field read unchecked had held a non-array, its null before the array. They are off
  (`TJ_KINDS_ARR`).
- Number kinds hold: 38 shape kinds relied on, none broken (`TJ_KINDS_REPORT=1` prints it).
- 228 → 255 M instructions, and about 14% more time than the build without checks.

So "pure slow paths −15 M cycles" was mostly checks deleted, and the standing against Chrome is about 10–20% behind,
not 4–6%. Validations: 1.7 M a step, nearly all hits. The busiest, 450 k a step, are the velocity solver's
constraint parts (`r1PlusUxAxis`, `effectiveMass`, ...), validated each time a contact point's constraint is read
from a field. Taking them off wants porffor to track the shape of the objects a field holds, as V8 does with field
types, and to drop that when a stored object's own shape changes.

### Field shapes, kinds for check groups, and inlining (2026-12-10, afternoon)

- **Field shapes** (`PORF_OBJS` in porffor, `TJ_OBJS` in TJ). Porffor records, per shape and slot, the one shape of the
  objects stored there (or "several"), and marks a shape once an object leaves it. An object read from such a field
  isn't validated; the holder's validator requires the record when it fills its cache, and the records are checked
  again at exit. Fields read as two layouts anywhere (a body's `shape`, `contacts`) stay checked. 29 slots held;
  validations fell from ~3 M to ~1 M a step.
- **Validators** now cost next to nothing (assuming them all away saves nothing measurable).
- **Array kinds** hold for every field but `point` (null before its array), found with `TJ_KINDS_SOFT=1`; 75 kinds held.
- **Grouped type checks give way to kinds**: a number or array field a run of statements uses registers a kinds
  requirement instead of a `tj_ftk` check; 80 kinds held. About 8 M instructions a step.
- What checks still cost, assuming them all away: ~20 M instructions, but only ~1.4% of wall time.
- **Inlining** (`-mllvm -inline-threshold=`): 600 → 4% faster; 1500 and 4000 shave instructions further (231, 225 M)
  at 27 and 31 MB.
- `ipf.sh` swings ±5 M between identical runs; `ipf2.sh` (steps 300..900) ±2 M.
- Full LTO doesn't link on macOS: zig's linker can't parse the SDK's TBD files.

Standing, quiet-ish machine (load ~6): the sound build without extra inlining was 23.41 ms against Chrome's 22.52
(4% behind); with inlining at 600, 21.75 against 21.01 (3.5%). Chrome's per-function shares match ours (velocity
solver 38.8% there, 36.3% here), so what's left is spread evenly.

### Quiet-machine standing, methods, and the example at 60 fps (2026-12-10 night)

- **Quiet machine, properly** (load 2.6–3.2, 11 alternating rounds): porth 19.73 ms a step, Chrome 17.09: **15%
  behind**. Chrome ran 19.3–19.9 in every earlier round, quiet-looking ones included. Same Chrome build: it gains
  most when its helper threads get idle cores. Porth holds 19.7–20.4 throughout. Loaded rounds that had porth ahead
  measured the load.
- Not the gap:
  - garbage collection and allocation (0.6% of porth's samples);
  - checks (all believed: ~1.4%);
  - core placement (every sample on a P core);
  - any one hot spot (function shares match Chrome's).
- **Methods typed** (`TJ_METHODS`, `TJ_PREPARED`). Porffor's name map records each function's start; the typed hook
  matches `name@start` and passes `#this` first. Training records `this`, and the generator turns every `this` into
  a parameter at the same places. Porth reformats a module before porffor parses it, so a method is found by its
  rank among same-named methods in porth's prepared copy. 200 cubes: 5% faster; the benchmark: ~1%.
- Fixes those methods needed:
  - **every `null` literal had been refused** (porffor's parser gives no `raw`);
  - a test of `a && b` takes each side's truth, whatever their kinds;
  - fields a literal or class field starts as null keep their checks, found from the source (32 in crashcat);
  - capacity checks grow the array as porffor's store would, since `arr.length = n` leaves capacity behind.
- **The crashcat example at 60 fps.** The typed tier trained on the example's own crashcat (200 cubes, headless
  driver, `node_modules` untouched): physics 2.9 ms a step against 14.3, the window 60–61 fps against 33–36.
  `PORTH_FPS=1` (platform/porth.c) prints frames a second and the longest frame. Only crashcat's functions go to the
  build: three.js has a `clamp` too.
- **PGO can't be measured on macOS with zig.** The instrumented build's profile is malformed: some data records'
  counter pointers land 82 MB past a 3.4 MB counters section. zig's Mach-O linker, presumably, with the relative
  pointers.
- **A latent hazard:** a slot stored as `f64` and read back as `u64` (references read as bits) is fair game for
  type-based alias analysis to reorder. Nothing has shown it yet.

### The example: 120 fps, as in Chrome (2026-12-11)

Chrome draws the example at 120 fps on this 120 Hz display. Porth held 60, and not because of crashcat: the typed
build's script took 4.1 ms a frame, but the page's HTML was repainted whole on the CPU each frame (8.5 ms, plus
the overlay's upload). lil-gui's stats rows change every frame, and the damage around them was merged with empty
8×8 rectangles at the page's corner, left by display: none elements. Their union covered most of the page, so
`paint_changed` painted it all. `drawn_rect` now gives such elements no area (platform/porth_html.cpp): partial
paints are 0.45 ms, `PORTH_REPAINT_CHECK=1` found 0 differences in 415, and either ANGLE backend runs at 120 fps.

| build (uncapped, `PORTH_BENCH=1200`) | script | whole frame | on screen |
|---|---|---|---|
| typed | 4.6 ms | 7.2 ms | 119–121 fps |
| plain | 15.0 ms | 17.5 ms | 53–57 fps |

Uncapped, the frames still differ: Chrome ~315 fps (~3.2 ms, its main thread and GPU process overlapped) against
porth 7.2 ms, or 6.1 ms with `PORTH_GL_THREAD=1`. With the GL thread, porth's main thread spends 29% in crashcat and
37% on the page: each lil-gui value written rebuilds litehtml's whole render tree (`rebuild_render_tree` from
`append_children_from_string`) and lays the page out again, about 2 ms a frame. Chrome changes one text node. The
next lead for the example: rebuild and lay out only the changed subtree, and make the GL thread the macOS default
(11% here).

**Values set in place.** Every frame, lil-gui's `.listen()` rows write `<input … value="78">` into their row's
`<div>`. Porth parsed each one again (`append_children_from_string`), and that rebuilt litehtml's whole render tree,
then laid the page out again. `porth_html_patch` now sets the value in place when the new markup is one text input
matching the one there in every other attribute (`patch_value`, through `el_input::update_focused`; porth's container
leaves `on_change` alone, so no event fires). Nothing is laid out, since a text input's box follows its CSS. It also
sets a lone word in place (`patch_text`), but that one is laid out. `PORTH_PATCH_PARSE=1` parses every part again.
The patches' share of the main thread fell from 20% to 2%; a frame (GL thread on, uncapped) went from 6.1 to ~4.5 ms.
`PORTH_REPAINT_CHECK` passed (0 of 454 differ). Frame dumps can't be compared: the example's physics isn't
deterministic run to run, even with `?fixed=1`.
Alternating, uncapped, at load 3.4–4.6: porth 4.32 / 4.53 / 4.45 ms a frame (median), Chrome 3.33 / 3.22 / 3.24 ms.
Porth is 37% behind on the example's whole frame, down from 2.3×.

**plutovg's setjmp.** A quarter of a partial paint was `sigprocmask`/`sigaltstack`. On Darwin, `setjmp` saves the
signal mask, and FreeType's gray rasterizer in plutovg sets a jump buffer for every shape it fills. build.zig now
compiles plutovg on Darwin with `-Dsetjmp=_setjmp -Dlongjmp=_longjmp`: the example's frame is ~3% shorter (4.35 against
4.50 ms, alternating). Any 2d canvas or page painting gains too.

At 200 cubes, crashcat alone takes 2.62 ms a step against Chrome's 2.22 (18%; trig not matched here). Of the example
frame's ~1.1 ms gap, ~0.4 ms is physics and the rest the frame around it: three.js's draw calls, painting, and the
present, which Chrome overlaps in its GPU process.

**The GL thread is now the default on desktop macOS** (platform/porth.c, as on Windows; `PORTH_GL_THREAD=0` turns it
off). Brawlball, minecraft and the crashcat example drew the same with it as without, the example survived window
resizes, and its frame went from 4.6–4.9 to 4.2–4.3 ms. Not yet checked: XR on the Meta simulator, and fullscreen.
Alternating, uncapped, default settings, load 3.4: porth 4.20 / 4.18 / 4.23 ms a frame, Chrome 3.21 ms each round.
That's 31% behind; ~0.4 ms of the 1.0 ms gap is crashcat's physics.

**Against node.** The same 1000-cube benchmark under node 26.13 (V8, `node cc.js`): 21.2–23.7 ms a step, 97.0 G
instructions retired and 36–39 G cycles (`/usr/bin/time -l`, JIT threads included). Porth's typed build: 19.5 ms,
105.4 G instructions, 30.9 G cycles. Porth beats node's V8 by 8–18%. Chrome 158's V8 (17.09 ms) beats both, so the
remaining gap is to that engine and its settings, not to V8 as such.

A typed store now writes the type byte only where it differs (`TJ_SETTYPE` in tj-runtime.h; the kinds check reads it
anyway): ~1% at 200 cubes, inside the noise.

**What V8's flags say** (Chrome 158, `--js-flags` one at a time, load ~3.8; baseline 18.9–19.8 ms, the same rounds as
porth's 19.5): `--no-turbo-inlining` 23.9 ms, `--no-turbo-load-elimination` 22.7. Escape analysis, loop peeling,
allocation folding, store elimination and Maglev change nothing beyond the noise. At this load Chrome and porth were
within a few percent; the quiet-machine 17.09 stands.

Load elimination was the candidate porth lacks: every typed access goes through one byte array, so clang reloads a field
after any store. `-DTJ_SLOT_TBAA` reads and writes each slot's number through a struct of its own, so type-based alias
analysis keeps loads of other slots. The result: 0.02% fewer instructions and no time saved. The hot loops read and
write array elements (velocity vectors), which crashcat already holds in locals by hand. Kept off by default.

**PGO measured on macOS after all.** The instrumented build's profile was malformed because zig's Mach-O linker leaves a
rebase on each `__llvm_prf_data` record's relative counter pointer. dyld then slides that difference by the ASLR slide
(0x4e90000 here), and every record points 82 MB past the counters. The binary's own copy is right:
`tj/fixprof.py <binary> <in.profraw> <out.profraw>` copies the counter and bitmap pointers back from it, and
`llvm-profdata merge` accepts the result. For research only; the linker bug is zig's. The result on crashcat: the
typed build with its profile ran 19.76 ms a step against 19.88 without (9 alternating rounds; Chrome 18.83 in the same
rounds). ~0.6%, nothing like birds' −23%: crashcat's typed code is straight-line arithmetic, with no inline caches for
branch weights to help.

**Instructions, not time, under load (2026-12-11, afternoon, load 5–13).** Instructions retired a step (`ins.sh`:
steps 150–300 minus 0–150) hold to ~1% under load, where wall time and cycles swing 30–60%. Typed build 217–220 M,
node's V8 182 M. With every check and bound removed (`-DTJ_PROVED -DTJ_NOBOUNDS -DTJ_HIGH_TRUST`, unsound, sizing only)
porth runs 170 M, under V8: checks are 22% of porth's instructions. In time they cost ~1.4% on a quiet machine, since
the wide core runs them beside the loads they guard. The gap to Chrome is in cycles, not instructions.

A heap from 2^30 (`PORF_HEAP_HIGH`, one-shift reference decode) saves ~1.3% of instructions; its best cycle round was
7% under the typed build's, unconfirmed at this load. Same checksum. Worth timing on a quiet machine.

Raising the main thread to `QOS_CLASS_USER_INTERACTIVE` (injected, as Chrome's renderer does): 25.74 ms against 25.09,
no gain. Outside the typed tier is ~6–7% of the time: `updateWorld`, `collideShapeVsShape`, `finalize` refused (~3%),
porffor's sin/cos 1%, `porf_arr_new` 0.8%.

### Where the gap is, measured on both sides (2026-12-11 evening)

Alternating rounds, load ~3–5, all builds on the high heap (`PORF_HEAP_HIGH`; same checksum, ~2.4% under the plain
typed build):

| build | ms a step | behind Chrome |
|---|---|---|
| high heap (best sound) | 19.52 | 19% |
| + `TJ_HIGH_TRUST` (one-shift decode, unchecked) | 19.16 | 17% |
| + `TJ_TRUST` (field type bytes believed) | 19.15 | 17% |
| every check off (`tjp`, sizing only) | 17.67 | 8% |
| Chrome 158 | 16.39 | |

One check kind off at a time (medians of six): element refs 2.6%, field types 0.9%, shape validators 1.0%, bounds
1.1%, boundary unboxing 0%, decode trust 1.8%, type trust 1.9%. They add up to the 9.5% of all off: no single check
dominates. Without any check porth runs fewer instructions than V8 (170 M a step against 182 M) and is still 8% slower.

Not it: `TJ_VALS16` on chained reads (+1.1%), fusing each validation with its values block (`TJ_OKVB`, −0.5%, noise),
hoisting `constraint.numContactPoints` and `.contactPoints` out of the solver's contact loops by hand (−0.5%, noise),
the user-interactive QoS class (none), code size (the check-free solver is as large; the hot part is ~11 KB).

**Per line, against Chrome.** A CPU profile from Chrome over DevTools (`hl/t/cdpprof.mjs`, line ticks per function) and
porth's samples mapped to crashcat's lines (`TJ_JSLINES=crashcat.js` writes `#line` before each statement; build with
`PFLAGS=--symbols` and `-gline-tables-only`; `hl/t/jslines.py` reads them back through `atos -i`). The velocity solver:
Chrome 5.35 ms a step, porth 6.9. Its blocks: friction clamp +0.41 ms, the normal loop's jv and lambda +0.35, loading
the velocities +0.29, the rest +0.19, others within ±0.16. Spread over the code, not one spot; the solver holds about
half of the gap, the rest is spread over the other functions.

### Checks counted, static data moved up, the gap by function (2026-12-11, late)

`-DTJ_CKCOUNT` counts each check kind (steps 150–300): 15.9 M a step. Bounds 5.6 M, reference decodes 4.2 M, object
field references 2.2 M, field type bytes 1.5 M, shapes 0.9 M, boundary values 0.6 M, element references 0.55 M.
`-DTJ_LINECOUNT` with `TJ_JSLINES` counts the bounds-checking calls per crashcat line: 6 M a step over hundreds of lines,
the busiest (`constraint.contactPoints[i]` in the normal loop) 1.3%. Nothing to hoist by hand.

`PORF_STATIC_HIGH` (private porffor, with `PORF_HEAP_HIGH`) lays the static data out from 2^30 as well, so every
reference but null is in [2^30, 2^31) and decodes in one shift with no test. Same checksum, 7% fewer instructions
(214.6 M → 200.5 M a step), and no time saved beyond ~1%: the solver waits on its chains, not on instruction count.

`Math.max`/`Math.min` are now one `fmax`/`fmin` (`__builtin_elementwise_maximum`, IEEE 754-2019: NaN in, NaN out; −0
below +0, as JavaScript). Same checksum; ~1.5% in one noisy run.

Ruled out: the bump allocator (`--porffor=--no-gc`, objects in allocation order like V8's young generation) is slower,
21.01 against 20.59 ms, so the size-class pages aren't costing locality; the M1 baseline CPU model is already right.

**By function, all checks off against Chrome** (ms a step, the check-free build's samples against Chrome's CPU
profile): the velocity solver +1.07, `addContactConstraint` +0.69 (with what it inlines), `updateWorld` +0.56,
`findCollidingPairs` +0.43, `gjkClosestPoints` +0.42, `manifoldBetweenTwoFaces` +0.37, the position solver +0.36.
`updateWorld` was refused (a local null until it holds an array): `TJ_NARR` adds nullable arrays (0u/1u as null and
undefined, checked where training saw only arrays), and it is typed now: 1.2% fewer instructions, same checksum.
crashcat's `jsin`/`jcos` (trig.js, its own fdlibm kernels) run untyped, 0.28 ms, and allocate a pair each call.

Timed on a quiet machine (7 alternating rounds, medians): static-high 19.28, `updateWorld` typed 18.85–18.92, Chrome
17.11–17.18 ms. `PORF_PAIRS` (private porffor, `compiler/pairs.js`) inlines a module-local function that only returns
`[a, b]` at sites that destructure it at once, so crashcat's `reduce` in trig.js makes no array: 2.4% fewer
instructions (198.4 M → 193.5 M), 18.78 ms, within noise of 18.85. Same checksum throughout. 9% behind Chrome.

Of the functions furthest behind, all but `collideShapeVsShape` (a function value from nested `Map`s, 0.08 ms) and
`getSupportingFace` (never seen by training, probably inlined) are typed. The rest is in how the typed code runs.

### Alias types and PGO (2026-12-12, night)

Same quiet run, medians: `tjq` 18.69, `tjy` 18.48, PGO 19.29, Chrome 17.10 ms. 8.1% behind.

`tjy` adds `-DTJ_ETBAA` (array entries read and written as `unsigned long`, not `u64`, so an element store no longer
forces a field reference to be reloaded) and `-DTJ_TBTBAA` (type bytes read as `porf_tb8` rather than `char`; porffor's
own `char` stores still reach them). 1.1% fewer instructions and 1.1% faster, same checksum. TJ_ETBAA leans on porffor's
element writes in typed code (three `porf_arr_set`) staying behind a call.

PGO on macOS (`PORTH_PGO_GEN` with `~/.cache/porth/tools/llvm-pgo-22.1.8-macos`): zig's Mach-O linker leaves every data
record's relative counter pointer off by one constant (76.7 MB here), so `llvm-profdata` rejects the raw profile.
Moving the header's counters delta by the smallest offset (`hl/t/fixprof.py`) makes it merge, as `tj/fixprof.py`
(above) did. The build using it: same checksum, 3% more instructions, 4% slower; with the earlier ~0.6%, PGO does not
close this gap.

### Against V8 in Node (2026-12-12, night)

Same quiet run, medians: porth `tjy` 18.97, Node 26 (V8 14.6) 23.11, Chrome 158 16.84 ms. Porth is 18% faster than
V8 in Node (as measured on 12-11, above); Chrome's V8 is 27% faster than Node's on the same code. V8 in Node retires 180.4 M instructions a step
against porth's 190.7 M, and both spend ~67 M cycles a step. What Chrome has over Node here (a newer V8, pointer
compression halving every reference) is the measure for what is left.
Porth's own overhead in a step is small: collector and allocation 1.3%, builtins 1.6%.

### Chrome against Node is pointer compression, and porth's gap is stalls (2026-12-12, night)

`d8` from V8's official builds (`chromium-v8/official/canary/v8-mac-arm64-rel-<version>.zip`, the bench bundled by
esbuild with `process.env` defined): V8 16.1 16.4–16.6 ms a step, V8 14.6.202 (node 26's own V8) 17.2–18.2, node
20.9–23. Same V8 as node, Chrome's speed: what node lacks is the build (`d8` and Chrome: pointer compression and the
sandbox; node: neither), not a newer compiler. After a full collection V8's live heap is 19.6 MB in `d8` and 33.5 MB in
node. Porth's (`PORF_GC_CENSUS`): 23 MB. Porth is not the bloated one.

Instructions and cycles a step (`/usr/bin/time -l`, 300 minus 150 steps): `d8` 14.6 201.9 M instructions in 56.2 M
cycles (3.59 a cycle), porth `tjy` 190.7 M in 66.5 M (2.87). V8 does more work and finishes first.

Instruments' CPU Counters (`xctrace record --template 'CPU Counters'`, `hl/t/topdown.py` over its per-process table):
the processing bottleneck (the instruction window full: memory delays, too little parallelism) is 0.99 for porth against
0.80 for `d8`; delivery 0.04 against 0.09, discarded 0.26 against 0.37, useful 0.89 against 0.97. Porth loses its time
in the back end. Code size, layout, branches and inlining (delivery, discarded) are not it, which is why PGO and the
inlining flags never paid. What would: shorter load chains and better data locality in the typed code. Splitting
processing into memory and execution needs Instruments' guided mode (a template made in the app).

**The reference decode is off the critical path.** `-DTJ_DREF_SLOW` (sizing only) adds one cycle to each of the 4.2 M
decodes a step: up to 6% if every one were on a chain. Measured: +0.4% on the median, +1.1% on the best round (load rose
mid-run). Decoding a field reference in one load (a heap at [2^28, 2^29) and a biased base pointer would allow it)
would save under 1%. The back-end stalls are elsewhere; finding them needs Instruments' guided processing mode.

**L1 data-cache misses, counted.** The CPU Counters template's guided mode switched to `l1d_miss_sampling` (its
configuration is JSON inside the template's keyed archive: `selectedCountingMode.countingMode`; `hl/t/l1d.tracetemplate`
is the edited copy) counts L1D load and store misses and L1D TLB misses per process. Per step: `d8` 4.4 M load misses,
porth's check-free build 4.3 M, the sound build 5.1 M. Porth's data layout misses no more than V8's; the checks add
~0.8 M, spread over every kind (one kind off at a time: 4.7–5.2 M, under load). The check-free build still spends ~5%
more cycles than `d8` on the same misses. The template records no sampled addresses, so misses are not placed by
function.

### The checks are now the gap (2026-12-12, early morning)

Quiet machine, 7 alternating rounds, medians: sound `tjy` 18.44 ms, all checks off (`tjz`) 17.03; earlier in the night
`d8` 17.5 and Chrome 16.7–17.5 in the quiet rounds. The check-free build is at V8's speed: what is left is the checks,
33 M instructions a step (190.8 M against 157.4 M). One kind off at a time: element reads (`TJ_PROVED_E`: object
references and the number test of `tj_enum`) −2.3%, bounds −2.2%, shape validators −0.7%, field types −0.5%, boundary
unboxing and type trust 0. Misses do not explain them (4.5–4.9 M L1D load misses a step with or without); they cost
issue bandwidth: 62 M cycles a step against 58 M.

`TJ_RANGE_CALLS` (tj.mjs) lets a loop with calls keep its hoisted capacity check when no function it reaches stores the
array's field, the bound or a module variable it names (each top-level function's stores, closed over what it calls;
anything unresolved counts as storing everything; a capacity never shrinks). 23 → 32 hoisted checks, but crashcat's
contact loops run ≤ 4 times, so one check before the loop costs about what it saves: neutral. With `TJ_OKVB` as well
(`tjk2`): 18.39 against 18.56 (9 rounds), within noise. V8's own per-element map checks are 3–4 instructions; porth's
element reference check plus validator is ~17.

Two smaller check costs, both sound and same checksum, both under 0.2% of instructions:

- `TJ_VFLAG` (tj.mjs validators; the private porffor's `__Porffor_object_*` builtins set bit 7 of header byte 4 wherever
  a shaped object's values move apart from its header, sticky): the validator tests shape and flag in one 32-bit load
  and takes o + 16 without loading the values pointer. `TJ_VFLAG_VERIFY` checked the pointer anyway through a whole
  run: never apart when the flag is clear. 189.5 M against 189.3 M: mask and shift cost what the second load saved.
- `TJ_EREF1` (tj-runtime.h `TJ_TAG`): pattern and type byte of an element reference in one shift and compare (4
  instructions instead of 9 in isolation). −0.2 M a step: LLVM had already merged most of them.

Only 18 element reads in the typed code use a literal index (porffor's arrays start at capacity 4 and never shrink, so
those could drop the capacity check); the 5.6 M bounds checks are loop indices.

Timed (9 alternating rounds, load 2.6–3.4, medians): `tjy` 18.83, `TJ_VFLAG` 18.44, `TJ_EREF1` 18.44, `TJ_DEFERB`
18.71, Chrome 16.99 ms. Both of the first two take ~2% though neither cuts instructions: fewer loads and shorter
compare chains, not fewer instructions. Both together (`tjve`) led `tjy` in every round of two runs too loaded to quote
(load 5–10). Best sound standing: ~8.5% behind Chrome.

**The array guards are most of the check instructions.** `tj_neednum` and `tj_needl` (numbers-only flag and length,
re-run after every call) are 19.5 M of the ~32 M a step: without them (`TJ_NOGUARD`, sizing only) 169.5 M against
189.0 M. GJK runs 138 of them, mostly on module scratch vectors (`_w`, `_p`, `_q`) after each `getSupport` call.

`TJ_PIN` (tj.mjs and tj-runtime.h, with the private porffor) tried V8's answer, a code dependency. A module constant's
array is tested once at function entry and pinned (bit 1 of its underlying word). Porffor moves a pin epoch (a word in the
padding before the static data) whenever a pinned array loses its numbers bit (`PORF_ARR_NOT_NUMS`, and a new
`__Porffor_array_notNums` intrinsic at the builtins' four sites) or shrinks (`porf_arr_set_len`). Each former guard site
compares the epoch with the one entered with, its own guards on the cold path, so a broken pin or a failed entry test
falls back to today's checks. Same checksum. Counted (`-DTJ_PINSTAT`, whole run): 19.5 M entries, 1 failed; 210 M sites,
1 cold. It works, and does not pay: 192.3 M against 189.1 M. A site's load, compare and branch cost what the guards there
did, the entry tests cost more in the small hot functions, and the guards that matter are on parameters and field arrays
(`closestPoint.point`, read again after each call), which a pin on a binding cannot cover. A sticky dirty flag first
(205.6 M): pooled module arrays shrink legitimately, so one flag set every site cold.

Under load 4–5 (9 alternating rounds, medians): `tjy` 21.76, `tjve` (`TJ_VFLAG` + `TJ_EREF1`) 20.57, `tjve` with
`narrowphase`, `clipPolyVsPoly` and `getContactsFromCache` forced inline (`TJ_ALWAYS_INLINE`) 20.23, Chrome 19.94 ms.
The order holds over three loaded runs; load slows Chrome more than porth, so the 1.5% is not a parity figure. A quiet
run is still owed.
Again under load 4–6 (9 rounds, medians): `tjy` 20.63, `tjve` 20.71, forced inline 19.84, Chrome 19.68 ms (0.8%).
`tjve` and `tjy` swap places between loaded runs; the forced inlining leads both in each.
Quieter (load 3.7 → 2.5, 9 rounds, medians): forced inline 19.01, the same with `createTriangle_1`, `findEdge_1`,
`update_11`, `pruneContactPoints`, `dot_1` and `collideConvexVsPlane` forced inline too 18.99, Chrome 18.17 ms: 4.5%
behind. The 0.8% under heavier load was load slowing Chrome; the six further functions add nothing.
`TJ_PIN_LOOPS` (pins only in functions with a loop; elsewhere sites keep their guards, no entry test): 189.3 M against
188.1 M; timed (load 3–5) 18.71 vs 19.35 in 9 rounds, then 19.13 vs 19.20 in 11 (Chrome 18.39): neutral. Standing:
4–4.5% behind Chrome.

### The array guards are the gap, and a length floor halves them (2026-12-12, midday)

Timed (11 rounds, load 3–4, medians): every array guard off (`TJ_NOGUARD`, sizing only) 17.79 ms against 19.58 for the
same build with them, Chrome 18.20: without `tj_neednum`/`tj_needl` porth is ahead of Chrome. Most need index 2 (389 of
~480 sites: vec3s) or 3 (25: quaternions).

`TJ_LFLOOR` (tj-runtime.h, with the private porffor): bits 1 and 2 of an array's underlying word mean numbers only and
at least 3 (4) long. Porffor clears them wherever it clears the numbers bit (`PORF_ARR_NOT_NUMS`, the builtins' four
sites through `__Porffor_array_notNums`) and when `porf_arr_set_len` goes below 3 (4); a new underlying object clears
them with the rest. A guard for index ≤ 3 tests one bit; the full guard, out of line, sets them when it passes. Same
checksum; 181.7 M against 188.2 M a step. Slow calls a step: ~16 K length guards on arrays of objects, ~1.3 K number
guards. Timed (11 rounds, load 3–5): 18.94 against 19.64, Chrome 18.60: 1.8% behind.
On the near-idle machine (15 rounds each): `tjlf` 18.88 against Chrome 18.50 (2.1%), then 19.37 against 18.55 (4.4%);
`tjai` 19.96 in the first. About 3% behind.

Guard executions by index bound (`-DTJ_KSTAT`, whole run): index 2 1,505 M of ~1,900 M, index 3 96 M, 4–15 202 M. A
second floor at 16 would move ~0.35%. Per generated line (`-DTJ_LINECOUNT`) the busiest sites run ~70 K a step each:
spread out, the same local vectors (`normal`, `a`, `out`) guarded again after each call. Keeping their facts across
calls needs the callee to store only numbers, which training types cannot prove for porffor's untyped fallback; the
length half alone leaves the same one-bit test. A guard is now one load and one bit test.

**Check-free is now well ahead of Chrome.** The check-free variant of the current best (`tjlz`: `TJ_PROVED`,
`TJ_NOBOUNDS`, `TJ_NOGUARD` with forced inlining) runs 131.9 M instructions a step against 181.3 M, and 16.23 ms against
Chrome's 17.52 and the sound build's 18.73 (13 rounds, load ~4, tight spreads). The checks cost 15%; what porth emits
otherwise is 7% faster than V8. The sound build is 6.9% behind in this run.
One kind off at a time on `tjlf` (181.3 M a step, all checksums equal): array guards −12.2 M, bounds −11.9 M, shape
validators −8.1 M, element tests −8.0 M, field types −4.7 M, boundary unboxing −1.4 M. One shared argument-free failure
target (`TJ_ONEFAIL`, so neighbouring checks could merge into `ccmp` chains): +0.3 M, LLVM merges none. The busiest
bounds-checked statement (`findCollidingPairs`' six `bounds[nb + k]` reads) runs ~66 K a step: versioning it on one
range check would save ~1.2 M. Parity needs about half of the 49 M; it is spread like the guards were.
`TJ_RANGE_SOFT` (loop versioning: a loop refused only for early exits tests each array's capacity against the bound
without failing, `tj_capok`, and runs an unchecked copy when all hold): 8 loops, 181.8 M against 181.4 M; same checksum,
no gain (the loops run a few times each). `tj_needcf` itself never fails, it grows the capacity; early-exit loops were
refused because the bound may be one the loop never reaches.
`TJ_SCW` (tj.mjs validators): the cache's first entry also kept as the word the validator compares (shape << 16),
starting at `0xFFFF0080`, which no object's masked word equals, so the shift and the shape-0 test go. Same checksum;
179.3 M against 181.4 M; under load ~6 (13 rounds) 20.07 against 20.39, Chrome 19.93.
Sizing call summaries (`TJ_SIZE_SAFECALLS`, unsound: facts about local arrays kept across every call that can't shrink
or store into them): 4 fewer guards (501 against 505), 179.3 M against 178.9 M, so no gain. The guards left don't come
from facts that calls killed: they are first reads of arrays loaded from fields or passed in, which no summary of a
callee removes. Interprocedural summaries are not worth building.
15 rounds at load ~4 with fseventsd at 100% (from the builds): `tjsw` 20.10, `tjlf` 20.13, Chrome 19.92 ms. Every
program ~2 ms slower than on the quiet machine, so Chrome's 0.9% lead isn't the quiet gap (load slows Chrome more);
`TJ_SCW`'s 2.1 M fewer instructions don't show in time.
Parameter guards, the other direction (a callee checking array parameters its caller already checked): counted
(`TJ_COUNT_PARAMS`, `TJ_PCOUNT`), they are 486 M of the run's 1.83 G guard executions (27%), ~1.1 M a step, ~3 M
instructions at best, ~1.8%. Skipping them outright (`TJ_SIZE_PARAMS`) gave +8.3 M instructions, not fewer: a guard's
slow path is what sets an array's floor bits and promotes it to numbers-only, so without the entry guards the guards
further on stay slow. Caller-to-callee specialization would recover at most ~1.8%, not the ~5% gap.
Caller-checked copies (`TJ_KVAR`: a typed callee compiled again with chosen array parameters taken as checked, called
where the caller's facts cover them): no call site qualifies. Of ~900 typed calls passing arrays, the caller has a fact
about none of them: callers pass vectors they never read themselves (`add(out, a, b)` with `a` from a field); the
callee is the first to read. So the parameter guards can only go with knowledge about where the array came from (its
field or allocation), not from the caller.
Run on the user's go-ahead (fseventsd still at 100%, which needs root to stop; load 3.4 rising to 7): 15 rounds,
medians `tjsw` 20.50, `tjlf` 20.48, Chrome 20.32 ms; minimums 20.16, 20.19, 19.27. Everything ~2 ms over the quiet
machine's numbers again. The medians put porth 0.9% behind, the minimums 4.6%; Chrome's rounds spread 19.3–22.0 against
porth's 20.2–21.2, so the median gap is load, not the quiet gap. `TJ_SCW` does not show in time.
ThinLTO (`PORTH_LTO=thin`) doesn't link on macOS either: the same "failed to parse TBD file" as full LTO, 53 errors.
Sizing deoptimization's payoff (`TJ_SIZE_ALLCALLS`, unsound: field-array facts kept across calls too): still 501
guards against 505, 179.3 M against 179.0 M. Facts that calls kill are not where the guards come from, so
deoptimization with dependencies (check once, bail out if a call broke the assumption) would not remove them either:
nearly every guard is the first touch of an array in its function. What would remove first touches is knowing the
array before it is touched, from where it came: no mechanism here does that, V8 included (it checks the map there too).
Base IPC, not the checks, is the gap: the check-free build runs 132 M instructions in 16.2 ms (~2.5 a cycle), Chrome
~182 M in 17.5 (~3.25); the checks' 47 M cost ~2.5 ms (~6 a cycle). Taking the entries pointer off the load chain:
`TJ_ENT_ASSUME` (entries always at a + 16) crashes, crashcat grows arrays it reads; `TJ_ENT_SPEC` (a predicted branch on
`p == a + 16`) 250 M instructions against 179 M, 23.3 ms: the branch at each read stops the pointer's reuse and
hoisting. V8 loads an elements pointer too.
Timed one kind off (load ~4.5, 9 rounds, medians; the kinds' builds on `tjlf`, which times as `tjsw` does): `tjsw`
19.94; array guards off 19.34 (−3.0%), bounds 19.53 (−2.1%), validators 19.54 (−2.0%), element tests 19.56 (−1.9%),
field types 19.73 (−1.1%), boundary 19.97 (0); Chrome 19.58 (flattered by load). In time the guards lead, though each is
a load and a branch.
`TJ_VALGUARD` (every array has room for 4 entries, holes past the length, so reads up to index 3 check their own value
and the k ≤ 3 guards go: 255 of 304 guard sites): same checksum, 234.5 M against 178.9 M, 23.5 ms. A value check per
read costs far more than a header test per array: the read can't go straight to an FP register. Found on the way, in
`tj_setenum_c`: a store more than one past the end cleared only the numbers bit, leaving the floor bits; now `~7u`.
`TJ_PRESERVE` (the guards' slow paths `preserve_all`, so no register moves around their calls; confirmed in the
disassembly): 180.0 M against 179.0 M, 20.13 against 19.97 ms (load ~5.5, 13 rounds). The cold calls' clobbers aren't
what the guards cost.
`TJ_HDR64` (capacity and flags word as one `may_alias` 8-byte load at +8, shared by guards and bounds checks): same
checksum, 179.9 M against 179.0 M, 19.86 against 19.88 ms (load ~6.8; Chrome 19.57). Any store between them ends the
sharing; no gain.
Reordering porffor's array header so the guard and the bounds check share a load needs no build: `TJ_HDR64` already shares it wherever the compiler can, with no change in time.

### Field array guarantee: sized (2026-12-12, evening)

Compiler flags on `tjsw` (same checksum): `-unroll-threshold=1000` 179.1 M, `-falign-loops=64` 180.0 M,
ext-TSP block placement 179.0 M; timed, the last two are noise (20.74, 20.90 against 20.85 ms).

Sizing (`TJ_SIZE_F3`, unsound): arrays read from a field, or from a local set from one, taken as numbers only and 3
long, as a field kind kept by porffor would make them; `TJ_KVAR` passes that to callees. First try +4 M: skipping the
number guard skipped its promotion too, so length guards on those arrays went slow every time (130 M slow calls). With
`TJ_NEEDL_PROMOTE` (the length guard's slow path promotes as well): 176.0 M alone, 175.1 M with copies, against 178.9 M.
Timed (load ~4.5, 11 rounds): `tjsw` 20.85, alone 20.36 (−2.4%), with copies 19.97 (−4.2%), Chrome 21.26 (noisy).
About the gap: worth building soundly.

### Field array guarantee: built (2026-12-12, night)

Sound version (`TJ_NUMS3`, private porffor): class 2 field kinds. porffor's every field store notes the value
(`porf_nums_note`): an array of 3–16 numbers is marked (bits 0–2) and watched (a bitmap, one bit per 8 heap bytes),
anything else marks the shape's slot bad. A watched array losing bit 1 (`PORF_ARR_NOT_NUMS`, a length below 3, a typed
store past the end) aborts once typed code relies on any slot; a slot going bad after it was relied on aborts too.
Typed code registers what it relies on in the validators (`tj_kinds_need` class 2) and drops the guards up to index 2
on such fields and locals set from them; `TJ_KVAR` copies carry it into callees. Fields a soft run saw refused go in
`TJ_NUMS3_SKIP` (contactIndices, bounds, relativeContactPointsOnA/B, edges, queue, positions).

Fixed on the way in porffor: `__Porffor_object_underlying` returned an array's cached word unmasked (with a marks bit
set and no underlying object, an object at address 1); caching the underlying pointer now keeps the marks.

Same checksum, no abort: 176.7 M against 178.9 M; timed (load 4.7 rising to 13, 13 rounds) 20.41 against 20.60 ms
(−0.9%), Chrome 20.80 (noisy). The sizing's 4.2% assumed every field array; the skipped fields keep most of it.
Gotcha: porth's build cache keys a unit on its own source, not an `#include`d PORF_TJ file: rebuild under a new name.
An object element read is now ~12 instructions with its validator (capacity load and compare, entries pointer,
element, tag and non-null test, the validator's one masked compare: `TJ_EREF1`, `TJ_VFLAG`, `TJ_SCW`) against V8's ~9
(elements, length check, Smi test, map check); the 17 against 3–4 noted above is gone. Reads already check only the
capacity: the slots between length and capacity are holes, which fail the tag test.
The skipped fields are worth 1.6 M instructions (sizing with every field 175.1 M, sound with seven skipped 176.7 M), ~0.9%: the sizing's 4.2% in time was mostly load. Widening the guarantee to them is not worth it.

### Parity on medians (2026-12-12, late night)

fseventsd settled on its own around 22:05 and the load fell to ~2.5. Three runs in a row, medians (ms a step):
`tjn3c` 17.86 / 17.69 / 17.64, Chrome 17.97 / 17.80 / 17.88, `tjsw` 18.03 (first run), `tjlf` 18.02 (third). The sound
build is 0.6–1.3% ahead of Chrome on the median of alternating rounds, the measure used throughout this page. Chrome's
rounds are bimodal (16.9–17.4 and 17.6–18.8), so its best round is still faster: 16.75–16.95 against 17.48–17.58.
`tjlf` at 18.02 against Chrome 17.88 also says the morning's "quiet" 7% (18.73 against 17.52) was taken with the
machine still loaded.
**Not confirmed.** 41 alternating rounds right after (load ~2, 22:49–23:07): medians `tjn3c` 17.49, `tjlf` 17.87, Chrome
17.03 (p25 17.43 / 17.79 / 16.80; best 17.33 / 17.69 / 16.48). Chrome ran in its fast mode in 30 of 41 rounds (below
17.5 ms) against about a third of them in the three shorter runs, which is what put its median at 17.8–17.9 there. On
this run the sound build is 2.7% behind. tjn3c's own rounds barely moved (17.49 here, 17.64–17.86 before); Chrome's
bimodality decides a short run's verdict.

### crashcat's own bench scenarios (2026-12-12, night)

crashcat's repo (`github.com/isaac-mason/crashcat`, cloned to the scratchpad's `ccrepo/`) has 12 headless scenarios in
`bench/scenarios/` (box-stacks, pyramid, convex-pile, compound-pile, ten-thousand-boxes, sea-of-static-boxes,
convex-vs-mesh, raycast-mesh, ragdoll-pile, hinge-chain, ccd-cascade, character-terrain), ported from physics
benchmark suites. `ccb/drv.ts` runs one (`SCEN=`, `WINDOWS=`), bundled by esbuild with `crashcat` and `math` aliased
to the 0.0.5 package and `mathcat`. ms a step, 3 windows, node 26 against porth without the typed tier: box-stacks
17.3/60.0, pyramid 11.9/45.5, convex-pile 0.73/4.52, compound-pile 0.89/4.76, ten-thousand-boxes 12.8/36.1,
sea-of-static-boxes 0.073/0.251, convex-vs-mesh 0.85/4.19, raycast-mesh 0.63/1.45, ragdoll-pile 1.03/4.32,
hinge-chain 1.06/5.76, ccd-cascade 0.20/0.95, character-terrain 0.63/3.37.

Checksums differ from node on convex-vs-mesh, raycast-mesh, ccd-cascade and character-terrain. porffor's `Math.exp`,
`Math.tan` and `Math.asin` differ from V8's in the last bits (`sin`, `cos`, `acos`, `atan2`, `sqrt`, `log`, `pow`,
`atan` match; scratchpad `mtest/m.js`); whether those are the cause is not yet checked.

### Scenarios, 2026-12-13 morning (build scn4k, 5-round medians, ms a step)

| Scenario | porth | Chrome | ratio |
|---|---|---|---|
| box-stacks | 12.417 | 12.961 | 0.96 |
| pyramid | 9.809 | 8.803 | 1.11 |
| convex-pile | 0.856 | 0.639 | 1.34 |
| compound-pile | 0.929 | 0.804 | 1.16 |
| ten-thousand-boxes | 10.876 | 9.057 | 1.20 |
| sea-of-static-boxes | 0.082 | 0.058 | 1.41 |
| convex-vs-mesh | 0.814 | 0.744 | 1.09 |
| raycast-mesh | 0.426 | 0.512 | 0.83 |
| ragdoll-pile | 1.112 | 0.917 | 1.21 |
| hinge-chain | 1.284 | 0.989 | 1.30 |
| ccd-cascade | 0.200 | 0.153 | 1.31 |
| character-terrain | 0.581 | 0.540 | 1.08 |

What moved them: class-method calls and `**` (raycast-mesh 0.635 → 0.426), function/Map values and wide calls
(compound-pile's collision dispatch), recording receivers before `?.` in training, inline `pop`, typed sort
comparators with a galloping merge (V8's TimSort made 31k compares on ten-thousand's 9.8k islands; a plain natural
merge sort made ~90k), integer index arithmetic (`nodeIndex * 5 + 1`). Neutral: a once-per-shape kinds scan for
literals of numbers, decoding every index variable from its value. Remaining: solver loops pay four dependent loads per
`obj.field[k]` (porffor's out-of-line values block); sea-of-static-boxes is two 16k-body loops at ~2.6 ns/body vs ~1.8.

### Scenarios, 2026-12-13 late morning

Numeric field stores no longer read the type byte when the field's kind is relied on (every read of the property in
the program saw a number; the shape's kind is checked once per shape, as reads already require): sea-of-static-boxes
0.082 → 0.071 ms (1.41× → 1.22× Chrome). porffor keeps eight type bytes ahead of each group of eight values, so for a
far slot the byte and the value sit on different cache lines; each skipped read is a line not touched.

Sizing builds on the scenarios: with element tests, shape validators and bounds checks off, pyramid is 8.67 ms against
Chrome's 8.80, convex-pile 0.718 (−16%); validators alone ~8% on pyramid, element tests ~7% on convex-pile. Unlike the
cube bench, check-free is still behind Chrome on 7 of 8 scenarios (by 4–24%), so these scenarios also have a codegen
gap beyond the checks. Grouping a statement's `a[x + c]` reads under one bounds and numbers-only check: neutral.

Porffor's field kinds now keep four masks a shape (slots that have held a non-number, non-array, non-object,
non-boolean), so object and boolean field reads rely on the shape's kind as number reads did and skip the type byte;
numeric stores to a field no read saw as anything else skip it too. Against Chrome (5 alternating rounds, medians):
box-stacks 0.94×, sea-of-static-boxes 0.93× (was 1.41×), raycast-mesh 0.82×; pyramid 1.07×, character-terrain 1.05×,
convex-vs-mesh 1.10×, compound-pile 1.12×, ten-thousand-boxes 1.18×, ragdoll-pile 1.19×, hinge-chain 1.28×,
ccd-cascade 1.28×, convex-pile 1.32×.

### Where the scenario gap is (2026-12-13 afternoon)

`d8` runs the scenarios too (`hl/t/d8run.mjs`, the bench bundled with a `process.env` shim; V8's official `d8`).
Instructions a step against V8: hinge-chain 17.5 M against 17.8 M, pyramid 116.7 M against 124.8 M, convex-pile
13.3 M against 11.0 M, ccd-cascade 3.2 M against 2.7 M. Cycles: IPC 4.37 against 5.64 on hinge-chain, 3.83 against
4.50 on pyramid. On most scenarios porth runs no more instructions than V8; it runs them slower.

Instruments' guided modes (templates edited from the CPU Counters one, `ccb/pmu`): on hinge-chain the back end
("processing") takes 0.74 of the bandwidth against V8's 0.52, discarded work 0.13 against 0.08. Discards from memory
ordering are 2.4× V8's and 99% of them come from two stores in `calculateConstraintProperties$6`: a scratch 4×4 is
written and read back by the next call (`add$2`) before the stores complete. Taking the guards out from between them
(module scratch arrays known for their whole length, below) didn't change that. L1D load misses a step are ~25% more
than V8's and data-TLB misses ~65% more, spread over the solver passes' first touches of each constraint and body:
porffor's 8-byte slots and their type bytes against V8's 4-byte compressed fields.

Module scratch arrays (`const _tmp = create()` with `create` returning a literal of 3–16 numbers, 624 of them in
crashcat) are checked and watched once and then known in every typed function: numbers only (porffor's watch) and
their length (a length floor porffor checks when an array shrinks; typed code's inline pop leaves floored arrays to
the builtin). hinge-chain −2%, convex-vs-mesh −2%, the rest flat.

Against Chrome (5 alternating rounds, medians): box-stacks 0.94×, sea-of-static-boxes 0.93×, raycast-mesh 0.81×,
character-terrain 1.02×, pyramid 1.06×, convex-vs-mesh 1.09×, compound-pile 1.12×, ten-thousand-boxes 1.17×,
ragdoll-pile 1.19×, hinge-chain 1.25×, ccd-cascade 1.28×, convex-pile 1.31×.

Further levers, each within ±1% on all twelve scenarios: boolean stores skipping the type byte, porffor's kind marking
gathering its four masks (and only reading them once they hold), module vectors' length known as well as their
numbers (861 guards left, from 945), and the validators' cached shape word loaded once per function (an asm load with
no memory operand). Check-free, convex-pile runs 9.6 M instructions a step against V8's 11.0 M but at IPC 4.16 against
5.48: the checks are ~15% of its gap, base IPC ~14%. The rest of the gap is the back end waiting on memory, which
points at the data layout (porffor's 8-byte slots and type bytes against V8's 4-byte compressed fields), not at more
checks to remove.

Element tests by site (convex-pile, a counting build): the top site was the broadphase's grouped check failing on every
read, `bounds` never carrying porffor's numbers-only flag. With the check promoting the array once (scan, set the
flag; a site whose scan fails stops trying) the loop's share is unchanged (16.7% against 16.6%): it waits on its load
chain and its branches. Each index popped from `_flatStack` is a double turned into an integer on the critical path,
where V8 keeps small integers as such (`PACKED_SMI_ELEMENTS`) and untags with a shift.

What is left needs representation work in porffor, not more checks taken out of typed code:
- objects with 8-byte boxed slots and no separate type bytes (as arrays already are), so a body's hot fields span
  fewer cache lines and a store no longer has a byte to keep;
- arrays that keep small integers as integers, so index chains (BVH nodes, topology, stacks) skip the conversion.

Index conversions (a double checked to be an integer index) cost ~5% on convex-pile and ccd-cascade: the sizing
build with them unchecked runs 0.793 ms against 0.837. Counters stepped by a literal up to 64 now stay i64, and an
integer local's `++`, `--` and `+ - *` with a literal keep an integer form an index uses directly: −2% on convex-pile,
pyramid and ccd-cascade. Arm's `FJCVTZS` (convert and flag exactness in one instruction) through inline asm is slower
everywhere: the asm hides the conversion from the compiler. The hottest conversions left are bases computed from
values read out of arrays (`idx * 6`), which no static rule proves integral.

Against Chrome (5 alternating rounds, medians): raycast-mesh 0.81×, sea-of-static-boxes 0.93×, box-stacks 0.94×,
character-terrain 1.05×, pyramid 1.06×, convex-vs-mesh 1.06×, compound-pile 1.12×, ten-thousand-boxes 1.15×,
ragdoll-pile 1.17×, hinge-chain 1.23×, ccd-cascade 1.25×, convex-pile 1.29×.

The memory-order discards in `calculateConstraintProperties` were placement, not code: a bigger nursery halved them
(0.146 → 0.078 of slots, V8's level) and cut hinge-chain by 4%. Sampled by instruction, 65% sat on two 16-byte stores
into a scratch 4×4 matrix whose storage, a 144-byte slot, straddled a 16 KB page (Apple's VM page); the store at
offset 0x68 split across the two pages. Porffor's size classes now skip any slot that straddles a 16 KB boundary
(classes up to 1 KB whose size doesn't divide 16 KB; at most one slot lost per 16 KB): hinge-chain 1.222 → 1.171 ms,
ragdoll-pile 1.088 → 1.057, the rest unchanged.

Against Chrome after it: raycast-mesh 0.81×, box-stacks 0.92×, sea-of-static-boxes 0.93×, character-terrain 1.03×,
pyramid 1.06×, convex-vs-mesh 1.06×, compound-pile 1.11×, ragdoll-pile 1.14×, ten-thousand-boxes 1.16×,
hinge-chain 1.18×, ccd-cascade 1.26×, convex-pile 1.28×.

Broadphase loop (convex-pile): a third of its samples land where the loop resumes after the AABB test's
misprediction. The test is as unpredictable in V8; what differs is how long the chain from a popped node to that
branch is, since every misprediction waits for it. Porth's ran load → `fmov` to the FP unit → `fcvtzu` → index.
`tj_dix` now builds the index from the double's bits in integer registers (exponent, shift, mantissa; zero inline,
the rest out of line), keeping the exactness test on a predicted side branch: convex-pile −2.3%, the rest flat. The
same for checked `tj_idx` grew callers sixfold (`update$11` 704 → 4173 instructions) and lost everywhere. Making the
six comparisons branchless (bitwise `|` once the group's check passed, forced with an empty asm) left one branch
mispredicting as often: no change, reverted.

Per-function time against Chrome has to be inclusive (the two inline differently: `sPartition` into `buildTree`,
`getSleepTestPoints` into `updateSleepState`). Instruments can't unwind porth; `sample` on a build with frame
pointers can (`hl/t/sincl.py`, `icmp2.py`, `kids.py`). convex-pile, µs a step, porth against Chrome:
collideConvexVsConvex 239 / 191, findCollidingPairs 150 / 114, finalize 46 / 17 (an object and three arrays per
island each step, plus `kindsScan` and GC), updatePositionFromCenterOfMass 73 / 46, velocityIntegrationUpdate 60 / 42.

Object size is not the small scenarios' gap. Objects a third bigger (a padding-only build): ten-thousand-boxes +6.3%,
pyramid +3.3%, convex-pile +1.1%, hinge-chain and ragdoll-pile +0.6%. Slots without type bytes (NaN-boxed as array
entries already are: a 34-field body 384 → 288 bytes) would help the scenarios with thousands of bodies by a few
percent and leave convex-pile, ccd-cascade and hinge-chain where they are.

Against Chrome (5 alternating rounds, medians, desktop busy so both sides ~5% slow): raycast-mesh 0.80×,
box-stacks 0.94×, sea-of-static-boxes 0.97×, pyramid 1.03×, character-terrain 1.03×, convex-vs-mesh 1.05×,
ten-thousand-boxes 1.08×, compound-pile 1.10×, ragdoll-pile 1.13×, hinge-chain 1.17×, ccd-cascade 1.25×,
convex-pile 1.26×.

ccd-cascade, inclusive against Chrome: no single function; the largest porth-only item is crashcat's pool `release`
(a closure, untyped): `indexOf`, `splice(index, 1)` and `push`, 9.4 µs a step, 58% of it in porffor's `splice`
(the result array and the rest-parameter array allocated per call, species lookup, the tail moved). The length-floor
test in `porf_arr_set_len` and typed `pop` now checks the floored arrays' address range before the bitmap: neutral.

`kindsScan` (every object literal) now skips objects whose type bytes match the last settled object of their shape
(up to 8 fields; settled: no object fields, every array field's slot already given up on, so nothing to note; kinds
and those bits only grow). convex-pile −1.4%, ccd-cascade −2.1%, compound-pile −0.9%, ten-thousand-boxes −0.4%.

### Module functions as values (2026-12-13)

Typed code can now pass a module function as a value (`filter.bodyFilter = ignoreSingleBodyChainedBodyFilter`):
render.js defines `TJ_FNREC_<symbol>`, the function's record, ahead of the typed C. That types `getContactsAtPosition`:
character-terrain 0.611 → 0.597 ms (−2.3%, 7 alternating rounds); against Chrome still 0.612 vs 0.596 on a busy desktop.
`getFirstContactForSweep` types too, but training only saw its sweep hit the terrain mesh, and the benchmark hits a box:
the failed assumption aborts (no exits yet), so it stays off the list. Fixed on the way: a field store of a function or
of an array-or-undefined fell through to the number setter (it had never been reached); any other kind now refuses.

### Where time still runs outside typed code (2026-12-13)

Self time on a frame-pointer build, sampled per scenario: 94–97% already runs typed (a typed body clang inlines into
porffor's wrapper shows under the wrapper's `p_` name; no typed entry turned its arguments away, `-DTJ_STATS`). Left:
compound-pile `Map.get` 3.1% (collision dispatch `collideFns.get(a)?.get(b)` per compound child); ccd-cascade ~8% in
builtins and runtime (the pool's `used.splice(index, 1)`, array allocation); hinge-chain 4.2% untyped, mostly three
functions refused over `for (const type in constraintsState.pools)` (a dictionary, keys added at runtime) and the
constraint defs' `getSortFields` arrows; ragdoll-pile 1.8% in porffor's own `Math.cos`/`sin`.

- **Map.get cache.** Each typed `map.get(k)` site keeps its last four (map, key bits) → value, valid while
  `porf_map_epoch` holds; Map construction, set, delete, clear and every collection bump it (a moved or reused
  address must miss). compound-pile 0.993 → 0.939 ms (−5.4%), convex-vs-mesh −0.8%. `-DTJ_NO_MAPC` turns it off.
- **Statement splice.** `arr.splice(a, b)` whose value is unused calls `__Porffor_array_spliceDrop`: the same
  steps and species lookup, without the arrays for the arguments and the (empty) items. ccd-cascade −1%.
  `PORF_NO_SPLICE_DROP=1` turns it off.

Chrome, five alternating rounds (`scn5u`, busy desktop): raycast-mesh 0.80×, box-stacks 0.95×, sea-of-static-boxes
0.98×, convex-vs-mesh 1.02×, character-terrain 1.03×, pyramid 1.04×, compound-pile 1.06×, ten-thousand-boxes 1.09×,
ragdoll-pile 1.13×, hinge-chain 1.17×, convex-pile 1.22×, ccd-cascade 1.22×.

### Collector policy for crashcat's islands (2026-12-14)

`finalize` builds an object and three arrays per island every step (ten-thousand-boxes: ~10k islands, 2.65 MB a step),
and they live until the next step. GC was 0.59 ms a step there (5.9%), all full collections: under 8 MB live the
collector never ran a nursery collection, and above it promoted every survivor (the islands survive one step), and the
promotion limit used the least live size of the last eight full gcs, which during start-up is the tiny early heap
(1.1 MB), so every nursery gc of the growth turned into a full one (`PORF_GC_WHY=1` prints why a full gc is due).

- Nursery collections on small heaps too (`PORF_GC_NO_MINOR_SMALL=1` restores the 8 MB rule): convex-pile −1.1%.
- Aging (`PORF_GC_NO_AGE=1` off): a nursery survivor stays young once (plane 3 of the mark bits), the second time it is
  promoted and its card set (its stores were made while young, without cards); pages holding young blocks stay on the
  touched list. The promotion limit is at least half the last live size. ten-thousand-boxes −1.9%. Checked with
  `PORF_GC_VERIFY_MINOR=1` on all twelve, and with a 256 KB nursery.
- Not taken: nursery collections whatever survives (`PORF_GC_MINOR_ALWAYS`, worse), no full collections at all (1 MB
  nursery, 590 collections, worse). What remains (~0.5 ms a step) is marking the live islands; V8 scavenges in parallel.

Also tried: typing the constraint defs' `getSortFields`/`getIterationOverrides` arrows (retrained just those into
`sc-trained-sep.json`, no other fact changed): neutral; their samples were the sort around them. `spliceDrop` without
the unseen result array: ccd-cascade −0.5%.

Chrome, quiet machine (load ~3, `scn5w`): raycast-mesh 0.80×, sea-of-static-boxes 0.92×, box-stacks 0.93×,
character-terrain 1.02×, pyramid 1.05×, convex-vs-mesh 1.05×, compound-pile 1.08×, ragdoll-pile 1.11×,
ten-thousand-boxes 1.14×, hinge-chain 1.16×, ccd-cascade 1.22×, convex-pile 1.23×.

### Direct calls at the collision dispatch (2026-12-14)

`collideShapes`/`castShapes` look up a function per shape-type pair and call it through a local (`fn(collector, ...)`),
which typed code sent through `porf_call<n>` and a 30-instruction thunk zeroing 352 bytes of stack. `train-callees.mjs`
records which functions each such call reached (all twelve scenarios, `callees` in the facts: 4 dispatch sites, up to
six targets each). Typed code now compares the function's record with each target's (`TJ_FNREC_`) and calls its typed
entry directly, else the generic call (`TJ_NO_DCALL=1` off). compound-pile −5.3%, character-terrain −3.2%,
convex-vs-mesh −1.3%, the rest neutral; all checksums unchanged (`scn6e`, measured interleaved under Spotlight load).

### Method dispatch and the typed sort (2026-12-14)

- Method call sites train too (`train-callees.mjs` wraps the receiver, `__tjm(id, obj, "m").m(...)`, keyed by the
  property's position). `def.solveVelocity(...)`/`def.solvePosition(...)` reach top-level functions that never read
  `this`, now called directly by record: hinge-chain −1.7%. Typed methods (arrows in `constraintDefs`) get records
  too (`TJ_FNREC_M_<name>_<start>`, render.js), tried by name since methods share names: neutral.
- The typed sort (`tj_sort<n>`) was a plain bottom-up merge, n log n comparisons on every call. crashcat sorts its
  constraint ids each step, already in order, where V8's TimSort makes n − 1. A first pass now returns when the array is
  in order, and a merge whose halves already meet in order is a copy: hinge-chain −4.3%, ragdoll-pile −2.1%
  (`sortConstraintIds` was 55 µs a step against Chrome's 9.5). porffor's own sort already finds runs.

### Integer index math in EPA (2026-12-14, neutral)

`findEdge$1` and the EPA helpers index plain arrays with `curStackPos * STACK_STRIDE + k`, which stayed in doubles:
the constant is a module global, and an integer local (`i64`) gave no index form. Module integer constants are now read
as literals (180 reads of 45 constants; `TJ_NO_CFOLD`), and an integer local feeds index arithmetic (`tj_ixi`,
`TJ_NO_IXINT`). Both neutral within 0.5% on convex-pile, ccd-cascade and convex-vs-mesh: the EPA gap to Chrome
(addPoint 52 vs 30 µs a step, findEdge 26 vs 10.5) is not its index arithmetic.

Chrome, Spotlight indexing (load ~30, interleaved, `scn6h`): raycast-mesh 0.85×, box-stacks 0.93×,
sea-of-static-boxes 0.95×, character-terrain 1.00×, compound-pile 1.01×, pyramid 1.01×, ragdoll-pile 1.09×,
hinge-chain 1.10×, convex-vs-mesh 1.11×, ten-thousand-boxes 1.11×, ccd-cascade 1.20×, convex-pile 1.22×.

### A larger nursery (2026-12-14)

ten-thousand-boxes' `finalize` is 1.43 ms a step against Chrome's 0.78; a third of that is the nursery collections its
island allocations trigger. Each nursery collection marks what lives at that moment, about one step's islands however
large the nursery is, so a larger one means fewer of them. With 8 MB or more live, the nursery may now grow to 64 MB
(was 32) while collections come less than 100 ms apart (was 50; `PORF_GC_NURSERY_CAP32=1` restores both).
ten-thousand-boxes −1.6% at the default (a fixed 64 MB nursery: −4.6%, GC 0.58 → 0.13 ms a step), others neutral.
Card scanning is now most of a nursery collection (29.6 of 36.6 ms over 220 steps).

Also neutral: four stores in place of `memset_pattern16` for an empty array's hole fill.

The nursery's growth window is 250 ms once 8 MB is live, so ten-thousand-boxes' reaches 64 MB: another −2.4%.
A chain of number comparisons whose reads one group check covers (the broadphase's AABB overlap test) is one
condition when the check passed (`TJ_NO_BLESS`); clang vectorises four of the six: −0.5% on the broadphase scenarios.

Chrome, quiet (load ~3, `scn6n`): raycast-mesh 0.84×, sea-of-static-boxes 0.93×, box-stacks 0.94×, compound-pile 1.00×,
character-terrain 1.00×, pyramid 1.01×, ten-thousand-boxes 1.01×, ragdoll-pile 1.08×, convex-vs-mesh 1.08×,
hinge-chain 1.10×, convex-pile 1.20×, ccd-cascade 1.24×.

### Collector resets and method receivers (2026-12-14)

crashcat's collectors and visitors clear their fields in a `reset()` method once per body pair; untyped, those stores
went through porffor's `object_set_ic` (184 µs a step in pyramid). `reset` methods trained (merged into the facts, no
old fact changed) and added to the methods typed: pyramid −2.8%, ccd-cascade −1.6%. Direct calls to typed methods now
pass the receiver as `this` (only arrows need a `this` they never read; `TJ_NO_MTHIS`): pyramid −1.2%,
ten-thousand-boxes −0.9%, others neutral. Also tried: `TJ_OKVB` and `TJ_FJCVT` index conversion, 3–7% slower.

### Where the remaining gap is, and a sketch for small-integer elements (2026-12-14)

Per-function comparisons with Chrome (pyramid, ragdoll-pile, ccd-cascade, convex-pile, ten-thousand-boxes) leave no
single untyped or runtime piece: the gap is typed numeric code running 30–60% slower than V8's across collision, EPA,
the broadphase and integration. Ruled out: crashcat's deterministic `jsin`/`jcos` (porth 17 µs a step against Chrome's
24 in ragdoll-pile), the warm start (equal), field reads (one load once the values block is hoisted), `-O3`/native CPU
(already), `TJ_NO_DIXBITS` (1–2% slower), `TJ_OKVB` with `TJ_FJCVT` (3–7% slower).

The broadphase (`findCollidingPairs`, `intersectAABBFatLeaves`, the pair visitor's intrusive lists) is the gap common
to ragdoll-pile, convex-pile, ten-thousand-boxes and hinge-chain: plain arrays of small integers used as indices. V8
keeps those as Smi elements, an index after a shift; porffor keeps f64 bits, so every such read is a type check and a
double-to-index decode.

Sketch: an inline small-integer number in an element slot, as small bigints already are (`1 << 42` under
`JV_PATTERN`): another flag bit, the i32 in the low word. `porf_unpack` decodes it, so porffor's generic paths need no
other change; the typed tier writes it where the value is a known integer (an index or an int local) and reads it as
an index with one compare. Every place that takes "a number" to mean raw f64 bits must learn the tag first: the typed
runtime's element checks and numbers-only array bits (24 sites in `tj-runtime.h`) and the C runtime (81 in render.js).
Expected payoff: the broadphase loops perhaps 20–30% faster, 2–3% on the scenarios behind; convex-pile and ccd-cascade,
whose gaps are mostly EPA and collision, would stay behind.

Upper bound for small-integer elements, measured before building them: `TJ_SIZE_DIX` (index conversion unchecked, one
`fcvtzu`) is 1–4% *slower* than the bit decode on convex-pile, ragdoll-pile, ten-thousand-boxes, hinge-chain and
ccd-cascade. Index decoding is not what the broadphase loses to V8; the int-tag project is not worth its risk. The
tag would also need no new bit: `JV_PATTERN | (number << 43) | u32` already decodes as that number in `porf_unpack`
and in porffor's speculative element reads (non-negative values only).

Chrome, Spotlight indexing (load ~16, interleaved, `scn6q`): raycast-mesh 0.82×, box-stacks 0.90×, pyramid 0.93×,
character-terrain 0.97×, compound-pile 0.97×, sea-of-static-boxes 1.00×, ten-thousand-boxes 1.03×,
convex-vs-mesh 1.04×, ragdoll-pile 1.07×, hinge-chain 1.11×, convex-pile 1.19×, ccd-cascade 1.20×.

### Chrome's own counters on convex-pile (2026-12-17)

Quiet machine, 7 interleaved rounds: convex-pile Chrome 0.640, porth `sc-new6` 0.764 ms a step (1.19×); ccd-cascade
0.169 against 0.202 (1.20×). Inclusive time shares by function agree with Chrome's to within a point everywhere: no
function carries the gap. Chrome's renderer counted with `proc_pid_rusage` over its process tree (`hl/t/scrus.mjs`,
30 windows minus 10): 11.3 M instructions in 2.36 M cycles a step (4.8 a cycle); porth 12.3 M in 2.80 M (4.4); node 26
12.4 M in 2.73 M. Chrome does 8% fewer instructions and gets 8% more done a cycle; the checks and the back-end stalls
described above are still the whole gap.

### The cube heap as it grows (2026-12-14)

The example's physics alone (`hl/t/cn.js`, `cc.js` with `COUNT` from the environment; the typed scenario build, with
`rigidBody.create` left out: its options object has a layout the scenarios never pass). Headless Chrome alternating,
3 rounds each, load ~16 (Spotlight), checksums equal at every count. Median ms a step, porth against Chrome:
200 cubes 2.19 / 2.36 (0.93×), 500 7.29 / 8.56 (0.85×), 1000 21.54 / 22.68 (0.95×), 2000 74.20 / 87.62 (0.85×),
4000 249.52 / 257.64 (0.97×). Both grow alike, a bit faster than n log n. A loaded machine
favours porth (Chrome's helper threads lose most), so the quiet margin will be smaller.

The example's whole frame as it grows (`?count=N`, uncapped, porth `extj7` with `PORTH_BENCH` against Chrome's frame
rate in a 1280×800 window, alternating, 2 rounds, load ~5): 200 cubes 4.25 / 3.26 ms (1.30×), 500 11.8 / 9.9 ms
(1.19×), 1000 30.4 / 39.5 ms (0.77×), 2000 93.7 / 113.7 ms (0.82×). Porth's fixed ~1 ms a frame around the physics
(three.js's calls, painting, presenting) decides the small heaps; from about 1000 cubes the physics dominates and
porth leads. The example isn't seeded, so the heaps differ between runs. A build with today's typed settings (`exq`)
fails a length assumption (`tj_needl`, 8) at 200 cubes: the example's training predates the newer options.

**The example retrained.** Two-thirds or more of porth's frame in the example is crashcat, and the example's typed build
(`extj7`) was trained on 12-11 with the physics alone. Training again with today's tools (facts and callees) on a
driver that also runs the debug renderer, varies the step and the count, and removes and adds cubes
(`ex/trn/train.sh`), then building with the scenario build's settings (`exq2`), gives (load ~5, ms a frame, porth
against Chrome): 200 cubes 3.41 / 3.30 (1.03×, was 1.30×), 500 9.43 / 9.15 (1.03×, was 1.19×), 1000 19.9 / 39.5
(0.50×), 2000 66.2 / 114.7 (0.58×). The build with today's settings and the old training stops on a length
assumption at 200 cubes. What's left at small counts is the frame around the physics: page painting is 5–8% of the
main thread (panel text filled from outlines every frame, clip rectangles rasterized as paths). The canvas wait
`cq_drain` showed in one profile but `PORTH_CANVAS_THREAD_STATS` finds none.
