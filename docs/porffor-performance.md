# Where porffor's code is slower than a browser's

> About the compiler porth used until 30 December 2026. Upstream has since written a new one; what is slow there, and what to do about it, is in [research/new-compiler-leads.md](research/new-compiler-leads.md).

Measured on 2026-11-28 against Chrome on an M1 Pro, `--release` builds, porffor at `72f584c3` (fork `endel/porffor`, branch `porth`).
porth's own layers (WebGL, WebGPU, the frame loop) are at or near parity; what is left is how fast the compiled JavaScript runs.
A page that does little script per frame already wins (minecraft: 0.10 ms a frame against Chrome's 0.20). One that does a lot loses by the factors below (4000 three.js meshes: 29.5 ms against 4.0).

Each gap is meant to be picked up on its own. Numbers are nanoseconds per operation from `examples/bench/micro/`, the fastest of five runs.

## Working on one

```sh
npm run bench -- micro js three            # both sides; --only native reuses the browser's last figures
npm run bench -- pages webgl-cubes         # a whole page: script ms per frame
PORTH_BENCH_FLAGS='--porffor=--some-flag' npm run bench -- micro js --only native
PORTH_PORFFOR=~/src/porffor npm run bench -- micro js --only native    # another compiler checkout
```

- Results are in `dist/bench/results.json`; copy it aside before a change to compare.
- The C porffor emitted for a build stays in `~/.cache/porth/build/<hash>/units/` (the newest directory). The page's modules are `src_...<file>.c`, the builtins `porf_builtins.c`, shared inline helpers `porf.h`. Reading the loop of a benchmark there is the quickest way to see what an operation costs.
- A profile with names: build with `--release --debug`, run with `PORTH_BENCH=100000`, then `sample <name> 6 -file out.txt`. `sample`'s "Sort by top of stack" mixes in idle worker threads: read the main thread.
- A changed builtin (`compiler/builtins/*.ts`) needs `builtins_precompiled.js` regenerated: `node --experimental-import-text compiler/precompile.js` in the checkout, under two seconds, and from a CRLF checkout too since 2026-12-01 (see `porffor-issues.md`, items 2 and 3). A change in `codegen.js` or `render.js` does not.
- On Windows, a `--debug` build's `PORTH_PROFILE` names callers too: `PORTH_PROFILE_CALLERS=icSlow,object_get` adds a table of who reached the functions named by the first part, through any named by the second.
- Add a benchmark for the case first, in `examples/bench/micro/js.js`: the function gets `n`, does the operation `n` times, and returns a number that depends on the work.

## The gaps, worst first

| | operation | porth | Chrome | |
|---|---|---|---|---|
| 1 | `new` of a class with three fields | 123 | 0.9 | 130x |
| 2 | call with spread arguments | 36 | 0.5 | 71x |
| 3 | `Math.floor`, `Math.min`, `Math.max` (one of each) | 27 | 1.3 | 21x |
| 4 | getter | 31 | 1.6 | 19x |
| 5 | string concatenation | 37 | 2.3 | 16x |
| 6 | method call | 21 | 1.5 | 13x |
| 7 | three property reads and an array read | 12 | 1.1 | 11x |
| 8 | `instanceof` | 26 | 2.9 | 9x |
| 9 | object and array literals | 9 | 0.95 | 9x |
| 10 | `Map.get` with a string key, `WeakMap.get` | 39, 28 | 4.7, 3.9 | 8x, 7x |
| 11 | property read with a number key (`cache[3042]`) | 36 | 7.8 | 4.6x |
| 12 | `forEach` with a closure, closure call | 26, 6 | 5.6, 1.4 | 4.5x |
| 13 | array and typed array reads and writes | 1.3 to 1.9 | 0.6 to 0.9 | 2x |

At parity: a plain function call, `Math.sqrt`/`Math.sin`, `for...of` over an array.

The same suites on a Windows laptop (an RTX 3070 one, 2026-12-01, porth's side only) run 1.3 to 2 times the M1 Pro's figures, in the same order: `new` of a class 152, spread call 55, getter 33, method call 27, three property reads 17, `Map.get` 40, `instanceof` 40. 4000 three.js meshes take 61 ms of script a frame there.

What these add up to in three.js (`micro three`): `Vector3.applyMatrix4` 96 against 2.2, `Matrix4.compose` 143 against 3.7, `Matrix4.multiplyMatrices` 254 against 18, `updateMatrixWorld` over 1000 unmoved objects 554 against 41 per object.

### 1. Constructing a class instance

Seen in the emitted C at the `new Vec(i, 1, 2)` site:

```c
_2363 = p_builtins___Porffor_object_new(3);
(void)p_builtins___Porffor_object_setPrototype(_2363, p_builtins___Porffor_object_get_withHash(ctor, "prototype", hash));
o = p__main_Vec(ctor, _2363, a, b, c);
```

- `prototype` is looked up by hash on the constructor on every `new`, with no cache.
- Constructors are emitted into `porf__main.c`, so the call is into another C unit and cannot be inlined.
- Not yet looked at: what the three `this.x = ...` stores cost on a fresh object (a shape transition each?). An object literal with the same three fields takes 9 ns, so most of the 123 is in the three steps above or in the stores, not in allocation.

Why it matters: three.js allocates little per frame, but startup (the minecraft example's 645 ms to first frame against Chrome's 372) is geometry and vector construction.

### 2. Spread calls

`add3(...args)` becomes `porf_call_dynamic_arr(fn, this, newTarget, array)`: the generic call path, though the callee is a known three-parameter function. Not looked at further.

### 3. `Math.floor`, `Math.min`, `Math.max`

**Done on 2026-12-01**, on the fork's `math-at-the-call` branch (endel/porffor#1), which `vendor/porffor` does not point at yet: `InlineCalls` in `compiler/builtins.js` computes `floor`, `ceil`, `trunc`, `round`, `abs` and `sqrt` at the call, and `min` and `max` of up to four arguments through `porf_math_min`/`porf_math_max`, with `ToNumber` on each argument in order. 47.9 ns became 7.3 on the Windows laptop. `examples/checks/math.js` holds the cases (NaN, the zeros, strings, bigints, spreads, the functions as values). What it was:

```c
_2363 = p_builtins___Math_floor(_2362);          // boxed argument, call into porf_builtins.c
_2371 = porf_alloc(32, 72u);                      // an array for min's arguments, on the heap, every call
porf_arr_set(_2371, 0u, _2364);
porf_arr_set(_2371, 1u, porf_box_num(500.0));
... p_builtins___Math_min(porf_box(_2371, 72))
```

`Math.min` and `Math.max` are variadic builtins, so two numbers are packed into a freshly allocated array. `Math.floor` on a value known to be a number is still a boxed call rather than C's `floor`. `Math.sqrt` and `Math.sin` are at parity, so there is a path that gets this right to copy from.

Probably the cheapest item here: a two- and three-argument case in codegen. three.js uses `Math.min`/`max` in clamps and bounds throughout.

**Then, on 2026-12-01, in the working tree of `vendor/porffor` (not committed, on top of `math-at-the-call`):** `floor`, `ceil` and `trunc` computed at the call were still calls. `render.js` wrote them as C's `floor(x)`. porth builds Windows for baseline x86-64 (`-Dtarget=x86_64-windows-gnu`, so the program starts on any x64 CPU), which has no rounding instruction before SSE4.1, so clang calls MinGW's `floor`. They are `porf_floor`, `porf_ceil` and `porf_trunc` now, in the header. Where SSE4.1 or arm64 make them one instruction they are libm's. Elsewhere, a value under 2^52 is converted to an integer and stepped, and NaN, the infinities and larger values come back as they are, as do integers and -0. `porf_round` uses `porf_floor`. In birds' chunk painter, `floor` and `trunc` were 24% of the time, most of it reached through item 14's `Math.imul`. With that gone first, inlining `floor` bought another 5%.

### 4. Getters, and 6. method calls

A method call is a property read for the function, then an indirect call through `porf_call1`/`porf_thk` thunks (`porf_thk` is 5% of a three.js frame on its own). The callee is never inlined, however small. V8 inlines `v.dot(w)` into the loop; that, not the call itself, is most of the 13x.

Not looked at: whether a call site whose receiver class is known could call the method's C function directly.

### 5. String concatenation

`key + '_' + n` goes through `porf_str_append`/`porf_str_seal` and a number-to-string conversion. Not looked at further. `porf_num_to_str` also shows up in three.js frames, from item 11.

### 7. Property reads

Each read outside `this.x` is a call to `p_builtins___Porffor_object_get_ic` in `porf_builtins.c`. `this.x` is already inlined (`icGet`'s `inline` argument in `compiler/codegen.js`).

**Tried and dropped, 2026-12-02 (Windows):** the four own words two-way associative (a shape whose word another holds
cached in its neighbour, both checked on a read): 4000 three.js meshes 35.5 ms to 36.2, no gain. Conflicts are not
where the reads' time goes. Who reads, in that scene's profile: three.js's `setProgram` 17% of `get_ic`'s time,
`painterSortStable` 13%, `renderObject` 8%, `projectObject` 6.5%; `setProgram`'s reads are mostly `isXxx` flags a
mesh or material lacks.

**Tried and dropped, 2026-12-02 (Windows), at 26.6 ms:** a prototype entry whose holder is further up the chain (a
base class's method, its entry carrying the epoch) served in `get_ic` instead of `get_icSlow`, shaped and dictionary
holders both: `get_icSlow` 5.6% to 4.3% of the frame, `get_ic` 6.3% to 7.7%, the frame unchanged. Then the first
prototype entry checked inline at every read site (direct prototype data, data further up while the epoch holds,
absent keys), `get_ic` called only past it: 26.6 ms to 26.9, a program 20% larger (17.3 MB to 20.8). Most misses in
that scene are `mesh.updateMatrix`, `mesh.onBeforeRender` (Object3D.prototype, two up), `gl.TRIANGLES`,
`gl.drawElements` and the like.

**Tried and dropped:** inlining the cache hit for every read and write. The microbenchmark moved from 12.2 to 10.1 ns, and a three.js scene not at all (29.4 to 29.1 ms), for a binary 15% larger. The call is not where the time goes.

What the loop around the reads does, which is the rest of the cost:

```c
_2321 = porf_cmp(_2361, n);                      // i < n, with n of unknown type
_2365 = porf_jv_is_num(a) && porf_jv_is_num(b) ? porf_box_num(a.val + b.val) : p_builtins___Porffor_add(a, b);
if ((porf_jv_type(s) | 128) == 195) ...          // s += x: s might be a string
if (porf_jv_type(a) == 4 | porf_jv_type(b) == 4) p_builtins___Porffor_bigint_binop(...)   // a * b
```

A value read from a property has no known type, so every operation on it checks for strings and bigints and re-boxes its result. A loop over plain numbers (`function call` above) has none of this and matches Chrome. So the lever is knowing more types: inferring a field's type from its class's constructor, or guessing "number" and falling back.

**Answered on 2026-12-01, on Windows:** the epoch is not it, and neither are absent properties. `icEpoch` stops moving after the first frame, and a read of a property an object lacks costs 10 ns in every shape tried (`property read, absent, ...` in `micro js`, and `object.isSkinnedMesh` on real meshes in `micro three`). In the profile there, `get_ic` itself is 26.6% of the frame and `get_icSlow` 6.6%, reached from `painterSortStable` (25% of it), `updateMatrixWorld` (13%) and `setProgram` (12%).
Counted in `get_ic` for one frame of 4000 cubes, 315 000 reads leave the fast path, 79 a cube: 58% find nothing at the site for the receiver's shape, 17% find the site's word for that shape (one of four, picked by the shape's two low bits) held by another shape, 18% are accessors or found through the epoch, and 8% are data further up the chain than the receiver's own prototype. No read is a full miss: each costs 5 to 20 ns on the real objects. So the site's cache is too small for three.js, four direct-mapped own words and two prototype entries, rather than wrong: more entries, or own words keyed by more of the shape, is the thing to try.

**The question as it stood:** in a profile of `pages webgl-cubes`, property reads are about 27% of the frame, and a third of that is in `__Porffor_object_get_icSlow`, the path taken when the cache misses. The callers are three.js's `painterSortStable` (render list sort), `updateMatrixWorld`, `updateMatrix` and `setProgram`. These read fields of objects that all have the same layout, so they should hit. Ruled out by benchmark: properties made with `Object.defineProperty` (they read at normal speed) and objects of 300 properties (17 ns, slower but cached). Not ruled out: reads of a property that is absent (`a.materialVariant` in the comparator), whose cached "not there" answer depends on a global epoch (`icEpoch`) that something may be bumping every frame.

### 8. `instanceof`

`p_builtins___Porffor_object_instanceof`, a walk of the prototype chain with no cache. Used by porth's own runtime in hot calls, where a field test is cheaper (`runtime/webgpu.js` already avoids it).

### 9. Object and array literals

9 ns against under 1. Chrome's allocation is a pointer bump that escape analysis often removes; not looked at what `Porffor_object_new` and `porf_arr_new` do.

### 10. `Map`, `WeakMap`, `Set`

three.js keeps per-object renderer state in `WeakMap`s (`properties.get(material)`), several lookups per object per frame. 28 to 44 ns each, 4 to 8 times Chrome's. Not looked at.

### 11. Number keys on plain objects

`cache[3042]` converts the number to a string and hashes it (`porf_num_to_str`, then `__Porffor_object_get`). three.js's `WebGLState` keeps its enabled capabilities this way and asks on every state change: `getBindingState`, `enable`, `disable` and `setValue` are the callers of the uncached `__Porffor_object_get` in a frame's profile. Writes are at parity with Chrome (37 against 29), reads are not (36 against 7.8).

### 12. Closures, and 13. array access

`forEach` with a closure costs 26 ns an element against 1.3 for the same loop written with `for...of`. Array and typed array access is within 2x, the smallest gap here: a bounds check and a hole check per read.

### 14. `Math.imul`, in a game's chunk painter

Filed, with the builtin's undefined behaviour for NaN and the infinities, as [CanadaHonk/porffor#500](https://github.com/CanadaHonk/porffor/issues/500).

Found in birds (see `porffor-issues.md`, items 7 to 9), whose island is painted from integer hash noise: `hash2` in `packages/shared/src/noise.ts` is five `Math.imul`s, and `noise2` calls it four times a sample.

**Done on 2026-12-01, in the working tree of `vendor/porffor` (not committed, on top of `math-at-the-call`).** `InlineCalls.__Math_imul` in `compiler/builtins.js` computes a call of two arguments where it is made. It applies `ToNumber` to each argument in order, takes `ToUint32` of each through codegen's `toUint32`, does one wrapping 32-bit multiply, and reads the result signed. `codegen.js` now passes `toUint32` to the inline forms with the other helpers. It knows that `x | 0` and constants are exact already, so the hash's multiplies come out as one instruction each:

```c
_2331 = porf_to_uint32(_2311) * 668265261u;                        // now
_2362 = p_builtins___Math_imul(_2361, porf_box_num(668265261.0));  // before
```

Before, the call went into `porf_builtins.c`, boxed, and was never inlined. The builtin took each operand modulo 2^32 with `trunc` and `floor(x / 4294967296.0) * 4294967296.0`, which on baseline x86-64 is four library calls a multiply. A call with fewer arguments still goes to the builtin.

The edge cases were compared with node in a scratch test, not kept, and matched:

- `Math.imul` of every pair from 0, -0, fractions, 2^31, 2^32, 2^32 + 5, 1e20, 2^53 + 2, NaN and the infinities.
- The hash's own loop.
- `ToNumber` order through `valueOf`, and strings, booleans, `null` and `undefined` as arguments.
- `floor`, `ceil`, `trunc` and `round` of 35 values, among them ±0.5, 2^52 ± 0.5, 2^63, ±`Number.MIN_VALUE` and NaN.

They belong in `examples/checks/math.js`, which still passes as it is (48 checks).

Measured with `packages/client/scripts/porth-paintbench.ts` in birds, which paints four chunks at each level of detail. It runs unchanged under node (`tsx`) and as a porth build, and both sides make the same number of strokes. The porth builds were `--release --debug`, and V8 was node 22.23.2. Milliseconds a chunk:

| | V8 | before | `Math.imul` at the call | and `floor` inline |
|---|---|---|---|---|
| nearest ring (LOD 0) | 386 | 2741 | 1234 | 1166 |
| LOD 1 | 65 | 453 | 201 | 197 |
| LOD 2 | 23 | 149 | 67 | 64 |
| LOD 3 | 11 | 65 | 32 | 30 |
| close-up detail tile | 35 | 361 | 145 | 140 |

Where the time went, `PORTH_PROFILE`'s self time:

| before | | after both | |
|---|---|---|---|
| `__Math_imul` | 22.3% | `hash2` | 23.9% |
| `hash2` | 17.9% | `__Porffor_object_get_ic` | 10.0% |
| `floor` | 14.7% | `noise2` | 7.1% |
| `trunc` | 9.2% | `porf_cmp` | 5.1% |
| `__Porffor_object_get_ic` | 4.5% | `porf_thk` | 4.4% |

What is left of the gap, about 3x:

- `hash2` is straight integer code now and still a quarter of the time. Its callers are in other units, so it is never inlined. It takes five 16-byte `jsval`s by value, and `x | 0` on a parameter of unknown type tests for a bigint first. Inlining small functions across units, or a version of a function for number arguments, is the next thing to try.
- In `get_ic`, a third of the reads come from the painter's `shadeAt` closure and 15% from `h`, which read a context object's fields. That is item 7.

## Outside the compiler

Smaller, and porth's to fix:

- A canvas the window does not show is drawn in full all the same. birds' minimap is a canvas in its HTML HUD. Each frame it is redrawn with several full-size, turned `drawImage`s, composited with `destination-in` and `multiply`. With the island loaded that was about 35% of the main thread, in plutovg (`plutovg_blend` 12%, `composition_source_over` 7%, `plutovg_convert_rgba_to_argb` 6%, `fastMemset` 6%), for pixels nobody sees. `PORTH_DEBUG`'s "2d canvas" figure missed it: it times text and pixel reads, not fills or `drawImage`.
- 2d canvas, on the CPU with plutovg: a four-segment stroke 47 µs against 1.6. `fillText` of twelve characters was 34 µs against 1.8 with the string's outline rasterized on every call; since 2026-12-01 upright text in a plain colour is blended from a cache of glyph coverage (`platform/porth_canvas.c`), 2.7 µs where it was 41 on a Windows laptop. Stroked, rotated, clipped or gradient-filled text still takes plutovg's path.
- WebGL uniform and state calls are 2 to 3 times Chrome's main-thread cost (62 ns for `uniform1f`). Chrome only queues them for another process, so this is not all overhead. A context without error checks (`SDL_GL_CONTEXT_NO_ERROR`) changed nothing.
- Apple's OpenGL takes 20 µs for a `bufferSubData` into a buffer that queued draws still use.
- WebGPU's smallest calls (`setPipeline` 42 ns against 28, `setVertexBuffer` 55 against 32) pay for a property read and a call through the wrapper class.
