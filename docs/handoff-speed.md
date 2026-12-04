# Handoff: birds speed against Chrome (2026-12-04)

For a fresh session picking up the speed work. Background and history are in `docs/roadmap.md` ("Speed: the plan",
newest entries first), `docs/research/porffor-type-feedback.md`, `docs/research/gl-thread.md` and
`docs/porffor-performance.md`. This file is what you need to start without reading those first.

## The goal and the rules

- **Goal** (a Stop hook enforces it and fires after every turn): "benchmarks for 'birds' project built with
  porth+porffor should beat Chrome". It is **not met**, and no route found so far gets there (see "Where it stands").
- Commit as you go, **don't push**. Leave **the birds repo (`~/Projects/birds`) untouched**: read it, build from it,
  never write to it. Its working tree has the user's uncommitted edits, which change during sessions.
- End every commit message with `Assisted-by: <model name>`. No Co-Authored-By or Claude-Session lines.
- Measure only on plain release builds, with the screensaver off (it makes everything ~1.6x slower). Turn it off for
  the measurement and back on after (commands below). Wait for a quiet machine (`quiet.sh` below).
- Other Claude sessions on this machine run their own benchmarks (a headless Chrome from `run8.mjs`, a Playwright
  Edge from birds' `scripts/bench/bench.mjs`). Don't touch them or their processes; `quiet.sh` waits them out.

## Repos and where things are

- porth: branch `birds-bringup`. `vendor/porffor` shows as modified in porth's status, and was before this work began:
  porth's submodule pointer is not committed. Leave it so. `examples/.try/` (untracked) holds the small test programs
  that copy birds' hot patterns (dabs, pack, mathstore, icpoly, tf1-tf3, …), each checked against node.
- porffor (`vendor/porffor`, the user's fork, remote `endel/porffor`): branch **`perf/math-storage` at 8beb6070**, all
  of this work, not pushed. After changing a builtin (`compiler/builtins/*.ts`) run
  `node --experimental-import-text compiler/precompile.js` in vendor/porffor, **twice** if the new builtin is called
  earlier in its file than it is defined (it compiles to a call of undefined otherwise).
- Node 26 is needed and isn't on PATH: `/c/Users/endel/AppData/Roaming/nvm/v26.12.1/node.exe`.
- Builds: `dist/birds-kd` is the current best build, without type feedback (porffor a06b11f1). The commits after it,
  up to 8beb6070, are the type-feedback work and should change nothing unless `PORF_TYPE_PROFILE` or
  `PORF_TYPE_FEEDBACK` is set (not checked byte for byte: rebuild and A/B against kd before relying on that).
  `dist/birds-tf*` and `birds-train` are type-feedback experiments.
- Build birds (~7 minutes):
  ```sh
  cd /c/Users/endel/Projects/porth
  $NODE bin/porth.js build ../birds/packages/client/index.html --release --name birds -o dist/birds-<name> \
    --assets ../birds/packages/client/public
  ```
  The generated C is in the newest `~/.cache/porth/build/*/units/`. To profile, use `--symbols` (not `--debug`, which
  changes porffor's codegen) with `PORTH_PROFILE=<file>`.
- Memory (`~/.claude/projects/C--Users-endel-Projects-porth/memory/`): `birds-fair-benchmark.md`, `speed-goal.md`,
  `birds-native-build.md`, `porffor-precompile-twice.md`.

## The fair benchmark

Only this comparison counts: the same scene, the same GPU, the same clock.
- URL: `http://127.0.0.1:5290/?autostart=1&offline=1&quality=medium&pace=0&renderer=webgl&res=1&tod=0.5`. The
  browsers need the user's birds vite dev server on :5290 (ask the user if it is down; don't start one in their repo).
  porth runs don't need it (the page is built in).
- Seeded: `PORF_RANDOM_SEED=7` natively, `--seed 7` for the browsers. `Date.now()` frozen: `PORTH_BENCH_EPOCH` /
  `--epoch 1795608000000`. A fresh, empty save each run: `PORTH_DATA=<new empty dir>`. Window 1258x790. Counting
  starts when birds' HUD shows: `#hud:not([style*=none])`.
- Compare porth's **"script and present"** line with the browser's **frame interval**.
- Browsers on the RTX 3070 (`--flag --force_high_performance_gpu`). Edge:
  `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe` (bench-url's default). Chromium 158 (Playwright's):
  `--browser C:/Users/endel/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe`. Edge and Chromium are
  within each other's spread. Throw away browser runs that report no WebGL renderer or show `recovered=1`.
- Always alternate builds (old, new, browser, ×3 or more). This laptop's speed drifts 15-30% over a day and ~4% run to
  run. The "script cpu" bench line (the page thread's CPU time) tracks the wall clock, so the spread is the machine's
  own clock and heat, not other programs.
- The GL thread and the canvas thread are on by default on Windows now; `PORTH_GL_THREAD=0` / `PORTH_CANVAS_THREAD=0`
  turn them off. (Older scripts set both to 1, which is the same thing now.)

Screensaver off / on (PowerShell, inline; script files are blocked by execution policy):
```sh
powershell -NoProfile -Command "Add-Type -Namespace S1 -Name U1 -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SystemParametersInfo(uint a, uint b, System.IntPtr c, uint d);'; [S1.U1]::SystemParametersInfo(0x11, 0, [IntPtr]::Zero, 0) | Out-Null"
# ... measure ... then the same with 1 in place of the 0 after 0x11 (and a different -Namespace, as Add-Type types persist per process)
```

The scripts used (they lived in the session scratchpad, which a reboot can clear; recreate them in yours and set `S`):

`quiet.sh`: waits for no birds.exe, no benchmark browser, no other session's benchmark, and CPU load under 15%:
```sh
#!/bin/sh
for n in $(seq 1 900); do
  out=$(powershell -NoProfile -Command "\$b = @(Get-Process birds -ErrorAction SilentlyContinue).Count; \$e = @(Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { \$_.CommandLine -like '*porth-bench*' -or \$_.CommandLine -like '*playwright_chromiumdev_profile*' }).Count + @(Get-Process chrome-headless-shell, chrome -ErrorAction SilentlyContinue).Count; \$o = @(Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { \$_.CommandLine -like '*scripts/bench/bench.mjs*' -or \$_.CommandLine -like '*run8.mjs*' }).Count; \$l = (Get-CimInstance Win32_Processor).LoadPercentage; \"\$b \$e \$o \$l\"")
  set -- $out
  if [ "$1" = 0 ] && [ "$2" = 0 ] && [ "$3" = 0 ] && [ "$4" -lt 15 ]; then exit 0; fi
  powershell -NoProfile -Command "Start-Sleep -Seconds 2"
done
echo "quiet: still busy ($out)" >&2
```

`builds.sh <round> <runs> "<build names>" [VAR=value ...]`: alternates porth builds (`dist/birds-<name>`):
```sh
#!/bin/sh
S=<scratch dir>; P=/c/Users/endel/Projects/porth
Q='autostart=1&offline=1&quality=medium&pace=0&renderer=webgl&res=1&tod=0.5'
r=$1; n=$2; builds=$3; shift 3
for i in $(seq 1 $n); do
  for b in $builds; do
    rm -rf "$S/fresh-$r-$b$i"; mkdir -p "$S/fresh-$r-$b$i"
    "$S/quiet.sh"
    (cd "$P/dist/birds-$b" && env PORF_RANDOM_SEED=7 PORTH_HIDDEN=1 PORTH_ALWAYS_RENDER=1 PORTH_WINDOW_SIZE=1258x790 PORTH_URL="http://127.0.0.1:5290/?$Q" PORTH_BENCH=1200 PORTH_BENCH_WARMUP=3000 PORTH_BENCH_AFTER='#hud:not([style*=none])' PORTH_BENCH_EPOCH=1795608000000 PORTH_DATA="$S/fresh-$r-$b$i" "$@" ./birds.exe > "$S/$r-$b$i.log" 2>&1; echo "exit $?" >> "$S/$r-$b$i.log")
  done
done
for b in $builds; do for f in "$S/$r-$b"[0-9]*.log; do echo "== $(basename $f): $(grep 'bench 1200' "$f" | sed 's/.*script mean/script/;s/, p95.*//') | $(grep 'script and present' "$f" | sed 's/.*present mean/+present/;s/, p95.*//') | $(grep 'script cpu' "$f" | sed 's/.*cpu mean/cpu/;s/, p95.*//') | $(tail -1 "$f")"; done; done
```

Against the browsers, rotate porth, Edge and Chromium in each round, with `quiet.sh` before each run:
```sh
browser() { (cd "$P" && $NODE scripts/bench-url.mjs "http://127.0.0.1:5290/?$Q" --frames 1200 --warmup 3000 \
  --after '#hud:not([style*=none])' --epoch 1795608000000 --seed 7 --flag --force_high_performance_gpu \
  --flag --autoplay-policy=no-user-gesture-required "$@"); }
browser > edge-$i.log 2>&1
browser --browser "$CHROMIUM" > chromium-$i.log 2>&1
# results: grep 'frame interval' in the browser logs, 'script and present' in porth's
```

## Where it stands

- **Last head-to-head (2026-12-04, 4 rotating rounds):** Chromium 158's frames 6.43-7.83 ms apart (script 5.6-6.7),
  porth (porffor a06b11f1, both threads) 10.45-13.77 ms. Round by round porth takes **1.63-1.85x Chromium's frame**,
  down from ~2x at the start of 2026-12-03. On quiet stretches porth runs 10.4-10.7 ms a frame.
- **Tail:** p99 19 ms in porth against 9 in Edge; worst 55-62 against 21-25 (they look like porffor's full
  collections). Startup (HUD shown 7.0-7.5 s against 3.9-4.9) and memory (3.2 GB against 2.5) both lose too.
- Where porth wins: only on the laptop's default GPUs (porth takes the RTX 3070 when asked for high performance; Edge
  puts WebGL on the Intel UHD and loses the device). Not a fair comparison, and not the goal.
- What's left of the gap is porffor's compiled code, spread across birds: property reads, calls, boxed values. No
  single change in two days has moved birds by more than the ~4% run-to-run spread except the threads (canvas thread
  -6%, GL thread ~-12%) and the porffor batches (-7.5%, -2.2%).

**Kept (porffor `perf/math-storage`):** libm and `**` called in place; the prototype checked inline at method reads;
a keyed cache for integer keys (with a 4096-entry shared table) and its hit read in place; direct method calls
(guard on the function index, up to 2 candidates for builtin names, 4 otherwise); shared-cache hits without reading
descriptors; branch hints; the collector crash fixed (DataView's scratch rooted). **Kept (porth):** canvas thread and
GL thread (defaults on Windows; an XR session takes the GL context back), `script cpu` bench line.

**Tried and dropped, don't redo:** reusing property reads within a function (birds +8%); type-feedback typed consts
(step 3, birds +4.5%: the duplicated functions cost more than the checks they remove; opt-in via
`PORF_TYPE_FEEDBACK`, `PORF_TF_TRACE=1` shows the checks never fail); ThinLTO; `PORTH_CPU=x86_64_v2/v3`; sample-based
PGO (`PORTH_PGO`); four own words per IC site; WebGL constants moved off the context's prototype; a number-typed
`hash2` copy (0.3% of the frame); Math-call storage inference, f64 returns, the IC's second word (each in the spread).

## What's still worth exploring, ranked

Honest ceiling: items 3-5 together might take 10-15% off the frame; the gap is ~40%. Nothing on this list is
expected to make birds' frame time beat Chrome's. Items 1 and 2 are where native has a structural chance.

1. **Input-to-photon latency** (unmeasured on either side). Not started beyond these findings:
   - PresentMon isn't installed (only a vcpkg port dir), and its click-to-photon would undercount Chrome: it ties an
     input to the next present of a process, and Chrome presents from its GPU process a frame or two after the
     renderer has seen the input. A fair measurement needs an end-to-end harness: `SendInput` into the window, and
     DXGI Desktop Duplication timing the first displayed frame that changed (an input with a large visual effect,
     e.g. a camera turn; threshold against the frame-to-frame noise of the animated scene). The 2026-12-04 session's shell ran elevated, which PresentMon's
     ETW tracing would need.
   - porth's page thread may run one frame ahead of the GL thread's last finished present
     (`platform/porth_glq.c`, `porth_glq_pace`, `most_in_flight = 1`); check what swap interval porth sets with
     `pace=0` (`platform/porth.c`, `swap_interval`).
   - Expect a toss-up, not a clear win: porth has fewer pipeline stages, but its frames are 1.7x longer.
2. **GC pauses (the tail).** porffor has no timing switch for collections (the `PORF_GC_*` variables are
   diagnostics: NO_IDLE, NO_MINOR, NURSERY, VERIFY, VERIFY_MINOR, WATCH, WATCH_OBJ, REPORT_WINDOWS). Start by adding
   one that logs each minor/full collection's duration, then line it up with the bench's worst frames. Then:
   incremental marking, a schedule that collects in smaller pieces, or less allocation in birds' hot code.
3. **Why hot sites see more than four shapes.** 78% of the calls left into `get_ic` are shared-cache hits at sites
   with more than four shapes (birds' perches' `x`/`z` in `nearestSeat`, Pixi's `buffers`, `_gpuData`, `_updateID`,
   birds' `n`, `fd`, `fn`, `fp`). Check first whether porffor makes more shapes than V8 for the same objects (count
   shapes per site in porffor; node's IC trace on the same code). Ceiling a few percent.
4. **Smaller compiler items, a few percent each:** lambda lifting for `Bird.write`'s helper arrows (5.8% of the
   frame; it builds a 20-slot environment per call); int32 locals so typed-array stores skip conversions and checks
   (the `pack.put` pattern); the type-feedback copies rebuilt as separate functions (ceiling a few percent; last).
5. Before 3 and 4: a fresh profile of `birds-kd` (or a rebuild at 8beb6070) to rank them; the last profile predates
   the latest porffor changes.

## Pitfalls that cost time

- Heredocs collapse `\\n`: edit C strings inside render.js's template literals with an editor tool, not a shell.
  printf mangles `\x` in Windows paths: write .cmd files with an editor tool.
- An i32 global holding a heap pointer is a collector root only if render.js's root regex names it
  (case-sensitive). The 2026-12-03 crash was exactly this.
- `--symbols` builds of birds used to crash in the GC ~1 in 6 (before the root fix); judge stability on plain release.
- Kill leftover `xr.exe` / `birds.exe` processes after an interrupted run before the next.
- A reboot leaves REAPER and other programs running: runs swing 10.8-15.9 ms; check the load first.
