# WebGPU on a thread of its own (PORTH_GPU_THREAD=1)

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

Off by default until it has been run on Linux and Windows.
