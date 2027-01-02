# Roadmap: what a game still cannot do

Written on 2026-11-28 from a search of `runtime/` and `platform/` for each API and from the README's own list, not from running a game against each one: confirm an item before starting on it.
Speed is a separate list, in `porffor-performance.md`; the plan for it is the next section.

## Speed: the plan (2026-12-02)

**Where to pick up (2026-12-06).** `docs/handoff-speed.md` is at its fifth issue. **About 12% behind Chromium**
with a build for processors with AVX2 (six alternating rounds, windows shown: 5.90-6.24 ms a frame against
5.25-5.54; 25.2 M cycles a frame on the main thread against 22.7 M). What moved it: `PORTH_CPU=x86_64_v3` with a
profile made at that level is 4 to 6% of the cycles, v2 3% (three builds counted in turn); the day before both
had read slower, because a profile made at the baseline does not fit them (Math.floor compiles differently and
every function that floors loses its counts, silently). The baseline build stays 2 to 6% behind the v3 one, about
15% behind Chromium. Counted and dropped: non-temporal copies into the GL ring, a wider parameter limit for the
cold-block move, the collector's nursery sized by cost or fixed small (the collector is under 1% of a run:
`PORF_GC_STATS=1`, porffor 33000e28). Three decisions wait for the user: large pages, arithmetic that may throw
on a BigInt in modules that name none (2% of the cycles), and the processor a release build may assume.

**Where to pick up (2026-12-05, evening).** `docs/handoff-speed.md` was at its fourth issue. **Still about 15%
behind Chromium** (six alternating rounds, windows shown: 6.31-6.51 ms a frame against 5.42-5.64; 26.7 M cycles a
frame on the main thread against 23.2 M). The evening's two changes are compiler flags, 2% of the cycles each:
generated units without a frame pointer (porth 8c32252) and, in builds with a profile, each function's cold blocks
moved out of it (LLVM's hot/cold splitting, porth a99bf2e; porffor 83a4ca9c declares functions with a try
`noinline` so the pass leaves them whole). Run in turn with windows shown the new build (`birds-r17use`) costs 4.5%
fewer cycles than the afternoon's; the ratio to Chromium did not follow because by evening one porth build cost 4%
more cycles than in the afternoon and Chromium did not, which is not explained. Counted and dropped: ThinLTO (4 to
5% fewer instructions, no fewer cycles), `PORTH_CPU=x86_64_v2/v3` (slower). A profile by line with inlined
functions told apart says where the instructions are (the handoff's table): a few on every read, element, index
and operator, no single construct to fix. Large pages remain the largest thing untried and wait for the user.

**Where to pick up (2026-12-05).** Start from `docs/handoff-speed.md`: it has the benchmark, the scripts, what was
tried and what is left. In short: **with both windows on a lit screen and neither held to the display's rate, birds'
frame as a porth build is about 15% longer than Chromium's (6.33-6.48 ms against 5.37-5.78 in the day's last
comparison; 18% and 23% earlier that day, 24 to 29% that morning).** The comparisons below this entry had porth's
window hidden, which spares it the 15% that composing the desktop costs everything on this laptop while a window
shows new frames, and until 2026-12-04 had Chromium held to the display's 165 Hz; read their ratios with that in
mind. Since the entries below: the inline caches redesigned (-14%), builds compiled with a counted profile
(`PORTH_PGO_GEN` / `PORTH_PGO_USE`, -23%), two rounds of fixes found by counting what each cache site still sends to
the runtime (porffor ca7a1738 and 1c444790, -2% and -5%), loops over lists of objects asking for the objects ahead
(d83b7b22, -2 to -3%), the room an object needed kept by the place that makes it, so its values stay with its
header (2e2a9562, -3% of the cycles and -13% of the cache misses), the GL ring starting again from its beginning
each frame (porth f3dc4f8, -1.7% and -5%), and porth's page layer down from 4.5% of the frame to 3.4%. The
processor's counters (2026-12-05) say why the gains have been small and where they are: a frame is 46 M instructions
in porth against Chromium's 25 M but 1.16 times the cycles, both waiting on the same 200 K cache misses of the
game's own data, so what moves the frame is touching less memory, and a frame's time on this laptop (its clock
swings with heat) is no longer trusted without the counts beside it. Next by size: large pages for the heap
(`PORTH_LARGE_PAGES`, written and not yet run: the account needs "Lock pages in memory", which is the user's to
grant), the minimap's pixels crossing three threads a frame, a small typed array's numbers next to its object,
getters, typed entries for methods called with numbers.

**Where to pick up (2026-12-03, evening).** **On the same scene and the same GPU, birds runs about 1.7 times faster
in Edge than as a porth build: Edge's frames 7.7 ms apart (130 fps, 4.5 ms of them its script), porth's 12.3 to 13.8
ms with the GL thread.** What changed today:
- **The same scene on both sides:** `--seed <n>` (bench-url) and `PORF_RANDOM_SEED=<n>` (native) draw `Math.random`
  from one generator (mulberry32), so birds spawns in the same meadow in Edge and natively (`--screenshot` shows
  Edge's), and native runs of one build spread 0.8 ms instead of 3.5. Compare porth's "script and present" with Edge's
  frame interval. Recipe: memory `birds-fair-benchmark`; seed 7.
- **GL on its own thread, built** (`PORTH_GL_THREAD=1`; the default on Windows and desktop macOS; docs/research/gl-thread.md, "Built"): ANGLE off the
  page's thread; birds 16.1 to 14.2 ms a frame (alternating, unseeded), the triangle, cubes and check pages drawing the
  same bytes. Not yet the default: run it more widely first.
- **Late (porffor `perf/math-storage`, after the collector fix):** porth 11.4 to 11.6 ms a frame against Edge's 6.2
  (Edge capped by the display's 165 Hz, its script 5.2 to 5.7). Three porffor changes, each matching node on a test
  program in examples/.try: Math's libm functions and `**` called in place, hypot without an argument array (0d7d65e3,
  birds 11.76 to 11.46, faster in 4 of 4 pairs); a method's read checks the prototype inline and `get_ic` reads a
  parent class's data itself (9a105e90: seven in ten calls into `get_ic` were prototype hits; a method loop 920 to 700
  ms); computed reads of integer keys through a keyed cache at the site (b687ee4e: Pixi's `_gpuData[renderer.uid]`; a
  keyed loop 1015 to 480 ms). The last two are inside birds' run-to-run spread (5 alternating runs each: 11.64, 11.38,
  11.55 ms), which at about 4% is now larger than any one change. Tried and dropped: moving WebGL's 560 constants off
  the context's prototype (a dictionary past 256 keys), as method reads cost the same and constants more.
  Together (with a 4096-entry table shared by keyed sites, c1ffb9c7): the evening's first build 12.28 ms a frame, the
  last 11.36, faster in 4 of 4 alternating pairs (-7.5%); against Edge in the same session 12.0 to 12.1 ms (script and
  present) to its 6.2, a ratio of 1.94. Property lookups off the inline path: 18.2% of the frame to 14.8%.
  **Next, by size:** birds' small math functions (`hash2` alone is 3%) take boxed parameters because their 546 call
  sites pass property reads and the function is exported, so porffor's all-callers inference never types them; a
  number-typed copy per call site (guarded at run time for untyped arguments) is the compiler fix. porth's esbuild
  step strips TypeScript's annotations, so porffor's `--opt-types` cannot see `hash2(x: number, y: number)` either.
  (Measured since: a number-typed hash2 makes a copy of birds' noise loop only 8% faster, 0.3% of birds' frame.)
- **Method calls made direct (b44afcf3):** at `obj.m(...)` with one or two user methods named m, the callee's
  function index is compared with each one's and that function called directly, else the dynamic call. A method loop
  700 to 610 ms; birds 11.50 to 11.25 ms a frame, faster in 5 of 5 alternating pairs (-2.2%). 9,482 call sites in
  birds' program are made direct; 8,803 are left for having more candidates (`update`, `emit`, and built-in names
  like `push` and `set` that some user class also defines) and 5,994 call only built-in methods on receivers of
  unknown type. What remains of the dynamic calls is small in the profile (Bird's wide `emit` thunk 0.7%): the
  largest items are birds' own long functions over property reads (`Bird.write` 5.8%), the type-feedback case.
- **What `get_ic` is now (counter in flight, after the inline prototype check):** 40% fewer calls than before it;
  of those left, 78% are hits in the shared megamorphic cache: own reads at sites seeing more than four shapes (`x`
  and `z` of birds' perches in `nearestSeat`, Pixi's `buffers`, `_gpuData`, `_updateID`, birds' `n`, `fd`, `fn`,
  `fp`); then absent keys 8%, slow 6.5%, getters 3%, parent-class data 2.7%. A hit no longer reads the shape's
  descriptors (c7a2b620; within the spread on birds, 11.07 against 11.02 ms); letting a site's third and fourth
  shapes use any of its four words changed nothing, as those sites see more. Fewer shapes in birds' records, or an
  inline shared-cache probe at the sites a training run finds megamorphic, are what is left there.
- **Closures in hot methods:** `Bird.write` makes a 20-slot environment on every call for the helper arrows it
  defines (`sitUp`), so `this`, `pose` and every other captured local is read and written through the heap with a
  card check per write. Arrows that never escape and capture only variables no closure writes could take those as
  arguments instead (lambda lifting) and leave them in registers; not built. (Measured since: porffor already reads a captured local that
  nothing writes from its own copy; what is left is the allocation and the copies.)
- **Tried and reverted: reusing a property read within a function** (porffor 78e867d2, reverted in 01f40839). A
  count (`porf_epoch`) moved at every builtin's entry but the read path's, every inline store and every collection;
  a read of x.p again with the count and x unchanged took the value kept. Sound on every test against node, and
  `pack.put` 12% faster, but birds 8% slower (11.38 against 10.51 ms a frame, 5 of 5 pairs): the count moves at
  nearly every call birds makes, so most kept reads missed and cost more than they saved. ThinLTO on the build with
  direct method calls: no change either (10.86 against 10.91 ms).
- **2D canvas drawing on its own thread (`PORTH_CANVAS_THREAD=1`, opt-in, 263a0f5):** the calls that only draw go
  into a ring with copies of what they point at and a thread runs them on plutovg; calls that answer or read pixels
  (create, getImageData, a texture's copy, the overlay's surface, a cached image or pattern) wait for the queue and
  run on the page's thread; fonts are looked up on the page's thread and measureText answered there. The text check
  passes the same and the html and dom-changes checks give byte-identical frames with it; birds' minimap draws the
  same. On birds (6.7% of its frame was plutovg) its median frame was lower in 9 of 11 alternating pairs over two
  rounds (e.g. 10.31 against 11.74 ms), but those rounds ran on a noisy machine (REAPER open after a reboot, frames
  of both sides moving 10.8 to 15.9 ms). A third round, 8 pairs, each run waiting out another session's headless
  Chrome: faster in 7 of 8, 12.04 against 12.93 ms with the two pairs holding a 28-31 ms outlier left out (-6.9%),
  10.87 to 10.20 and 11.47 to 10.51 in the quietest two. About 6% of birds' frame, then. Both threads stay opt-in
  until they have run more widely; the fair recipe's porth runs use both (`PORTH_GL_THREAD=1 PORTH_CANVAS_THREAD=1`).
  Chromium itself is on this machine (Playwright's chromium-1254, Chromium 158: `scripts/bench-url.mjs --browser`),
  for measuring against Chrome's engine rather than Edge's once birds' dev server is up.
- **Since (2026-12-04):** `PORTH_BENCH` also prints "script cpu", the page's thread's CPU time per frame (c71c0d0):
  it tracks the wall clock to 0.1 ms, so this machine's spread is its own speed moving (a laptop's clocks and heat),
  not other programs taking the core. Two more porffor changes (a06b11f1): the keyed cache's hit read in place, and
  up to four direct-call candidates for names no builtin has; birds 10.83 to 10.68 ms a frame (both threads on, 7
  pairs, inside the spread). With porffor at a06b11f1 and both threads on, birds runs 10.4 to 10.7 ms a frame on a
  quiet stretch, against Edge's 6.2 in the last same-session runs (1.7 times).
- **Against Chrome's engine (2026-12-04):** Chromium 158 (Playwright's build) beside Edge and porth, rotating, 4
  rounds, seeded, the same GPU (RTX 3070 through ANGLE's D3D11 in both browsers): Chromium's frames 6.43, 7.37,
  7.75, 7.83 ms apart (script 5.6 to 6.7 ms), Edge's 6.14 to 8.18, porth's (both threads, porffor a06b11f1) 10.45,
  13.63, 13.77, 12.97 ms (script and present). The machine slowed after the first round for all three alike; round by
  round porth takes 1.63 to 1.85 times Chromium's frame. Chromium and Edge are within each other's spread, so the
  earlier Edge figures stand for Chrome.
- **The canvas thread is the default** (PORTH_CANVAS_THREAD=0 keeps the drawing on the page's thread): byte-identical
  frames with it on the triangle, the WebGPU cubes and the html, dom-changes and full checks, the text check the same.
  The GL thread is now the default on Windows too (opt-in elsewhere, where it has not run): an XR session takes the
  context back at its start (porth_glq_release), and the XR check against nullxr gives the same output and the same
  headset frame either way. `PORTH_GL_THREAD=0` turns it off (it used to turn it on: any value did).
- **Tried, no clear gain on birds** (each run against the build before on the seeded scene, 3 to 4 runs a side):
  `PORTH_CPU=x86_64_v2` / `v3` (zig's -Dcpu), `PORTH_LTO=thin` (the program's units; a full-LTO link loses MinGW
  symbols), and three porffor changes on its branch `perf/math-storage`, each checked against node on a test program:
  locals written from `Math.*` calls stored as doubles or ints (`hash2`, `noise2` are now plain arithmetic);
  directly called functions returning only numbers return an f64; the inline cache reading its second word. Each is
  within the run-to-run spread (3% at most). The second-word change was aimed by a counter of `get_ic`'s outcomes
  that counted the island's generation at load too, where those sites are hot: count only the measured frames.
- **A collector crash, found:** about one run in four (varying by build) ends in `porf_gc_scan_body` (silently
  before: the GL driver replaces porth's crash filter; `PORTH_CRASH_FIRST=1` reports it). A function object was
  freed while an old ten-key object (shape 4057, made early in the run) still held it; its block now holds a number
  (15.0), whose upper word the collector follows as the function's env. porffor's branch has the diagnostics
  (`PORF_GC_NO_MINOR`, `PORF_GC_NURSERY`, a report naming the holder and its keys). Fix it before trusting runs.
- **Small programs that copy birds' hot patterns** (examples/.try/dabs, examples/.try/pack, against node) find porffor's
  losses faster than birds' 7-minute builds: the dab loop (records built from one literal spread with another, eight
  shapes, read in a for-of) took 2.1 times node's time and `pack.put` (four typed views, a 19-argument method) 4.6
  times. Fixed on `perf/math-storage`: megamorphic own reads from the shared cache in `get_ic` (dab loop 852 ms to 490,
  node 400); every number typed array inline at unknown receivers, wide calls through thunks, every store's cache hit
  inline (`pack.put` 994 to 750, node 200). On birds together about 2% (13.15 against 13.43 ms a frame, seeded, inside
  the spread) for a 15% bigger program: each pattern is a few percent of birds' frame.
- **The crash's holder, named:** the stale function is `_deliver` on the prototype of porth's own
  `WebTransportDatagramDuplexStream` (runtime/webtransport.js; birds offline never uses it): an old prototype, intact,
  whose method's block was freed and reused. It comes and goes with code layout (a build crashing 4 runs in 4 stopped
  crashing when `PORF_GC_VERIFY`'s code was added, unused): a read of memory it should not read, or of what is left on
  the stack, more than a missing barrier (`PORF_GC_NO_MINOR` changed nothing). Next: a build that crashes, then the
  verifier on it from the first full collection.
- **Later that night (porffor `perf/math-storage` at 3a5a443f):** the inline property cache never hit for shapes past
  32767, which birds' hot records have: its word sat in an i32 temporary that C shifted arithmetically (render.js now
  casts a right shift's operand to the operation's sign). With it and the fixes above, birds' steady-state script
  went 12.46 to 11.16 ms in the profile (`get_icSlow` 4.2% to 0.7%, the typed array and store helpers gone). Against
  Edge, alternating, seeded, 3 runs each: porth 12.7 to 13.2 ms a frame, Edge 6.15 to 6.31 (at this display's 165 Hz,
  script 5.2 to 5.7): **Edge still about 2 times faster by frame interval.** The single earlier Edge run at 7.7 ms was
  its slow end. What remains shows in the C of `Bird.write`: values read from properties have no known type, so
  every `+` allows a string and every operation checks and boxes: the type feedback V8 has.
- **The crash, still open:** porffor's collector grows its nursery by the wall time between collections, so when
  collections happen depends on timing, and every diagnostic that slows the program (the mark verifier, a watch on
  the freed block) moves them and hides the crash. A small program with classes never instantiated, collected many
  times, does not reproduce it. Next would be a collection schedule fixed by allocation count, so a crashing run
  replays the same way under the verifier. Done (`PORF_GC_NO_IDLE=1` with `PORF_GC_NURSERY=16777216`): about half of
  the seeded runs crash, the rest not (workers' messages still arrive at different moments). The freed function is
  always a method or an accessor's getter or setter on one of porth's own WebTransport classes' prototypes
  (runtime/webtransport.js: `WebTransportDatagramDuplexStream`'s `_deliver`, `WebTransportSendStream`'s accessors),
  made at startup and never used by birds. The mark verifier, which checks data slots only, did not catch it
  (accessors are type 255 slots it skips): extend it to accessor slots and to minor collections next. Read and found
  sound: the class method and accessor builtins' barriers, the card scan, the underlying store's minor prefix.
  Then both checks extended and run on that setting (porffor `perf/math-storage`: `PORF_GC_VERIFY` now covers
  accessors, `PORF_GC_VERIFY_MINOR=<bytes>` checks old objects in the first bytes of the heap at every minor
  collection): 3 crashes in 6 runs, neither check fired. In no collection was the holding prototype marked while its
  function was not, so the function was not freed from under it: its pointer was stale when written there, or a slot
  was overwritten with a stale one. Next: a watch on writes into those prototypes' slots (which code writes the
  dangling pointer, and when), or record-and-replay debugging.
  **Found and fixed (porffor a9135140 on `perf/new-instance`, 50bdca4d on `perf/math-storage`):** a watch on the
  freed block's alloc bit and kind showed the function never freed at all: still allocated and of its kind when the
  crash came, its first 8 bytes overwritten with the double 15.0. DataView's reinterpret scratch
  (`__Porffor_dataview_reinterpretTemp`, builtins/dataview.ts) is an i32 global holding an 8-byte heap block, and an
  i32 global is a collector root only when render.js names it: the first full collection freed the scratch, a
  function object of the same size class took its slot, and every float conversion wrote over it. Named as a root
  now; the setting that crashed every other run (`PORF_GC_NURSERY=16777216 PORF_GC_NO_IDLE=1`, seed 7) ran 10 in 10.
  Two smaller cousins left: `newProtoLast` and the regex MRU keys are i32 pointers kept as cache keys, which a freed
  and reused address could match wrongly.
- **What is left is porffor's compiled code**, spread across birds: property reads, calls, boxed values. No single
  change found today moves birds by more than the noise; the plan's item on type-specialized code generation is the
  route, weeks of work.

**Two answers to "does birds beat Chrome", both measured 2026-12-03 with the same game settings** (offline,
`quality=medium&pace=0&renderer=webgl&res=1&tod=0.5`, a fresh save, `Date.now()` frozen, audio running, counted from the
HUD shown):
- **Each on the GPU it takes on this laptop by default: porth wins.** porth honours birds' `powerPreference:
  'high-performance'` and draws on the RTX 3070: 13.2 to 17.0 ms a frame (59 to 76 fps) in every run. Edge puts WebGL on
  the integrated Intel UHD: in 6 of 7 runs it lost its GPU device and birds reloaded itself at `quality=low`
  (`?recovered=1`); the one run that held drew 37.3 ms a frame (27 fps), 7 ms of it script and the rest waiting on the
  GPU. This is what a player on this laptop gets from each, and an advantage of being native, not of porffor.
- **Both on the RTX 3070 (`--flag --force_high_performance_gpu`): Edge is about 2 times faster** (below). What closes that
  is porffor's compiled code (about 1.7 times slower than V8 across birds) and GL on porth's main thread. The GL thread is planned in docs/research/gl-thread.md (up to 1.5 ms of
  porth's 13.8; with porffor 1.7 times faster still about 7.9 against 6.8: the compiler needs about 2 times).

**Where to pick up (2026-12-03, later).** **On a fair benchmark, birds runs about 2 times faster in Edge than as a
porth build: Edge 6.2 to 7.5 ms a frame, porth 13.5 to 16.9, both on the RTX 3070.** One more thing differed below:
porth ran with its default save, which holds the island as earlier play left it (its revival, more animals and plants),
where Edge's fresh profile starts it new: `PORTH_DATA=<an empty dir>` for each run (porth then 13.5 to 16.9 ms, from
19 to 21). `PORTH_BENCH_EPOCH` / `--epoch` keep `Date.now()` at one moment on both sides (birds' offline world clock,
its weather and season, start there; it changed neither side's figures). By what birds does, porth against Edge in ms
a frame: the game's update 6.8 against 3.5, the render 3.6 against 1.2, `Bird.write` 2.2 against 1.0, the animals 2.5
against 0.9, and GL in ANGLE on porth's main thread 1.8 against about 0.3 (Chrome's GPU process does the rest). One
fresh-save run in five ended silently mid-flight (the collector crash below, likely). Earlier in the morning: Every comparison before this
one, the roadmap's included, measured different scenes, and none of its "porth near or ahead of V8" holds:
- **birds picks its quality from the GPU it finds.** Edge drew on the laptop's Intel UHD and got the medium preset at
  pacing level 1 (85% resolution, fewer dabs, a shorter view); porth drew on the RTX 3070 and got high (MSAA, the far
  view) at level 0. Pin it on both: `?quality=medium&pace=0&renderer=webgl&res=1`.
- **Edge on the Intel UHD lost its GPU device** in most runs, and birds reloaded itself at its lightest settings
  (`?recovered=1`): those were the 7 to 13 ms runs. `bench-url.mjs --flag --force_high_performance_gpu` puts Edge on
  the RTX 3070, as porth is; the probe now reports the address it measured.
- **The warm-up counted from the page's first frame,** so each side measured another moment of the flight (Edge's frame
  12000 against porth's 6000): `--after` / `PORTH_BENCH_AFTER` count from the HUD shown
  (`#hud:not([style*=none])`).
- **In an automated Edge birds' AudioContext never starts** (no gesture), and setting an AudioParam's `value` each frame
  (birds' `placeEars`, nine of them) piles up automation events: Edge's frames grew by 1 ms every 600, 6.5 to 22.4
  over 150 s (`setTargetAtTime` 3% of its time early, 20% late), while porth stayed flat. With
  `--flag --autoplay-policy=no-user-gesture-required` the context runs, as in play, and Edge stays at 7 to 8.
- Also pinned: `offline=1` (no server setting the hour), `tod=0.5` (noon), porth's window at Edge's viewport
  (`PORTH_WINDOW_SIZE=1258x790`). `--cpuprofile a-b,c-d` profiles Edge's main thread over frames; both sides print
  a timeline (every 600 frames).

The fair run, 9000 frames from the HUD shown: Edge 16.4 (loading), then 7.0 to 8.9 ms a frame (script 6.2 to 7.2);
porth 26 (loading), then 18.9 to 21.9 (script 18.2 to 21.2). Edge's profile is birds' own code (`Bird.write` 7%,
`noise2` 5%, `pack.put` 4%), as porth's is (`Bird.write` 17%, terrain heights 12%, property caches 14%, ANGLE on the
main thread 9%, the collector 5%): the gap is porffor's compiled JavaScript against V8's, about 2.6 times on this
game, and the GL work porth does on its main thread that Chrome does in its GPU process. Today's overlay work took
3.2 ms a frame off birds (13%) and is real; the goal needs the compiler.

1. **Done: the page tracked, not written out** (commits 4f542f6, 7d7d5eb; docs/research/dom-change-tracking.md, "Built").
   The DOM marks what it changes; a frame with no mark writes nothing (birds: 5 frames in 6), one with marks makes the
   marked elements' content again by number or sets their style in place, then collects and paints only there. What
   porth spends outside the page's callbacks (the page's elements and presenting) went from 4.0 ms a frame to 1.6;
   Edge spends 0.6. Left of it: a class or attribute change still makes the parent's content again (litehtml
   keeps selector matches private); layout is still the whole page's (0.4 ms a change).
2. **Done: the minimap painted into the overlay** (1.1 ms a frame to 0.19: the culling of 7d7d5eb, then its square kept
   as what is under the canvas and what is over it, 702727d). A GPU layer for the canvas would save the 0.19 and the
   square's upload.
3. **The collector crash in `--symbols` builds** (below, under step 3's birds numbers): from before this work; find it
   before it finds a release build.
4. **The executable's size**: birds 46.9 MB to 68.6 MB with the inlining (porf_callN at every call site, array access
   outside loops, property read hits). Worth a look at which inlining pays for its bytes.
5. **porffor, past cheap fixes: now the whole of the gap.** birds at 2.6 times V8 on the fair benchmark above; the
   three.js scene at 3 times V8 (23.5 ms against 7.9), its small vector methods at 15 to 30 times. Tried on birds'
   profile (porffor branch `perf/typed-array-sites`, 62b2e608, not in porth's build): typed arrays inline in the shared
   dispatch and Float32Array at unknown sites, wide dynamic calls (over 6 arguments) through per-function thunks. Each
   twice as fast or more in a microbenchmark (a 7-argument method call 22.6 ns to 11.4, V8 0.9; a Float32Array read
   in a loop 5.7 to 1.9, V8 0.9), birds 19.36 ms a frame to 19.11, inside its spread, for 4.2 MB more. A method call
   with up to 6 arguments costs 8 ns against V8's 0.7 even so: the gap is spread over every operation, and what closes
   it is code that knows its types, not faster dispatch. Cache hits are as cheap as they will get; what is left needs types known (type feedback from a
   run, inlining a method at a site that always calls the same one).

The goal: a game runs at a higher frame rate, and answers input sooner, as a porth build than in Chrome on the same
machine. Where it stands: porth's own layers are at or near Chrome's (WebGL and WebGPU calls, the frame loop), and a
game that does little script per frame already wins (minecraft: 0.10 ms of script a frame against 0.20). A game that
does a lot loses, by how fast porffor's compiled JavaScript runs: 4000 three.js meshes take 29.5 ms of script a frame
against Chrome's 4.0 (61 ms on a Windows laptop), and birds' flight runs about 17 fps, about 50 ms of each frame its
own script. In that order:

1. **Measure, the same scene on both sides.** `scripts/bench.js` runs pages and microbenchmarks in a porth build and
   in Chrome, but finds the browser only on macOS (`/Applications/<app>.app`): it needs Chrome or Edge on Windows and
   Linux (Edge's V8 is Chrome's). Then a scene from a real game: birds' flight (`?autostart=1`), its frame split into
   script, WebGL, the page's elements (overlay.js and porth_html.cpp), 2d canvas and garbage collection, and the time
   from an input event to the frame that shows it. birds is served by its own dev server, not from `examples/`: the
   frame probe (`examples/bench/probe.js`) goes in over the DevTools protocol (`Page.addScriptToEvaluateOnNewDocument`)
   rather than into its page. A baseline goes in this section before any fix.

   **Baseline, 2026-12-02,** an i7-11800H laptop (RTX 3070), Edge 158 (Chrome's V8), `--release`, nothing else
   running. A killed browser's helper processes outlive it on Windows, an uncapped page still drawing in them: they had
   made porth's figures up to twice as bad, and `bench.js` now stops every process that names its profile. 4000
   three.js meshes: 43.2 ms of script a frame against 7.9 (5.5 times); first frame 408 ms against 557, already faster.
   `micro js`, porth against V8 in ns: `new` of a class 156 against 1.0, spread call 65 against 0.46, a method two
   classes up 28 against 1.1, array and object literals 22 and 15 against 1.0, getter 38 against 2.4, method call 32
   against 2.3, string concatenation 55 against 3.2, `instanceof` 41 against 3.2, a property read 16.5 against 1.6,
   `Map.get` 37 against 6.7, a plain function call 3.1 against 1.0, `Math.sqrt`/`sin` and `for...of` at parity.

   **Compiler fixes so far** (porffor fork, branch `perf/new-instance`; each measured against that base with nothing
   else running): a store that adds a property caches its shape transition again (with `Proxy` in the program,
   which node's `process.env` puts in every one, and for a key some accessor elsewhere shares), and `new` makes its
   object with the prototype's root shape at once. `new` of a class 156 ns to 56; 4000 three.js meshes 43.2 ms to
   42.3. Then `porf_thk`, which every call through a function value takes: its switch made a call in each case, a
   95 KB stack frame that Windows probed page by page (`___chkstk_ms`, 9 to 10% of the frame); one call after the
   switch now. 4000 three.js meshes 42.3 ms to 35.5 (V8 7.9, 4.5 times). Then every property read's cache hit inline
   (35.5 to 34.3), `===` and an array element store always inline, which a split build had called (34.3 to 31.6).
   Then `o[k]` on an array inline outside loops (a matrix product's 48 element reads and stores had each called the
   shared dispatch; 31.6 to 28.3), integer keys' strings kept by `ToPropertyKey` (`enabledCapabilities[glConstant]`;
   28.3 to 27.7), and `<`, `>` on two numbers inline (27.7 to 26.6). **26.6 ms against V8's 7.9, 3.4 times, from
   5.5.** Profile with `porth build --symbols`: `--debug` passes porffor `-d`, which changes the code (no shared
   dispatch, names checked on nullish reads). What is left is spread thin: `multiplyMatrices` 8% (the value
   representation: a type check and NaN-box unpack per element, a type switch per store), property reads about 20%
   in all (`get_ic` 13% inclusive, the generic `get` 7.5%), `setProgram` 5%, the sort's comparator 4%. Making cache
   hits cheaper no longer moves the frame (two tries below in `porffor-performance.md`); fewer reads would, which means
   knowing types: the next step is type feedback or inference that removes checks, not faster checks.
   Then `-`, `*`, `/`, `%` on untyped values with one number check and one shared call off it (26.6 to 25.7),
   dynamic calls through a table of thunks indexed inline at each site, so each site's indirect call is predicted
   on its own (25.7 to 24.5), and `==` on two numbers or objects inline (24.5 to 24.1). **24.1 ms against V8's
   7.9, 3.05 times, from 5.5 this morning.** Every JS microbenchmark is faster than this morning (0.24 to 0.95 of
   it: `new` 156 ns to 50, a property read 16.5 to 8.9, a method call 32 to 20), and every three.js one
   (`multiplyMatrices` 392 ns to 128, V8 20; `updateMatrixWorld` of 1000 moved objects 1115 to 588, V8 115). The
   widest gaps left in three.js's math are small vector operations (`Vector3` add, multiplyScalar, length 77 ns
   against 2.7; `applyMatrix4` 60 against 3.7; `compose` 94 against 5.5): V8 inlines those calls and keeps the
   numbers in registers. Benchmarks on Windows now opt out of power throttling (`PORTH_BENCH`): a covered window ran
   1.6 times slower.
   Then: a method named like a builtin's (`v.set()`, `v.add()`: Map's, Set's) called at its site on a plain object
   with the site's own cache, not the shared dispatch's (24.1 to 23.8); `TypedArray.prototype.set` from an array of
   numbers stored directly (`mat4array.set(elements)`; 23.8 to 23.4); `x.y op= z` reading through a cache
   (`Vector3` add, multiplyScalar, length 106 ns to 77); `F.prototype` kept per `new` site when it cannot change
   (`new` of a class 50 ns to 38); four prototype entries a site and a second own word (four layouts 20 ns to 15,
   `typeof` checks over them 26 to 19); a class's getters called from `get_ic` (29 ns to 22). **The scene: 23.5 to
   24 ms against V8's 7.9, about 3 times.** Tried and dropped: inlining every `.length` read on a plain object with
   its site's cache (the scene 3.5% slower), an own hit inline before `+=`'s append path (3% slower), own words
   mapped by `(shape ^ shape >> 2) & 3` alone (`updateMatrixWorld` 10% slower: kept as the second word).
   Microbenchmarks move 5 to 10% between runs: a change is kept on the scene measured back to back with the commit
   before it, two runs each.
   **birds, flight, against Edge (2026-12-02 evening):** `node scripts/bench-url.mjs 'http://127.0.0.1:5290/?autostart=1'
   --frames 1200 --warmup 9000` (the probe injected over the DevTools protocol into the dev server's page; a warm-up
   shorter than about 9000 frames at 165 Hz measures the loading's empty frames) against the native build with
   `PORTH_HIDDEN=1 PORTH_ALWAYS_RENDER=1 PORTH_URL='http://127.0.0.1:5290/?autostart=1' PORTH_BENCH=1200
   PORTH_BENCH_WARMUP=6000`:

   | | script a frame, mean | p95 | worst | frame |
   |---|---|---|---|---|
   | porth, this morning's porffor (2500 frames in) | 31.9 ms | 37.2 | 80.8 | 39.0 ms, 26 fps |
   | porth, `perf/new-instance` (2500 in) | 19.3 ms | 22.7 | 29.8 | 26.3 ms, 38 fps |
   | porth, `perf/new-instance` (6000 in) | 21.8 ms | 23.9 | 28.1 | 29.0 ms, 34.5 fps |
   | Edge 158 (9000 in, Intel UHD: Edge picks the integrated GPU) | 16.0 ms | 18.2 | 37.7 | 22.8 ms, 44 fps |

   birds' script is 1.36 times V8's now, from 2 times; its worst frame is already better than Edge's. Besides
   script, porth spends about 7 ms a frame presenting (the page's elements among it), Edge about 7 ms on all else: the
   gap left is 6 ms of script and whatever of those 7 ms porth does that it need not (step 2). The executable grew
   from 46.9 MB to 68.6 MB with the inlining.

   Then porth's own waste in birds' flight (step 2, measured with the screensaver off: an earlier Edge run under it
   gave 22.8 ms frames, 15.2 without):
   - drawImage converted its whole source every call (a canvas read back to RGBA and converted again, a sprite's whole
     image): a canvas is drawn from its surface now, an image from a surface converted once. Script 21.8 ms to 13.9.
   - The page's elements, 6.7 ms a frame, all repainting what had not changed: the pointer's flowers turning forever
     (two of three at opacity 0) had the whole page painted every frame, and the minimap drawn each frame had all five
     canvases in the page painted in one pass over their union, the HUD's blurred text and box shadows blurred again
     each time. Now an element animating unseen asks for nothing and one seen has only where it was and is painted
     again; only the canvases drawn on are painted again, each on its own; shadows are kept by what they are made of,
     text shadows by their string, face and size. 6.7 ms to 3.0 (PORTH_REPAINT_CHECK=1 compares each partial paint
     with a whole one: none differed in 2400).

   | birds in flight, 1200 frames after 6000 | script, mean | frame, mean |
   |---|---|---|
   | porth this morning | 31.9 ms | 39.0 ms (26 fps) |
   | porth now (two runs) | 13.2, 13.4 ms | 17.6, 17.7 ms (57 fps) |
   | Edge 158 (V8), same scene | 14.5 ms | 15.2 ms (66 fps) |

   **birds' script is now faster than V8's; its frames are 16% slower than Edge's.** What is left of a frame beyond
   script: the page's elements 3.0 ms (the minimap's repaint 1.1, writing the page out to find what changed about 1)
   and presenting 0.6. Next: tracking the DOM's changes instead of writing it out each frame (style and text writes
   are plain property sets in runtime/dom.js today, with no hook), and the minimap's canvas composited by the GPU
   rather than painted into the overlay. Runs vary by 10 to 20% between flights.

   **The DOM's changes tracked (2026-12-03).** The machine ran about 15 to 30% slower than the night before (the same
   builds, on AC, the screensaver off, nothing else busy), so each change was measured against the build before it in
   the same round, alternating, then Edge three times. Frames, ms (script in brackets):

   | birds in flight, 1200 frames after 6000 | round 1 | round 3 |
   |---|---|---|
   | porth before (e1b9077's overlay) | 22.6, 23.3 (18.9, 19.1) | |
   | marks: nothing written without a change, parts and styles by number (4f542f6) | 19.6, 19.4 (17.3, 16.6) | 21.2, 22.8, 21.6 (18.9, 20.0, 19.3) |
   | collecting and painting only where it changed, culling (7d7d5eb) | | 20.8, 20.0, 20.2 (19.1, 18.4, 18.7) |
   | Edge 158, same scene | 18.4 (17.8) | 19.7, 18.3, 18.2 (18.9, 17.7, 17.5) |

   The marks took script time down too (about 2 ms in round 1): the page written out each frame had been 95K
   characters of garbage for the collector. Edge's runs vary the most (one of 11.2 ms and one of 7.6, both left out:
   the second had no WebGL renderer). Its time outside the page's callbacks is about 0.6 ms a frame; porth's 1.6.

   Then the minimap's square kept (702727d), and a round taking turns (the build before today, today's, Edge, three
   times), frames in ms, with the time outside the page's callbacks after each:

   | birds in flight, 1200 frames after 6000 | turn 1 | turn 2 | turn 3 |
   |---|---|---|---|
   | porth before (e1b9077's overlay, built last night from older birds source) | 22.96 (3.73) | 20.14 (4.37) | 20.72 (3.66) |
   | porth now (702727d) | 19.87 (1.03) | 18.21 (1.28) | 20.63 (1.05) |
   | Edge 158 | 21.77 (0.96) | 17.54 (0.89) | 12.17 (0.76, no WebGL renderer reported) |

   birds' source had changed since the first row was built (its uncommitted work, edited during the session), so the
   round was taken again with a9bbfdf built from today's source:

   | same birds source | turn 1 | turn 2 | turn 3 |
   |---|---|---|---|
   | porth before (a9bbfdf) | 24.97 (3.67) | 22.93 (3.56) | 23.02 (3.73) |
   | porth now (702727d) | 20.30 (1.06) | 18.94 (0.78) | 22.24 (1.23) |
   | Edge 158 | 18.02 (2.07) | 8.42, no renderer | 7.51, no renderer |

   A profile of 7d7d5eb's build (`--symbols`, `PORTH_PROFILE_AFTER=150`, `PORTH_PROFILE_TOP=400`), outside the page's
   callbacks: presenting (`SwapBuffers` into DXGI) 3.4% of the main thread, the page's elements 4.8% (the minimap's
   square 3.2%, since kept by 702727d; the frames with a change 0.7%; the animations' tick 0.6%). The rest is script:
   birds' own, its minimap's 2d drawing (`stroke`, `fill`), the collector about 2%. Next for the frame outside
   script: presenting (0.7 ms against Edge's whole 0.6 to 1.0), then the animations' tick, which goes over all 160
   motions each frame, settled ones too.

   **Open: a collector crash in `--symbols` builds.** birds built with `porth build --symbols` crashes in about 1 run
   in 6 of 6000 to 7000 frames, always in `porf_gc_scan_body` reading a 1 MB-aligned address past the heap's pages
   (0x4427..., 0x444b..., 0x4453..., 0x4454...00000), from whatever allocation triggered the collection. It is not
   today's compiler work: this morning's porffor (aa7fa332) built with `--symbols` crashed in 3 of 15 runs. Plain
   release builds did not crash in about 70 runs across every commit of perf/new-instance, the head included.
   `--symbols` adds unwind tables and debug info, which changes the code's registers and frames: likely a root the
   collector's conservative scan misses, or an object it scans that no longer lives. To look at next, as it can hit a
   release build whose code happens to be laid out so.
2. **What porth does that a browser would not.** Days, and seen in every game with an HTML interface:
   - A canvas no one sees is drawn all the same: birds' minimap, about 35% of its main thread once the island is
     loaded (`porffor-performance.md`, "Outside the compiler").
   - The page is written out as text each frame to see whether it changed (2 ms for birds' HUD): a change counter the
     DOM bumps, or accessors on `element.style`, would skip a frame with no change. **Done 2026-12-03** (see "Where to
     pick up").
   - A change paints the whole overlay again, and so does each frame of an animation or a transition: paint only the
     part that changed, and give an element whose opacity or transform moves a texture of its own that the GPU moves
     each frame without a repaint, as a browser's compositor does.
   - 2d canvas is drawn on the CPU (a four-segment stroke 30 times Chrome's).
3. **The compiler: most of the gap.** Weeks, on a branch of the porffor fork (`vendor/porffor`, `endel/porffor`), one
   fix at a time, each kept only when `npm run bench -- micro js three` against Chrome shows it gained:
   - Types: a value read from a property has no known type, so every operation on it checks for strings and bigints
     and boxes its result again. A field's type inferred from its class's constructor, or "number" guessed with a
     fallback, is the lever for math-heavy code (three.js's matrices, a game's simulation).
   - Property caches: 58% of three.js's reads miss the site's cache for the receiver's shape. More entries, or own
     words keyed by more of the shape.
   - The worst operations: `new` (130 times Chrome's: `prototype` looked up by hash each time, constructors in
     another C unit), spread calls (71), `Math.floor`/`min`/`max` (21), getters (19), method calls (13).
   - Profile-guided builds: a training run records the shapes and types each site sees (`PORTH_PROFILE` already
     samples), and the next build specializes the hot functions for them. What an ahead-of-time compiler can do that
     a JIT warming up cannot.
   - Targets: three.js meshes within 2 times Chrome, then birds' flight at 60 fps.
4. **What a browser cannot do,** once parity is near: shared memory between workers without cross-origin isolation,
   WebAssembly compiled ahead of time (already there), WebGPU and GL called with no process between, instant startup,
   and native versions of a library's hottest paths (three.js's matrices, pixi's batcher) where step 1 shows them.

Ordered by how much a game is held back, then by how little the fix takes.

## 1. Input beyond mouse and keys

- **Text input.** Keys arrive as key events only: no IME, no composed characters, no `input` events. Needs SDL's text input and a focused element to receive it, and an on-screen keyboard on iOS.

## 2. Audio

Gain, both panners, biquad filter, delay, wave shaper, analyser, the sources and `<audio>` work.

- `DynamicsCompressorNode` and `ConvolverNode` pass sound through unchanged: no reverb, no limiter on a loud mix (it clips).
- `PannerNode` pans by equal power only: `panningModel: 'HRTF'` gives no sense of above or behind.
- No `AudioWorklet`, no params driven by another node's signal (an LFO on a filter's frequency).
- AAC does not decode (`canPlayType` says so; Ogg Vorbis, MP3 and WAV do).
- Nodes in a feedback loop are never freed: a game that builds an echo per sound grows until the mixer's 1024 nodes are used.

## 3. Assets

- **Compressed textures.** No `WEBGL_compressed_texture_*` extension is offered, so KTX2/Basis assets have to transcode to plain RGBA, which costs memory.
- **three.js's Basis and Draco decoders.** `KTX2Loader` and `DRACOLoader` fetch their decoder's script as text from `three/examples/jsm/libs`, paste it after a function's own source (`fn.toString()`) and start the result as a `Worker` from a blob URL. The fetch that fails in the example pages is only the first of three things missing: there is no `Worker`, and no code is compiled at run time. They need a prelude each (`runtime/preludes/`, as pixi has) that runs the decoder's WebAssembly on the main thread.
- **Images.** PNG, JPEG, GIF and BMP only: no WebP, AVIF or SVG.
- **Fonts.** Letters are not kerned, so a line of text can be a percent wider than a browser's; a family without a bold or an italic face has none made for it; of a variable font only the weight is used. A WOFF2 file fetched by a script and given to `FontFace` as bytes is not read (one named by its URL is).
- **Video.** No `<video>`: no cutscenes, no video textures, no `importExternalTexture`.
- **2d canvas.** Shadows, `Path2D`, conic gradients, `letterSpacing`, per-corner `roundRect` radii.

## 4. Things a page runs code in

- **Workers** are processes since 2026-12-02 (`runtime/workers.js`): the same executable started for one worker's script, messages over pipes. Left: `SharedArrayBuffer` and `Atomics` across them (shared memory mapped into both heaps), transferring an `OffscreenCanvas` or `ImageBitmap`, and module workers started from anything but a bundler's `new URL(..., import.meta.url)`.
- **WebAssembly** the build can see is compiled ahead of time since 2026-12-02 (wasm2c, `runtime/wasm-aot.js`). Left: calling a module's table from the page (emscripten's `dynCall` and `invoke_*` go through `wasmTable.get`), imported tables, `v128` and reference types at the boundary, i64 as BigInt, and a module the page downloads at run time, which stays interpreted. A wasm physics engine (Rapier, Ammo, Jolt) stepping every frame is the case to measure next.
- **No code at run time.** `eval` and `new Function` refuse, by design: a library that needs them needs its interpreted path or a prelude (`runtime/preludes/`).

## 5. Interface

The page's elements are drawn over the canvas since 2026-12-01 (litehtml, see the README's "The page's elements"). What is left:

- **CSS litehtml lacks** that porth does not add yet: `filter` and `backdrop-filter`, `mix-blend-mode`, `mask-image`, `pointer-events`, and animations and transitions of anything but opacity and the transforms (a colour, a width). `transform` is 2D only, and what a transformed element contains is hit as if it were over everything untransformed. Opacity is not composed as an isolated group. An inline SVG's `<text>` is not drawn (nanosvg has no text), nor a filter but feTurbulence's noise. `node tests/css/run.mjs` compares porth's drawing of its pages with Edge's or Chrome's: what is left there is an image or an inline-flex box set on its line a few pixels off, a text field's default width, `::first-letter`, `:empty`, double borders, `text-overflow: ellipsis`, and white text a touch lighter than Chrome draws it.
- **Text input and focus.** Keys go to `document.activeElement`, but nothing draws a caret or edits an input's value.
- **A page with no canvas** opens no window: a DOM-only game shows nothing.
- **Cost.** The document is written out as text every frame to see what changed (2 ms for a game's 89 KB HUD): `element.style` is plain fields, so a change to it cannot be seen otherwise; accessors on the declaration, or a change counter the rest of the DOM bumps, would let a frame with no change skip it. Each change paints the whole overlay again (2 ms) and uploads it, and each frame of an animation or a transition paints it again.
- **iOS** draws no elements: litehtml is C++, which iOS links with Apple's libc++.

## 6. Networking

`fetch`, HTTP, WebSocket and WebTransport work.

- TLS 1.3 only: a server limited to 1.2 fails the handshake.
- HTTP/1.1, one request per connection.
- WebSocket compression is not negotiated.
- WebTransport: what its web-platform-tests still fail on is in `tests/wpt/expectations.json`, one case of closing and one whose server handler the pinned tests lack. Run on macOS and Windows.
- No WebRTC: no peer-to-peer, no voice.
- No IndexedDB or Cache API, for games that keep downloaded assets.

## 7. Graphics

- **WebGPU on Linux, Windows and iOS.** macOS only: Dawn's prebuilt libraries for the others cannot be linked by zig, and need Dawn built as a shared library behind its C API.
- **A window draws with WebGL or WebGPU, not both.** A page that opens one context of each gets `null` for the second.
- **One canvas is the window.** No second visible canvas; a canvas smaller than the window draws in its corner.
- **WebGPU objects are never freed by garbage collection** (porffor has no finalizers): a game that makes bind groups or pipelines continuously grows.
- **One device per adapter.** A page that asks an adapter for a second device gets Dawn's "adapter is consumed" error: two three.js example pages (`webgpu_camera_logarithmicdepthbuffer`, `webgpu_centroid_sampling`) stop on it.
- **The window is opaque**, whatever `alpha` or `alphaMode` asks for.

## 8. Shipping

- macOS: `--app` builds a signed `.app`, but with no hardened runtime or notarization, and its minimum macOS is the building Mac's version.
- Windows: the executable is unsigned. An `--icon` built on macOS holds seven sizes, and how sharp the small ones look on Windows is unchecked.
- Linux builds link and have never been run. iOS ran on one phone: rendering, multi-touch and rotation; audio, networking, storage and backgrounding are unchecked there.
- Nothing for a store's requirements: Steam's overlay and input, iOS's launch screen and orientation beyond the defaults, controller glyphs.

## 9. Device

`navigator` has none of these today. Small, each one an SDL call away, and all of them testable on the phone.

- **Motion.** `devicemotion` and `deviceorientation` from SDL's accelerometer and gyroscope: tilt controls, look-around cameras.
- **Wake lock.** `navigator.wakeLock`, so the screen does not dim in a game played by tilting or with a controller.
- **Orientation lock.** `screen.orientation.lock()`: today the phone rotates freely.
- **Vibration.** `navigator.vibrate` is inert. SDL only rumbles controllers, so a phone needs Core Haptics directly.
- **Microphone and camera.** `getUserMedia` over SDL's recording and camera devices. Only worth it with a game that asks.

## 10. XR

`navigator.xr` gives an `immersive-vr` session drawn with WebGL through an `XRWebGLLayer`: reference spaces (`viewer`, `local`, `local-floor`, `unbounded`), the viewer's pose and a view an eye, frames at the headset's rate. three.js's `renderer.xr` presents through it (`examples/xr-cubes`). The session is `platform/porth_xr.zig`, which knows neither a graphics API nor porth, so it can leave as a library once a real headset has run it.

Run on macOS only against Meta's XR Simulator, and on Windows only against a runtime with no display at all (`tests/xr/nullxr.c`): no headset has shown a frame of it. See the README for how.

Hosts, each the glue between a target's graphics and the session (`platform/porth_xr_gl.c` has the ones for ANGLE on Metal and on Direct3D 11):

- **Android**, for Quest and Pico, where nearly all headsets are. porth has no Android target at all, which is the larger job. OpenXR hands out GLES swapchains there, so the layer needs no copy.
- **Windows against a real runtime.** The host is there and a headset's compositor has never read its images: SteamVR, Meta's Link or Meta's XR Simulator for Windows is the next run. Images that are sRGB and not typeless would need a copy that does not encode.

In the session, in order:

- **Controllers.** `inputSources` is empty. Grip and target ray poses, `select` and `squeeze` events, and each one's `gamepad` (buttons, thumbstick, haptics) in the `xr-standard` mapping, from OpenXR's action sets.
- **Hands.** `XRHand`, 25 joints a hand, each with a pose and radius: OpenXR's `XR_EXT_hand_tracking` gives the same joints plus a palm, and the simulator has it. Pinch arrives as `select` without it.
- **The frame's cost.** Each frame is copied into the headset's image (upside down: Metal's and Direct3D's first row is the top one) and, on Metal, waited for with `glFinish`. A shared event instead of the wait, and drawing straight into the image where its rows are GL's way up.
- **The window during a session.** It shows nothing: a browser mirrors one eye.
- **Smaller.** `bounded-floor` (needs the play area's outline), `framebufferScaleFactor`, depth handed to the runtime for reprojection, `inline` sessions, a session before the page has a WebGL context.
- **AR.** `immersive-ar` is wired to the alpha blend mode and has never run. Then hit testing, anchors, planes and meshes, depth: each its own OpenXR extension and its own WebXR module. `immersive-ar` on an iPhone over ARKit is a separate back end, not this one.
- **Layers and WebGPU.** `XRWebGLBinding` quad and cylinder layers for sharp interface panels; `XRGPUBinding` once the spec settles.
