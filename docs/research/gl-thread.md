# GL off the main thread

Planned and built 2026-12-03 (steps 1 to 3 below, opt-in with `PORTH_GL_THREAD=1`; see "Built"). For the roadmap's speed
work: on the fair benchmark (same RTX 3070, birds' settings pinned, docs/roadmap.md) birds runs about 2 times faster
in Edge, and one part of that is GL.

## Built (2026-12-03)

`PORTH_GL_THREAD=1` runs it; without it nothing changes (`porth_gl` holds the driver's functions as before).

- `platform/porth_glq.c`: the ring (16 MB; a copy over 1 MB in an allocation of its own), the GL thread (spins
  briefly, then sleeps on a semaphore the page's thread signals only when it sees it sleeping), waits, and the frame
  pacing (`PORTH_GL_FRAMES`, default 1: the page's thread runs at most one present ahead).
- `platform/porth_glq_stubs.h`, written by `scripts/gen-gl-loader.js`: a stub per entry point. 108 queue their values;
  55 copy the memory they read (uniforms, buffer and texture uploads with the size from the tracked unpack state,
  deletes, draw buffers, clears, invalidates); 83 wait for the GL thread (every get, create, gen, is, `GetError`,
  `Finish`, `ReadPixels`, shader sources). The unpack state `glGetIntegerv` answers from the queue; on the GL thread
  a stub calls the driver directly.
- porth.c: the frame end (canvas blit, overlay draw, `SDL_GL_SwapWindow`) and the overlay upload (a copy of the part
  painted) each one command; swap interval and `PORTH_DUMP`'s compose run there and wait.
- `PORTH_GL_THREAD_STATS=1` prints, every 600 frames, how long the page's thread waited and on which calls. birds in
  flight waits on none (`GenBuffers`, `GenVertexArrays`, uniform lookups at load only).

Checked: the triangle and cubes examples and the HTML and DOM-change check pages draw the same bytes with and without
it (`PORTH_BENCH=5000 PORTH_BENCH_WARMUP=0 PORTH_BENCH_START=5000`, frames 60, 120, 400, 777); minecraft (random
worlds) and birds draw correctly.

Measured, birds on the fair benchmark, alternating on one build, 4 runs each: script and present 16.1 ms a frame
without, 14.2 with (present on the page's thread 0.9 to 0.25 ms, ANGLE gone from its profile), and the spread between
runs much smaller. Not yet: IDs handed out without waiting (step 4: no wait is left in birds' frames to save),
`PORTH_GL_SYNC` (without `PORTH_GL_THREAD` is the same). Since 2026-12-04 it is the default on Windows
(`PORTH_GL_THREAD=0` turns it off, `=1` turns it on elsewhere), and an XR session takes the context back: its start
(porth_xr_gl_begin) runs what is queued, stops the GL thread and makes the context current on the page's thread again
(porth_glq_release); examples/checks/xr.js against tests/xr/nullxr.c gives the same output and the same headset frame
either way.

## What a call costs before the queue (2026-12-24)

A cube of examples/bench/webgl-cubes is `uniformMatrix4fv`, `uniformMatrix3fv` and `drawElements`: 807 instructions of
porth's from the page's call to its return, single-stepped on an M1, and 255 since.

- A uniform call given a whole view of its own type goes to GL from the generated method, with no other call on the way
  (scripts/gen-webgl.js). Plain arrays, offsets and lengths go through runtime/webgl2-views.js.
- A stub is one compare and its stores. `q.until` is the nearest of what `glq_more` sees to: a full batch, the ring's end,
  the room left, the next look at whether the ring can start again.
- While the GL thread is still at the last frame, the ring starts again only where the rest of this one, taken to be as
  large as the last and a quarter more, fits before what is left to read. Without that a page paced by the display waited
  for room at the end of every frame of the same size, for the frame's last commands: 4 ms at 1,000 cubes
  (`PORTH_GL_THREAD_STATS=1`: "waited … on calls").

examples/checks/webgl-calls.js checks what the calls do, in porth with the GL thread and without, and in a browser.

## Why

Chrome's page thread does not run ANGLE: its WebGL calls go into a command buffer that the GPU process executes, in
parallel. porth calls ANGLE directly on the page's thread, so ANGLE's validation, its translation to D3D11 and the
driver's work under it are part of every frame.

birds in flight, fresh save, porth's profile (`--symbols`): ANGLE and what it calls are 13% of the main thread, about
1.8 ms of a 13.8 ms frame:

| | share of porth's main thread |
|---|---|
| `GL_DrawElementsInstanced` | 5.0% |
| `EGL_SwapBuffers` (into DXGI) | 4.2% |
| `GL_DrawElements` | 1.2% |
| `GL_BindVertexArray` | 1.1% |
| `GL_TexSubImage2D` | 0.5% |

Edge's page thread spends about 0.3 ms on the same calls (`bindVertexArray` 2.5%, `drawElementsInstanced` 0.8%,
`bufferSubData` 0.9% of 6.8 ms): writing them into its buffer. A GL thread would save porth up to about 1.5 ms a frame,
11% of it. That alone does not reach Edge (about 12.3 ms against 6.8); porffor's compiled code is the rest (about 1.7 to
2 times V8 across birds), but no route reaches Edge without this too.

## What porth's GL layer is

- 246 entry points, each a pointer in `porth_gl` (`platform/porth_gl.h`, `#define glX porth_gl.X`), loaded from ANGLE
  at start (`platform/porth_gl.c`). The page's WebGL calls reach them from `Porffor.c` blocks in
  `runtime/webgl2-generated.js` (111) and `runtime/webgl2.js` (61); `runtime/canvas2d.js` uploads canvases.
- C that calls GL itself: `platform/porth.c` (the window's buffer, the antialiased canvas's resolve, the overlay's
  upload and draw, present) and `platform/porth_xr_gl.c`. porth.c saves and restores the page's state around its own
  drawing with 38 `glGetIntegerv` and 3 `glIsEnabled` calls each frame.

The entry points by what a queue must do with them:

- **104 take values only** (enable, bind, uniform scalars, viewport, blend, draw arrays...): queued as they are.
- **116 take a pointer.** Of those:
  - offsets, not memory, when a buffer is bound, as WebGL requires: `DrawElements`, `DrawElementsInstanced`,
    `DrawRangeElements`, `VertexAttribPointer`, `VertexAttribIPointer`. Queued by value.
  - data read at the call, which the page may change right after: `BufferData`, `BufferSubData`, `TexImage2D/3D`,
    `TexSubImage2D/3D`, the compressed forms, `Uniform*v`, `UniformMatrix*`, `VertexAttrib*v`, `ClearBuffer*`,
    `DrawBuffers`, `InvalidateFramebuffer`, `ShaderSource`, `BindAttribLocation`, `TransformFeedbackVaryings`,
    `ProgramBinary`, `TexParameter*v`, `SamplerParameter*v`, `Delete*`. Copied into the queue; a texture's size from
    its width, height, depth, format, type and the unpack state porth tracks.
  - written by the call: every `Get*`, `ReadPixels`, `Gen*`, `GetProgramBinary`. A round trip.
- **26 return a value** (`Create*`, `Get*Location`, `Is*`, `GetError`, `CheckFramebufferStatus`, `FenceSync`,
  `ClientWaitSync`, `MapBufferRange`...): a round trip.

## The design

1. **One GL thread** owns the EGL context and the window's surface. The page's thread writes commands into a ring of
   a few megabytes: an opcode, the arguments, copied data inline (large uploads in a side allocation freed when
   executed). One producer, one consumer, no lock but the ring's two indices; the GL thread sleeps on an event when the
   ring is empty.
2. **Generated stubs.** `scripts/gen-gl-loader.js` already writes `porth_gl`: it writes a queue stub per entry point
   too, from the classification above, with a size function for each pointer it copies. `porth_gl`'s pointers become
   the stubs; the GL thread calls the loaded functions.
3. **Round trips** flush the ring and wait for the GL thread to run the call. They must stay rare in a frame: WebGL's
   `getError` answered from an error porth tracks where it can (or queued and read at the next sync), `getParameter`
   from state porth keeps (most of it is), `Gen*` / `Create*` with IDs porth hands out at once and maps to ANGLE's on
   the GL thread, as Chrome's command buffer does. A page that reads back every frame (`readPixels`) pays a round trip,
   as in a browser.
4. **porth.c's frame end becomes one command:** compose the canvas's buffer into the window, draw the overlay, present.
   Its state saves and restores then happen on the GL thread, with no round trip. The overlay's dirty rectangle is
   copied into the command (porth_html.cpp paints the next frame meanwhile).
5. **Pacing:** the GL thread may run one frame behind; `SwapBuffers` blocking on it, as the GPU process does in Chrome.
   The page's thread waits when the ring is full or two frames are queued.
6. **What stays synchronous:** XR (`porth_xr_gl.c` shares textures with the headset's runtime), WebGPU (its own
   device), `PORTH_DUMP` (reads the frame back). Each flushes and waits first.

## Order of work

1. The ring, the GL thread, and stubs for the 104 value-only calls and the five offset calls; every other call a round
   trip. birds must run unchanged (`PORTH_DUMP` frames, the examples, `tests/css`); measure what the frame saves.
2. Copies for the data-taking calls; uniforms and buffer uploads first (birds' frame), textures next.
3. porth.c's frame end as one command.
4. IDs handed out by porth for `Gen*` / `Create*`, tracked state for `getParameter` / `getError`.
5. `PORTH_GL_SYNC=1` runs every call at once, as now, to compare frames with.

## Risks

- A page whose calls depend on errors it reads at once (feature probes) gets them from tracked state, which must be
  exact for what pages probe.
- Memory a call reads must be copied whole: a wrong size is a crash on the GL thread, far from the call. The stubs'
  sizes need a check mode that compares each copied size with what ANGLE then reads (or a debug build that validates).
- SDL's window calls stay on the main thread; only the GL context and present move.
