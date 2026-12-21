# Speculation for porffor: fast functions, element kinds, a fallback that resumes

Written 2026-12-07 after `crashcat-speed.md`, for the question it ends on: what porffor would need to run code like
crashcat's as fast as V8. A design, nothing of it built.

## What the measurements say must change

From `crashcat-speed.md`, on the scratch vector pattern (copy two vectors in, subtract, cross, dot):

| | ns |
|---|---|
| porffor today | 51 |
| hand-written C on porffor's layout, every check JS needs, helpers called with jsvals | 28 |
| the same, helpers inlined | 19.6 |
| ... without the hole and number check on reads | 13.0 |
| ... and without the other checks | 11.2 |
| V8 | 5.3 |

And two negatives: trusting every TypeScript type gains 2 to 7%, and making functions bigger (type feedback's copies
inside one function, forced inlining) loses 9 to 22%.

So the work divides into four:

1. **What porffor emits around each operation** (51 → 28): the generic paths inline in the hot function, which make
   it too large for registers. Not type checks: the paths taken when a check fails.
2. **Calls** (28 → 19.6): helpers called with every argument and result as a 16-byte jsval, and too large to inline.
3. **Checks the representation forces** (19.6 → 11): a hole and number test on every element read, capacity and
   length on every store.
4. **What a JIT knows** (11 → 5.3): an element just stored is not loaded again, a check already passed is not
   repeated, a loop's bounds are tested once.

None of them needs a JIT. Each needs the compiler to assume something it cannot prove, check the assumption cheaply,
and have somewhere correct to go when it is wrong. A JIT's "somewhere" is the interpreter, reached by
deoptimization. Porffor's is the code it emits today.

## 1. Element kinds

Arrays get a kind in their header, as V8's elements kinds:

- `PACKED_NUMBER`: every element in `[0, len)` is a number, no holes, `len <= cap`.
- `PACKED`: no holes, any values, `len <= cap`.
- `HOLEY`: what every array is today.

The entries keep their layout. A number is already stored as its own bits; only the guarantee is new. Kinds only go
down (`PACKED_NUMBER` → `PACKED` → `HOLEY`), so a check passed once stays true until something writes the array:

- `porf_arr_set` writing a non-number into `PACKED_NUMBER` lowers it to `PACKED`; writing past `len` (a gap) or past
  `cap` without growing lowers it to `HOLEY`. Both are compares the store already makes. `push` keeps the kind.
- `delete a[i]`, `a.length = n` beyond `len`, and `new Array(n)` give `HOLEY`.
- Literals, `[0, 0, 0]` and `Array.from` of numbers give `PACKED_NUMBER`. Most of crashcat's arrays never leave it.

A read from a `PACKED_NUMBER` array, its kind and the index's bound checked, is a double with no further test.
The kind sits in the header beside `len`, on the cache line the read touches anyway.

With kinds alone, today's code would already drop the hole and number tests wherever the receiver is a known array
(`a[i]` on a parameter called only with arrays, scratch vectors from `create()`). That is the 19.6 → 13 step of the
ladder, without speculation.

## 2. Two functions, not two copies in one

Every hot function gets a **fast version** beside today's **generic version**, as separate C functions:

```c
PORF_CC f64 cross$fast(u32 out, u32 a, u32 b);        // arrays as pointers, numbers as doubles, no jsvals
PORF_CC jsval cross(jsval out, jsval a, jsval b);     // today's code, unchanged
PORF_CC jsval cross$resume(porf_frame* f, int at);    // today's code, entered at statement `at`
```

The fast version assumes (the receiver is a `PACKED_NUMBER` array, this object has the shape its inline cache saw,
this sum is of numbers) and checks each assumption. **It holds no generic path.** A failed check does not
branch to slow code inside the function; it leaves:

```c
if (__builtin_expect(kind(a) != PACKED_NUMBER || len(a) < 3, 0)) return porf_deopt(f, 7);  // statement 7
```

`porf_deopt` boxes the live locals into a frame and calls `cross$resume(frame, 7)`, the generic version, which
continues from the start of statement 7 and returns what the function returns. Because the fast version contains
only straight numeric code and exits, it is small. Small is what birds' type feedback lacked: its copies shared one
function with the generic code, so the C compiler allocated registers across both.

### Where guards go, and why resuming is sound

- **Guards sit at statement starts.** A statement's assumptions are checked before it begins, so a failed guard has
  done nothing of the statement yet, and the generic version runs it from the start. No side effect repeats.
- **Calls end statements.** The fast version is lowered so a call's result lands in a temporary
  (`t = f(x); y = a + t;`). A call is the one place a guard must come after an effect: the callee ran, its result is
  not what was assumed. The resume point is then "after `t` was assigned", with `t` boxed into the frame.
- **The generic version gains entry points**, one per resume point: a `switch (at)` at the top with a `goto` to a
  label before each statement. C allows a `goto` into a loop body. Loop counters and every live local come from the
  frame. A resume point is emitted only where some fast version can leave, so most functions have a handful.
- **Liveness comes from porffor's IR.** It already knows each local's type and its uses. The frame is a fixed array
  of jsvals indexed by local; at a deopt only the live ones are written.

### Which assumptions

Without a profile, assumptions porffor can make on its own:

- Arithmetic operators and comparisons see numbers.
- A computed read `x[i]` with a numeric index sees an `Array`, `PACKED_NUMBER` where the result goes into
  arithmetic, and the index is in bounds.
- A property read sees the shape its inline cache saw first. The guard compares the shape with the cache's entry,
  then reads at the cache's offset, kept in a register for the rest of the region.

With a profile (`PORF_TYPE_PROFILE` extended from property reads to element reads, call targets, kinds and shapes),
the same assumptions are made where the profile confirms them, and left out where a site was seen mixed. A site
seen polymorphic stays generic.

**Functions that keep leaving stop trying.** Each fast version has a counter: past some number of deopts in a time
window, its entry is switched (one flag load at entry) to the generic version for good. A wrong assumption costs a
bounded amount and the program runs as it does today. A program never seen in training stays correct and close to
today's speed.

### What the first version leaves generic

Functions with `try`, generators, `async`, `arguments`, `with`, `eval`, and closures that write captured variables
keep only the generic version. crashcat's hot functions (vector helpers, GJK, EPA, the solver) have none of these.
Extended later.

## 3. Calls between fast versions

A fast version calls fast versions with unboxed arguments, `cross$fast(out, a, b)` with three `u32`s rather than three
jsvals. The caller has already checked what the callee assumes of its parameters, so the callee checks nothing at
entry. Results come back unboxed. A callee that had to leave returns through its resume, which returns a jsval, so
a fast function returning a double has a second exit:

```c
typedef struct { f64 v; u32 left; } f64r;     // left != 0: the call went generic, the jsval is in porf_left
```

and the caller tests `left` (one predicted branch) and leaves to its own resume point after the call. Fast
versions are small enough that clang inlines the helpers (`subtract`, `cross`, `dot`) where today it cannot. This
is where 28 → 19.6 comes from, and with it the forwarding in section 5.

Entry from generic code (a call through a value, a method call, a callback) goes through a **thunk**: it checks
the arguments against the fast version's assumptions and calls it, or calls the generic version. Porffor already
has thunks for calls through values (`porf_thk`), so a fast entry is one more table.

## 4. Integers

Loop counters, `i & 1023`, `size * 3` and indexes are doubles today and converted at every element access
(`porf_sat_u32` and a compare that it was an integer). A range analysis over the fast version (a local initialised
to an integer constant, incremented by one, compared against a length; bitwise results; small products of those)
keeps them in `i32`. Overflow is checked where the analysis cannot bound it and leaves if it happens. No profile
needed.

## 5. What remains V8's: check elimination and forwarding

The last factor of two (11 → 5.3) is the C compiler's own work once the code lets it:

- **Checks once a region.** Inside a fast version with no call between, a kind and length check on an array holds
  until the array is stored to through another name. Porffor's IR knows which locals hold which arrays, so the
  checks for `_p`, `_q`, `_w` hoist to the region's start. A loop over `i < a.length` checks `len` once.
- **Forwarding stores to loads.** `_w[0] = ...` followed by a read of `_w[0]`: clang forwards it only if no other
  store in between can reach the same address. Distinct scratch arrays are, but C cannot know. The region's start
  checks the entries pointers are distinct (one compare per pair, a deopt if not), then hands them to a `static
  inline` helper as `restrict` parameters. clang turns `restrict` parameters into `noalias` and forwards through
  them. This is the speculative step: two arrays can be the same object, and the guard covers that.

What is left after this is register allocation and scheduling, where clang at `-O3` is as good as TurboFan or
better.

## The collector

It scans the stack conservatively, and its candidate addresses are each 32-bit half of a word, mapped to the
block they fall in (render.js, `porf_gc_cons_scan_range`), and it does not move objects. So fast versions can hold
raw `u32` pointers to arrays, objects and entries in registers and on the stack with no root registration. Stores of
references still take the card barrier; stores of numbers into `PACKED_NUMBER` arrays need none.

## Checking it is right

- **A deopt stress mode** (`PORF_DEOPT_STRESS=<n>` at run time): every nth guard fails as if its assumption were
  wrong. Every resume point gets run, and output must equal node's. This tests the part that is hard to get right.
- Porffor's test262 runs and the `examples/.try` programs, with stress at 1 (every guard leaves) and at a random
  rate.
- birds and crashcat compared frame by frame against today's build (`PORTH_DUMP`, seeded).

## Order of work, each step measured

| step | what | measured on | expected |
|---|---|---|---|
| 1 | element kinds; reads of known arrays drop the hole and number tests | micro `physics`, crashcat | the 19.6 → 13 step where receivers are known |
| 2 | fast versions of leaf functions (no calls), static assumptions, resume points, stress mode | `vec3` helpers, `getSupport` | functions a third of their size |
| 3 | fast to fast calls, unboxed signatures, entry thunks | scratch vector benchmark | toward the hand-written 19.6 |
| 4 | integer locals | GJK's `off = size * 3`, loop counters | |
| 5 | region checks and `restrict` forwarding | solver, GJK | toward 11, then V8's 5.3 |
| 6 | profile-driven assumptions | birds | |

Step 1 is useful alone and changes nothing semantically. Step 2 is where it is decided: if a leaf function's fast
version, called from generic code, does not run near the hand-written C, stop there.

## Step 2, first cut: fast leaves (`--fast-leaves`)

Built in `compiler/fastleaf.js` as an AST pass, the narrowest form of step 2: a top-level function that calls nothing
but `Math`, and reads its array parameters only at constant indices, keeps its name with a guard and a fast body over
raw doubles; the original becomes `<name>$gen`, called when the guard fails. The guard checks everything before the
body does anything, so no resume points are needed. The micro test's fallback cases (short `out`, holes, a
Float64Array, aliasing, `-0`, NaN, strings) match node.

- crashcat: 76 functions qualify (mathcat's vec3, quat, mat4 helpers). 949 → 881 M instructions a frame
  (same conditions, with the other three switches), frame 300 the same picture.
- micro `physics`: mat4.multiply 91 → 37 ns, quat.multiply 26 → 15, transformQuat 27 → 17, normalize 19 → 12.5,
  length 8.0 → 5.9 (Chrome 16.6, 4.2, 4.1, 2.0, 1.5).
- One C unit instead of one a module changes nothing, so cross-unit inlining is not what is left. The loops calling
  the helpers are: "dot of two, read in place" calls nothing and takes 14.8 ns against 2.6. Its loop counter goes
  through `porf_to_uint32_call` for `i & 1023` and `porf_cmp_slow` for `i < n`, every element read is a generic
  one. Fast leaves stop at the function boundary, and the next gain is in fast loops: step 4 (integer counters)
  and a guard at the loop head over the arrays the body reads.

Arrays bound to module-level `const`s (scratch arrays such as `_inertiaRotMat`) are accepted as parameters are, but
no further crashcat function qualifies: the next hottest near-leaves (`getInverseInertiaForRotation`,
`calculateInverseEffectiveMass`, `getVelocityAtPointCOM`) all reach an array through a property. Reading one early in
the guard is only sound for an own data property, which an inline cache hit is, but the cache is filled by the slow
read, so the fast path needs a probe that looks up without running a getter (`icProbeOwn`, a new builtin), and reads
whose order matters left in place with a fallback inside the function: the resume points of section 2.

Then built: property paths (`part.r1PlusUxAxis`, `bodyB.motionProperties.gravityFactor`, and `const` locals naming
one), each probed by the guard with `__Porffor_object_icProbeOwn` (an own data property of a shaped object, found
without running anything, the site's inline entry filled) and read before the body; flags (`support.hasTransform`),
bitwise operators and numbers as tests. Getters, inherited properties, `null` paths, strings and non-boolean flags
take the generic function, the test program matching node. crashcat: 88 fast leaves, 828 M instructions a frame
(985 with no switches, 880 before paths), frame 300 the same picture; script 68.4 ms a frame against 79.7 for the
three switches alone (medians of three alternating runs; Chrome 19.3).

What is left is no longer leaves: `solveVelocityConstraintsForIsland` and `gjkClosestPoints` are half the frame's
computation, a loop each, with calls, stores to properties and indexes computed in the loop (`_simplex.y[off + 1]`).
Those need the guards inside the function, with somewhere to continue when one fails: section 2's resume points,
which an AST pass cannot give (no `goto` into a loop), so they belong in render.js.

## What it would cost

- Code: a fast version is a fraction of a generic one, and only functions with at least one assumption worth making
  get one. Resume entry points add labels, not code. Perhaps 1.3 to 1.5 times today's C.
- Build time: in proportion; the split units let a fast version live in its function's unit.
- Behaviour: none, if the resumes are right. That is what the stress mode is for.

## What it would not do

- Beat V8 on code whose types change constantly. Those functions go generic and stay at today's speed.
- Reach V8 on property-heavy code without stable shape ids. A shape guard is a load and a compare against the cache
  entry, not against a constant as in V8. Making shapes of literal and constructor sites deterministic across runs
  would allow constants; that is a separate question.

## Where it would land on crashcat

Not known before step 2 is measured. The hand-written ladder says element kinds, fast calls and inlining reach about
twice V8 on the worst pattern; region checks and forwarding are what could close the rest. Parity with Chrome is
plausible, beating it is not shown. What porth has that V8 lacks (no warm-up, whole-program compilation, clang's
backend) counts for a game's first seconds more than for its steady frame.

## Measured before building: the solver by hand (2026-12-08)

`examples/bench/micro/physics.js`'s solver written in C over porffor's layouts (objects: header, values pointer,
groups of 8 type bytes and 8 doubles; arrays: NaN-boxed entries), zig cc -O3, nanoseconds a constraint:

| | ns | instructions |
|---|---|---|
| inline cache reads as porffor emits them, slow paths joining back | 261 | 3,095 |
| shape compared with a constant, arrays of a packed number kind, slow paths joining back | 188 | 2,063 |
| the same, a failed check leaving the function | 109 | 1,164 |
| the same, the shape compared with the site's cache entry instead of a constant | 109 | 1,162 |
| porth today (measured) | 301-324 | 4,050 |
| V8 (node 22, Chrome 158) | 71-82 | 724 |

What decides it is the leaving: with no slow path joining back, clang keeps what each check proved and hoists the
cache entries out of the loop. Constant shape ids are not needed: once nothing in the function can write a cache
entry, its load is as good as a constant.

## Built: speculative versions (`PORF_SPEC`, render.js)

`PORF_SPEC=all` or names: each such function is rendered twice from the same IR. The version keeps the name; every
cold arm (one calling a builtin or a shared dispatch: a cache miss, a number check's generic path, a string seal,
an element access on anything but an Array, a cache's second entry) becomes a jump to a save block. The block saves
the locals live at the statement the check stood in (the coroutine liveness analysis, per statement) and calls
`<name>_spr`, the generic body with a label before each such statement, entered through a switch. A statement whose
check comes after a call or a store keeps its slow path. The first `PORF_SPEC_WARMUP` (2) calls run the generic copy,
which fills the caches; past `PORF_SPEC_GIVEUP` (1000) deopts the version is given up.

- Correct: the solver-shaped test matches node, with `-DPORF_SPEC_STRESS=n` (a check in n at random leaves as if it
  failed) at several rates, resuming from 74 of its 273 points. crashcat runs with two deopts in 200 frames.
- clang 22 (zig 0.17.1) crashes leaving a statement expression while a struct temporary is live (`(c ? jsval : ({
  goto ...; })).val`): checks are emitted as a scalar guard before the value, `(c || ({ goto ...; 0; }), value)`.
- Not faster yet. The standalone solver (`sl.js`): 4,050 instructions a constraint, 3,312 as a speculative version,
  V8 724. A version whose exits save nothing (`PORF_SPEC_NOSAVE`, a measurement only) is 306 ns against 324; saving
  costs another 8 ns. crashcat: the same instructions a frame (806 M against 807 M).

What the version is left with is the representation, which the hand-written C did not have: each element read checks
the receiver's type, length, capacity, a hole and a boxed value, then the value's type where it is used; each
property read loads the cache entry, the values pointer, the slot's offset, the value and its type byte, and the
cache entries cannot be hoisted while a type byte (a `u8` store, which may alias anything) is written in the loop.
Next, in order: element kinds (section 1), number slots written without their type byte, and locals typed by what the
version has proved.

Element reads made to leave (out of range, a hole, a BigInt) instead of calling `porf_unpack`, and a cache's second
entry and a string builder's read made to leave too: the standalone solver 286 ns against 338 without speculation
(3,320 instructions, 873 cycles a constraint). crashcat, measured in one session on a busy machine (the base build
86.6 ms there, 68.8 ms idle earlier):

| build | M instructions a frame | script a frame |
|---|---|---|
| no speculation | 807 | 86.6 ms |
| the solver speculated | 777 | 79.0-82.0 ms |
| every function speculated | 755 | 75.4 ms |

Frame 300 of the last is byte for byte the base build's. But it took 27 minutes to build (3.6 without) and the
program is 60 MB (32): gjkCastShape alone has 7,081 resume points. Speculating has to be chosen per function, by a
profile or a size bound, before it can be a default.

Where the solver's 3,320 instructions a constraint are now. The contact row's loop body is 394 instructions: a third
compares and branches (each value's type, each object's shape, each array's length and capacity), a quarter loads,
and 21 conversions between doubles and u32 (an object's pointer is a jsval's double, converted at every use). The
hand-written C held the same row's numbers in doubles and its objects in pointers: about a third of the instructions.

Tried and not kept: each inline cache entry read once when the version is entered (`PORF_SPEC_SNAP=1`; a shape and
its offsets stay a valid pair, so a refilled cache does not make the copy wrong). 3,318 instructions against 3,320:
the 246 copies live on the stack, one load a use as before.


Instructions by statement in the contact row's loop: an arithmetic statement is 1 to 5 (clang already folds the
checks of values it has proved numbers, so typing locals would buy little), a property read 7 to 12, an element read
14 to 19. Element reads now test for a number first (`b - 1 < JV_PATTERN - 1`: not a hole, not boxed), the hole and
BigInt checks only on the boxed path: 3,066 instructions a constraint (from 3,320), 271 ns. V8 reads a double
element with a bounds check and a load; what is left between the two is the element's own checks, which only an
array that is known to hold numbers (an element kind kept by every writer) removes.

Chosen functions instead of all of them. A size bound does not work: the hot functions are among the largest
(gjkClosestPoints 4,058 resume points, the solver 1,093, EPA 886; the median function 4). Speculating the eight the
profile names (the solver's three, GJK, EPA, the clipping, `collideConvexVsConvexLocal`, `narrowphase`), with the
element read above, in one session:

| build | M instructions a frame | script a frame | build | program |
|---|---|---|---|---|
| no speculation | 808 | 81.7 ms | about 4 min | 32 MB |
| every function | 755 | 75.4 ms | 27 min | 60 MB |
| eight hot functions | 746 | 75.0 ms | 5.6 min | 34 MB |

Frame 300 the same as the base build's. `PORF_SPEC_MAX` (600 resume points by default) keeps `PORF_SPEC=all` from
the largest functions; a list of names is meant to be given with it raised.

The hand-written ceiling, taken apart: its arrays had an element kind (`K_PACKED_NUM`: no holes, numbers stored raw,
zero included). Without it, each element read checking length, capacity and a number as the generated version
does, it is 136 ns against 114 (about 1,450 instructions a constraint): element kinds are worth a fifth. Even then
the generated version (3,066, 271 ns) does twice its work. Its object elements were read without checks
(`eptr`: a pool's entry taken as a pointer), which the generated code cannot do, but those are 5 reads of some 60.

Where the version's instructions go, by statement (its body runs once a constraint: 3,292 static instructions against
3,320 retired): element reads 34%, property reads 22%, the array and hole checks around element reads 11%,
arithmetic 14%. A `row.r1[k]` was some 30 instructions, the hand-written C's 15: each read of `row.r1` had its own
cache site, so clang could not tell three of them load the same slot. The hand-written C's sites were one per shape
and key. `PORF_SHARE_SITES=1` (codegen.js): reads of one variable's key in a function share a site (a shared entry
costs hits at worst, never correctness). The solver's version 2,645 instructions a constraint (from 3,067), 740
cycles (from 851); the generic code is unchanged by it (4,048). crashcat with the eight hot functions: 728 M
instructions a frame (747 without sharing, 808 with no speculation), frame 300 the same. Wall times on the busy
machine moved by more than the difference.

An element read's bound is `min(length, capacity)` (a length set longer than the array may pass its capacity), one
compare a read where clang computes the bound once an array: the solver's version 2,510 instructions a constraint
(from 2,646), 687 cycles (from 747). crashcat with the eight hot functions, shared sites and this: 725 M instructions
a frame against 808; in three interleaved rounds on a busy machine (load 6) 75.6 ms of script a frame against the
base build's 85.0, 11% less. Scaled to the base build's idle 68.8 ms, about 61 ms against Chrome's 19.3.
Frame 300 the same.

Two of the eight versions were given up within the first thousand frames: `narrowphase` and
`collideConvexVsConvexLocal` left at one check on every call (`-DPORF_SPEC_TRACE` prints each exit). Both were a
method read whose receiver holds the method itself (an object literal's function): the prototype's entry misses every
time, and the version left instead of trying the receiver's own entry. A method read's outer select is now kept
(`specKeep`), so only a full miss leaves. No version is given up in 300 frames (27 exits in all); 713 M instructions
a frame, 71.7 ms of script against the base build's 83.1 in three interleaved rounds (14% less), frame 300 the same.

Speculating the 24 functions the profile names over 0.6% of the main thread (the list in
`porffor-speculation-state` memory; names match as substrings): 671 M instructions a frame, 69.7 ms of script
against the base build's 90.4 and the eight-function build's 76.8 in three interleaved rounds (load 6), 23% less than
the base build. Built in 7.9 minutes, 35 MB. Frame 300 the same; 27 exits in 300 frames, none given up. Scaled to the
base build's idle 68.8 ms, about 53 ms against Chrome's 19.3.

Small versions (a fast body of 2,500 characters or less, `PORF_SPEC_INLINE`) declared `always_inline`, so that
`getSpringBias` and the like inline into the solver again: 667 M instructions a frame against 671, wall times within
the noise. Kept, but it is not where the rest is.

## Whole-program inference, sized (ts2c's idea)

ts2c (andrei-markeev/ts2c) compiles a subset of ES3 to C with structs found by inference; it cannot take crashcat
(numbers are int16, no prototypes, no `Math`), but its idea is what is left between porth and the hand-written C: a
program porth builds is closed (no `eval`, no code loaded later), so what V8 guards at run time can be proved once.

A prototype (`docs/research/infer-prototype.mjs`, porffor's parser, about 600 lines): flow-insensitive, allocation sites
with sets of abstract values for variables, fields and elements; a factory's literal and a small function's body
analysed per call site; rolldown's `__exportAll` namespaces, `Map`, objects filled by computed keys, classes and the
few built-ins crashcat uses modelled; three.js and lil-gui unknown. On the example (main.js, crashcat, crashcat/three,
mathcat: 32 modules, 1,943 functions, 4,834 sites) it runs in 3 seconds. 278 sites escape (reach unknown code).

What the solver reads: the world, its contact and body pools, each contact constraint (47 sites under it) and each
body (25) are reached by nothing unknown, and no object of them is given a field it was not made with. So every
property the solver reads has a layout fixed at compile time. Of their number arrays, most are proved numbers only;
the rest (contact point positions, a body's position, the sleep test spheres) are spoiled by imprecision of the
prototype's own (a vec3 helper analysed with an unknown operand at some call), not by what crashcat does. The body's
`shape` escapes (to the debug renderer).

The arrays still unproved (a contact point's positions, a body's position and centre of mass, the sleep test spheres)
take their unknowns through vec3 helpers (`copy`, `add`) reached from a caller the prototype analyses without a
context. Typed arrays modelled (numbers whatever is stored) and contexts 6 or 8 calls deep (15 s, 3 min) prove nothing
more. A pass would cover these with checks the versions leave at (speculation), the rest with layouts it proves.

## Measured: the solver over typed layouts (2026-12-08)

`sl.js`'s `solve` written in C as a typed compiler could emit it: an object a struct of doubles and references, a
number array `{len, cap, data}` with raw doubles (scratchpad `ty/ty.c`). All variants give node's result bit for bit.
Instructions a constraint, measured in the same run:

| | instructions |
|---|---|
| porth today (speculative, in-bounds stores, const copies) | 2,331 |
| V8 (node 26) | 705 |
| typed, u32 references into linear memory, every element read bounds-checked, every object's shape checked | 671 |
| the same, shapes proved (no shape checks) | 566 |
| the same, no bounds checks either | 362 |
| typed, native pointers, all checks | 601 |
| typed, native pointers, no checks | 304 |

So the layout alone takes porth from 3.3× V8's instruction count to under it, keeping porffor's linear memory and
checking everything. Shape checks cost 105, bounds checks 204: worth proving later, not needed to reach V8.

The inference prototype on `sl.js`: no site escapes, no object is given a field it was not made with, every number
field and every number array proved, as the typed C assumes. Its one `num|undef?` (`tangent1` built from `normal[1]`)
is an element read not proved in bounds, which the bounds check covers.

What makes it a design and not a rewrite: only sites proved closed (reached by no unknown code) get a typed layout,
everything else stays porffor's generic layout. What it needs that porffor lacks: a site's shape as a C struct
(sites with the same fields share one), number arrays with raw doubles and the builtins (`push`, `for…of`, `length`)
over them, and an exit for a failed bounds check (the speculative versions' exit, already built).
