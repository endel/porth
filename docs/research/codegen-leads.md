# Leads in porffor's code generation (2026-12-21)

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

**4. References decoded from doubles.** Walking a list costs 6.4 ns a node with nothing else in the loop: a load of the
values pointer, a floating-point load, then a conversion to an integer. Sized in C: 5.4 ns as emitted, 3.5 with the double
read as integer bits and shifted (needs the heap in [2^31, 2^32), as `PORF_STATIC_HIGH` did for the typed tier), 1.6 with
integer slots inside the object. On crashcat's typed tier the shift was not on the critical path; in a pointer chase it is.
Reaches: lists, trees, and anything of the form `a.b.c`.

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
