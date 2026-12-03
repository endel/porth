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
