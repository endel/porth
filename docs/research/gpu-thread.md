# WebGPU on a thread of its own (the default on desktop macOS)

`PORTH_GPU_THREAD=0` turns it off, `=1` turns it on elsewhere.

Dawn calls from `runtime/webgpu.js` go through stubs that `scripts/gen-gpu-queue.js` writes into
`platform/porth_gpuq_stubs.h` (`node scripts/gen-gpu-queue.js ~/.cache/porth/dawn/<version>/include`; run it again
when webgpu.js calls a new Dawn function). A call with nothing back and only values for arguments is queued for the
GPU thread. The objects a frame makes (encoders, passes, command buffers, views, the frame's texture, buffers, bind
groups) are proxies the thread fills in. Every other call waits for the queue to drain, then calls Dawn on the page's
thread.

Measured 2026-12-15 on an M-series Mac:

| page | script, thread off | thread on | Chrome |
|---|---|---|---|
| webgpu-draws, 20000 | 7.9 ms | 1.08 ms | 1.75 ms |
| webgpu-cubes, 4000 | 66.0 ms | 54.7 ms | 19.2 ms |

Frames dumped with the thread off and on are byte-identical. In the steady state a frame drains the queue zero times
(`PORTH_GPU_THREAD_STATS=1` counts the waits; `PORTH_GPU_THREAD_WHO=1` names the calls that waited).

## The default on macOS, 2026-12-23

Script a frame at the display's rate, M1 Pro, Chrome 159 the same day:

| page | thread off | thread on | Chrome |
|---|---|---|---|
| webgpu-triangle | 0.10 ms | 0.02 ms | 0.10 ms |
| webgpu-draws, 20000 | 6.6 ms | 1.0 ms | 1.9 ms |
| webgpu-cubes, 4000 | 55 ms | 41 ms | 22 ms |

Frames 1, 60 and 200 of each are the same bytes with it off and on (`PORTH_BENCH_START` fixes the clock: without it two
runs of one build differ). All 12 calls of the micro suite are level with Chrome or ahead (within 10%).
`examples/checks/webgpu.js` makes every kind of call and checks what it left in memory.

What turning it on brought out:

- `porth_gpu_backdrop` (page compositing) waited for the queue once a frame, inside `getCurrentTexture`: queued now. A
  new `porth_gpu_*` entry waits unless `scripts/gen-gpu-queue.js` lists it; `PORTH_GPU_THREAD_WHO=1` names it.
- A page that draws no frames never sent its commands: only a full batch (64 KB) or a frame's end did, so
  `onSubmittedWorkDone` and `mapAsync` took 2.3 s. A poll sends what is queued.
- An uncapped page waits for the GPU inside its own calls, in Chrome as here, and the wait counts as script.
  `scripts/bench.js` takes script from a run at the display's rate (`PORTH_BENCH_PACED=1`), as it does the browser's.

Still slower than it need be: `onSubmittedWorkDone` with nothing left to do answers after 2.5 ms, 1.1 to 1.3 without the
thread and 0.1 in Chrome. `runtime/webgpu.js` polls every millisecond, and the thread's answer is seen at the second poll.

Not run on Linux or Windows: porth has no WebGPU there yet.
