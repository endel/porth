# Handoff: birds speed against Chrome (2026-12-07, ninth issue)

For a fresh session picking up the speed work. Background and history are in `docs/roadmap.md` ("Speed: the plan",
newest entries first), `docs/research/porffor-type-feedback.md`, `docs/research/gl-thread.md` and
`docs/porffor-performance.md`. This file is what you need to start without reading those first.

## The goal and the rules

- **Goal** (a Stop hook enforces it and fires after every turn): "benchmarks for 'birds' project built with
  porth+porffor should beat Chrome". It is **not met, and level since the afternoon of 2026-12-07**. With both
  windows on a lit screen and neither held to the display's rate, the best porth build's frame is **as long as
  Chromium's** (`birds-mt6use`: types kept and members typed through them, "Where it stands"; two series of
  alternating rounds, about 15:20 and 15:55, eleven rounds kept: `hm` 5.27-5.57 ms against 5.34-5.50, means 5.46
  and 5.43, 22.57 M cycles a frame on the main thread against 22.61 M; `hn` 5.46-5.76 against 5.42-5.63, means
  5.54 and 5.54, 23.11 M against 23.16 M; Chromium at its usual 22-23 M, so the series are not void; the first
  round of `hm` read 73 M instructions a frame for porth, twice the work, and is dropped). A third series at
  about 18:00 with `birds-mt10use` (tuples typed as well) read 1.6% behind: 5.50-5.59 ms against 5.43-5.51, means
  5.55 and 5.47, 23.01 M cycles against 22.80 M. **All 17 rounds: 5.52 ms against 5.48, 0.7% behind.** Level is
  not ahead:
  what is left to take is below ("What's still worth exploring"), large pages first. That morning it was
  **about 7% longer** (four alternating rounds, about 11:30: `birds-kt1use`, compiled with `--bigint-by-unit` and with its TypeScript's types kept,
  5.72-5.84 ms against 5.30-5.51; the main thread's cycles a frame 24.0 M against 22.5 M. Five rounds at about
  09:00 with `birds-bu1use`, the same without the types, read 6.5%: 5.61-5.94 ms against 5.34-5.58, 24.2 M
  against 22.4 M. With windows shown the two cannot be told apart; hidden, the types take 2.8% of the cycles
  off). Before `--bigint-by-unit` it was about 10% (nine alternating rounds in
  two series, 2026-12-06 about 22:15 and 2026-12-07 about 01:25, builds for processors with AVX2: `birds-r26use`
  5.90-6.09 ms against 5.37-5.61, `birds-r30use` 5.98-6.18 against 5.36-5.53; the main thread's cycles a frame
  24.9 M and 25.4 M against 23.1 M and 22.9 M). The night before the same kind of build read 12% (about 02:50, six
  rounds of `birds-r21use`: 5.90-6.24 ms against 5.25-5.54; 25.2 M cycles against 22.7 M). The best build that runs
  on any 64-bit processor,
  `birds-r17use`, read 15% the evening before (six rounds: 6.31-6.51 ms against 5.42-5.64; 26.7 M cycles against
  23.2 M) and takes 2 to 6% more cycles than r21use when the two take turns (two series). The afternoon of 2026-12-05 read 15% as
  well (`birds-r10use`: 6.33-6.48 against 5.37-5.78, 26.9 M against 23.2 M), although r17use runs **4.5% fewer cycles than r10use** when the two take turns with
  their windows shown: by the evening one and the same porth build cost 4% more cycles than in the afternoon, and
  Chromium did not ("Where it stands" has what is known of that). Earlier that day 18% (before the GL ring's
  change), 23% (before room hints), and in the morning 24 to 29%. Figures older than 2026-12-05 compared a hidden
  porth window with a visible Chromium one, which is not the same test: see "The fair benchmark".
- Commit as you go, and **push when the user says so**. On 2026-12-06, at their word, `birds-bringup` was merged
  into `main` (merge commit e394a82) and both were pushed, with porffor's `perf/math-storage` at 33000e28; what is
  committed after those is local until they say so again. Later that day, at their word again, `main` was moved to
  pin porffor 33000e28 (c45a5c1) and pushed with this file (4e98e65), CI green on both. `birds-bringup` is ahead of
  that by what the evening, the night and the morning added (3915c30, 3dbe223, 82856c8, d063cf7, 6f621e6, 073c704,
  2bf5c63, e092140, e0c1079, 835414e, 8b2fd8a, d99b211, 920d649 and this issue of the file), not pushed. porffor's
  `perf/math-storage` is six commits ahead of what is pushed (65473183 `--bigint-by-unit`, 595f0cfc and c84fdd73
  for TypeScript modules, db627c7d for typed members, 2b9c749e for types beside a compiled module, 16f2d32e for
  tuples),
  local as well. A push to `main` runs CI on Windows and macOS, and
  nothing else does but a pull request: see "Pitfalls that cost time" for what the merge's first run found.
  Leave **the birds repo (`~/Projects/birds`) untouched**: read it, build from it,
  never write to it. Its working tree has the user's uncommitted edits, which change during sessions.
- End every commit message with `Assisted-by: <model name>`. No Co-Authored-By or Claude-Session lines.
- Measure only on plain release builds, with no screensaver running and the display's state known (below).
  Wait for a quiet machine (`quiet.sh`). Every series script holds the display awake since 2026-12-06, for hidden
  runs too: a screensaver that started in the five minutes between two series ran through the next one and voided
  it (hidden runs then count the misses of shown ones).
- Other Claude sessions on this machine run their own benchmarks (a headless Chrome from `run8.mjs`, a Playwright
  Edge from birds' `scripts/bench/bench.mjs`). Don't touch them or their processes; `quiet.sh` waits them out.
- Since 2026-12-05 a session works in this same checkout on other things (`examples/crashcat/`, `scripts/bench.js`,
  `dist/crashcat-*`) and times its own runs. The two agreed on a lock: wrap every timed round and every heavy
  build in `~/.cache/porth/speed-scripts/benchlock.sh <who> <what> <command...>` (it holds the directory
  `~/.cache/porth/bench.lock`, whose file `owner` says who and since when; older than 45 minutes counts as left
  over). That session builds from frozen copies of porffor, not from `vendor/porffor`'s working tree; it committed
  one change of its own there (4e7b280b, below) and says the user asked it to. **Have nothing else of yours waiting
  on the lock while a series of yours runs**: two waiting jobs made one series' frames 6.4 to 10.6 ms (each waiter
  started a PowerShell every 5 s; `benchlock.sh` now sleeps with `/usr/bin/sleep`, and the rule stays).
- **The user answered the three open questions on 2026-12-07** (a question dialog; each answer the option marked
  as recommended). Large pages ("What's still worth exploring", 1): "You grant it", so the account now holds
  "Lock pages in memory" (added that morning with `~/.cache/porth/speed-scripts/grant-lock-pages.ps1`, that one
  right and nothing else; `-Remove` takes it away). **It is in a token only after they sign out and in**: check
  `whoami.exe /priv` for SeLockMemoryPrivilege, and if it is there, large pages are the first thing to measure.
  Arithmetic that throws on a BigInt in modules that name none (14): "Behind a build switch", off by default: done
  as porffor's `--bigint-by-unit`. The processor a release build may assume (15): "v2 by default": done (2bf5c63).
  The answers say what to build; pushing and moving `main` still wait for their word.

## Repos and where things are

- porth: branch `birds-bringup`, in `main` since 2026-12-06. `main` pins porffor 33000e28 since that day as well:
  at the user's word the fork's `porth` branch (the one porth's submodule follows) was moved up the 80 commits to
  `perf/math-storage` and the pointer committed, so a fresh clone compiles with this work's compiler changes.
  A compiler commit after 33000e28 shows `vendor/porffor` as modified in porth's status again: leave the pointer
  uncommitted then, moving it and the fork's `porth` branch is the user's to ask for. `examples/.try/` (untracked) holds 37 small test programs
  that copy birds' hot patterns (dabs, pack, mathstore, icpoly, absent, upchain, setters, mapiter, …), each checked
  against node (`try.sh` builds and runs them, `cmp.sh` compares with node's output).
- porffor (`vendor/porffor`, the user's fork, remote `endel/porffor`): branch **`perf/math-storage` at 16f2d32e**
  (six commits, with 2b9c749e and 16f2d32e after those named here, local: not pushed, and porth's pointer not moved, so `vendor/porffor` shows as modified:
  65473183 `--bigint-by-unit`, 595f0cfc and c84fdd73 for TypeScript modules, db627c7d for typed members, all in
  "Where it stands". Both
  switches reach a build only with this working tree or a copy of it: `--porffor=--bigint-by-unit`, and
  `PORTH_KEEP_TYPES=1` in the environment, which with the pinned compiler does not build. A porth option for
  each and lines in the README belong with the next bump). Under it **33000e28**
  (pushed, and the fork's `porth` branch is at the same commit; 33000e28 is the collector's `PORF_GC_STATS`):
  this work up
  to 83a4ca9c (functions with a try declared `noinline`), on it the other session's
  4e7b280b (arrays known by where they are made: what a function always returns, consts made by such calls,
  parameters given an array at every call; `PORF_NO_ARRAY_RETURN_TYPES=1` at compile time leaves it out). That
  one is neutral on birds, measured as a patch on 2e2a9562 with a profile of its own (`birds-arr1use`: 44.66 M
  instructions a frame against 44.73 M, 23.29 M cycles against 23.32 M at equal misses) and 11% of a frame on
  their physics benchmark. `birds-bu0use` is the first birds build from it (33000e28, with a profile of its own at
  x86-64-v3: `~/.cache/porth/pgo/birds-seed11-33000e28-x86_64_v3.profdata`). After changing a builtin (`compiler/builtins/*.ts`) run
  `node --experimental-import-text compiler/precompile.js` in vendor/porffor, **twice** if the new builtin is called
  earlier in its file than it is defined (it compiles to a call of undefined otherwise).
- Node 26 is needed and isn't on PATH: `/c/Users/endel/AppData/Roaming/nvm/v26.12.1/node.exe`.
- Builds: **`dist/birds-mt10use` is the newest build** (porffor 16f2d32e as the frozen copy `membertypes5`, porth
  920d649, profile `birds-seed11-membertypes5-kept-x86_64_v3.profdata`; shown it reads no better than mt6use, see
  the goal's lines). **`dist/birds-mt6use` is the one the level result was measured with** (2026-12-07 afternoon: as kt2use below, from the frozen copy
  `~/.cache/porth/porffor-snap/membertypes3`, the same code as db627c7d, with porth 8b2fd8a and the profile
  `~/.cache/porth/pgo/birds-seed11-membertypes3-kept-x86_64_v3.profdata`; again:
  `PORTH_KEEP_TYPES=1 BARGS=--porffor=--bigint-by-unit PORTH_CPU=x86_64_v3 pgochain2.sh <tag> C:/Users/endel/.cache/porth/porffor-snap/membertypes3`).
  Steps on the way to it, to compare with: `birds-ft2use` (class fields only, copy `fieldtypes1`), `birds-mt2use`
  (members within one module, `membertypes1`), `birds-mt4use` (across modules, `membertypes2`: **has the
  `new Map()` hole described in "Where it stands", don't ship it**). Before those,
  `dist/birds-kt2use` and `dist/birds-kt1use`, level with each other (2026-12-07:
  `--porffor=--bigint-by-unit`, `PORTH_KEEP_TYPES=1`, `PORTH_CPU=x86_64_v3`, porth e0c1079's platform code;
  kt2use from the frozen copy `~/.cache/porth/porffor-snap/c84fdd73` (the same code as `typed2`) with the
  profile `~/.cache/porth/pgo/birds-seed11-typed2-kept-x86_64_v3.profdata`, kt1use from `typed1`, which is
  595f0cfc without c84fdd73, with `birds-seed11-typed1-kept-x86_64_v3.profdata`). To compare with:
  `dist/birds-kt0use`, kt1use with the types compiled away (`birds-seed11-typed1-x86_64_v3.profdata`), and the
  morning's pair for `--bigint-by-unit`, `dist/birds-bu1use` with the switch and `dist/birds-bu0use` without
  (frozen copy `bigunit1`, `birds-seed11-bigunit1-x86_64_v3.profdata` and
  `birds-seed11-33000e28-x86_64_v3.profdata`). To build one again:
  `PORTH_KEEP_TYPES=1 BARGS=--porffor=--bigint-by-unit PORTH_CPU=x86_64_v3 pgochain2.sh <tag> C:/Users/endel/.cache/porth/porffor-snap/c84fdd73`
  (`bbuild.sh` hands `$BARGS` to `porth build`; the environment goes through to it). **On 2026-12-07 the disk filled and most older builds were
  removed from `dist/`** ("Pitfalls"): left are bu0use, bu1use, r10use, r10sym, r17use, r20use to r31use, nbuse and
  arr1use (and, made since, kt0use, kt1use and kt2use with their `gen` builds); the others named below can be made again from the frozen compiler copies and the profiles, which are
  all kept. Before bu1use **`dist/birds-r21use` was the best build** (porffor 83a4ca9c from its frozen copy
  `~/.cache/porth/porffor-snap/83a4ca9c`, built with `PORTH_CPU=x86_64_v3` and the profile made at that level,
  `~/.cache/porth/pgo/birds-seed11-83a4ca9c-x86_64_v3.profdata`; it runs on processors with AVX2 only).
  **`dist/birds-r17use` is the best that runs on any 64-bit processor** (the same copy, compiled with its profile
  `~/.cache/porth/pgo/birds-seed11-83a4ca9c.profdata` by porth a99bf2e: no frame pointers, cold blocks moved
  out). Of the night of 2026-12-06: `birds-r23use` (`PORTH_CPU=x86_64_v2` and its own profile), `birds-r22use`
  (r21use with the collector's statistics, from the scratch copy `porffor-snap/nur`), `birds-r20use` (r17use with
  `-mllvm -hotcoldsplit-max-params=16`: nothing). Of the evening before: `birds-r18use` (the same C and
  profile under ThinLTO with the cold blocks moved out at the link: 5% fewer instructions, no fewer cycles),
  `birds-r16use`, `birds-r15use` and `birds-r12use` (porffor 2e2a9562 and its profile: cold blocks moved out,
  ThinLTO, and neither, all three without frame pointers), `birds-r13use` and `birds-r14use` (`PORTH_CPU=x86_64_v3`
  and `v2` with the baseline's profile, which does not fit them: void), `birds-arr1use` (the other session's patch on 2e2a9562), `birds-r10sym` (r10use's C with
  `--symbols`, for profiles by line). **`dist/birds-r10use`** was the best before (porffor 2e2a9562, compiled with
  its profile `~/.cache/porth/pgo/birds-seed11-2e2a9562-ring.profdata`, porth f3dc4f8's platform code). Before it:
  `birds-r9use` (the same porffor before the GL ring's change; it takes `PORF_NEW_SITES_OFF=1`), `birds-r4use`
  (d83b7b22, without room hints), `birds-r3use` (1c444790), `birds-r2use` (ca7a1738), `birds-dvuse` (9c2a7009),
  `birds-pgouse` (f8822916), each with its own profile; `birds-r4use-sym` and `birds-r7use-sym` are `--symbols`
  builds to sample (without and with room hints); `birds-kscnt` counts cache hits per site (below). Experiments
  that did not pay: `birds-r5use` and `birds-r6use` (the deeper prefetch), `birds-r11use` (a loop's first step
  asking for a short list's objects, and loops over a Map's or Set's values asking ahead; it takes
  `PORF_PREFETCH_HEAD_OFF=1`), `birds-r4f` (takes `PORTH_FLIP=1`, a switch since removed from the tree).
- Build birds (~7 minutes; every birds build uses one work directory, `~/.cache/porth/build/4914100303c94a35`, so
  **never run two at once**):
  ```sh
  cd /c/Users/endel/Projects/porth
  $NODE bin/porth.js build ../birds/packages/client/index.html --release --name birds -o dist/birds-<name> \
    --assets ../birds/packages/client/public
  ```
  The generated C is in that directory's `units/`. `PORTH_PORFFOR=<a porffor checkout>` compiles with another
  porffor: make a frozen copy (`git archive <commit> | tar -x -C ~/.cache/porth/porffor-snap/<commit>`) and the
  working tree can be edited while builds run.
- Scripts and tools of the 2026-12-04/05 sessions: copies in **`~/.cache/porth/speed-scripts/`** (they name that
  session's scratch directory in `S=`: change it). Profiles: `~/.cache/porth/pgo/`. LLVM's profile tools:
  `~/.cache/porth/tools/llvm-pgo-22.1.8/`.
- What the measurements printed: **`~/.cache/porth/speed-results/`**. `series/` has the table every counted
  series ended with, one file a series tag (`lvl`, `trio`, `nur`, `pol2`, `hcp`, `nt` and those of 2026-12-05).
  `2026-12-06/` has that night's files run by run (counters, frame times, the builds' logs; the head-to-head's
  rounds are `w1` to `w6`), the logs of the two profile chains and `nursery-by-cost.diff`. `earlier/` has the
  runs of 2026-12-04 and 05 that were still in the scratch directory (the evening's head-to-head is `six`).
  A scratch directory does not outlast a restart: copy a series there when it ends.
- Memory (`~/.claude/projects/C--Users-endel-Projects-porth/memory/`): `birds-fair-benchmark.md`, `speed-goal.md`,
  `birds-native-build.md`, `birds-pgo-build.md`, `porffor-precompile-twice.md`, `hardware-counter-tools.md`,
  `bench-lock-with-other-sessions.md`, `porth-build-cache-fills-disk.md`.

## The fair benchmark

Only this comparison counts: the same scene, the same GPU, the same clock, **and the same screen conditions**.
- URL: `http://127.0.0.1:5290/?autostart=1&offline=1&quality=medium&pace=0&renderer=webgl&res=1&tod=0.5`. The
  browsers need the user's birds vite dev server on :5290 (ask the user if it is down; don't start one in their repo).
  porth runs don't need it (the page is built in).
- Seeded: `PORF_RANDOM_SEED=7` natively, `--seed 7` for the browsers. `Date.now()` frozen: `PORTH_BENCH_EPOCH` /
  `--epoch 1795608000000`. A fresh, empty save each run: `PORTH_DATA=<new empty dir>`. Window 1258x790 (Chromium's
  page is 1266x730; porth at that size ran the same). Counting starts when birds' HUD shows: `#hud:not([style*=none])`.
- Compare porth's **"script and present"** line with the browser's **frame interval**.
- Browsers on the RTX 3070 (`--flag --force_high_performance_gpu`). Chromium 158 (Playwright's):
  `--browser C:/Users/endel/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe`. Edge
  (`C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`, bench-url's default) is within its spread. Throw
  away browser runs that report no WebGL renderer or show `recovered=1`.
- **Lift the display's cap on the browser:** `--flag --disable-frame-rate-limit --flag --disable-gpu-vsync`. Without
  them Chromium's frame interval stops at the display's 6.08 ms (165 Hz) however fast its script is. porth's bench
  mode already runs uncapped.
- **The screen decides a sixth of the result (found 2026-12-05).** While the desktop is being composed at the
  display's rate (a visible window showing new frames, or a running screensaver) everything on this laptop's CPU runs
  about 15% slower: Chromium's script 4.3 ms a frame with the display asleep, 4.9 with it lit; porth's 5.5 with its
  window hidden, 6.4-6.5 with it shown on a lit display. (A sampled profile of the two porth cases has the same code
  taking 22% more cycles, memory-heavy functions most, and `PORTH_GL_THREAD_STATS` no waiting on the GL thread: the
  page's thread itself runs slower.) A hidden porth window (`PORTH_HIDDEN=1`) never pays this, and a browser's window
  always does unless the display sleeps. So:
  - **Against a browser: porth with its window shown (`PORTH_HIDDEN=0`), the display held awake** (`awake.sh`,
    below). This is what a player gets.
  - Build against build: hidden windows are fine and quieter, but the display must be in one state throughout and no
    screensaver running.
  - This machine's display sleeps after 10 minutes without input and its screensaver starts after 5.
    `SystemParametersInfo(SPI_SETSCREENSAVEACTIVE, 0)` does not last (Windows had it back on within hours), a running
    screensaver is on a desktop of its own that simulated input does not reach, and it makes hidden runs 15% slower
    too. `awake.sh` stops it and holds the display on; check its output line.

  | alternating rounds | ms a frame |
  |---|---|
  | **2026-12-06, 02:45 to 03:05, six rounds:** Chromium, uncapped, display lit | 5.25-5.54 |
  | porth `birds-r21use` (built for x86-64-v3 with a profile made at that level), window shown, display lit | 5.90-6.24 |
  | **2026-12-05, evening, six rounds:** Chromium, uncapped, display lit | 5.42-5.64 (script 4.97-5.19) |
  | porth `birds-r17use` (no frame pointers, cold blocks moved out), window shown, display lit | 6.31-6.51 (script 6.09-6.28; a seventh run, the series' first, took 7.56 with 252 K misses and is left out) |
  | **afternoon, four rounds:** Chromium, uncapped, display lit | 5.37-5.78 (script 4.92-5.30) |
  | porth `birds-r10use` (room hints, the GL ring's change), window shown, display lit | 6.33-6.48 (script 6.11-6.25) |
  | **before the GL ring's change, four rounds:** Chromium, uncapped, display lit | 5.34-5.83 (script 4.90-5.38) |
  | porth `birds-r9use` (room hints), window shown, display lit | 6.36-6.61 (script 6.13-6.37) |
  | **before room hints, four rounds:** Chromium, uncapped, display lit | 5.41-5.56 (script 4.95-5.11) |
  | porth `birds-r4use`, window shown, display lit | 6.53-6.91 (script 6.30-6.68) |
  | **morning, three rounds each:** Chromium, uncapped, display lit | 5.29-5.40 (script 4.85-4.96) |
  | porth `birds-r3use`, window shown, display lit | 6.71-6.86 (script 6.40-6.55) |
  | porth `birds-r3use`, window hidden, display lit | 5.63-6.06 |
  | Chromium, uncapped, display asleep | 4.64-4.77 (script 4.27-4.39) |
  | porth `birds-r3use`, hidden, display asleep | 5.67-5.74 (one run with the window shown: 5.99) |
  | porth `birds-r3use`, hidden, a screensaver running on a lit display | 6.52-6.72 |
  | Chromium at the display's rate (the old comparison) | 6.08-6.09 |

- **Count, and time.** A frame's time alone misled twice on 2026-12-05: this laptop's clock moves between 4.2 and
  2.3 GHz with its heat, a frame's time with it, and three timed comparisons had room hints 2 to 4% slower where
  counting has them 3% faster. `pmcrun.sh <tag> <build> [VAR=value ...]` (speed-scripts; an elevated terminal)
  runs one bench with the processor's counters read beside it and prints, for the main thread over six seconds of
  the measured frames: ms a frame, **instructions, cycles and last-level cache misses a frame**, and the clock
  (cycles a second). `pmcab.sh <tag> <A> <B> <blocks>` runs two builds A B B A that way and prints the means,
  `pmcabenv.sh <tag> <build> <blocks> <VAR=value>` one build with and without a variable, and
  `h2h.sh <tag> <build> <rounds>` the build (shown) against Chromium (`pmcbrowser.sh`), 45 s before each run
  (`h2hrun.sh` is the same with the display held awake for as long as it takes).
  `pmcn.sh <tag> <blocks> <pause> <build>...` takes any number of builds, runs each block in order and back
  (A B C C B A) with the pause between blocks, and prints each build's means and its median cycles without the
  runs under 3 GHz or under 30 M instructions (throttled; not the main thread). `pmcns.sh` is the same with the
  windows shown and the display held awake: **use it for anything that is to be believed against Chromium**.
  - Compare cycles a frame (they spread about 3% run to run where the time spreads 15%) and misses (what a change
    to memory did shows there first). Cycles fall a little with the clock too (a wait for memory is fewer cycles
    at a lower clock), so compare runs whose GHz are alike.
  - **After about 12 minutes of runs back to back the clock drops to 2.3-2.4 GHz and a frame takes 10 ms**: twice
    the fourth block of a series did. Throw such runs away (the GHz column shows them), and keep a series to three
    blocks or rest the machine between. By the evening it came sooner, at the seventh and eighth run of a block
    even after 200 s of rest: blocks of six runs, 200 to 240 s between them.
  - The misses of one build drift by 20% within a block (133 K to 170 K hidden) and take cycles with them. For a
    change that cannot change what memory is touched (a compiler flag), also compare the cycles put at one miss
    count (cycles - 60 x (misses - the series' mean)): it took the noise out of every such comparison of the
    evening. Instructions a frame hold to 1% and say at once whether a change did anything.
  - What a change gains hidden it gained shown too, the one time both were counted (two changes of 2% each
    hidden, 4.5% together shown), but a head-to-head is only as good as the hour it is run in: see the evening's
    drift under "Where it stands".
  - The best comparison is **one build both ways**: a switch read at run time that turns the change off
    (`PORF_NEW_SITES_OFF=1`, `PORTH_GL_RING_RESTART=0`). Two builds also differ by their profiles and by where the
    linker put things.
  - A pause before a counted run goes outside `pmcrun.sh` (as `h2h.sh` does it), not in `COOL=`: the counters'
    window starts with the script and would hold only the loading.
- Always alternate (old build, new build, browser, ×3 or more). This laptop's speed drifts 15-30% over a day and ~4%
  run to run, and **the first run after a rest is the fastest**: back to back, runs of one build climb 3 to 6% (heat).
  Pause 45 s before every run (`COOL=45` in `builds.sh`; the same before a browser run). After hours of builds and
  runs the pauses no longer hold it (2026-12-05 afternoon: one build 5.56 to 6.40 ms hidden, 6.45 to 7.03 shown,
  where the morning's rounds stayed within 1%): then `abba.sh <tag> <A> <B> <blocks>` (speed-scripts) runs A B B A
  back to back with no pause after two runs thrown away, at the heat the laptop then stays at (about 15% slower
  than rested, the same for both), and prints the two means. Eight pairs told 3.7% apart at about twice its
  standard error; less than that needs more pairs. The "script cpu" bench line
  (the page thread's CPU time) tracks the wall clock, so the spread is the machine's own clock and heat.
- The GL thread and the canvas thread are on by default on Windows, and the GL thread on desktop macOS too (crashcat's
  example: 4.2 against 4.7 ms a frame); `PORTH_GL_THREAD=0` / `PORTH_CANVAS_THREAD=0` turn them off.

The scripts (in `~/.cache/porth/speed-scripts/`; a reboot clears a session's scratch directory):

`awake.sh <seconds>`, started in the background before a round and given the round's length:
```sh
#!/bin/sh
powershell -NoProfile -Command "\$s = @(Get-Process | Where-Object { \$_.Path -like '*.scr' }); if (\$s.Count) { \$s | Stop-Process -Force; Start-Sleep -Milliseconds 800 }; Add-Type -Namespace W$$ -Name K -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void mouse_event(uint f, int dx, int dy, uint d, System.UIntPtr e); [DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f); [DllImport(\"user32.dll\")] public static extern bool SystemParametersInfo(uint a, uint b, ref int c, uint d);'; [W$$.K]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero); [W$$.K]::mouse_event(1, -1, 0, 0, [UIntPtr]::Zero); \$was = [W$$.K]::SetThreadExecutionState([uint32]2147483651); \$r = 0; [W$$.K]::SystemParametersInfo(0x72, 0, [ref]\$r, 0) | Out-Null; 'awake: screensavers stopped ' + \$s.Count + ', running now ' + \$r + ', execution state was 0x' + \$was.ToString('x'); Start-Sleep -Seconds $1"
```
(`powercfg /requests` shows powershell.exe under DISPLAY while it holds. Written `0x80000003`, the flags fail to
convert and nothing is held: that is what the `[uint32]` is for.)

`quiet.sh`: waits for no birds.exe, no benchmark browser, no other session's benchmark, and CPU load under 15%:
```sh
#!/bin/sh
for n in $(seq 1 900); do
  out=$(powershell -NoProfile -Command "\$b = @(Get-Process birds -ErrorAction SilentlyContinue).Count; \$e = @(Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { \$_.CommandLine -like '*porth-bench*' -or \$_.CommandLine -like '*playwright_chromiumdev_profile*' }).Count + @(Get-Process chrome-headless-shell, chrome -ErrorAction SilentlyContinue).Count; \$o = @(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$_.CommandLine -like '*bench.mjs*' -or \$_.CommandLine -like '*run8.mjs*' }).Count; \$l = (Get-CimInstance Win32_Processor).LoadPercentage; \"\$b \$e \$o \$l\"")
  set -- $out
  if [ "$1" = 0 ] && [ "$2" = 0 ] && [ "$3" = 0 ] && [ "$4" -lt 15 ]; then exit 0; fi
  powershell -NoProfile -Command "Start-Sleep -Seconds 2"
done
echo "quiet: still busy ($out)" >&2
```

`builds.sh <round> <runs> "<build names>" [VAR=value ...]`: alternates porth builds (`dist/birds-<name>`); add
`PORTH_HIDDEN=0` at the end for a shown window:
```sh
#!/bin/sh
S=<scratch dir>; P=/c/Users/endel/Projects/porth
Q='autostart=1&offline=1&quality=medium&pace=0&renderer=webgl&res=1&tod=0.5'
r=$1; n=$2; builds=$3; shift 3
for i in $(seq 1 $n); do
  for b in $builds; do
    rm -rf "$S/fresh-$r-$b$i"; mkdir -p "$S/fresh-$r-$b$i"
    "$S/quiet.sh"
    [ -n "$COOL" ] && powershell -NoProfile -Command "Start-Sleep -Seconds $COOL"
    (cd "$P/dist/birds-$b" && env PORF_RANDOM_SEED=7 PORTH_HIDDEN=1 PORTH_ALWAYS_RENDER=1 PORTH_WINDOW_SIZE=1258x790 PORTH_URL="http://127.0.0.1:5290/?$Q" PORTH_BENCH=1200 PORTH_BENCH_WARMUP=3000 PORTH_BENCH_AFTER='#hud:not([style*=none])' PORTH_BENCH_EPOCH=1795608000000 PORTH_DATA="$S/fresh-$r-$b$i" "$@" ./birds.exe > "$S/$r-$b$i.log" 2>&1; echo "exit $?" >> "$S/$r-$b$i.log")
  done
done
for b in $builds; do for f in "$S/$r-$b"[0-9]*.log; do echo "== $(basename $f): $(grep 'bench 1200' "$f" | sed 's/.*script mean/script/;s/, p95.*//') | $(grep 'script and present' "$f" | sed 's/.*present mean/+present/;s/, p95.*//') | $(grep 'script cpu' "$f" | sed 's/.*cpu mean/cpu/;s/, p95.*//') | $(tail -1 "$f")"; done; done
```

The browser (`browser2.sh <log> chromium "<extra flags>"` wraps this), with `quiet.sh` and the pause before it:
```sh
(cd "$P" && $NODE scripts/bench-url.mjs "http://127.0.0.1:5290/?$Q" --frames 1200 --warmup 3000 \
  --after '#hud:not([style*=none])' --epoch 1795608000000 --seed 7 --flag --force_high_performance_gpu \
  --flag --autoplay-policy=no-user-gesture-required --browser "$CHROMIUM" \
  --flag --disable-frame-rate-limit --flag --disable-gpu-vsync) > chromium-$i.log 2>&1
# results: grep 'frame interval' in the browser logs, 'script and present' in porth's
```

## Builds with a profile (the one broad lever found: birds -23%)

`pgochain.sh <tag> <porffor checkout>` does all of it in about 25 minutes (`pgochain2.sh` skips the plain build,
20 minutes): a plain build, an instrumented one
(`PORTH_PGO_GEN=~/.cache/porth/tools/llvm-pgo-22.1.8/libclang_rt.profile-x86_64.a`), a training flight on another
seed (11) with `LLVM_PROFILE_FILE=<dir>/birds-%p.profraw`, `llvm-profdata merge` of the main process's file, and the
build with it (`PORTH_PGO_USE=<file.profdata>`).
- No LLVM needed: `PORTH_PGO_GEN=1` compiles the profile runtime from `platform/profile` (compiler-rt 22.1.8),
  and `node bin/profdata.mjs <binary> <file.profraw> <out.profdata>` stands in for `llvm-profdata merge` (one raw
  file, macOS: it reads the binary with otool). webgpu-cubes: script time -5%, whole-process CPU 1.02x Chrome.
- A profile fits only the C it was made from: after any change to porffor or to birds, train again. Kept as
  `~/.cache/porth/pgo/birds-seed11-<porffor commit>.profdata` (83a4ca9c is the current one). It can be used again
  for a build that differs only in compiler flags: the "use" build alone, 6 minutes (10 under ThinLTO).
- **And it fits one processor level only.** `PORTH_CPU` changes what porf.h's `porf_floor`, `porf_ceil` and
  `porf_trunc` compile to (one instruction from SSE4.1 on, a convert and compares before), so every function
  that floors (1,220 places in 210 of birds' units) has other blocks than the profile counted, and clang drops
  such a function's counts without a word (build.zig passes `-Wno-profile-instr-out-of-date`). `birds-r13use`
  and `birds-r14use` were built for v3 and v2 with the baseline's profile and counted 5% and 2% slower than the
  baseline; with a profile made at its own level v3 is 4 to 6% faster and v2 3% ("Where it stands"). Set the variable for the
  whole chain: `PORTH_CPU=x86_64_v3 pgochain2.sh <tag> <porffor copy>`. Kept as
  `birds-seed11-83a4ca9c-x86_64_v3.profdata` and `...-x86_64_v2.profdata`.
- **A build with a profile moves each function's cold blocks out of it** (porth a99bf2e: `-mllvm
  -hot-cold-split`, LLVM's hot/cold splitting; 2% of the cycles, "Where it stands"). The pass has no check for a
  `setjmp` among the blocks it moves (HotColdSplitting.cpp and CodeExtractor.cpp of LLVM 22 read for it), and a try
  whose `setjmp` went out with part of its body would jump back into a frame that is gone. It leaves `noinline`
  functions whole, so porffor from 83a4ca9c on declares every function with a try so (rendered functions,
  coroutine functions, the runtime's five). **With an older porffor add
  `PORTH_CFLAGS="-mllvm -hot-cold-split=false"`.**
- ThinLTO (`PORTH_LTO=thin`) leaves that pass for the link, where the compiler's flag does not reach it. zig's
  linker reads the `LINK` variable as link.exe does: `LINK=/mllvm:-hot-cold-split` in the build's environment
  turns it on there (`birds-r18use`). zig's cache does not know the variable: change a flag as well
  (`PORTH_CFLAGS=-DX=1`) or it hands back the earlier link. Only the program's units go through the link's
  optimizer (the platform code and the libraries are plain objects), so the `noinline` guard covers it.
- The run writes seven .profraw files of nearly one size. The main process's is the one in which `p_yddyhg__write`
  (Bird.write) has counts: `llvm-profdata show --all-functions --counts`.
- A context-sensitive second round (both variables given: build.zig then passes `-fcs-profile-generate`; merge the
  first profile with the second run's file) changes nothing on birds (6.13 against 6.11 ms). Not worth its time.

## Where it stands

- **Under equal conditions porth's frame is about 7% longer than Chromium's** with `--bigint-by-unit` and the
  types kept (`birds-kt1use`, four rounds on 2026-12-07 about 11:30: 5.72, 5.81, 5.84 and 5.82 ms against 5.44,
  5.44, 5.30 and 5.51; 23.98 M cycles a frame against 22.54 M, 189 K misses against 198 K, 38.3 M instructions
  against 25.3 M), 6.5% with the switch alone (`birds-bu1use`, five rounds about 09:00, the second group
  below), which four or five rounds with windows shown cannot tell from 7%, and about 10% with neither. The
  two series with neither, windows shown:
  `birds-r26use` on 2026-12-06 about 22:15, four rounds, 6.05, 5.90, 6.02 and 6.09 ms against 5.61, 5.37, 5.51
  and 5.51 (9%); `birds-r30use` on 2026-12-07 about 01:25, five rounds, 5.98, 6.01, 6.18, 6.03 and 6.10 against
  5.45, 5.36, 5.53, 5.47 and 5.47 (11%). Counted on the main thread: 24.89 M and 25.38 M cycles a frame against
  23.10 M and 22.88 M, 189 K and 190 K last-level cache misses against 199 K and 197 K, 41.1 M and 41.6 M
  instructions against 25.2 M. r30use is r26use with the batches below, which are worth half a percent: the two
  series differ by what a series can tell. porth's instructions a frame went from 40.6 M to 43.0 M between rounds
  of one build (Chromium's from 24.9 M to 25.4 M): the flight is not the same twice (what the workers send arrives
  in other frames; two runs' dumps of one frame differ in 79% of their pixels). The night before, `birds-r21use`,
  six rounds: 12% (5.90-6.24 ms against 5.25-5.54; 25.2 M cycles against 22.7 M, 198 K misses against 196 K,
  41.8 M instructions against 25.3 M). For `birds-r17use`, which needs no AVX2, the evening before that: 15%
  (6.31-6.51 ms against 5.42-5.64; 26.7 M cycles against 23.2 M, 209 K misses against 199 K, 44.4 M instructions
  against 25.2 M).
- What the late morning of 2026-12-07 gained and learned (TypeScript's types):
  - **birds' annotations now reach the compiler, behind a switch: 4.5% fewer instructions and 2.8% fewer cycles a
    frame hidden; with windows shown the gap to Chromium reads the same.** porth has esbuild compile every
    module's types away, and porffor believes a .ts file's annotations: a parameter, a variable or a return said
    to be a number, a string, an array or a typed array is not tested for one (a class's or an interface's name
    says nothing to it, an optional parameter stays unknown, `x as T` types the expression). With
    `PORTH_KEEP_TYPES=1` (porth e0c1079) a TypeScript module of the project is handed over as written, named
    .mts. Modules esbuild has to fill in stay as they were (import.meta.env, process.env, a browser global porth
    renames so that porffor does not bind node's: `fetch`, `navigator` and the rest of `browserGlobals`), and so
    do workers' scripts, CommonJS and node_modules: of birds' 144 TypeScript modules 138 are kept. Counted,
    hidden, each build with a profile of its own at x86-64-v3 (`kt` series, three blocks): `birds-kt1use`
    37.66 M instructions, 19.79 M cycles and 120 K misses a frame against `birds-kt0use` (the same compiler, the
    types compiled away) 39.45 M, 20.36 M and 119 K; over all six runs of each, 37.70 M instructions against
    39.48 M. In the C of birds' own units: 45,685 number tests against 52,243 and 36,799 calls of the shared
    slow paths against 38,398. Most of what is tested is not a parameter but read from an object or an array.
    Shown, against Chromium (`x6`, four rounds): 7.0% behind, as in "The goal"; and the morning's build beside
    this one (`sh1`, two runs each): bu1use 5.83 ms and 23.34 M cycles, kt1use 5.71 ms and 23.48 M. With windows
    shown a frame has 190 K misses where a hidden one has 120 K and runs scatter by 2%: half a million cycles
    of 24 M do not show in four rounds.
  - **It is unsafe where a program's types lie, which is why it is off unless asked for.** TypeScript checks
    nothing at run time. examples/.try/tslienum and tsliearr: a parameter said to be a number and given a string
    computes with the string's address (`twice("7")` printed 12823744), given undefined with 0 (JavaScript:
    NaN), and `typeof` of it is "number" whatever it holds; a parameter said to be `number[]` and given a number
    ended the program with an access violation. In checked code such values come from `as` on parsed data, an
    index past an array's end, `any`. birds' flight draws the scene it drew before (frame 2400 dumped and looked
    at beside the morning's). Whether a porth build should believe annotations without being asked is the
    user's to say; nothing here makes it a default.
  - **Two faults in porffor kept a program with a JavaScript entry from having its .ts modules compiled typed**
    (595f0cfc). Every snippet the compiler parses for itself (a shared helper) reset the flag that says the
    input is typed, so the annotations were lost from the first helper on; and a type's name counted as a use
    of node's global of that name (`Response`, `Blob`), which linked node's fetch, http and crypto in, 26 units
    that do not compile for Windows here. `PORF_USED_GLOBALS=1` at compile time prints the names and a module
    that names each.
  - **What is found of a directly called function now holds beside its annotations** (porffor c84fdd73). An
    annotation used to turn the finding off: a parameter always given a number then came boxed and not as an
    f64, and where the annotation was one porffor does not know (an alias, a tuple, a class) the type was lost,
    so some typed units had more tests than untyped ones (trees.ts, boat.ts). 4.8% fewer slow-path calls in
    birds' units, and a frame is the same (`ktb` series: `birds-kt2use` 38.07 M instructions and 19.99 M cycles
    at 118 K misses against kt1use 38.05 M and 20.36 M at 125 K, five runs each).
  - **A member read through a type that says what it is needs no test** (porffor db627c7d, porth 8b2fd8a; with
    typed input only, so behind `PORTH_KEEP_TYPES=1`). A pass in `compiler/typescript.js` (`moduleTypes`) collects
    what the module's classes, interfaces, type literals and aliases say of their members, follows scopes, and
    wraps a read in the `as T` the compiler already believes: `pose.yaw`, `this.f32`, the result of a method
    call, `a[i].x` where the array's element type is known (the element itself stays tested: past the end it is
    undefined), the element an array hands its callback (`forEach`, `map`, `filter`, `sort`, `reduce`, ...), what
    `at`, `pop`, `find` give and what `slice`, `filter` keep, a Map's `get` and `values()`, a Set's values, a
    Record's value by key, a `for...of` variable. Types are followed into the TypeScript modules a module imports
    (the linker's `typesOf` parses the other module for its types only; porth points a kept module's type-only
    imports at the mirrors and mirrors modules of types alone, which esbuild's graph does not have).
    **The rules that keep it sound**, each with a trap in `examples/.try/membertypes`, `membertypes2`, `mapsub`,
    `fieldtypes` (all print what node prints; `unitsts.sh <program>` builds with an older frozen copy and the
    working tree and counts the tests): never for a member or a value that may be missing (`?`, `| null`,
    `| undefined`, an optional chain), but a definite `!` field is believed; a name a scope shadows anywhere in
    the module is left alone (a type parameter called like a shape hides the shape module-wide); `new X()` is X
    as a value, so an `interface Map` beside `new Map<K, V>()` is not what that makes (**a hole of the pass's
    first cross-module version, in `birds-mt4use`, closed by the `NewOf` node and the `values` set**); a type
    reference to a name the module itself declares or imports is no longer taken for the builtin of that name
    (`ownTypeNames`); a subclass of Map or Set works where the annotation says Map or Set.
    `--no-member-types` (through `--porffor=`) turns the pass off, `PORF_MEMBER_TYPES=1` prints at exit how many
    reads it typed and which imported types it could not follow (birds: 16,974 typed, 333 not followed: `Spot`
    93, `NestView` 60, Pixi's and the engine's types). In birds' own units, tests for a number / calls of the
    shared slow paths / lines of C: annotations alone 45,654 / 35,023 / 1,057,184; class fields 43,003 / 33,645 /
    1,034,540; members in one module 34,540 / 27,855 / 972,303; across modules with callbacks 29,604 / 25,295 /
    952,028; with Maps, Sets and Records (db627c7d) 29,174 / 24,394 / 950,184 (`unitcount.sh <tag>`). A frame,
    hidden (`mt` series, six clean runs each, about 13:30): kt2use 38.24 M instructions and 20.24 M cycles at
    122 K misses, ft2use 37.41 M and 19.89 M at 125 K, mt2use 36.87 M and 19.21 M at 116 K: **3.6% fewer
    instructions and 5.1% fewer cycles** (about 3.3% at equal misses). The later steps add little a frame:
    mt4use 36.3-36.9 M and 18.9-19.4 M, mt6use 36.09 M and 19.19 M over three clean runs against mt2use's 36.53 M
    and 18.96 M in one (`mu` and `mv` series, both mostly void, below). Shown, it is what closed the gap (the
    goal's lines): porth 22.6-23.1 M cycles a frame where kt1use read 24.0 M, more than hidden runs promise, so
    part of the morning's 7% may have been the morning's (one series each; a kt2use round beside mt6use in the
    same series would settle it).
  - **A module that is not kept still says what its types are** (porth 920d649, porffor 2b9c749e). birds' audio,
    net and graphics modules name browser globals and are compiled by esbuild as before, so `Spot`, `NestView`
    and their like were types nobody could follow. porth now writes such a module's source beside its mirror as
    `<mirror>.types.mts`, and the linker's `typesOf` reads that for types alone where the module it resolved is
    not TypeScript. 224 more reads typed; 109 are left, all through package types (`Mesh3D`, `Texture`, ...;
    `.d.ts` files are not followed). `examples/.try/twins`.
  - **A tuple's element at a literal index is what the tuple says** (porffor 16f2d32e): `v[0]` of a
    `[number, number, number]` is a number, since it cannot be past the end as far as the types go (an array's
    element can, and stays tested). Not for a computed index, an optional element, or anything at or after a rest
    element. birds has 229 such annotations (`Vec`, `RGB`): 3,000 more reads typed (20,265 in all), tests for a
    number in its units 29,048 -> 25,937, shared slow calls 24,305 -> 22,667. `examples/.try/tuples`, traps
    included, prints what node prints. A tuple shortened with `pop()` (TypeScript allows it) then reads
    undefined as a number: garbage in the arithmetic, no fault. Not measured hidden; shown, no better (above).
  - **Where the typed build's time is** (`birds-mt7s`, a `--symbols` build: `BARGS="--porffor=--bigint-by-unit
    --symbols" bbuild.sh ...`; the scratch `bbuild.sh` no longer passes `--symbols` itself; sampled with
    `PORTH_PROFILE=<file> PORTH_PROFILE_SAMPLES=<file> PORTH_PROFILE_AFTER=25`, both variables needed, then
    `lines.mjs`; 10,659 samples by kind of line of C): property reads through the inline cache 14.0%, array
    element reads and writes 11.8%, direct calls 9.6%, branches 9.6%, typed arrays 7.2%, f64 arithmetic 6.9%,
    math 3.7%, the cache's shape tests 2.1%, arithmetic still guarded for a number 2.0%, keyed reads 1.7%. The
    guarded arithmetic that types remove is nearly gone; what is left is the cost of reading a property and an
    element at all. The hottest single line is the shared keyed read (`p__main__shared`, 1.4% and about 3% with
    its neighbours), then `fbm`'s call of `noise2` and `hash2`'s return.
  - **The afternoon's hidden series were mostly void** (`mu` about 14:10, `mv` about 14:55): from the middle of a
    block on, runs at 1.9-2.8 GHz, 150-245 K misses, "too few seconds" twice. Windows Defender's scan
    (`MsMpEng` 0.9 of a core), `WmiPrvSE` and the user's Firefox were at work in the first, and the second came
    straight after a 20-minute profile chain on a hot laptop. `blocks.sh` keeps only runs at 3 GHz or more with
    30 M instructions or more and under 160 K misses; of 36 runs it kept 11. Rest the machine after a chain.
  - The stroke test written in TypeScript (examples/.try/emitts as a programmer writes it, emittsc with every
    read cast to what the checker knows; `tryts.sh`, timed in turn with `turns.sh`): 31.4 ms a pass with the
    types compiled away, 29.5 with them kept, 27.6 with the casts, node 14.0. Annotations give 6% of such a
    function and everything a checker knows another 6%; **the rest is not types** (the array reads, below).
  - **Two head-to-head series were void and looked like a win** (`x4` and `x5`, 10:45 to 11:20): porth 6.4 to
    6.8 ms against Chromium 7.6 to 8.1. Both sides were slow, each with its usual instructions a frame: Chromium
    30.4 to 31.7 M cycles where it has 22 to 23 M, porth 25.2 to 28.4 M. Something else was at work on the
    machine: two other sessions are open on the birds repo and a Firefox window has the game, but what it was is
    not known, nothing sampled it, and hidden porth runs taken between the two were normal. Twenty minutes
    later the same builds read as in the morning (`x6`). **Before believing a series, check Chromium's cycles a
    frame: 22 to 23 M.** `others.ps1` samples what else uses the processor during a series.
- What the morning of 2026-12-07 gained and learned:
  - **Arithmetic on unknown values compiled for numbers only in modules that name no BigInt** (porffor 65473183,
    `--bigint-by-unit`, off by default; the user's decision, item 14): **4.5% fewer instructions and 2.6% fewer
    cycles a frame**, the whole of what the unsound upper bound had promised. birds names BigInt in 6 of its
    1,311 modules (`PORF_BIGINT_UNITS=1` at compile time lists them), so the rule reaches nearly all of it.
    Counted hidden, each build with a profile of its own at x86-64-v3, four kept runs each in alternation
    (`bv` series): `birds-bu1use` 39.03 M instructions, 20.34 M cycles and 123 K misses a frame against
    `birds-bu0use`'s 40.89 M, 20.88 M and 119 K; at equal misses 3.8%. Against Chromium with windows shown, five
    rounds (`x3`): 5.75, 5.61, 5.82, 5.94 and 5.82 ms against 5.58, 5.34, 5.49, 5.35 and 5.41, **6.5%** (by round
    3 to 11%); 24.21 M cycles against 22.39 M, 189 K misses against 194 K, 39.8 M instructions against 25.0 M.
    What the rule is: in such a module `- * / % **`, the bitwise operators, unary `-` and `~`, `++` and `--` on
    values of unknown type give numbers and ask ToNumber on their slow paths, so a BigInt another module hands
    them throws the TypeError of `+1n` where JS would compute; what the compiler knows to be a BigInt computes
    as one anywhere, and `+` and the comparisons take one everywhere. Without the flag the C is the same byte
    for byte. Tests: examples/.try/bigunit (904 lines of every operator over every kind of value, the same as
    node with the flag and without) and bigunitthrow (21 operators throw with the flag, `+` and `<` compute).
    The stroke test (examples/.try/emit) takes two thirds of its time with the flag (about 50 ms a pass against
    75 timed beside a build; alone, 31.4 against 34.4), and its unit's C has 9 calls of the string-or-number `+`
    against 34 and 462 type tests against 542: what stays tested are parameters and what is read from objects and
    arrays, each at every use.
  - **What holds the strokes' arithmetic back is no longer what the compiler knows of types.** The stroke test
    with the flag, on a quiet machine: 31.4 ms a pass as the game calls it, 30.2 as a function whose parameters
    the compiler knows to be numbers, node 14 to 15. Sampled by line of C (`PORTH_PROFILE_SAMPLES`, `lines.mjs`,
    examples/.try/emittsl, 2,480 samples): reads and writes of array elements 35% (`P[0]`, `t.p[0]`: each read
    loads the array's length, capacity and entries, compares twice, loads the element, tests it for a hole and
    for a number; each write also asks whether the value is a reference, for the collector), arithmetic with
    its tests 18%, property reads 8%, copies 7%, the call of `emit` with its 25 values 5%. A JS engine keeps an
    array of numbers as doubles and reads one in three or four instructions.
  - **porth compiles TypeScript's types away before porffor sees them** (esbuild, bin/porth.js: "jsx and types
    compiled away"). What that costs was first read wrongly here: a TypeScript copy of the stroke test timed
    through porth showed nothing, its types having been compiled away like any others. The group above has it
    measured with the types kept.
  - Builds for x86-64 assume x86-64-v2 unless `PORTH_CPU` says otherwise (porth 2bf5c63; the user's decision,
    item 15). `PORTH_CPU=baseline` is the old default. The measuring builds say `PORTH_CPU=x86_64_v3` as before.
  - The account holds "Lock pages in memory" (the user's decision, item 1); not in a token before they sign in
    again, so large pages are still unmeasured.
  - A series is void while someone works in the birds repo: half the runs of two hidden series that morning
    read 10.4 to 10.8 ms a frame at 2.1 GHz (the page's thread waiting, as in the long runs) while a `tsx` job of
    theirs ran, and the first block after 400,000 files had been deleted read 8.6 to 9.1 ms with 240 K misses.
    `blocks.sh` waits for a quiet machine before every block and keeps only runs at 3 GHz or more with under
    160 K misses.
- What the evening of 2026-12-06 and the night after gained and learned (all in porth's platform code; the
  compiler is where it was):
  - **One run that measures a switch both ways** (porth 82856c8, `PORTH_AB`; "Tools"). Whole runs cannot tell
    1%: one build under one setting counted 39.7 to 43.6 M instructions a frame over 18 hidden runs, and one
    comparison read -2.1% of the cycles in one series and +1.5% in the next (`pb`, `pc`). Switched within the
    run, block by block, a run of 6,600 frames tells half a percent and three a quarter: nothing switched read
    +0.65, +0.21 and -0.26%, and 50 millionths of a second burned a frame (0.94% of it) +0.50, +0.79 and +0.63%.
    **Measure anything in the platform code that can be turned at run time this way.** A compiler change cannot
    be (it is another program), and stays with the counted series.
  - **A canvas drawn each frame is composed into the page on the canvas thread** (porth 3915c30;
    `PORTH_CANVAS_COMPOSE_THREAD=0` turns it off). The minimap's pixels were drawn on the canvas thread, composed
    into the page on the page's thread and uploaded from there. Now the canvas thread composes the square by the
    page's plan and hands the pixels to the GL thread itself (`porth_overlay_part`); the page's thread queues two
    small jobs. **-1.65% of the frame** (in one run both ways, three runs: 1.35, 1.59 and 2.01% shorter, 0.09 ms).
  - **An element whose animations have ended is passed by** (porth 3dbe223; `PORTH_MOTION_ENDED=0`). birds' HUD
    had 20 elements looked at each frame, 17 of them for an animation that had ended (the keys' glyphs fade in
    once, `animation: glyph-in 0.35s ease both`); 3 of its 156 animated elements are looked at now. By the frame's
    own timers 0.03 to 0.04 ms (what a frame takes beyond its script: 0.06-0.09 ms against 0.09-0.13, six runs
    each). Not measured within one run: an element passed by does not come back when the switch turns.
  - With those two, what a frame takes beyond its script is 0.06 to 0.08 ms (it was 0.19 to 0.23): the page layer
    is done with, and the hidden frame is 99% script.
  - **Calls are told to the GL and the canvas thread in batches of 4 KB** (porth d063cf7; `PORTH_GL_PUBLISH=0
    PORTH_CANVAS_PUBLISH=0` tells each one, as it was). Each of 1,880 GL commands a frame was a locked write to a
    line the GL thread reads while it looks for work. **-0.5% of the frame** (eight runs both ways, give or take
    0.17%); batches of 16 KB are no better. The GL ring's rule for starting again had to change with it (it
    starts again when the GL thread is within a quarter of what was written, not only once it has run
    everything) and now holds the ring under 420 KB where it ran 650 to 980 KB.
  - **The other threads' spinning is not in the frame.** In a minute of birds the GL thread burns 55 G cycles for
    47 G instructions and the canvas thread 14 G for 6 G: each looks for work 4,000 times before it sleeps. At
    200 looks the GL thread burns 34 G; the frame is no shorter (500 looks, one run both ways: +0.74, -0.05 and
    +0.22%). Left at 4,000 (`PORTH_GL_SPINS`, `PORTH_CANVAS_SPINS`).
  - **What a shown window costs, now measured by leaving presents out** (porth 6f621e6:
    `PORTH_PRESENT_EVERY=<n>`, `PORTH_AB=skip-present`). The notes further down had it from the miss counts ("a
    shown window adds some 50 K misses a frame to either runtime", "A shown window's cost is not porth's way of
    presenting"); this is the same thing from the other side. A hidden run's frame is 5.0 to 5.4 ms with 21 M
    cycles and 119 K misses, a shown one's 6.0 with 25 M and 190 K, for the same 41 M instructions. With three
    presents in four left out the shown frame is 10.4% shorter on the page's thread (11.3, 10.1 and 9.7%; hidden
    1.1 and 2.0%), though the GL thread makes the present. Counted over 48 s, every frame presented against one
    in four: the page's thread runs 205.9 G and 204.9 G instructions in 126.7 G cycles against 112.7 G with
    0.90 G misses against 0.72 G; `dwm.exe`'s one busy thread burns 22.7 G cycles for 9.3 G instructions with
    0.27 G misses against 9.8 G cycles and 0.12 G. The display is 1920x1080 at 165 Hz, so at 165 frames a second
    every frame porth presents is composed. **Chromium pays it too, and more**: in a run of its own (58 s at
    184.6 frames a second) the same thread of `dwm.exe` burns 43.2 G cycles for 22.4 G instructions with 0.43 G
    misses. Not a lever against Chromium, then; it is why a figure taken with a hidden window flatters either.
    Not tried: a window a quarter the size (does the cost follow the pixels), borderless full screen (whether
    the compositor steps aside), what a present costs Chromium's own main thread.
  - **Time and cycles against Chromium differ by a point.** Both main threads are on a processor 99.5% of the
    time; porth's runs at a clock 1.2% lower (cycles over reference cycles 1.806 against 1.828, series `x1`),
    and porth's six busiest threads take 361 G cycles in a minute against Chromium's 342 G. Not followed further.
  - **A long run stops testing the page's thread.** In a run of 24,000 measured frames the frame went from
    5.5 ms to 9.6 after some 12,000 while its script stayed at 5.6 to 6.4: frames wait for the GL thread. A run
    started 25 s later was there after 3,000 frames, the next after 1,200. Not looked into (the GPU's or the
    laptop's power limit is the guess). The counted series' "GHz" column is the page's thread's cycles over the
    clock's time, so it falls the same way when the thread waits: what earlier issues of this file called the
    laptop throttling to 2.3 GHz with frames of 10 ms may have been this. Cycles over reference cycles
    (`pmc.exe`'s refcyc) tells the two apart; nobody has looked.
- **The evening's drift, unexplained.** `birds-r10use` counted 26.9 M cycles and 207 K misses a frame in the
  afternoon's rounds against Chromium and 27.97 M and 215 K in the evening's series (windows shown both times),
  while Chromium counted 23.2 M and 200 K at both hours. So the evening's 4.5% (below) shows between porth builds
  run in turn and not in the ratio to Chromium. The laptop had built and benchmarked for ten hours by then, with
  a second session doing the same. Ruled out: page faults (6 a second in steady flight; the process holds
  1.46 GB), the scheduler (the main thread is switched out 72 times a second, less than once in two frames), a
  different instruction count (45.8 M against 46.0 M). A fresh head-to-head after a restart is the cheapest next
  thing to do.
- What the evening of 2026-12-05 gained (cycles a frame on the main thread, counted):
  - **generated units without a frame pointer** (porth 8c32252; release builds, and off Windows `--symbols`
    builds keep theirs): zig's default kept `rbp` in every function of the generated C for a chain nothing
    walks on Windows (the profiler unwinds by the tables, the collector reads the stack as it is, a throw is a
    `longjmp`). 43.9 M instructions a frame against 45.6 M, **-2.1% of the cycles** (22.8 M against 23.3 M, hidden,
    fewer in each of three pairs; `birds-r12use` against `birds-r10use`).
  - **a function's cold blocks moved out of it in builds with a profile** (porth a99bf2e, porffor 83a4ca9c;
    "Builds with a profile"). `Bird.write` is 655 KB of machine code, `Beast.write` 469 KB, `draw` 135 KB,
    `stepPlants` 123 KB, `cull` 103 KB; 99% of a frame's instructions come from 546 pages of 4 KB (2.2 MB of
    code) and 99% of its cycles from 1,052, where the processor remembers the places of 2,048 pages for code and
    data together. **-2.1% of the cycles** (22.90 M over 12 runs against 23.38 M over 9, hidden, two series;
    22.86 M against 23.32 M at equal misses; `birds-r16use` against `birds-r12use`).
  - **The two together with windows shown** (`pmcns.sh`, three mirrored blocks, six runs each): `birds-r17use`
    26.72 M cycles, 208.5 K misses and 44.25 M instructions a frame against `birds-r10use` 27.97 M, 215.1 K and
    45.82 M: **-4.5% of the cycles**.
  - ThinLTO on top (the program's units optimized across files at the link, so porffor's builtins inline into
    them) removes instructions and not cycles: without the cold-block move 42.84 M instructions and 23.03 M
    cycles over 10 runs against 44.45 M and 23.38 M (hidden; -3.6%, -1.5%; `birds-r15use`), with it at the link
    42.08 M and 26.94 M against r17use's 44.25 M and 26.72 M (shown; -4.9%, +0.8%, 26.30 M against 26.51 M at
    equal misses; `birds-r18use`). It nearly doubles the build's last step (616 s against 350). Not a default.
- What the night of 2026-12-06 gained and learned:
  - **Built for a newer processor, with a profile made at that level: 3% of the cycles for x86-64-v2, 4 to 6%
    for x86-64-v3.** Three builds in turn with windows shown, six runs each in mirrored blocks (`pmcns.sh lvl`,
    03:25): the baseline (`birds-r17use`) 26.64 M cycles and 44.42 M instructions a frame, v2 (`birds-r23use`)
    25.86 M and 43.12 M (**-2.9%**), v3 (`birds-r21use`) 25.08 M and 41.77 M (**-5.9%**); misses 204.8 K, 202.4 K
    and 200.7 K. A series three hours before had v3 at -2.1% (25.75 M, median 25.63, against 26.29 M, median
    26.24; 42.84 M instructions against 44.23 M; -3.2% leaving out one r21use run that counted 46 M
    instructions). From SSE4.1 on (v2) Math.floor, ceil and trunc are one instruction, and the noise functions
    (`fbm`, second in the profile) floor at every step; v3 adds AVX's three-operand arithmetic and BMI2's
    shifts. A build option (`PORTH_CPU`), not the default: the program then asks for a processor of 2009 or
    later (v2) or one with AVX2, 2013 or later (v3). V8 compiles for the processor it finds, so against
    Chromium v3 is like for like on this machine. The earlier verdict (slower) came of a profile that did not
    fit ("Builds with a profile"). Whether a release build may assume more than the baseline is item 15.
  - **The collector is not where the gap is** (porffor 33000e28: `PORF_GC_STATS=1` prints each process's
    collections at exit). birds' main process allocates 2.7 GB over a benchmark run, some 350 KB a frame, in a
    heap of 670 to 900 MB. It collects the nursery 86 to 150 times, 0.9 ms each (cards 0.34 ms, the marking past
    them 0.21, the sweep 0.18, roots 0.16: 4,525 globals that hold a value are walked each time), and
    everything ten times, 7 to 8 ms each: under 1% of the run. A
    second process (a worker, 400 MB of heap) allocates 2.0 to 2.3 GB. What the nursery's size does, one build
    under several settings of `PORF_GC_NURSERY` (`pmcenvn.sh`, hidden, display held awake):
    - 64 MB (25 collections of 2 ms): 21.33 M cycles a frame against 21.67 M for the rule's 8 to 32 MB, four
      runs each, inside the spread;
    - 512 KB is two programs. In one series the main process collected it 850 to 1,800 times a run (23.34 M
      cycles and 161 K misses against 21.67 M and 131 K, four runs each). In three others it was the fastest
      birds was counted at (20.70 M cycles against 21.24 M, 120 K misses against 125 K, six runs each; 20.76 M
      against 21.71 M in the series before), with 130 to 150 collections of the nursery and 12 full ones in the
      whole run. Read from the code, not shown by a trace: when over half of so small a nursery is still in use
      at a collection (`porf_gc_survival > 50`), the collector takes the heap for a growing one and next
      collects, everything, after twice the live bytes were allocated, so most of the run goes by without a
      collection and with up to 1 GB of garbage lying about. Not a setting to ship, and not understood why a
      whole series falls one way;
    - a rule that sizes the nursery by the collections' share of the time (twice when over a 16th, half when
      under a 64th; `nursery-by-cost.diff` in speed-scripts) settled at 2 MB with 500 to 630 collections and was
      slower: 22.23 M cycles against 21.24 M, 140 K misses against 125 K, six runs each. A collection of the
      nursery costs more than its own time: 0.1 more of them a frame at 0.65 ms each is 1% of a frame, and the
      frame took 4.7% more cycles and 15 K more misses.
    So the nursery is not better small (the first reading, from the 512 KB runs that had stopped collecting),
    and what is to be had from the collector is the 2.5% between the rule as it is and no collections of the
    nursery at all, besides the tail (item 9).
- **Where the instructions are** (`birds-r10sym`, a profile sampled on the instruction counter with each sample
  given the line of the innermost inlined function, then `classify.py`; main thread, hidden):

  | share of the main thread's | instructions | cycles | cache misses |
  |---|---|---|---|
  | the units' own statements | 55.6% | 55.0% | 52.0% |
  | of them: property reads and writes through the inline cache | 10.3% | 16.9% | 19.7% |
  | of them: arithmetic and compares with a guard and a shared helper for what is not a number | 8.1% | 5.4% | 3.0% |
  | of them: `+` (`Porffor_add` on the line) | 3.7% | 2.2% | 1.4% |
  | of them: a typed array's length read for an element read or write | 4.4% | 3.3% | 1.6% |
  | the runtime's helpers in `porf.h` | 30.7% | 26.7% | 25.2% |
  | of them: `porf_arr_get` (an array's element) | 7.3% | 8.9% | 8.3% |
  | of them: `porf_math_hypot_of` | 3.5% | 1.9% | 2.3% |
  | of them: `porf_jv_is_num`, `porf_unpack` | 5.4% | 4.5% | 4.0% |
  | of them: `porf_floor`, `porf_sat_u32`, `porf_to_uint32` (an index made of a number) | 5.6% | 3.4% | 1.6% |
  | porffor's builtins | 9.3% | 12.4% | 11.5% |
  | of them: `__Porffor_object_get_keyed` | 2.4% | 3.6% | 2.2% |
  | of them: `__Porffor_object_get_ic` | 2.1% | 2.6% | 3.1% |
  | of them: `Map.prototype.get` | 1.1% | 1.0% | 0.6% |

  No construct holds a tenth of the frame that the design would let go of: the extra 19 M instructions against
  Chromium's are a few on every read, element, index and operator. What is first read of an object or an array
  each frame (the inline cache's shape check, `porf_arr_get`'s header) carries the misses, in Chromium as here.
  `Math.hypot` is the algorithm V8 uses; the shared keyed read (6.2% of the thread by stacks: chunks' cull 0.8%,
  Pixi's geometry `bind` 1.3%, `Bird.write` 0.7%, `updateBuffer` 0.5%) ends in `get_keyed` only for Pixi's
  objects keyed by numbers. A test program for the strokes' arithmetic alone (examples/.try/emit) took 4 to 5
  times node's time, a method with unknown parameters (73.6 ms a pass against 15.5) and a function with known
  numbers (64.7 against 15.3) alike, at some 2,300 instructions a stroke; with porffor 33000e28 it takes 2.3
  times (34.4 ms a pass against 15.2). Its C shows where it stays: every `*`, `+` and `-` tests both operands
  for numbers and boxes its result, because the slow path of the one before it may have returned something else
  (a BigInt from `*` and `-`, item 14; a string from `+` on a parameter), so hardly a value in the function is
  known to be a number.
- What the day of 2026-12-05 gained before that, in order:
  - loops over lists of objects asking for the objects ahead (porffor d83b7b22, below): **-2 to -3%** (timed,
    windows shown: 6.68-6.84 against 6.89-7.01 ms; 6.64-6.72 against 6.90-6.97 in a second round);
  - page elements with nothing running on them passed by each frame (porth e12c313): about -1% (6.82 against 6.90);
  - **the room an object needed, kept by the place that makes it** (porffor 2e2a9562, on by default;
    `PORF_NO_NEW_SITES=1` at compile time leaves it out, `PORF_NEW_SITES_OFF=1` at run time makes a build with it
    give the room it would without): an object that outgrows the room it was made with has its values moved away
    from its header, and each read then touches two places; 46% of birds' live objects were so (113,893 of
    250,000, `PORF_GC_CENSUS=1`), 5,107 with this; 450 MB alive to 427. **-3.2% of the cycles, -13% of the
    misses** (16 runs A B B A, hidden: 24.18 M cycles a frame against 24.97 M, 156 K misses against 180 K; one
    build both ways, two runs each: 23.2 and 24.2 M against 24.8 and 25.2 M);
  - **the GL ring starting again from its beginning whenever the GL thread has caught up** (porth f3dc4f8;
    `PORTH_GL_RING_RESTART=0` turns it off): the ring is 16 MB and a frame puts 330 KB through it, so every
    frame's commands went to memory last written 47 frames before and pushed as much of the game's data out of the
    cache; now the same 330 to 640 KB every frame. **-1.7% of the cycles, -5% of the misses** (one build both
    ways, six runs each, hidden: 22.38 M against 22.77 M, 131 K against 138 K, fewer misses in every pair).
- The prefetch (d83b7b22): `for (const t of list)` and `const p = list[i]` in the loop counting `i` ask for the
  object 8 elements ahead (its header's line and the next) where the current element is not a number
  (`porf_arr_prefetch`; `PORF_NO_PREFETCH=1` at compile time leaves it out; 2,129 places in birds).
  examples/.try/prefetch, ms a pass, with / without / node: for-of over shuffled objects 7.2 / 11.0 / 15.7, in the
  order made 2.9 / 3.4 / 3.8.
- What 2026-12-04/05 gained, each measured in alternating runs with hidden windows: the profile-guided build -23%;
  porffor ca7a1738 ("round 2": a cache site per caller of the shared `o[k]`, string keys in the shared keyed table,
  builtin method calls testing the type's bit first, a site's entries for what is not its receiver's own tried before
  the shared table) faster in 3 of 3 rounds, by 2.4% in the one quiet one; porffor 1c444790 ("round 3", below) **-5.3%** (5.67-5.74 against 5.98-6.06 ms, 3 of 3).
- Round 3, from counting what each cache site sends to the runtime (`PORF_IC_COUNT=1` at compile time,
  `PORF_IC_COUNT_AFTER=<s>` at run time: before it 97.3% of birds' reads were hit in place, 94.1% of stores, 90.2% of
  method reads, and the rest fell into a few kinds):
  absent keys and inherited constants hit in place at reads that are tested, destructured or named in capitals;
  data further up the prototype chain; stores that reach a setter cached at the site; `for (… of map.values())` and
  the like stepped on the iterator's own record; a constructor's prototype shaped up to 2048 keys (the WebGL
  context's 681 made every `gl.method` read a slow one); `BYTES_PER_ELEMENT` by type; caches for loops at a
  module's top level; `PORF_UNDERLYING_TRACE=1` / `PORF_UNDERLYING_TRAP=<type>` to find what gives a type an
  underlying object.
- **Tail:** p99 9-10 ms in porth against 7.5 in Chromium; worst 24-28 against 18-21 (porffor's full collections).
  Memory lost too when last measured (2026-12-03: 3.2 GB against 2.5); startup is about level (counting starts
  4.6-6.7 s in against 4.9-5.4).
- The profile is flat (`birds-r3use-sym`, hidden): Bird.write 14.3% and Beast.write 6.1% (arithmetic over small arrays
  and its 25-argument `emit`, every operation guarded for non-numbers), the shared keyed read 4.2%, chunks' cull 3.9%,
  `get_keyed` 3.5%, fbm 3.3%, the dabs' draw 2.9%, `get_ic` 2.5% (3.9 before round 3). porth's own page layer is
  about 3.4% of the frame (0.23 ms beyond the script, after the two changes of 2026-12-05 below).
- **What the processor's counters say (2026-12-05; `pmc.exe` under Tools).** A frame of steady flight on the main
  thread, both windows shown:

  | | instructions | cycles | a cycle | branches mispredicted | last-level cache misses |
  |---|---|---|---|---|---|
  | porth (`birds-r3use`) | 46.3 M | 28.6 M | 1.63 | 49 K | 218 K |
  | Chromium's renderer main thread | 25.9 M | 24.1 M | 1.07 | 53 K | 210 K |

  porth runs 1.8 times the instructions in 1.19 times the cycles. Both runtimes wait on the same ~215 K misses a
  frame, the game's own data, and part of porth's extra work is done while one is outstanding (its workers, which
  only compute, run 2.9 instructions a cycle). A change that trims instructions pays a fraction of what it trims,
  which is what every such change of this week measured (about 1%). Mispredictions are level and small (about 1 M
  cycles). After the day's changes (`h2h.sh`, the last comparison): porth 46.0 M instructions, 26.9 M
  cycles, 207 K misses; Chromium 25.1 M, 23.2 M, 200 K. Hidden, porth's frame is 22.4 M cycles
  and 131 K misses: **a shown window adds some 50 K misses a frame** to either runtime (the 4 MB of each frame
  copied to the Intel GPU that shares the processor's cache). At 2.9 instructions a cycle porth's instructions alone would be 16 M cycles against Chromium's 9 M: the
  7 M between them is more than the 4.5 M the two frames differ by, so the count still decides, only not one
  function at a time.
- **Where the misses are** (`pmcs.exe`, a profile sampled on the miss counter, by line of C): spread like the time,
  with heads: the loop over an animal's strokes in `Beast.write` has 15% of the main thread's misses in 5.5% of its
  cycles, `Bird.write` 8% (13% of the cycles), chunks' cull 6%, composing the minimap into the page 3.7%,
  `nearestSeat` 3.5%, the copy into the GL ring 3.2% (340 KB a frame through a 16 MB ring, so every line of it is
  cold when written), the shared keyed read 3.2%. Within a function they sit on the first read of each object a
  loop comes to.
- **A shown window's cost is not porth's way of presenting.** The Intel GPU composes this laptop's desktop and
  shares the processor's cache; the RTX 3070's frames are copied over to it. `gpuuse.ps1` during a run: porth's own
  work on the Intel GPU 12% and dwm's 12%; Chromium's 9% and dwm's 29%. With ANGLE's surface as a flip swap chain
  porth's 12% moves into dwm's (25%) and the frame is the same (below).

**Kept (porffor `perf/math-storage`):** libm and `**` called in place; the prototype checked inline at method reads;
a keyed cache for integer and string keys and its hit read in place; direct method calls (guard on the function
index); shared-cache hits without reading descriptors; branch hints; the collector crash fixed (DataView's scratch
rooted); the inline cache redesign (-14%); rounds 2 and 3; loops over lists asking for the objects ahead (d83b7b22);
`PORF_GC_CENSUS`; the room an object needed kept by the place that makes it (2e2a9562); functions with a try
declared `noinline` (83a4ca9c). **Kept (porth):** generated units without a frame pointer and `PORTH_CFLAGS`
(8c32252); cold blocks moved out in builds with a profile (a99bf2e); canvas thread and GL thread (defaults
on Windows), `script cpu` bench line, `PORTH_PGO_GEN` / `PORTH_PGO_USE`, `PORTH_PROFILE_STACKS`; page elements with
nothing running on them passed by (e12c313); a canvas in the page composed from a plan and the GL ring's two sides
on cache lines of their own (3820307: the minimap's repaint 0.10 ms against 0.16, what a frame takes beyond its
script 0.23 ms against 0.28, both too small to show in the frame: 6.97 against 6.92 ms over four rounds); the GL
ring starting again when the GL thread has caught up (f3dc4f8); `PORTH_LARGE_PAGES=<MB>` (c343563: written, its
way back to ordinary pages run, the large pages themselves never: see the ranked list).

**Tried and dropped, don't redo:** reusing property reads within a function (birds +8%); type-feedback typed consts
(birds +4.5%; opt-in via `PORF_TYPE_FEEDBACK`); ThinLTO (counted on 2026-12-05: 4 to 5% fewer instructions, no
fewer cycles with the cold blocks moved out, "Where it stands"); `PORTH_CPU=x86_64_v2/v3` **with the baseline's
profile** (counted: v3 24.0 M cycles a frame against 22.8 M and 164 K misses against 142 K, v2 25.09 M against
24.69 M; the profile did not fit, and with one made at its level v3 gains 4 to 6%: "Builds with a profile"); LLVM's budgets for
finding a value already read (`-memdep-block-scan-limit`, `-memdep-block-number-limit`, `-memssa-check-limit`,
`-gvn-max-num-deps`, `-earlycse-mssa-optimization-cap`, each ten times its default: bird.ts's unit compiles to
297,347 instructions against 295,759, so the budgets are not what keeps reads in the generated C); large copies
into the GL ring written past the cache (non-temporal stores for a call's data of 2 KB and more, so that a frame's
330 to 640 KB of vertices and pixels would not pass through the page's thread's cache: one build both ways,
windows shown, six runs each, 26.75 M cycles a frame with it against 26.14 M without, the same misses; the ring's
lines are better kept between the two cores than sent to memory and fetched back); a higher limit on what a cold
region moved out of a function may take as parameters (`-mllvm -hotcoldsplit-max-params=16` against LLVM's 4, a
JS value being two; 4 MB more code moved; hidden 22.16 M cycles a frame against 22.70 M, 22.34 M against 22.52 M
at equal misses, and with windows shown 26.18 M against 26.29 M with medians of 26.25 and 26.24, six runs each;
`birds-r20use`); the nursery sized by what its collections cost, or fixed small ("Where it stands");
sample-based PGO (`PORTH_PGO`); a context-sensitive PGO round; four own words per IC site; WebGL constants moved off
the context's prototype; a number-typed `hash2` copy; Math-call storage inference, f64 returns, the IC's second
word (each in the spread); ANGLE's window surface as a DirectComposition flip swap chain
(`EGL_DIRECT_COMPOSITION_ANGLE` through SDL's surface attribute callback: a triangle presents 3 times faster, 0.48
against 1.42 ms a frame; birds no faster, retried clean on 2026-12-05 with the window shown, four alternating runs
each: 6.70-6.88 ms against 6.63-6.99); the process held to one logical CPU a core (no change, but measured while a
screensaver ran: worth one clean retry before it is believed); the prefetch following an element's header to its
values and to the objects inside (porffor 4ae21a29, reverted by cd2cc38c: faster in micro-benchmarks, birds no
faster, because the further steps must read the header the first one asked for and stall on it instead;
counted later, hot: 25.02 M cycles a frame against 24.52 M without it, and level with room hints on both);
a loop's first step asking for all of a short list's objects at once (the prefetch 8 ahead never reaches a
list of 3 or 6) and loops over a Map's or a Set's values asking ahead (`edit_head.py` in speed-scripts;
examples/.try/shortlists: cold lists of 3 to 12 objects 4 to 33% faster, lists of 3 in the cache 23% slower, a loop
that leaves at its first element 145% slower, Map and Set loops no different; birds, one build both ways, five
clean runs each: 22.62 M cycles against 22.70 M, the same misses).
Large pages for the heap were not tried: the account has no `SeLockMemoryPrivilege`, and giving it one changes the
user's security policy (ask first).

## What's still worth exploring, ranked

1. **Large pages for the heap: unmeasured, the largest thing left that porth can do and a browser does not, and
   since 2026-12-07 only a sign-in away.** birds' 450 MB heap is some 115,000 4 KB pages read all over each frame against the 2,048 whose places
   the processor remembers (its second-level TLB), so most of a frame's 130 to 200 K cache misses also walk the
   page tables, whose own 900 KB compete for the cache. Chromium pays the same. On 2 MB pages the whole heap's
   places are remembered; a guess from the walk's cost is 5 to 10% of the frame. porth c343563 has it behind
   `PORTH_LARGE_PAGES=<MB>` (the first so many MB of the arena, the page's process only; without the right it says
   so on stderr and runs as before). **It needs the account to hold "Lock pages in memory"**
   (SeLockMemoryPrivilege), which the user chose to have granted on 2026-12-07 (done; "The goal and the rules").
   A token gets it at sign-in: `whoami.exe /priv` must list SeLockMemoryPrivilege (disabled is fine, porth
   enables it), and if it does not, they have not signed out and in yet: say so and go on with something else.
   Then: `pmcabenv.sh lp kt2use 3 PORTH_LARGE_PAGES=1024` (the variable has to be the "with" side), and with
   windows shown against Chromium if it pays. Two things to know before the first run. The account is an
   administrator's, and Windows leaves an administrator's unelevated processes five privileges of which this
   is not one (expected from how UAC filters a token; not yet seen here): the game holds the right when started
   from the elevated terminal the counters need anyway, and would not when started from Explorer, so what is
   measured is what the hardware gives, not yet something a player gets by double-clicking. And the code was
   read through again on 2026-12-07 with nothing found: the runtime gives memory back on Windows only through
   a fixed `mmap` and `mprotect` (`madvise` is defined away there), and both zero the large part in place
   (`past_large`); the arena becomes two allocations, the large part and the rest, and no call spans both. The large-page path has never run:
   expect to debug it (a failed allocation falls back and says why; error 1450 is memory too fragmented, less so
   after a restart). If it pays, the collector's side tables (`porf_arena_init` in render.js) are the next
   candidates, and typed arrays' data lives in the same arena already.
2. **porth's page layer: done** (2026-12-06, "Where it stands"). What a frame takes beyond its script is 0.06 to
   0.08 ms of 5.2. What is left in the platform code is small and known: the three elements still animated each
   frame have their values worked out from the keyframes' strings (`keyframe_value`), and 172 canvas calls and
   1,880 GL commands a frame are each a call from the script into a queue (`porth_runtime_webgl2.js` is 0.4% of
   the page's thread, the queues' writes less). Nothing here is worth a day.
3. **A small typed array's numbers next to its object.** Chunks' cull reads, for each of some thousand sets a
   frame, `s.bounds` (a Float32Array of 6) and `s.cut` (a Uint32Array): the set, then the typed array's object,
   then its buffer's bytes somewhere else, three waits in a row where V8 has two (it keeps a small typed array's
   numbers with the object). The shared keyed read's 4.3% of the cycles is mostly this wait, not its call (its
   callers: cull 1.2%, the GL state's `bind` 0.9%, `updateBuffer` 0.8%). Allocating the two together where a
   typed array is made with a length would do it; the collector must then take a pointer into the middle of a block.
   Of the prefetch only `list[i]` anywhere in the loop counting `i` is left untried alone
   (`edit_prefetch5.py`; with the deeper prefetch it was level), everything else about it is in the dropped list.
4. **Getters** (`buffer.data`, `texture.source`, Pixi's `visible`): a read through one costs 13 ns against 6 for a
   method call (examples/.try/setmicro): `get_ic`, then `icGetter`, then the function. Call the getter from the site
   when the site's entry is an accessor, as direct method calls do by function index.
5. **Bird.write / Beast.write (20% of the frame): types are a small part of what it lacks** (measured on
   2026-12-07, "Where it stands": the stroke test takes 31.4 ms a pass, 29.5 with its annotations believed,
   27.6 with every read cast to its type, node 14.0; a third of its samples are reads and writes of small
   arrays' elements, which no annotation makes cheaper). As it
   read before: `emit` and the three helper arrows are arithmetic on jsval
   parameters. A second entry to a method with number-typed parameters, taken from call sites that pass numbers
   (the direct-call guard already names the callee), would make the bodies plain doubles. The typed-const experiment
   lost by copying whole functions; this copies none of the callers. Unmeasured.
6. **Map lookups** (`Map.prototype.get` 1.4% self): a number key is hashed through `fmod`
   (`__Porffor_hashSvz`: an int32 test first gives the same hash), and a string key's hash is computed from its
   characters on every lookup (strings keep none).
7. **Store sites hold one shape inline** (examples/.try/bigproto: `this.n +=` over two shapes misses 22%).
8. **Deferred type-switch branches in functions are compiled as if outside any loop** (`scope.loops` is 0 by then):
   fixed for a module's top level in round 3, left alone in functions because the shared-dispatch choice depends
   on it. An experiment.
9. **GC pauses (the tail).** Counted now (`PORF_GC_STATS=1`, porffor 33000e28): in a benchmark run birds' main
   process collects the nursery 86 to 150 times at 0.9 ms and everything ten times at 7 to 8 ms, so the worst
   frames (24-28 ms) are a full collection and more. A collection of the nursery scans the whole card table
   (a byte per 512 bytes of the heap's extent, 1.3 to 1.8 MB read each time: `porf_gc_scan_cards`, 0.34 ms of
   the 0.9); a second level over it would make that part follow the cards written. Next: each collection's
   duration lined up with the bench's worst frames, and what a full collection spends where.
10. **Input-to-photon latency** (unmeasured on either side): notes in the 2026-12-04 version of this file
   (`git show e13ce85:docs/handoff-speed.md`).
11. **An index known to be a whole number.** Making an index of a number (`porf_floor`, `porf_sat_u32`,
   `porf_to_uint32`) and reading a typed array's length for each element are 10% of the frame's instructions
   and 7% of its cycles ("Where the instructions are"). A loop's counter and what is added to it, kept as an
   int32 by the compiler where it can prove it, needs neither the conversion nor, in a counted loop over
   `a.length`, the check. Days of work in codegen.js for perhaps 2%. Unmeasured.
12. **A reference in an object's slot is a double** (an idea, unmeasured). A slot holds an f64 and a type byte,
   so a reference read from one is converted back to an address (`cvttsd2si`, 6 cycles) at every step from
   object to object, on the chain that decides how early the next miss can start. Arrays keep their elements as
   bits and do not pay this. A slot that kept a reference's 32 bits as they are would change the inline
   caches' reads, the builtins and the collector together.
13. **A slot's type byte is a plain byte to the C compiler** (an idea, unmeasured). It is read and written as
   `*(u8*)`, which C lets alias anything: after a property is stored clang must read shapes, lengths and data
   pointers again. Read and written through a member of a struct of its own (`((porf_tag*)p)->t`), clang's
   alias analysis keeps it apart from the u16, u32 and f64 reads. The bytes of a Uint8Array or a string must
   stay plain. `Bird.write` has 32 such stores in 7,800 lines of C and many more calls on slow paths that cut
   the same knowledge, so expect little there; a function that stores properties in a loop would show it.
14. **Arithmetic that cannot be a BigInt's: done behind a switch on 2026-12-07** (porffor 65473183,
   `--bigint-by-unit`; "Where it stands": 4.5% of the instructions, 2.6% of the cycles, the head-to-head from
   about 10% to 6.5%). Left of it: a porth option and a README line with the next bump of the pointer; and
   the pass that types parameters and returns from direct calls (`staticDirectArgType` in codegen.js) still
   takes `a * b` of two unknowns for unknown, where in such a module it is a number. Telling it needs one rule
   for both passes: there, arithmetic on what the compiler knows to be a BigInt would have to throw as well
   (now it computes). Unmeasured; f64 returns alone were within the spread before. What follows is how the item
   read before the decision. **4% of the instructions and about 2% of the cycles, measured as an
   upper bound, and a decision for the user.** Where a program names BigInt anywhere, `a * b`, `a - b`, `-a` and
   `i++` on values of unknown type give the compiler a value of unknown type (`mayHaveBigInt` in codegen.js), and
   every operator after it guards again. birds names it in @colyseus/schema, msgpackr and Pixi's ViewableBuffer;
   every porth program does through `runtime/workers.js` and porffor's node buffer unit (the other session found
   that). Compiled as if no unit did (one line in a scratch copy of 83a4ca9c,
   `~/.cache/porth/porffor-snap/nobig` with `PORF_X_NOBIGINT=1`; not sound: a BigInt in untyped arithmetic would
   compute garbage) and with a profile of its own, `birds-nbuse` runs 42.21 M instructions and 22.36 M cycles a
   frame (median 22.12 M) against `birds-r17use`'s 44.01 M and 22.65 M (22.66 M), hidden, four runs each. The
   other session timed the same switch on its physics micro rows: 1 to 7% on most, 17 to 20% on vector
   arithmetic. A sound form has a price in what JS means: by unit, a module that names no BigInt compiling
   untyped `a * b` as numbers with `+a * +b` as its slow path, so a BigInt handed to such a module's arithmetic
   throws JS's own TypeError where JS would compute. Whether porth does that by default, behind a switch, or not
   at all is the user's to say; proving that no BigInt reaches a module would take a whole-program analysis.
15. **The processor a release build may assume: decided and done on 2026-12-07** (v2 by default, porth 2bf5c63;
   `PORTH_CPU=baseline` or `x86_64_v3` to choose another). As it read before: **3 to 6% of the cycles, measured,
   and a decision for the user.**
   porth builds for the first 64-bit processors unless `PORTH_CPU` says otherwise ("Where it stands" has the
   three levels counted). The choices: leave it an option and say so in the docs; make v2 the default (SSE4.2,
   which Windows 11 itself asks for); build two programs and start the one the processor allows; or v3 by
   default. With a profile, each level needs the profile made at that level.
16. **TypeScript's types: done behind a switch on 2026-12-07** (`PORTH_KEEP_TYPES=1`, porth e0c1079 and 8b2fd8a
   with porffor db627c7d or later; "Where it stands": annotations 4.5% of birds' instructions and 2.8% of its
   cycles, hidden, and members read through their types a further 3.6% and 5.1%; level with Chromium shown).
   **Whether believing annotations is ever more than a switch one asks for is the user's to decide** (not asked
   yet; it is what the level result rests on). What is left, smallest first: a porth option and README lines,
   with the next bump of the pointer; the six modules of birds that stay untyped because they name a browser
   global porth renames (rename in the TypeScript, or give porffor the names it is not to bind); the 333 reads
   through types of packages (109 after the twins; `.d.ts` files are not followed); a parameter's type from its
   default value, destructured parameters and variables (`const [x, y, z] = v` of a tuple), members that are
   functions; 25,937 tests for a number are left in
   birds' units, most of them array elements and index conversions, which no annotation can vouch for; and types nobody wrote,
   which TypeScript's checker knows for every expression (the cast copy of the stroke test bounds it: 6% of such
   a function beyond the annotations). Each rests on the same trust as the switch and on no more.

## Tools

- Of 2026-12-07, later (speed-scripts): `tryts.sh <tag> <program>...` (try.sh for a `main.ts`); `turns.sh
  <rounds> <dist dir>...` (test builds run in turn, each one's "ms a pass" figures sorted: one run of a test
  tells nothing, builds 1.9 ms apart read anything from 27.7 to 31.5 ms); `others.ps1 <seconds> <file>` (every
  5 s, the other processes that used 0.05 of a core or more: start it beside a series with windows shown);
  `chains-kt.sh` (the two chains of the types comparison); `usednames.mjs <porffor> <dir>` (node's globals named
  by .mts modules without linking them, so it also reports names a module imports); `PORTH_KEEP_TYPES=1` and
  `PORF_USED_GLOBALS=1` ("Where it stands"). The series are in `~/.cache/porth/speed-results/series/` (`kt`,
  `ktb`, `x4` to `x6`, `x6-others.txt`).
- Of 2026-12-07 (speed-scripts): `blocks.sh <tag> <blocks> <build>...` (pmcn.sh a block at a time, each after
  `quiet.sh` and under the lock for itself; prints every run and the means of the runs at 3 GHz or more with
  under 160 K misses); `unitsdiff.sh <program>` (builds a test program with the frozen copy of the committed
  compiler and with the working tree's and compares the C: a change that is off by default must give none);
  `try.sh` takes `TRYARGS` and `bbuild.sh` `BARGS` (more arguments for `porth build`, such as
  `--porffor=--bigint-by-unit`); `grant-lock-pages.ps1 [-Remove]`; `PORF_BIGINT_UNITS=1` at compile time (the
  modules that name BigInt).
- `PORTH_PROFILE=<file>` on a `--symbols` build: the main thread sampled; `PORTH_PROFILE_STACKS=<file>` the folded
  stacks, `PORTH_PROFILE_SAMPLES=<file>` samples by line of C, `PORTH_PROFILE_AFTER=<s>` to leave loading out.
  `kids.mjs <stacks> <function> [levels]` says what a function's time is in, `stacks.mjs <stacks> <function>` who
  calls it, `diffprof.mjs <a> <b> [incl]` what differs between two runs, `lines.mjs <samples> <units dir>` the
  hottest lines of C, `fnbody.sh <units dir> <function>` a function's C.
- `site.mjs <units dir> <site address>...`: the function an inline cache site (as `PORF_IC_COUNT` lists them) is in.
- `PORTH_GL_THREAD_STATS=1`: what the page's thread waited for from the GL thread (nothing, in flight), and how many
  commands and bytes a frame put through the ring (1,850 and 340 KB). `PORTH_CANVAS_THREAD_STATS=1`: the same for
  the canvas thread (172 calls and 8 KB a turn of the loop, no wait).
- **`PORTH_AB=<switch>[:<frames>]`: one run measures a run-time switch both ways** (porth.c; the comment there
  says how). The switch is off for a block of frames (16) and on for the next, in the order off on on off; the
  line printed at exit, "porth: <switch> on ... off less on ...", gives the mean and the middle of the
  differences between neighbouring blocks, each block counted as its middle frame. Positive: the frame is
  shorter with the switch on. Switches so far: `publish`, `spins`, `restart` (the GL and canvas queues),
  `canvas-compose`, `skip-present`, and `burn` and any unknown name (`none`) to see what a run can tell. A new
  one is two lines: `static int mine = porth_ab_is("name")` once, then `mine && porth_ab_off` where the code
  chooses. `abset.sh <tag> <build> <rounds> <rest s> <shown 0|1> <label>:PORTH_AB=<switch>[,VAR=value]...`
  (speed-scripts) runs labels in turn with the machine rested before each run and prints each run's line;
  `abrun.sh` is one such run (`ABFRAMES`, 4800 by default: with the warm-up 6,600 frames, 206 pairs of blocks).
  A run of 24,000 frames is void ("Where it stands": frames end up waiting for the GL thread).
- `pmcwho.sh <tag> <build> <shown 0|1> [VAR=value ...]` and `pmcwhob.sh <tag>` (speed-scripts): a porth run or a
  Chromium run with every thread of the program, `dwm.exe`, System and csrss counted, busiest first.
  `threads.ps1`: the threads of the running birds process by name ("porth GL", "porth canvas") and CPU time.
  `pmcenvp.sh`: `pmcenvn.sh` with `RUNPAUSE=<s>` slept before every run (40 s holds the clock at 4.2 GHz).
- `PORTH_DEBUG=1`: frames a second, script, the page layer's costs, which canvases and animations change the page,
  and for a canvas composed from a plan how many of its pixels the plan got wrong (none).
- The processor's counters, from an elevated terminal (ETW's kernel logger; sources and binaries in
  `~/.cache/porth/speed-scripts/pmc/`, built with `zig cc -O2 -target x86_64-windows-gnu x.c -ladvapi32 -ldbghelp`):
  - `pmc.exe <seconds> <process name part>...`: each thread's instructions, cycles, branches, mispredictions and
    last-level cache misses, per second. Divide by the frames in that second.
  - `pmcs.exe <seconds> <source>:<interval>[,...] <exe with its .pdb> [thread rank]`: a profile sampled when a
    counter overflows instead of on the clock, by function, and by line with `PMCS_LINES=<file>`
    ("count|function|file|line"). Sources: 29 last-level cache misses, 11 mispredicted branches, 19 cycles; used
    as `"29:4096,11:4096,19:2000000"` on a `--symbols` build, started 16 s into a run.
- `gpuuse.ps1 <seconds> [delay]` (speed-scripts): each process's share of each GPU's engines. Adapter `0x16a3a` is
  the RTX 3070, `0x141b6` the Intel GPU the display hangs on.
- porffor `PORF_GC_CENSUS=1` at run time: each full collection says how many live objects keep their values after
  their header and how many apart, and for those apart how many values they hold.
- `pmcrun.sh`, `pmcab.sh`, `pmcabenv.sh`, `pmcbrowser.sh`, `h2h.sh` (speed-scripts; "Count, and time" above),
  `micro2.sh <program> <tag A> <tag B> <rounds>` (two builds of an examples/.try program, each timing line's best
  side by side), `benchlock.sh` (the lock shared with the other session).
- `PORTH_GL_THREAD_STATS=1` also says how often the GL ring started again a frame and how far it got.
- Added 2026-12-06 (speed-scripts unless said otherwise):
  - `pmcenvn.sh <tag> <build> <blocks> <pause> <shown 0|1> <label>[:VAR=value[,VAR=value]]...`: one build under
    several settings of its environment, each block the settings in order and back, with the means and the
    median cycles of each (the cleanest comparison there is: give an experiment a variable to turn it off).
    It and `pmcn.sh` now hold the display awake for hidden runs too.
  - porffor `PORF_GC_STATS=1` at run time (33000e28): at exit one line a process with its collections, their
    times (those of the nursery split into roots, cards, the rest of marking and the sweep), what was allocated,
    the heap's extent and the nursery's size. birds prints seven: the main process is the one with the largest
    heap. `PORF_GC_NURSERY=<bytes>` fixes the nursery's size, in every process of the program.
  - `dump.sh <tag> <build> <frame> [VAR=value ...]` saves one frame of the benchmark's scene (`PORTH_DUMP`),
    `ppm2png.py <in.ppm> <out.png> [n]` makes a picture to look at, `ppmdiff.py <a> <b>` counts the pixels that
    differ. Two runs of one build differ in four pixels of five (the scene moves with the clock), so the
    pictures are for the eye and not for a comparison.
- Added 2026-12-05 evening (speed-scripts unless said otherwise):
  - `pmcs.exe` takes three more variables: `PMCS_INLINE=1` gives each sample the line of the innermost inlined
    function (its name a fourth field after `function|file|line`; without it a third of a frame sits on the lines
    that call `porf.h`'s helpers), `PMCS_LINES_MAX=<n>` how many lines to print (400), `PMCS_PAGES=<file>` the
    samples by 4 KB page of the program's code (`page count...`), which says how much code a frame runs through.
  - `classify.py <lines file> <units dir> <source> [function]` turns such a profile into the table under "Where
    the instructions are": by runtime helper, by builtin, and the units' own statements by their shape.
    `sites.py <lines> <units> <source> <text> [top]` lists the hottest lines that contain a text.
  - `pmcsrun.sh <tag> <build> <sources>` runs a `--symbols` build with `pmcs.exe` beside it; `bbuildsym.sh` makes
    one. `symaddr.exe <exe> < names` prints each function's address and size from the .pdb (which functions are
    large).
  - `asm.sh <unit.c> <out.s>` compiles one generated unit to assembly with the release build's flags and include
    paths (`asmg.sh` with line markers: `.cv_loc`, file in field 4 and line in field 5; COFF has no `.loc`).
  - `vccrun.sh` (with `vcc.cjs`, a node preload that adds `--verbose-cc` to porth's zig build) prints what zig
    really passes to clang for a unit. It is: `-O2 -mred-zone -fno-omit-frame-pointer -fno-stack-protector
    -fbuiltin -fno-function-sections -fno-data-sections -fasynchronous-unwind-tables -Xclang -target-cpu -Xclang
    x86-64`, then build.zig's own, which win where they differ (`-O3 -ffunction-sections -fdata-sections
    -ffp-contract=off -fno-math-errno -fno-unwind-tables -fno-asynchronous-unwind-tables`, and in release builds
    `-fomit-frame-pointer`). Strict aliasing is on.
  - `PORTH_CFLAGS="<flags>"` (porth 8c32252) appends compiler flags to the program's units, after the build's own,
    to try a compiler switch without editing build.zig.

## Pitfalls that cost time

- **Don't edit `bin/porth.js` while a profile chain runs**: `pgochain2.sh` builds three times with the working
  tree's porth, and a frozen copy exists only for the compiler.
- **A source edit made through a script arrives a backslash short** where the text has one (a regular
  expression): write the pattern without backslashes, or take it from the file as `edit_typeimports.py` does.

- **A head-to-head can be wrong for both sides at once and still look fair.** `x4` and `x5` on 2026-12-07 ("Where
  it stands") took turns correctly on a machine `quiet.sh` had passed, and read porth 16 to 20% ahead. What gave
  it away: frames a millisecond longer on both sides than three hours before, with unchanged instruction counts.
  Hold every series' cycles a frame against the last good one's before reading its ratio.
- **A pattern written into a source file by an edit script: grep it afterwards.** Three regular expressions put
  into bin/porth.js on 2026-12-07 arrived with a backslash fewer than meant; one, inside a template literal,
  turned a word boundary into a backspace character and matched nothing, without an error (the build then
  kept six modules it should not have). A pattern without backslashes (`[.]`, a lookbehind for the boundary)
  cannot go wrong that way.
- **The builds fill the disk.** On 2026-12-07 a birds build failed with `ENOSPC` while porffor wrote its C: C:
  (934 GB) had no byte free. Five days of builds had left about 90 GB in `~/.cache/porth/zig` (277,578 object
  entries: every variant of a birds build compiles its 1,300 units anew, a profile chain two sets) and 19 GB in
  `dist/` (144 birds builds). Check `df -h /c` before a series of builds. The zig cache can only go whole (an
  entry of `h/` points at one of `o/`): with no `zig.exe` running and under the bench lock,
  `mv ~/.cache/porth/zig ~/.cache/porth/zig.del && mkdir ~/.cache/porth/zig`, then
  `cmd //c "rd /s /q C:\\Users\\endel\\.cache\\porth\\zig.del"` (7 minutes); the next build of a target compiles
  SDL and the rest again. Never run `du` over it: over five minutes, the directory held open meanwhile (the `mv`
  fails with "Permission denied"), and stopping the task left `du.exe` running. `dist/t-*` (489 test builds) and
  `~/.cache/porth/build/` were left: the other session builds there too. Raw profiles (`pgo-raw-*` in the scratch
  directory, 110 MB a chain) can go once merged.
- A python script in a heredoc still reads `\n` and `\\` in its own strings: write `chr(92)` for a backslash meant
  for C or JS. printf mangles `\x` in Windows paths. Two backslashes and an n in a `python - <<'EOF'` script came
  out as a line break inside a C string on 2026-12-07 (a build error, and a run of the stale program before it
  was noticed: read a build's last line before running what it made).
- A session at work on another project (`mazmorra-2` on 2026-12-06: node and vite jobs) knows nothing of the lock,
  and `quiet.sh` does not see it: two whole series were void that evening (170 to 250 K misses in hidden runs,
  2.8 to 3.5 GHz). Look at the load before a series and read each run's own lines, not only the table at its end.
- A change in `platform/` alone rebuilds birds in under a minute (the units are cached): no reason to batch
  platform experiments, and every reason to give each a run-time switch and measure it with `PORTH_AB`.
- birds' frames are not the same from run to run (two dumps of frame 900 differ in 79% of their pixels), so a
  dump proves a change harmless only on a page that is the same every time: `examples/.try/canvaspart` and
  `examples/.try/animended` are (untracked; `PORTH_DUMP_AT=137` at 1000x560 and `PORTH_DUMP_AT=400` at 700x360).
- An i32 global holding a heap pointer is a collector root only if render.js's root regex names it
  (case-sensitive). Round 3 added two (`icBound`, `icAbsent`).
- porffor's working tree is CRLF, and porth's: edit with scripts that turn it to LF, replace, and turn it back.
  A script that reads a file as text and writes it with LF leaves git listing it as modified though nothing in
  it changed (`git ls-files --eol` shows it; turning it back and `git add` clears it), and the other session
  commits to `vendor/porffor` only when its status is clean.
- `try.sh` says "DIFFERENT from node" for every program that prints its own timings: compare without those lines.
- A profile made at one `PORTH_CPU` does not fit a build at another, and nothing says so ("Builds with a
  profile"): it cost a wrong verdict on v2 and v3.
- A fixed `PORF_GC_NURSERY` is set in the workers too, and birds has six, each with 300 to 430 MB of heap and
  2 GB allocated while the world loads. They idle in flight but for a burst of some 20 ms every two or three
  seconds each (75 to 97 M cycles and a million cache misses in that second).
- A head-to-head series' first porth run can be far out (7.56 ms and 252 K misses where the next six ran 6.31 to
  6.51 with 201 to 216 K): run a round more than you need.
- Redirecting a helper's output to nowhere hid a failing call for hours (`awake.sh`'s first form). Print and read it.
- `--symbols` builds of birds used to crash in the GC ~1 in 6 (before the root fix); judge stability on plain release.
- Kill leftover `xr.exe` / `birds.exe` processes after an interrupted run before the next.
- A reboot leaves REAPER and other programs running: runs swing 10.8-15.9 ms; check the load first.
- A single counter profile says little about a 1% difference: two runs of one build differ by up to a point in
  a function's share (`pmcdiff.mjs <a> <b> <source>` in speed-scripts compares two `pmcs.exe` outputs). Take
  several, or look only at differences of a third or more (the strokes loop's misses with room hints).
- The profile chain compiles porth's platform code from the working tree, so an uncommitted platform change is in
  every build it makes: build the control the same way or the comparison measures both.
- Counter sampling (`pmcs.exe`) needs `SeSystemProfilePrivilege` switched on in the token and the logger's
  `PERF_PMC_PROFILE` group; with the timer's profile flag instead every "source" silently gives the same 1 kHz
  timer samples.
- `pmcrun.sh` takes the main thread to be the birds.exe thread with the most cache misses. A run whose line says
  3 instructions a cycle and 10 K misses has lost the main thread from the trace (one in fifty did): throw it away.
- Software prefetches that miss are counted as misses: a prefetch that does not help shows as more misses, not
  fewer.
- Told by the other session, not tried here: Playwright's Chrome for Testing 158 stays on `about:blank` when it
  is given an address on its command line. The head-to-head's Chromium (`chromium-1254`) is driven by
  `bench-url` and is not touched by it; it matters to whoever starts a browser by hand for a benchmark page.
- A dependency's hash that only this machine satisfies: the merge's first CI run failed on both platforms with
  "hash mismatch" for litehtml (corrected in 4aec766). zig 0.17.1's `zig fetch` prints the right hash but leaves
  a tarball in zig's global cache (`%LOCALAPPDATA%/zig/p/<hash>.tar.gz`) that keeps the archive's top directory;
  the next `zig build` unpacks that tarball, reports another hash and stores a nested tree. On 2026-12-01 the
  reported hash and a path prefix were committed, and built here only. Delete the tarball instead. Before a
  branch goes to `main`, run CI's steps from an empty cache with the porffor commit porth pins
  (`freshci.sh` in speed-scripts; `mergecheck.sh <label> <porffor dir>` adds the network tests).
- `npm run test:wpt` ends with an unexpected `CRASH` in most runs on this machine, on the `main` of before the
  merge as well (4 runs of 6; the branch 6 of 9): a different file each time, hung or with an access violation.
  CI passed on both platforms. Run it three times and compare with `main` before calling one a regression.
- `git stash` and back changes porth's CRLF files' line endings; `git archive $(git stash create)` snapshots a
  working tree for `PORTH_PORFFOR` without touching it.
