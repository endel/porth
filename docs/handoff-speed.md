# Handoff: birds speed against Chrome (2026-12-05, afternoon)

For a fresh session picking up the speed work. Background and history are in `docs/roadmap.md` ("Speed: the plan",
newest entries first), `docs/research/porffor-type-feedback.md`, `docs/research/gl-thread.md` and
`docs/porffor-performance.md`. This file is what you need to start without reading those first.

## The goal and the rules

- **Goal** (a Stop hook enforces it and fires after every turn): "benchmarks for 'birds' project built with
  porth+porffor should beat Chrome". It is **not met**. With both windows on a lit screen and neither held to the
  display's rate, the best porth build's frame is **about 23% longer than Chromium's** (2026-12-05 afternoon, four
  alternating rounds: 6.53-6.91 ms against 5.41-5.56; 17 to 27% round by round. That morning, before the day's
  changes: 6.71-6.86 against 5.29-5.40, 24 to 29%). Figures older than 2026-12-05 compared a hidden porth window
  with a visible Chromium one, which is not the same test: see "The fair benchmark".
- Commit as you go, **don't push**. Leave **the birds repo (`~/Projects/birds`) untouched**: read it, build from it,
  never write to it. Its working tree has the user's uncommitted edits, which change during sessions.
- End every commit message with `Assisted-by: <model name>`. No Co-Authored-By or Claude-Session lines.
- Measure only on plain release builds, with no screensaver running and the display's state known (below).
  Wait for a quiet machine (`quiet.sh`).
- Other Claude sessions on this machine run their own benchmarks (a headless Chrome from `run8.mjs`, a Playwright
  Edge from birds' `scripts/bench/bench.mjs`). Don't touch them or their processes; `quiet.sh` waits them out.

## Repos and where things are

- porth: branch `birds-bringup`. `vendor/porffor` shows as modified in porth's status, and was before this work began:
  porth's submodule pointer is not committed. Leave it so. `examples/.try/` (untracked) holds 37 small test programs
  that copy birds' hot patterns (dabs, pack, mathstore, icpoly, absent, upchain, setters, mapiter, …), each checked
  against node (`try.sh` builds and runs them, `cmp.sh` compares with node's output).
- porffor (`vendor/porffor`, the user's fork, remote `endel/porffor`): branch **`perf/math-storage` at aee10fe7**, all
  of this work, not pushed (d83b7b22 is the last commit that changes what a default build does: the two after it
  are a change and its revert, and aee10fe7 adds a diagnostic and a switch that is off). After changing a builtin (`compiler/builtins/*.ts`) run
  `node --experimental-import-text compiler/precompile.js` in vendor/porffor, **twice** if the new builtin is called
  earlier in its file than it is defined (it compiles to a call of undefined otherwise).
- Node 26 is needed and isn't on PATH: `/c/Users/endel/AppData/Roaming/nvm/v26.12.1/node.exe`.
- Builds: **`dist/birds-r4use` is the best build** (porffor d83b7b22, compiled with a profile, porth 3820307's
  platform code), `birds-r4gen` the instrumented one that writes profiles, `birds-r4use-sym` the one to sample
  (`--symbols`). Before it: `birds-r3i` (1c444790 and e12c313), `birds-r3use` (1c444790), `birds-r2use` (ca7a1738),
  `birds-dvuse` (9c2a7009), `birds-pgouse` (f8822916), each with its own profile; `birds-kscnt` counts cache hits
  per site (below). Experiments of 2026-12-05 that did not pay: `birds-r5use` (4ae21a29, the deeper prefetch),
  `birds-r6use` and `birds-r7use` (room hints on, with the deeper and the plain prefetch), `birds-r4f` (takes
  `PORTH_FLIP=1`, a switch since removed from the tree).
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
- Memory (`~/.claude/projects/C--Users-endel-Projects-porth/memory/`): `birds-fair-benchmark.md`, `speed-goal.md`,
  `birds-native-build.md`, `birds-pgo-build.md`, `porffor-precompile-twice.md`, `hardware-counter-tools.md`.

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

  | 2026-12-05, alternating rounds | ms a frame |
  |---|---|
  | **afternoon, four rounds:** Chromium, uncapped, display lit | 5.41-5.56 (script 4.95-5.11) |
  | porth `birds-r4use`, window shown, display lit | 6.53-6.91 (script 6.30-6.68) |
  | **morning, three rounds each:** Chromium, uncapped, display lit | 5.29-5.40 (script 4.85-4.96) |
  | porth `birds-r3use`, window shown, display lit | 6.71-6.86 (script 6.40-6.55) |
  | porth `birds-r3use`, window hidden, display lit | 5.63-6.06 |
  | Chromium, uncapped, display asleep | 4.64-4.77 (script 4.27-4.39) |
  | porth `birds-r3use`, hidden, display asleep | 5.67-5.74 (one run with the window shown: 5.99) |
  | porth `birds-r3use`, hidden, a screensaver running on a lit display | 6.52-6.72 |
  | Chromium at the display's rate (the old comparison) | 6.08-6.09 |

- Always alternate (old build, new build, browser, ×3 or more). This laptop's speed drifts 15-30% over a day and ~4%
  run to run, and **the first run after a rest is the fastest**: back to back, runs of one build climb 3 to 6% (heat).
  Pause 45 s before every run (`COOL=45` in `builds.sh`; the same before a browser run). After hours of builds and
  runs the pauses no longer hold it (2026-12-05 afternoon: one build 5.56 to 6.40 ms hidden, 6.45 to 7.03 shown,
  where the morning's rounds stayed within 1%): then `abba.sh <tag> <A> <B> <blocks>` (speed-scripts) runs A B B A
  back to back with no pause after two runs thrown away, at the heat the laptop then stays at (about 15% slower
  than rested, the same for both), and prints the two means. Eight pairs told 3.7% apart at about twice its
  standard error; less than that needs more pairs. The "script cpu" bench line
  (the page thread's CPU time) tracks the wall clock, so the spread is the machine's own clock and heat.
- The GL thread and the canvas thread are on by default on Windows; `PORTH_GL_THREAD=0` / `PORTH_CANVAS_THREAD=0`
  turn them off.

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
- A profile fits only the C it was made from: after any change to porffor or to birds, train again. Kept as
  `~/.cache/porth/pgo/birds-seed11-<porffor commit>.profdata` (d83b7b22 is the current one).
- The run writes seven .profraw files of nearly one size. The main process's is the one in which `p_yddyhg__write`
  (Bird.write) has counts: `llvm-profdata show --all-functions --counts`.
- A context-sensitive second round (both variables given: build.zig then passes `-fcs-profile-generate`; merge the
  first profile with the second run's file) changes nothing on birds (6.13 against 6.11 ms). Not worth its time.

## Where it stands

- **Under equal conditions porth's frame is about 23% longer than Chromium's** (table above; 27% that morning).
  Script alone: 6.3-6.7 ms against 5.0-5.1.
- What 2026-12-05 (day) gained, in alternating runs with the windows shown: loops over lists of objects asking
  for the objects ahead (porffor d83b7b22, below) **-2 to -3%** (6.68-6.84 against 6.89-7.01 ms; 6.64-6.72 against
  6.90-6.97 in a second round); page elements with nothing running on them passed by each frame (porth e12c313)
  about -1% (6.82 against 6.90).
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
  cycles). At 2.9 instructions a cycle porth's instructions alone would be 16 M cycles against Chromium's 9 M: the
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
`PORF_GC_CENSUS`. **Kept (porth):** canvas thread and GL thread (defaults
on Windows), `script cpu` bench line, `PORTH_PGO_GEN` / `PORTH_PGO_USE`, `PORTH_PROFILE_STACKS`; page elements with
nothing running on them passed by (e12c313); a canvas in the page composed from a plan and the GL ring's two sides
on cache lines of their own (3820307: the minimap's repaint 0.10 ms against 0.16, what a frame takes beyond its
script 0.23 ms against 0.28, both too small to show in the frame: 6.97 against 6.92 ms over four rounds).

**Tried and dropped, don't redo:** reusing property reads within a function (birds +8%); type-feedback typed consts
(birds +4.5%; opt-in via `PORF_TYPE_FEEDBACK`); ThinLTO; `PORTH_CPU=x86_64_v2/v3`;
sample-based PGO (`PORTH_PGO`); a context-sensitive PGO round; four own words per IC site; WebGL constants moved off
the context's prototype; a number-typed `hash2` copy; Math-call storage inference, f64 returns, the IC's second
word (each in the spread); ANGLE's window surface as a DirectComposition flip swap chain
(`EGL_DIRECT_COMPOSITION_ANGLE` through SDL's surface attribute callback: a triangle presents 3 times faster, 0.48
against 1.42 ms a frame; birds no faster, retried clean on 2026-12-05 with the window shown, four alternating runs
each: 6.70-6.88 ms against 6.63-6.99); the process held to one logical CPU a core (no change, but measured while a
screensaver ran: worth one clean retry before it is believed); the prefetch following an element's header to its
values and to the objects inside (porffor 4ae21a29, reverted by cd2cc38c: faster in micro-benchmarks, birds no
faster, because the further steps must read the header the first one asked for and stall on it instead).
Large pages for the heap were not tried: the account has no `SeLockMemoryPrivilege`, and giving it one changes the
user's security policy (ask first).

## What's still worth exploring, ranked

1. **Objects whose values are apart from their header: 46% of birds' live objects** (`PORF_GC_CENSUS=1`: 113,893
   of 250,000; an object that outgrows the room it was made with has its values moved, and each read then touches
   two places). porffor aee10fe7 has the cure behind `PORF_NEW_SITES=1` at compile time (the place that makes an
   object remembers the room its objects needed): 5,107 apart, 427 MB alive against 450, a third fewer cache
   misses in `Beast.write`'s loop, a micro-benchmark of such objects 24% faster, and **birds' frame 2 to 4% longer**
   (6.93 against 6.69 ms over eight back-to-back pairs, hidden; longer in two other rounds too). The gain is there
   to be had if what costs is found. First suspects: a place whose objects differ in size gives every one the
   largest one's room (count what each place hands out against what its objects use; the short-lived ones are
   not in the census); the 12 instructions and two stores each allocation gained.
2. **What is left of porth's page layer, 0.23 ms a frame (3.4%)**: the minimap's pixels cross three threads each
   frame (drawn on the canvas thread, composed into the page on the page's thread, 3.7% of its cache misses, then
   copied into the GL ring). Composing on the canvas thread, or the minimap as a texture of its own drawn with the
   page's, would take most of it. And the GL ring: 340 KB a frame through 16 MB, so every line written is cold
   (3.2% of the misses, 1% of the cycles in the copy): start again from its beginning whenever the GL thread has
   caught up (the skip marker that wraps the ring does it; look once a frame), or a ring of 2 MB.
3. **The prefetch, further.** Any `list[i]` read in the loop counting `i`, not only `const p = list[i]`
   (`edit_prefetch5.py` in speed-scripts does it; unmeasured), and `for (… of map.values())` (chunks' cull, 6% of
   the misses). Not deeper into each object: that was tried (dropped list).
4. **Getters** (`buffer.data`, `texture.source`, Pixi's `visible`): a read through one costs 13 ns against 6 for a
   method call (examples/.try/setmicro): `get_ic`, then `icGetter`, then the function. Call the getter from the site
   when the site's entry is an accessor, as direct method calls do by function index.
5. **Bird.write / Beast.write (20% of the frame).** `emit` and the three helper arrows are arithmetic on jsval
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
9. **GC pauses (the tail).** porffor has no timing switch for collections (the `PORF_GC_*` variables are
   diagnostics). Start by logging each collection's duration and lining it up with the bench's worst frames.
10. **Input-to-photon latency** (unmeasured on either side): notes in the 2026-12-04 version of this file
   (`git show e13ce85:docs/handoff-speed.md`).

## Tools

- `PORTH_PROFILE=<file>` on a `--symbols` build: the main thread sampled; `PORTH_PROFILE_STACKS=<file>` the folded
  stacks, `PORTH_PROFILE_SAMPLES=<file>` samples by line of C, `PORTH_PROFILE_AFTER=<s>` to leave loading out.
  `kids.mjs <stacks> <function> [levels]` says what a function's time is in, `stacks.mjs <stacks> <function>` who
  calls it, `diffprof.mjs <a> <b> [incl]` what differs between two runs, `lines.mjs <samples> <units dir>` the
  hottest lines of C, `fnbody.sh <units dir> <function>` a function's C.
- `site.mjs <units dir> <site address>...`: the function an inline cache site (as `PORF_IC_COUNT` lists them) is in.
- `PORTH_GL_THREAD_STATS=1`: what the page's thread waited for from the GL thread (nothing, in flight), and how many
  commands and bytes a frame put through the ring (1,850 and 340 KB).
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

## Pitfalls that cost time

- A python script in a heredoc still reads `\n` and `\\` in its own strings: write `chr(92)` for a backslash meant
  for C or JS. printf mangles `\x` in Windows paths.
- An i32 global holding a heap pointer is a collector root only if render.js's root regex names it
  (case-sensitive). Round 3 added two (`icBound`, `icAbsent`).
- porffor's working tree is CRLF: edit with scripts that turn it to LF, replace, and turn it back.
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
- `git stash` and back changes porth's CRLF files' line endings; `git archive $(git stash create)` snapshots a
  working tree for `PORTH_PORFFOR` without touching it.
