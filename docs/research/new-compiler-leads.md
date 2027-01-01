# Leads on the new compiler (31 December 2026)

porth compiles with upstream porffor alpha-32 plus our patches, branch `patches-32` of the fork (109 commits on `1379360f`).
Patches are named by their subjects here, since hashes change with every move to a new upstream release. This is what is slow
there, what is wrong there, and what to do about it, most worthwhile first. Figures: M1 Pro, release builds, hidden, nobody at
the Mac. Pages: evening of 30 December, Chrome's from the 28th. Suites: night of 31 December, Chrome's from the same hour.
"With the branches" is what the leads done so far give, each measured in one go with the state before it.

## Where it stands

Script time a frame:

| page | porth | with the branches | Chrome | typed build of the old compiler |
|---|---|---|---|---|
| crashcat, 1,000 bodies | 20.4 ms | 21.3 to 16.7 ms | 19.0 ms | 20.4 ms |
| webgl-cubes, 4,000 meshes | 5.8 ms | 6.2 to 3.9 ms | 4.2 ms | 4.1 ms |
| webgpu-cubes, 4,000 meshes | 32.8 ms | 34.3 to 31.6 ms | 21.0 ms | 20.5 ms |

Suites, geometric mean of the time against Chrome's; the last column takes the better of `porth` and `our old line` for every row:

| suite | porth | with the branches | plain alpha-32 | our old line | the better of ours |
|---|---|---|---|---|---|
| webgpu | 0.41x | | 0.53x | 0.51x | 0.41x |
| webgl | 0.47x | | 0.55x | 0.46x | 0.45x |
| three | 0.71x | 0.66x | 6.43x | 1.55x | 0.62x |
| canvas2d | 0.73x | | 0.85x | 0.76x | 0.68x |
| kernels-math | 0.74x | 0.74x | 0.72x | 0.65x | 0.52x |
| js | 1.11x | 0.83x | 1.28x | 1.28x | 0.81x |
| physics | 1.25x | 0.74x | 5.34x | 0.85x | 0.80x |
| kernels-data | 1.30x | 0.97x | 2.04x | 1.54x | 1.05x |

So with the branches one page, webgpu-cubes, is behind Chrome. Leads 1 to 3 are about it.

"Our old line" is the fork's own speed work on the old compiler (local branch `setters-30`). It is where most of the leads for the suites
come from: they are what it has and this compiler lacks. The typed column is what `porth build --typed` reached with types recorded in a
training run, that is what these pages cost once every value's type is known.

## Already done, not in the pin

Two local branches of the fork, neither pushed.

**`leads-32`, nineteen commits on `patches-32`.** Passes the kept faults, the generators and, but for its last six commits, the forced collections.
Still to run: test262, the areas, porth's own suites, compile time.

| what | before | after | Chrome |
|---|---|---|---|
| a version of a function for each kind of list: quicksort, a number | 66.6 ns | 14.8 ns | 26.3 ns |
| the same, game of life with a list | 19.1 ns | 3.4 ns | 10.7 ns |
| `f(...list)` reads the list itself | 15.5 ns | 0.9 ns | 0.5 ns |
| spread copy of 16 numbers, an element | 4.65 ns | 1.1 ns | 0.7 ns |
| `try` entered, nothing in it can throw | 10.5 ns | 0.5 ns | 0.6 ns |
| `Map.get`, `Map.set` with a text: its hash is remembered by its address | 22.2, 23.0 ns | 4.8, 7.8 ns | 5.6, 6.5 ns |
| `Set.has` | 21.6 ns | 6.7 ns | 9.7 ns |
| `for (const [ k, v ] of map)` without records or pairs | 16.2 ns | 3.5 ns | 4.0 ns |
| `o[key]`, `o[number]` on objects with a layout | 17.7, 12.4 ns | 9.8, 7.3 ns | 6.2, 7.8 ns |
| push and pop, object literal, class instance: how an M1 hands on a stored value | 2.9, 2.4, 2.7 ns | 1.4, 1.0, 1.3 ns | 2.1, 0.9, 0.9 ns |
| lists that never change their length know it, and have their elements right behind their header: contact solver | 64.3 ns | 34.4 ns | 68.6 ns |
| the same, crashcat's script a frame (room for exactly three numbers gave 3 ms of it, one block for list and elements 1.5) | 21.3 ms | 16.7 ms | 19.0 ms |
| what three.js keeps in its uniforms, materials and geometries stays known: webgl-cubes' script a frame | 6.2 ms | 3.9 ms | 4.2 ms |

The last row came from a handful of places. The biggest was one rule: a read under a name made at run time could be `constructor`, and through that
everything is reached. Such a name is now taken not to be the constructor an object *inherits*, unless the program holds the text `'constructor'` among what the
key can be. Who reads it all the same gets a stand-in that answers `typeof` and comparisons and refuses the rest loudly; `--no-names` switches the rule off.

**`unknown-32`, on top of it,** is about objects nobody knows, for webgpu-cubes (lead 1).

## How the compiler works, in five lines

It runs the program's top level while compiling, then works out over the whole program which class each value can have. An
object whose class stays known has native fields. One that reaches code the compiler can't follow is *given away*: it becomes
*general*, its fields 16-byte values found by name, and everything reachable from it is given away as well. So one leak in a
central place costs a whole page, and a leak closed can gain a factor. `compiler/analyze/index.js` decides that;
`compiler/emit/fallback.js` and `compiler/builtins/_internal_object.ts` are the general code; `compiler/analyze/specialize.js`
makes fast copies of functions that assume something, check it, and leave into a slow copy at the same instruction.

## Working on one

```sh
git worktree add ../porffor-lead patches-32                       # in vendor/porffor
PORTH_PORFFOR=$PWD/../porffor-lead npm run bench -- pages webgl-cubes --only native
PORTH_PORFFOR=$PWD/../porffor-lead npm run bench -- micro physics js --only native
```

- The C of a build is in `~/.cache/porth/build/<hash>/units/`: modules `src_…`, the language's functions `porf_builtins.*.c`,
  the runtime `porf_runtime*.c`, inline helpers `porf.h`. A function's fast copy ends in `Lx0: … return name_slow(0, …)`.
- Build from a copy of the compiler that nobody edits meanwhile.
- **Measure all three pages and all suites after every change of the analysis.** One change to `Math.max(...list)` made
  crashcat 2.3 times slower while the page it was made for got faster.
- **Give every case of a test a class of its own.** With one class for all, a single leak makes everything general and hides the fault.
  `const lose = o => Reflect.get({ v: o }, 'v')` hides a value from the compiler; what must run natively goes into `setTimeout`.
- **Write a generator of random programs for each step, about the thing that changed.** Thousands of general programs and
  test262 missed what a hundred programs about one change found. Run test262 too whenever something new is refused at run time.
- **Run the generators once more with new seeds before a push**, and write one for each fault that turns up. Four faults around names made at run time
  came up on one morning, after 3,000 programs of the same kinds had passed: one new seed showed the first, a generator about it the other three. Nine seeds later another one showed a
  wrong `undefined` in `o.y += 1`.
- **Let someone who didn't write a step attack it.** Four testers with a brief found about 100 faults, most of them silent, that all of the above had missed.
- **Run porth's own suites too** (`npm run test:wpt`, the check pages): the web-platform tests found a fault in awaited `JSON.parse` that nothing else had shown.
- **Build something big that nobody wrote for the compiler.** A game of 1.9 MB (React, Pixi, Colyseus) stopped it at once, and 120 packages
  from npm brought up what no written test had.
- **After a repair, compare which classes lose their layout** (`losses.sh`, before and after). One slip in a repair made a page 23% slower while every test still passed.
- **"Can be anything" never covers a class that is still known.** The flag `O` stands for what was given away. Whatever a known object
  can also give has to be joined beside it; an early return on `r.f & O` was behind several of those faults. And joining a class that was given away gives
  exactly that flag: cutting flags off afterwards (`withFlags(join(…), …)`) leaves nothing of it. Cut first, join then.
- **A fact somebody wasn't told of** is the usual fault of the analysis: a read is worked out, what it rests on changes, and nobody asks it again. When all
  is quiet, `again()` works everything out once more and goes on if anything changes. A build that prints what changed there (`mkfix.py`) names
  the missing link without comparing any output.
- **A repair of one of the language's functions** needs test262's part about it again (`t1.sh`). One of ours lost four tests of `Set` that nothing else noticed.
- **On an M1, look at how a value comes back from memory.** An integer read through the same register it was stored by costs nothing. Through another
  register, or as half of a pair (`ldp`), it costs 7 cycles, a double always 8. Three allocations a loop took 2.5 times as long for that alone. If a small
  loop is slow without reason, look for this in the machine code first, then for calls of `memset_pattern16` and `memcpy`.
- **Compare the C before calling a slower row a regression** (`fnsof.py`, `samepages.sh`). `Vector3.applyMatrix4` takes 4.6 or 10.9 ns with the very same machine
  code. And where the pages' C is the same byte for byte, all that was checked for one state holds for the other.
- **Build a stress copy** (`mkstress.py`: a collection every few allocations, freed memory overwritten) for anything that keeps an address.
- **For a lost layout ask for the first cause, not the loudest** (`roots.sh`, with `ROOT_FUNCS=1`), then once more with the kinds kept that matter (`holes.sh`). Two
  repairs can each bring nothing alone and everything together.
- **Try the gain before writing the proper version:** change the library's source or break a rule in a copy of the compiler (`PATCH=`), and measure.
- **Callers in a profile of a release build are wrong**, it has no frame pointers. `buildsym.sh` makes one that has them. Where the profile is flat, trace one frame instruction by
  instruction (`step/cubes.sh`, then `frame.py`, `cmpf.py`, `groups.py`, `callers.py`, `foot.py`): exact counts for each function, no dialog, no window.
- **Run a new test on the faulty compiler too.** One generator wrote 200 programs that all passed, and none of them contained the call it was about.
- **A method added to one of the compiler's two large classes needs a new name** (`dupes.mjs`). Twice one of ours replaced another silently.
- Profiler, comparison scripts, generators, the kept faults and bisection over the patches are in `porth-experiments/leads/tools/up`.

## The leads

### 1. Objects nobody knows cost less (webgpu-cubes)

- **Seen:** one cube costs 40,000 cycles and 111,000 instructions a frame over all threads, 78,000 of them on the main one. Chrome needs about 17,000 cycles. With 125 to
  4,000 cubes it is always the same, so memory explains a fifth at most. The gap is spread over every phase: bindings 11.5 ms against 7.0, node updates 5.0 against 1.4,
  pipeline checks 3.2 against 1.1, `needsRefresh` 2.8 against 0.4, everything outside `_renderObjectDirect` 6.8 against 2.6. Finding properties is 29% of the main
  thread, calling what was found 24%.
- **Counted, a cube and frame:** 650 objects looked up for several properties at once, 805 uses of what was found, 260 single reads, 330 calls. 86% of the lookups always meet
  one kind of object at their place; nearly half are of `this`, a quarter of parameters.
- **Fewer instructions alone give little.** A cube runs through 156 KB of code in 155 pages, more than the instruction cache keeps: 450 to 760 misses. Whatever is
  done has to make the code smaller as well (`step/foot.py`, `step/layout.py`).
- **Done:** a prototype that changes marks what is remembered of it, instead of being asked at each use. Unknown functions get up to ten arguments as they
  are. What a prototype holds is found without the library.
- **Working, not committed:** the objects of a class get a range of shape numbers fixed while compiling. One comparison then says that `this` is of the class: its fields are at
  known places, its methods, getters and setters are called directly. The guess is right 376 times a cube and wrong once. The frame goes from 34.1 to 31.6 ms.
- **Next:** the same for parameters, results, fields and elements, which are 365 lookups a cube. It needs a guess of the class, and that may be wrong at the cost of a lookup:
  one cheap pass after the analysis that follows `new X` through names, variables and parameters without asking whether it is sound.
- **Then, each good for every program:** `Map.get` and `WeakMap.get` of unknown maps (35 a cube, 157 instructions each), getters of unknown objects called without the library,
  places that meet many kinds (`getUpdateType`), `if (x)` on anything (54 a cube, 14 instructions), entering a method without checking `this` again.
- **Done when** a cube costs the main thread 50,000 instructions or the page is at 21 ms.

### 2. What keeps three.js's nodes unknown (webgpu-cubes)

The other way to the same page: objects that stay known need no guess. It is the larger gain and the longer road.

- **Seen:** 1,087 top-level statements of the page are left for run time instead of being run by the compiler, 784 of them three.js's own, among them all 665 of its
  shader library. They hold functions and nodes nobody can follow afterwards (`left.sh` lists them with the reason of each).
- **Tried:** with a changed three.js and a compiler that takes a few more things at compile time all 665 run there. The page doesn't get faster from that alone, 38.9 to
  38.5 ms: behind it come the next causes, a property stored on what can be a `Map`, which gives away everything the map holds; `this[property]` with names
  from `Object.getOwnPropertyNames(this)`, which can only be own names; `Object.getPrototypeOf` in `getKeys`; `new this.constructor(…)` in `clone()`; methods
  put on `Node.prototype` in a loop.
- **For the start-up code, by what stops it:**
  1. A store or read under a computed key on an object that is known (`heap[i] = heap[j]`) should only concern that object. Today it makes every name uncertain.
  2. `list.map(Number)` marks `Number` and its prototype as changed.
  3. A call whose only unknown is `Math.random()` or `performance.now()` could run with a hole for the result, filled when the program starts (`generateUUID`).
  4. Typed arrays, `Proxy`, `bind`, `Object.freeze` and iterators of Maps can't be made at compile time yet.
  5. Keys that are constant symbols or texts held in a variable are known names.
  6. A plain store can't have made an accessor, only `defineProperty` and its like can.

### 3. Objects that were given away keep their layout

- **Idea:** an object given away keeps its fields at fixed places, each holding any value, and general code finds them through one table a class.
  Then giving away costs a check of the class instead of the layout, for every page. Lead 1's fixed shape numbers are a step there: they say where a field is without a table.
- **Size:** the largest piece of work here. Every helper of the runtime that takes an object has to know the format.

### What is left of webgl-cubes (ahead of Chrome, so optional)

- Getters among the names a read under a run-time name can give (`StructuredUniform.setValue`) put 15 vectors into the general format: `typed_get` could call the getter.
- `Object.defineProperty(this, …)` in the constructors of textures, materials and geometries; `cloneUniforms`' `property.slice()`; printing (`console.warn(message, ...params)`).
- A loop over a list nobody knows guesses a `Uint8Array` and then takes the slow path for every element (`copyArray`, `arraysEqual`: 0.44 ms).

### 4. Short-lived objects and arrays: one for each place, not one each time

- **Seen:** `vec3.create()` with a copy into it takes 6.4 ns against Chrome's 2.5, `[ i, 1, 2 ]` that is read once and dropped 3.8 against 0.9,
  a call with rest arguments 7.9 against 2.0. Chrome doesn't allocate them.
- **Idea:** a list or object that never leaves the function, and is dead when its place is reached again, can be the same one every time. It gets a
  fixed address like a module's own objects, so neither reads nor the functions it is passed to have to change, and clang can keep what it holds in registers
  where everything is written out in place. That is far less work than making variables of its fields, which the old line did (`opened.js`, `unmade.js`: 1.2 ns).
- **First step:** in the emitter, for each literal, follow its uses through phis and through the parameters of known functions: reads and stores at
  fixed places, `length`, comparisons and being returned are fine, anything else isn't. What `create()` returns belongs to the caller, which hands down the address to use.
- **Mind:** functions that can be entered again while it is alive (recursion, callbacks, `await`, `yield`), and loops that keep the last round's.
- **Also:** an array takes two allocations, a 16-byte header and a block for the elements. One bump for both saves a check.

### 5. Calls

- **Closure call 5.8 times Chrome's, rest arguments 3.9, method call 3.3, getter 1.8:** the call isn't written out in place, and the variable a closure
  counts in goes through memory each time.
- **No fast copy at all** for functions with `for…of`, array patterns or `try` (`specialize.js`: `getiter`, `hasTry`). Any of them in a hot function costs it
  everything lead 3 would give.

### 6. What is left of Maps, Sets and keys

- **Seen:** words counted in a Map 2.9 times Chrome's and in an object 2.3, an LRU cache 1.5, `WeakMap.get` 1.7.
- **Why:** a text made anew each round has no remembered hash, so its characters are gone over once for the hash and once to compare. `Map.set` and
  `Set.add` still go through the library: `porf_map_put` is written, but nothing calls it yet. `map.values()` and `map.entries()` still make records.

### 7. Text put together

- **Seen:** `a + '_' + b` takes 16.2 ns against 2.3, a text built a character at a time 17.7 against 4.8.
- **Why:** the second takes 5.1 ns when the same C is compiled as one file. In porth `porf_str_append` is a call into another unit: the text's address becomes
  a double, goes through a stack slot and comes back, then eight builders are searched for the one that holds this text.
- **First step:** in `str_append` (`emit/strings.js`), append in place when the text is the builder used last and both are bytes; call only otherwise.

### 8. Numbers

- `float % float`, `Math.hypot` and collatz's `/ 2` each cost the suite 4 to 6% against our old line, which has all three. Porting them is a day.
- `Array.from(typedArray)` gives a list of unknown content, `[ ...typedArray ]` doesn't: a factor of 3 in both matrix rows. `goneOver` in `analyze/inline.js`
  takes arrays, Maps and Sets, but no typed arrays.
- n-body with instances takes 17.1 ns against 7.6: clang loads fields that the loop has just stored in pairs, which the M1 can't forward (see below).

### 9. Small lists, further

Lists that never change their length are done (see above). Left:

- A vector still takes its class, length, room and element pointer: 16 bytes before the first number. Where every use of a group of lists is direct, 8 would do.
- `fill`, `reverse`, `sort` and `copyWithin` keep a list from it. `for…of` and copies still go through the element pointer.
- A list its constructor makes and nobody replaces could lie inside its object.
- three's `Vector3.applyMatrix4`, `add` and the matrix rows still take twice Chrome's time: see what an M1 does with stored pairs, above.

### 10. crashcat's slow copies

- **Seen:** `solveVelocityConstraintsForIsland` is 38% of the frame, contacts and constraints most of the rest. Two functions run in their slow copies
  all the time: `warmStartVelocityConstraints` (3.5%) and `intersectAABBFatLeaves`. Some check at their start fails every time.
- **First step:** find which one: in the C, count how often each `goto Lx…` of the fast copy is taken.

### 11. Copies of state, `{ ...state, k: v }`

- **Seen:** reducers and stores make a new object from an old one at every step. A name the copy gets after the spread counts as one
  that may be missing, and once such an object is listed (`Object.keys`, `JSON.stringify`, the next spread) its class becomes general.
- **First step:** in the analysis of the spread, names set right after it on every way count as always there.

### 12. Getters and setters of objects that were given away

A getter of a general object is found by name each time it is read. Where no code can put another accessor under that name (`mayAccess(key)` is
false), the one there is can be called directly, as methods are ("emit: call methods of anything directly where one or two have the name").

### 13. Compile time and memory

- **Seen:** crashcat takes 23 s and 1.0 GB in the compiler alone (plain upstream 17 s), the 1.9 MB game about a minute and 1.9 GB. Our patches add
  classes, versions of functions and fast copies, and each is analyzed again whenever something it reads changes.
- **The worst case is a table of functions:** ramda takes 26 s against 3.3. We follow a value that can be any of up to 400 functions, upstream
  up to 100. A call of one is then worked out again for all of them whenever one changes: half of the time goes there. With a limit of 100 it is 13 s.
- **First step:** let all calls of the same large set share one list of arguments and one result, instead of each writing to every function.

### 14. `arguments` as what it is

At run time `arguments` is a list, which is behind the first fault under "Still wrong" below. An object of its own, with a list's layout and
another class number, would answer `Array.isArray`, `JSON.stringify` and `length = n` rightly; `f(...arguments)` and `f.apply(this, arguments)` have to stay as fast as they are.

### 15. What isn't the compiler's

- Stroking a path of four lines on a 2D canvas takes 5.8 times Chrome's time, all of it in plutovg: the one row of `canvas2d` that is behind.
- WebGPU bind groups, samplers, layouts and pipelines are never freed. `FinalizationRegistry` works now, so what the collector frees could be released.
- The new compiler has run on this Mac only. Windows builds in CI; Linux builds here but wasn't run; iOS and the headsets are open.

## Rows behind Chrome

Time against Chrome's, from 1.7 on, night of 31 December, without the branches above. In `webgpu` there is none.

- **js:** spread call 32, `try` 16.8, text joined 6.9, array literal 6.7, closure 5.9, rest arguments 5.1, `Map.get` and `set` with a text 4.0 and 3.6,
  method 3.3, class instance 2.9, `WeakMap.get` 2.9, computed key 2.9, text compared 2.8, object literal 2.6, 300 properties 2.4, `Set.has` 2.3,
  array taken apart 1.9, getter 1.8.
- **kernels-data:** spread copy of 16 numbers 7.2, for-of over a Map 4.1, text a character at a time 3.7, words counted in a Map 3.2 and in an object 2.5, linked
  list 2.7, quicksort 2.7, generator 2.4, edit distance 2.3, Map of numbers 2.2, Set 2.2, LRU cache 2.0, union-find 1.9, game of life 1.8.
- **physics:** create and copy 4.1, cross 2.5, normalize 2.0, add 1.8.
- **three:** `mergeGeometries` 2.1, `applyMatrix4` 2.1, `Vector3.add` 2.0.
- **kernels-math:** collatz 4.4, matrices 3.2 and 3.0, perlin noise 2.6, n-body with instances 2.3.
- **canvas2d:** four lines stroked 6.0. **webgl:** one small triangle drawn 1.8.

With `leads-32` these are left from 1.7 on: **js** text joined 6.9, closure 5.8, rest arguments 4.0, method 3.3, array literal 3.2, text compared 2.8, 300 properties 2.3,
spread call 1.9, array taken apart, getter and `WeakMap.get` 1.8; **kernels-data** text a character at a time 3.7, words in a Map 3.2 and in an object 2.3, generator 2.5,
edit distance 2.4, union-find and LRU cache 1.9; **kernels-math** collatz 4.4, matrices 3.6 and 3.2, perlin noise 2.6, n-body with instances 2.2, `Math.hypot` 1.9;
**three** `mergeGeometries` and `Vector3.add` 1.9, `applyMatrix4` 1.8; **physics** create and copy 1.7.

## What is wrong in upstream's compiler

Small programs for all of these are in `porth-experiments/porffor-upstream/alpha-32`; `check.sh <checkout>` says which a compiler gets wrong.

Repaired by our patches, so candidates to offer upstream. All of these give a wrong answer without a word unless something else is said:

- **While an object is being made:** getters, setters, `async` methods, generators and methods that return `this`, used in a constructor, see fields that aren't
  set yet as set; the same for `new F(...list)`. This is ordinary code, so it's the first to offer.
- **Prototypes:** what a constructor makes becoming its own prototype stops the compiler (the game above); setters of several prototypes, or further up after a
  `delete`; a deleted name that is inherited; an accessor defined after the first object was made, replaced by a value (its own or one nearer to the object),
  or with only one half.
- **What exists and is listed:** names listed in the order the analysis found them (constructors with branches, `{ ...x }`); a property hidden in one object and
  listed in another; a field set after a store under a name made at run time; a name a list got that way asked for with `in`.
- **Getters that don't run or run wrongly:** `super.x` whose value isn't used, several names behind one read, getters on `String.prototype`; what a getter
  writes when its name is only known at run time; endless getters, which crash.
- **What is known of a value:** an awaited Map, Set or typed array; the `index` and `input` of a match that were replaced;
  a compile-time list shortened by a function; holes read as undefined where lists share a layout; methods hidden by a field of unknown content;
  `text.split(…)` in a loop of a function called with texts known at compile time and texts that aren't, which gives `[object Object]`.
- **Names made at run time:** a getter asked for by one of a few names on an object that got others at run time; a method named by a number beside values
  stored under numbers; a property named `undefined` read by a key that is a number or undefined; methods of lists, Maps, Sets and dates replaced in a loop
  over their names, as logging and mocking libraries do.
- **Objects copied name by name:** more than 40 names copied into an instance of a class are lost; so is a method the source inherits, when the name is made at run time; and a value
  read in one round of a loop and stored under the next round's key becomes NaN.
- **Functions nobody follows:** several of them called through `call` or `apply` at one place get an object in the wrong format; one of the language's own, found under a
  name made at run time, isn't equal to itself.
- **Lists, Maps and Sets of a class of one's own:** `JSON.stringify` and the methods of Set go through an iterator such a class has replaced; `[ o ].join()` where `o` has a getter.
- **Smaller:** `+=` on an object with its own `toString`; `typeof x === undefined`; `console.log.call(console, list)`; registered symbols in weak collections;
  `toJSON` of a date whose `toISOString` was replaced; `Promise.all` with a wrapped `then`; `==` with an object that has `Symbol.toPrimitive`; a private
  getter read only for what it does; the number 1067 finding an object's `'01067'`; `for…in` over a list that has names of its own.
- **Stops the compiler:** `super(1)` where no such version was made, `text.replace()` without arguments.
- **On `leads-32` only:** `list.push.apply(list, list)` never ends, `Math.max(...[])` is NaN.

Still wrong, the likeliest to be met first:

- `arguments` is a list at run time: `Array.isArray(arguments)` is true, `JSON.stringify(arguments)` gives `[1,2]`, and storing past its end from another function makes it longer.
- `static x = super.name` is undefined.
- A setter that throws makes `Reflect.set` return false.
- Names made at run time aren't followed when they replace a function of the language (`Date[k] = …`), a prototype (`o[k] = null` with `__proto__`), or a method of a date, map or list
  by something that is no function (`date[k] = 5` with `getTime`). Functions put there are followed: wrapped methods work.
- `o[k]` with a made-up `'__proto__'` gives undefined. A function put under an unknown name on a list that other code knows isn't seen there.
- `Date.UTC(NaN, NaN, NaN)` in a loop gives a number.
- `o.f(o.f = other)` calls the new function. `Object(5n)` and `Object(Symbol())` aren't wrapped. A typed array's own iterator is ignored.
- `l[1e9] = 1` runs out of memory, `l[4294967294] = 1` leaves length 0. A list whose `length` was made read-only still grows.
- A list's holes all become undefined once `undefined` is stored in it. A function's text is `[native code]`. Both are upstream's design.
- Compiling four of our small tests takes more memory than Node has by default (`bigobj`, `maptext`, `queue`, `room`).

## Moving to upstream's next release

1. In a worktree of its own: `git rebase -i --autosquash <new upstream>` from `patches-32`, as `patches-33`. Most conflicts are in
   `compiler/analyze/index.js`; `cont.sh` goes on by itself past the one line nearly every patch extends and stops at the others.
2. Run `porffor-upstream/alpha-32/check.sh` on plain upstream first. A program that is right there has a patch we can drop.
3. `bis/each.sh`: every commit of the list has to compile and get a few programs right, or later bisection is worth nothing.
4. The checks, cheapest first: `wide.sh <checkout> <new seed>` (kept faults, all generators, 4,700 small programs, three quarters of an hour), the areas (`areasb.sh`,
   two hours), the same with a stress copy (`mkstress.py`), test262 (`t262one.sh`, two hours).
5. Pages: frames against plain upstream's (`frames31.sh`), `below.sh` on every program, then the measurements above.

What keeps the list short is offering patches. That is up to Endel: upstream asks for AI use to be disclosed and for texts that aren't an AI's.

## Tried, don't repeat

- **More kinds in a value than 160** (240, 320, 800 were tried): webgl-cubes gets slower, compiling too.
- **One shared kind for everything that was given away:** no gain.
- **Copies of small functions in each module that calls them:** 7% on the three suite, nothing on pages.
- **`-fno-slp-vectorize`:** no gain.
- **`+ldp-aligned-only` for the whole program**, so that clang loads no pairs: four suites gain up to 4%, matrix rows lose up to 18%, and crashcat takes 3% longer. Keep single
  places apart instead.
- **Closing single leaks without knowing the first cause:** each closed leak uncovers the next and the frame doesn't move. `roots.sh` and `holes.sh` came from that.
- **Running all of three.js's start-up code at compile time and nothing else:** no gain, see lead 2.
