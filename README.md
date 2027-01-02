<img src="docs/logo.svg" alt="porth" width="280">

Compile a browser game written in TypeScript or JavaScript to a native binary. [Porffor](https://github.com/CanadaHonk/porffor) compiles the script ahead of time to C; porth supplies the browser it expects (a `<canvas>` with WebGL2 or WebGPU, `requestAnimationFrame`, DOM input events) on top of SDL3, ANGLE and Dawn, and builds the result with zig for each platform.

```sh
porth build game.ts                    # dist/macos/game
porth build game.ts --app              # dist/macos/game.app
porth build game.ts --target windows   # dist/windows/game.exe + ANGLE dlls
porth build game.ts --target linux
porth build game.ts --target ios       # dist/ios/game.app
porth run game.ts
```

The entry is the page's script, unchanged: no porth import, no shims. three.js works (`examples/minecraft`), with a physics engine written in JavaScript stepping under it (`examples/crashcat`, [crashcat](https://github.com/isaac-mason/crashcat)'s cube heap), and so does a pixi.js v8 + `@pixi/3d` + Colyseus game: rendering, HUD text, input, sound, and a live match against a local server.

The entry can be the page itself, `porth build index.html`: its title, its head's stylesheets (`<style>` and local `<link rel=stylesheet>`, their `url()`s served from the page's root) and its body's elements are set by a module that runs first, then its scripts run in order, inline ones too, and the executable is named after its directory.

A Vite-style project builds as it is: TypeScript and JSX, imported images and CSS, `import.meta.env` (`VITE_*` from the environment). Files the page fetches by URL go in with `--assets`:

```sh
porth build dev/net.ts --assets public -o out
PORTH_URL='http://localhost:2567/?name=Mac' ./out/net   # the page's address: its server and query
```

## Install

```sh
npm install -g @endel/porth
```

- node 26+ (porffor needs `--experimental-import-text`)
- Xcode, for iOS only

zig 0.17 is downloaded into `~/.cache/porth` on the first build, unless the `zig` on the path is a 0.17 already; `PORTH_ZIG=<path>` names another. From a git checkout: `git submodule update --init` for `vendor/porffor`, and `npm install` (esbuild).

SDL3, plutovg, ada, [quic-zig](https://github.com/endel/quic-zig) (sockets and TLS) and wasmz (only for programs using WebAssembly) are fetched by zig; stb_image, stb_vorbis, dr_mp3 and dr_wav are in `platform/vendor`; ANGLE, the SDL3 iOS framework, Dawn (only for programs using WebGPU) and Khronos's OpenXR SDK (only for programs using WebXR) are downloaded into `~/.cache/porth` on first use.

## Status

| target | builds from macOS | runs |
|---|---|---|
| macOS (host architecture) | yes | yes: ANGLE on its OpenGL backend (`ANGLE_DEFAULT_PLATFORM=metal` selects Metal, which measured slower) |
| Linux (x64, arm64) | yes | untested; uses the system's GLES 3 (Mesa) |
| Windows (x64) | yes, and from Windows | yes: ANGLE on D3D11, on the faster GPU where there are two |
| iOS (arm64) | yes, to a `.app`, signed for a device with `--sign` | yes, on an iPhone: the system's GLES 3 |

WebGPU is macOS only so far, on Dawn's Metal backend: see [WebGPU](#webgpu). What a page finds of the browser is in [Browser API parity](#browser-api-parity).

On a connected iPhone or iPad: `porth build game.ts --target ios --sign "Apple Development: You" --device "Your iPhone"` signs with an installed provisioning profile that covers the identity and bundle id (Xcode's wildcard team profile does), installs, starts the app and prints its output. The device must be unlocked. `PORTH_` variables in the shell reach the app, and a relative `PORTH_DUMP` path lands in the app's data, where `xcrun devicectl device copy from --domain-type appDataContainer` reads it.

On macOS, `--app` builds `game.app` instead of a bare executable: ANGLE in `Contents/Frameworks`, the `--assets` files and imported assets in `Contents/Resources`, signed ad-hoc or with `--sign "Developer ID Application: You"`. `--icon icon.png` (square, 1024px for a sharp one) gives the app its icon, and a Windows executable its own. `--name` is the name the Finder shows, `--bundle-id` its identifier. It opens on the Mac that built it; an app for other Macs still needs the hardened runtime and notarization, and runs on the building Mac's macOS version or newer.

Options: `--release` (-O3), `--name`, `--url <address>` (what `location` reports where `PORTH_URL` is not set: an app opened from its icon has no environment), `-o`, `--assets <dir>` (copied beside the executable, or into an app bundle), `--app`, `--icon`, `--bundle-id`, `--sign`, `--profile`, `--device`, `--webgpu` and `--no-webgpu`, `--xr` and `--no-xr`.

On x86-64 a program is built for x86-64-v2: it needs SSE4.2, which every processor of 2009 or later has and Windows 11 itself asks for. `PORTH_CPU=baseline` at build time makes one for the first 64-bit processors (some 3% slower in a script-heavy game), `PORTH_CPU=x86_64_v3` one for processors with AVX2, 2013 or later (4 to 6% faster).

For finding faults: `--debug` names the function in runtime errors and keeps symbols (with `--release` too), `--porffor=<flag>` passes a flag to the compiler, `PORTH_PORFFOR=<checkout>` compiles with another porffor than the pinned one, and `--no-gc`, `--full-gc` and `--keep-pages` change the collector (off, full collections only, never return pages) to tell its faults from a program's.

## Environment

| variable | |
|---|---|
| `PORTH_URL=http://host:port/?a=b` | what `location` reports, as if the page were loaded from there |
| `PORTH_WINDOW_SIZE=1280x800` | window content size (`innerWidth` x `innerHeight`) |
| `PORTH_DATA=<dir>` | where `localStorage` is kept, instead of the system's per-app data directory for the program's name |
| `PORTH_DEBUG=1` | trace the window, requests, sockets, key and button events, frame times and what long frames spent them on |
| `PORTH_TRACE_THROWS=1` | in a `--debug` build, print the native call chain of every throw |
| `PORTH_INPUT="60 down W; 240 up W; 100 move 640 400; 120 press 0; 135 rel 8 -2; 140 pad 0 1; 150 stick 1 -0.5; 160 blur; 170 focus"` | key, mouse and gamepad input posted at those loop counts, to drive a run unattended. `rel` moves the pointer by that much, `pad` sets a button of a made-up gamepad (numbered as in the standard mapping), `stick` one of its axes, `blur` and `focus` take the window's focus and give it back |
| `PORTH_DUMP=out.ppm` `PORTH_DUMP_AT=120` | save that frame and exit |
| `PORTH_DUMP_EVERY=60` `PORTH_DUMP_COUNT=10` | with the two above: save a strip of frames (`out-00.ppm`, ...) and keep running |
| `PORTH_HIDDEN=1` | never show the window: for runs that only dump frames |
| `PORTH_ALWAYS_RENDER=1` | keep rendering while the window is hidden |
| `PORTH_ARENA=0x400010000` | map porffor's heap arena at that address (`hint`: wherever the system puts it), to reproduce what an arena off a 4GB boundary does |
| `PORTH_TLS_INSECURE=1` | accept any certificate on `https:` and `wss:`: a development server's self-signed one |
| `PORTH_WASM_SIMD=1` | let WebAssembly feature probes for SIMD pass (off by default: wasmz crashes in meshoptimizer's SIMD decoder) |
| `PORTH_AUDIO=off` | open no audio device; the mix still runs, at the wall clock's pace |
| `PORTH_AUDIO_DUMP=mix.f32` | write the mix as raw 48 kHz stereo float samples, to check sound unattended |
| `PORTH_ANGLE=gl` | macOS: draw through Apple's OpenGL instead of ANGLE's Metal backend, the default (and the fallback when no Metal context can be made). On Metal the display paces frames even uncapped: a frame that does little takes ~3.4 ms under `PORTH_BENCH` |
| `PORTH_GPU_VALIDATE=1` | WebGPU: keep Dawn's validation and shader bounds checks in a `--release` build (`0` drops them from any build) |
| `PORTH_MAX_FPS=30` | cap frames below the display's rate; `0` lifts the cap, to measure headroom |
| `PORTH_PROFILE=1` `PORTH_PROFILE_AFTER=3` | Windows: sample the main thread and print where its CPU time went when the program exits (or write it to the file named), leaving out the first seconds. A `--debug` build names the program's own functions and their callers; `PORTH_PROFILE_CALLERS=part` adds who called the functions with that in their name (`part,through` looks past callers named by the second) |
| `PORTH_BENCH=1500` | measure that many frames and exit: vsync off, and the page's clock steps 1/60 s a frame so runs draw the same frames. Prints mean, median, p95, p99 and worst frame cost; `PORTH_BENCH_WARMUP=180` frames are skipped first |

## Layout

- `bin/porth.js`: the CLI. esbuild resolves the page's imports and compiles each module to plain JS (one output per module, so porffor emits one C unit each and rebuilds stay incremental); porffor compiles those to C; `zig build` links them. Xcode's tools link and bundle for iOS.
- `build.zig`: the units plus the platform layer, SDL3 and ada, for one target.
- `runtime/`: the browser, in JS, compiled into every program. `dom.js`, `frames.js` (frame loop and input), `webgl2.js` and `webgl2-generated.js` (`npm run generate`), `canvas2d.js`, `audio.js` (Web Audio and `<audio>`), `web.js` (fetch, images, storage, navigator and the smaller APIs), `net.js` (HTTP and WebSocket), `streams.js` (`ReadableStream`, `WritableStream`, `TransformStream` and the text streams), `webtransport.js` (compiled in when the page names `WebTransport`), `resources.js` (where URLs lead), `native.js` (the calls into the platform layer).
- `runtime/wasm.js`: `WebAssembly` over wasmz's C API, in programs that use it; `runtime/wasm-aot.js` runs the modules compiled in.
- `runtime/webgpu.js`: `navigator.gpu` and the `GPU*` objects over Dawn, in programs that use them. `webgpu-enums.js` is generated from Dawn's `webgpu.h` (`npm run generate:webgpu`).
- `runtime/preludes/`: settings a library needs before the page runs. `pixi.js` selects pixi's no-eval build and supplies functions for uniform parsers that libraries give as code.
- `platform/porth.c`: window, GLES context, events and image decoding over SDL3. `porth_gl.*` resolves GLES at runtime, so no target links a GL library. `porth_canvas.c` draws the 2d canvas with plutovg; `porth_net.zig` is non-blocking TCP, under quic-zig's TLS 1.3 client for `https:` and `wss:`, with certificates checked against the system's roots; `porth_wt.zig` is WebTransport, one quic-zig QUIC connection per session; `porth_audio.c` mixes the Web Audio graph on SDL's audio thread.
- `platform/porth_xr.zig`: WebXR's session, spaces and frame loop over OpenXR, behind `porth_xr.h`. It names no graphics API and nothing of porth's; `porth_xr_gl.c` is its host for a WebGL context, and `runtime/xr.js` the page's side.
- `platform/porth_gpu.c`: the WebGPU device, the window's surface and the readers of the descriptors `runtime/webgpu.js` flattens into numbers. `porth_window.h` is how it takes the window from `porth.c`.
- `platform/porth_mem.c`: keeps porffor's heap arena on a 4GB boundary. Its collector tells heap pointers by their low 32 bits and only hints at the address; a displaced arena (about one launch in seven of a windowed program on macOS) loses live objects.
- `platform/win32/`: the POSIX surface porffor's C runtime expects, for Windows, and the `PORTH_PROFILE` sampler.
- `platform/include/stub/`: libuv and OpenSSL headers only. Porffor's node runtime includes them, a browser-style program never calls them, and the linker strips the code. On Windows, where the linker resolves symbols first, the CLI generates trap stubs for them.
- `scripts/bench.js`, `examples/bench/`: the same pages and microbenchmarks run in a porth build and in a browser, side by side (`npm run bench -- pages`, `npm run bench -- micro js three physics webgl canvas2d webgpu`). Results stay in `dist/bench/results.json`.
- `scripts/wpt.js`, `tests/`: [web-platform-tests](https://github.com/web-platform-tests/wpt)' compression, WebSocket and WebTransport tests and porth's own protocol tests (`tests/net/`), compiled into one native program and run against wpt's server (`npm run test:wpt`, or `npm run test:wpt -- Close --verbose` for the tests whose path has `Close`). The tests are fetched into `~/.cache/porth/wpt` on first use, and the server needs a Python with TLS 1.3; for the WebTransport tests it installs aioquic into `~/.cache/porth/wpt-venv`. `tests/wpt/expectations.json` lists the files left out and every subtest that fails; `--update` rewrites it.
- `vendor/porffor`: the compiler, pinned: upstream's with a list of patches on top, one commit each, which moves along with upstream's releases.

## How a browser page becomes a native one

- **No code is generated at run time.** `new Function` and `eval` of built strings can't exist in a compiled binary. The page's `Function` is pointed at one that refuses, so libraries that probe for it take their interpreted paths.
- **The page's elements are drawn over the canvas.** See [The page's elements](#the-pages-elements).
- **Workers are processes.** Porffor's program has one heap, so a worker cannot have a thread of its own, and no worker can be compiled from its URL at run time. A worker started the way bundlers find one, `new Worker(new URL('./worker.ts', import.meta.url))`, is compiled into the program, and each `new Worker` starts a process of the program's own executable that runs that script and none of the page (`runtime/workers.js`, `platform/porth_workers.c`): its work runs beside the page's frames, on another core. Messages cross as bytes, a structured clone: what the transfer list names is copied and detached in the sender, and `SharedArrayBuffer`, `MessagePort`, `ImageBitmap`, `OffscreenCanvas` and `Blob` cannot cross. A worker's process starts in about 100 ms, and its modules are its own instances. Where no process can be started (iOS), or with `PORTH_WORKERS=thread`, workers run on the main thread as before, in turns of about 8 ms between frames. Any other worker (a blob URL, a string) throws, as under a policy that forbids workers. `examples/checks/workers.js` tries both.
- **WebAssembly is compiled ahead of time** when the build can see the module: every `.wasm` among `--assets` and what the program imports as a URL (`import url from './physics.wasm'`) goes through [wasm2c](https://github.com/WebAssembly/wabt) into C built into the executable (`runtime/wasm-aot.js`; wabt is downloaded into `~/.cache/porth` on first use). When the page instantiates those bytes it gets compiled code, and the module's memory is an ArrayBuffer of the page's own, read and written in place: a test module's `fib(30)` takes 3.4 ms against 24.6 interpreted, and a thousand calls stepping 4096 bodies 5.1 ms against 442. A trap is a `WebAssembly.RuntimeError`, an import's exception comes out of the export it was called in, and growing a memory detaches its old buffer. i64 crosses as a number; a module's tables cannot be called from the page yet, and a module importing a table or taking `v128` or reference types at its boundary stays interpreted. `PORTH_WASM_AOT=0` compiles none.
- **Any other module is interpreted** (one the page builds or downloads at run time). A program that names `WebAssembly` gets [wasmz](https://github.com/Ray-D-Song/wasmz) linked in (`--no-wasm` leaves it out, `--wasm` forces it). There is no JIT, so a module runs several times slower than in a browser: fine for a decoder at load time, costly for per-frame work. `memory.buffer` is a copy, written back before each call into the module and refreshed after it; i64 crosses as a number; tables and reference types don't cross. Feature probes for SIMD fail unless `PORTH_WASM_SIMD=1`, so libraries pick their plain builds.
- **Node's globals stay out.** Porffor binds names like `fetch`, `crypto` and `Response` to its Node runtime (and the network stack behind it) wherever they appear. The CLI renames the page's uses to porth's browser versions.
- **URLs are files.** A root-relative URL (`/assets/x.png`) is looked up beside the executable, a relative one under the working directory first. `http:`, `https:`, `ws:` and `wss:` go to the network.
- **A page's errors don't end it.** A listener or frame callback that throws is reported and the loop goes on, as in a browser.
- **The window is the tab.** Closing it ends the program, after `beforeunload` and `pagehide`. F11 toggles fullscreen, as does `requestFullscreen()`; either way `document.fullscreenElement` says so. Escape frees a locked pointer, and so does the window losing focus. Its focus is the page's `focus` and `blur`. The cursor is the canvas's CSS `cursor` (or an ancestor's), for the keywords the system has a cursor for.
- **`localStorage` is a file** in the system's per-app data directory, named after the executable (`--name`): `~/Library/Application Support/<name>/` on macOS, `%APPDATA%\<name>\` on Windows, `~/.local/share/<name>/` on Linux. Two programs built with the same name share it.
- **Gamepads** are SDL's, in the standard mapping, with rumble through `vibrationActuator`. They report while the window has focus.
- **An unhandled promise rejection ends the program**, where a browser only logs it.
- **Sound needs no gesture.** An `AudioContext` starts running. Ogg Vorbis, MP3 and WAV decode; `canPlayType` says no to AAC, so a page that ships both picks the one that plays.
- **Fonts** are the page's own (`@font-face` rules and `FontFace` objects), then the system's and any `.ttf`/`.otf` in a `fonts/` folder beside the executable, matched by family name, for the page's text and a 2d canvas's. The build unpacks WOFF and WOFF2 files, and makes a variable font one file for each weight. A family that isn't found falls back to a system sans, and a character a font lacks comes from the next in the list that has it.

## The page's elements

An HTML and CSS interface over the game (a HUD, menus, a minimap in a 2d canvas) is drawn as a browser would: `runtime/overlay.js` writes the DOM out as HTML each frame, every element numbered, and [litehtml](https://github.com/litehtml/litehtml) lays it out and `platform/porth_html.cpp` paints it with plutovg into a texture the window shows over the canvas. It is laid out and painted again only when the text or the window changed, and a change to part of the page (a score, a clock, a bar's width) makes only the element around it again, not the page: a game's 89 KB HUD takes 2 ms for its clock where parsing it whole took 31. A 2d canvas in the page is an image of its pixels, painted again alone when it is drawn on, all the canvases in one pass. A page that is only its canvas costs nothing. Writing the page out to see what changed is the cost left each frame (2 ms for that HUD): `element.style` is plain fields, so a change to it cannot be seen otherwise. `examples/checks/html.js` is a HUD to try it on.

- **CSS** is litehtml's: flexbox, grid in part, `calc()`, `clamp()`, `var()`, gradients, rounded corners, box shadows, opacity, `:hover`. porth adds what games lean on that litehtml does not know: `transform` and `transform-origin` (2D: translate, scale, rotate, skew, matrix, with their 3D forms' 2D parts; pointer events and `:hover` follow them), `aspect-ratio`, and `env()`; `text-shadow` and `letter-spacing`; `@keyframes` animations and transitions of opacity and the transforms (`translate`, `rotate` and `scale` too), and `place-items`; `clip-path`, `mask-image` of gradients, `filter`'s colour functions (`grayscale()`, `brightness()`, `hue-rotate()` and the rest) and `drop-shadow()`, not `blur()`, conic gradients, `-webkit-text-stroke`, `background-clip: text`, `backface-visibility` and `-webkit-line-clamp` (without the ellipsis); `@container` queries of a width, and the `initial-value` of an `@property`. Emoji are drawn in colour where the system has Apple's emoji font. `@font-face` fonts are the page's own, a stylesheet linked from elsewhere (Google Fonts') fetched into the build with its files. An inline SVG takes its `fill`, `stroke` and the rest from the page's rules. Not `backdrop-filter`, `mix-blend-mode` or scroll-driven animations (`animation-timeline`). A stylesheet the page imports (`import './hud.css'`) is a `<style>` in its head, and its `url()`s are served from the page's root. `node tests/css/run.mjs` compares porth's drawing of the pages in `tests/css/pages` with Edge's or Chrome's, box by box and pixel by pixel.
- **Opacity** multiplies the alpha of what is drawn inside, and opacity 0 draws nothing: translucent children overlapping inside a translucent element blend with each other, where a browser composes the element as one layer first. Window-sized layers cost a game's HUD, with its many faded elements, most of a frame.
- **Scrolling**: an element with `overflow: auto` or `scroll` scrolls under the wheel and under a finger, and through `scrollTop`, `scrollLeft`, `scrollTo()`, `scrollBy()` and `scrollIntoView()`, with `scroll` events and `scrollWidth` and `scrollHeight` from the layout. What it holds is moved as elements are: text placed in it directly, outside any element, stays. No scrollbars are drawn, and a flick does not coast.
- **Pointer events** go to the topmost element under the pointer that takes them: one that paints there (a background, a shadow, a cursor of its own) or is there to be pressed (a button, a link, an input, an image), not disabled, and not inside an `inert` element; at opacity 0 it still does, as in a browser. Transparent layers over it are looked past, as `pointer-events: none` would let them be; `pointer-events: none` itself is honoured, and where a page says `pointer-events: auto` an element takes the pointer whether or not it paints (the gaps of a panel). `pointerover`, `out`, `enter` and `leave` follow it as it moves, and everywhere else the canvas takes the events, so a page's full-window container does not take the game's clicks.
- **Form controls** work as a browser's: a press focuses one, a click toggles a checkbox or a radio button (through its `<label>` too) and submits a form, text fields take typing, sliders follow the pointer and the arrow keys, Space and Enter press the focused control, and a `<select>` opens a list drawn over the page that the pointer or the arrow keys pick from. The page hears `input`, `change` and `submit`, and `transitionend` when a transition would end, whatever its property. A `multiple` select or one with a `size` is not drawn as a list box.
- **Images** are PNG, JPEG and SVG (nanosvg, with `currentColor` the element's colour), from files, `data:` URLs and 2d canvases. A canvas keeps its tag, so rules for `canvas` size it. **Fonts** are the 2d canvas's: the system's and `fonts/`.
- **`PORTH_DEBUG`** prints how long writing the page out, parsing, laying out and painting it take, and where its text last changed; **`PORTH_PAGE_DUMP=<file>`** writes the page as last laid out, and every element's box to `<file>.boxes`.
- **Not yet:** a caret inside a text field's text (it is always at the end) and selection, and a window for a page that has no canvas.

## WebGPU

A program that names `navigator.gpu` gets [Dawn](https://dawn.googlesource.com/dawn) linked into the executable (`--no-webgpu` leaves it out, and the page then takes whatever fallback it has). There is no ANGLE and no shader translation in between: WGSL goes to Dawn, which draws with Metal. `examples/webgpu-triangle` uses the API directly, `examples/webgpu-cubes` through three.js's `WebGPURenderer`.

- **macOS only so far.** Dawn's prebuilt libraries for Linux and Windows are static and built against libstdc++ and MSVC's C++ library, neither of which zig links: those targets need Dawn as a shared library behind its C API. On them a page finds no `navigator.gpu`.
- **A `--release` build runs without validation.** Dawn's `skip_validation` and `disable_robustness` toggles are on: a mistake that a browser would report as a validation error is undefined behaviour instead, and error scopes report nothing. Develop without `--release`, where errors are printed, or set `PORTH_GPU_VALIDATE=1`. It bought 13% on a frame that is all API calls (20000 draws, each with its own bind group offset: 7.7 ms against 8.8).
- **Dawn runs on a thread of its own.** The page queues the calls that need no answer (draws, writes, submits) and goes on; one that does (a new pipeline, a mapped range) waits for the queue. `PORTH_GPU_THREAD=0` turns it off.
- **A window draws with one API.** The first context opens it, for WebGL or for WebGPU; a context of the other kind is then `null`.
- **Mapped ranges are copies.** `getMappedRange` returns an `ArrayBuffer` in porffor's heap, written back by `unmap`. `queue.writeBuffer` and `writeTexture` read the page's memory in place.
- **Pipelines compile where they are created.** The `Async` variants resolve at once, having blocked.
- **Nothing is freed by garbage collection.** `destroy()` is what releases buffers, textures and query sets; encoders, passes, command buffers and the window's texture are released as they are used up. Bind groups, samplers, layouts, pipelines and shader modules live as long as the process. A texture hands back the same view for the same description.
- **The display paces frames, capped or not.** Metal hands out the window's texture when the display frees one, so `getCurrentTexture()` can sleep up to a refresh interval even under `PORTH_MAX_FPS=0` or `PORTH_BENCH`. That wait is left out of the script time `PORTH_DEBUG` and `PORTH_BENCH` report, and is in their whole-frame time.
- **Not there:** external textures (`importExternalTexture`, video), labels and debug groups, compilation messages (errors go to stderr), `copyExternalImageToTexture` from a WebGL or WebGPU canvas or into formats other than 8-bit rgba, bgra and `rgba16float`. The window is opaque whatever `alphaMode` asks for.

Measured on an M1 Pro, 4000 cubes with a draw call each (`examples/webgpu-cubes`, `--release`, `PORTH_BENCH`): three.js's `WebGPURenderer` takes 86 ms a frame on WebGPU and 297 ms on its WebGL2 fallback, and `WebGLRenderer` draws the same scene in 35 ms. The time is three's own script, which does more per object in the newer renderer, not the GPU API under it: use WebGPU for what only it does (compute, storage buffers), not to make a `WebGLRenderer` scene faster.

## WebXR

A program that names `navigator.xr` gets [OpenXR](https://www.khronos.org/openxr/)'s loader compiled into the executable (`--no-xr` leaves it out), on macOS and Windows so far. With an OpenXR runtime installed and a headset answering, `immersive-vr` sessions work: the page draws both eyes into an `XRWebGLLayer`'s framebuffer and porth copies it into the headset's image each frame. Without one, `isSessionSupported` says no and the program is what it was. `examples/checks/xr.js` uses the API directly, `examples/xr-cubes` through three.js's `renderer.xr`.

What a session has: `requestReferenceSpace` for `viewer`, `local`, `local-floor` and `unbounded` (and `getOffsetReferenceSpace`), `XRFrame.getViewerPose` and `getPose` between reference spaces, `XRWebGLLayer` with `antialias`, `updateRenderState` (`baseLayer`, `depthNear`, `depthFar`), `requestAnimationFrame` at the headset's rate, `end()`, and the `end` and `visibilitychange` events. `inputSources` is empty: no controllers or hands yet. What is left is in [docs/roadmap.md](docs/roadmap.md).

- On macOS the window draws through ANGLE's Metal backend, as the headset's images are Metal textures: under `PORTH_ANGLE=gl` a headset has nothing to draw into.
- On Windows the headset's images are Direct3D 11 textures of the GPU it is plugged into, so the window opens on that GPU whenever a headset is found, whichever one Windows would have picked.
- Nothing draws a page's "Enter VR" button, so a program asks for its session outright, without the click a browser insists on.
- The window shows nothing while a session runs.

No headset has run this. On macOS it was developed against [Meta's XR Simulator](https://github.com/Oculus-VR/homebrew-repo/blob/main/meta-xr-simulator.md) (Apple silicon, a developer preview), which is an OpenXR runtime with a window in place of the headset. Unpacked anywhere, a program is pointed at it without installing it system-wide:

```sh
XR_RUNTIME_JSON=<simulator>/meta_openxr_simulator.json ./xr-cubes
```

The simulator tries to upload usage analytics to Meta on every run, its consent dialog still unanswered (the dialog is about sending more). To keep a run to this machine:

```sh
XR_RUNTIME_JSON=... sandbox-exec -p '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))' ./xr-cubes
```

On Windows it has run against no real runtime at all, only `tests/xr/nullxr.c`: an OpenXR runtime for Direct3D 11 with a fixed head and no display, which checks what it is handed and can save a frame the way a compositor would read it (`NULLXR_DUMP=frame.ppm`, first row on top). It puts the headset on the GPU `NULLXR_ADAPTER` numbers, and `NULLXR_TYPED=1` makes its images sRGB and nothing else, which no runtime is known to do and which shows a page's colours too light.

```sh
zig cc -shared -O2 -target x86_64-windows-gnu tests/xr/nullxr.c -I ~/.cache/porth/openxr/release-1.1.65/include -o tests/xr/nullxr.dll -ld3d11 -ldxgi
XR_RUNTIME_JSON=tests/xr/nullxr.json PORTH_XR_FRAMES=30 ./xr
```

OpenXR's loader ignores `XR_RUNTIME_JSON` in a program started as administrator: from an elevated terminal it finds no runtime.

## Browser API parity

What a page finds when it runs natively, as of 2026-11-28. "Works" was run on macOS; "inert" is there so a page that names it keeps going, and does nothing; "missing" is `undefined`. The list of names comes from a probe page built with porth, not from reading the runtime. What is missing and worth adding is ordered in [docs/roadmap.md](docs/roadmap.md).

| area | works | inert | missing |
|---|---|---|---|
| **Drawing** | WebGL2 (the whole API on GLES 3.0; a `webgl` context is the same one), with float and half-float colour buffers, linear float textures, float blending and anisotropic filtering where the driver has them. WebGPU on macOS: see [WebGPU](#webgpu). `requestAnimationFrame` at the display's rate | `toDataURL` (`data:,`), `toBlob` (null) | compressed texture extensions, a second visible canvas (the one shown is the window: at another resolution it is scaled to fill it, except in an antialiased desktop window, where it draws in the corner), both APIs in one window, a transparent window, `captureStream`, `transferControlToOffscreen` |
| **2d canvas** | paths, fills, strokes, dashes, clipping, transforms, linear and radial gradients, patterns, `drawImage`, image data, text and `measureText`, compositing modes. `OffscreenCanvas`, and a 2d canvas as a texture | shadows, `filter`, `letterSpacing`, `Path2D`, conic gradients, `isPointInPath`, per-corner `roundRect` radii | `drawFocusIfNeeded` |
| **Images** | `Image`, `createImageBitmap`, `ImageData`: PNG, JPEG, GIF, BMP | | WebP, AVIF, SVG, `<video>` and `VideoFrame` (the classes exist, nothing plays) |
| **Input** | mouse and pointer events with capture, wheel, `contextmenu`, `click`; keyboard events with `code` and `key`; gamepads in the standard mapping with rumble; pointer lock; CSS `cursor` keywords; touches as pointer events of type `touch` (one `pointerId` per finger) and as touch events, a tap also as mouse events and `click`; `navigator.maxTouchPoints` | `navigator.vibrate`, `navigator.clipboard` | IME and `input` events, `navigator.keyboard` |
| **Window** | `resize`, `devicePixelRatio`, `focus` and `blur`, `visibilitychange` (frames pause while hidden), `beforeunload` and `pagehide` on close, fullscreen (`requestFullscreen`, F11), `document.title` as the window's when it opens | `matchMedia` change listeners (`matches` itself answers for pointer, hover, orientation and width and height), `history`, `scrollTo`, `alert` (logs) | `open`, `close`, `confirm`, `prompt`, `visualViewport` |
| **Audio** | `AudioContext` with gain, stereo panner, biquad filter, `PannerNode` and the listener (distance, cones, equal-power panning), delay (feedback loops too), wave shaper, analyser, buffer, constant and oscillator sources, media element source and scheduled params; `decodeAudioData` and `<audio>` for Ogg Vorbis, MP3 and WAV | compressor and convolver pass sound through; `panningModel: 'HRTF'` pans by equal power; a wave shaper's `oversample` is ignored; one listener for every context | AAC, `AudioWorklet`, `OfflineAudioContext`, params driven by a node, `MediaRecorder`, speech |
| **Network** | `fetch` (files beside the executable, `http:`, `https:`), `Headers`, `Request`, `Response`, `FormData`, `ReadableStream` bodies, `WebSocket` (`ws:`, `wss:`), `WebTransport` (streams both ways, datagrams, `serverCertificateHashes`, `protocols`, `headers`, stats, `exportKeyingMaterial`), `ReadableStream` with BYOB readers, `WritableStream`, `TransformStream`, `TextDecoderStream`, `TextEncoderStream`, `CompressionStream` and `DecompressionStream` (`gzip`, `deflate`, `deflate-raw`) | `WebTransport`'s `sendOrder`, send groups and `congestionControl` are kept and change nothing; one connection per session, never pooled | `XMLHttpRequest`, `EventSource`, `sendBeacon`, WebRTC, TLS 1.2, HTTP/2, WebSocket compression, `WebSocketStream`, `CompressionStream` (naming it fails the build: porffor's zlib isn't linked) |
| **Storage** | `localStorage` on disk, `sessionStorage` for the run | | IndexedDB, Cache API, cookies, `navigator.storage` |
| **DOM** | elements with attributes, classes, style fields and a tree; events that bubble to `document` and `window`; `innerHTML`, `outerHTML` and `insertAdjacentHTML`, which build and read the tree (markup a browser would repair is taken as written); `textContent`, `cloneNode`, fragments; selectors with tag, `#id`, `.class`, `[attr]` tests, descendant, `>`, `+` and `~` combinators, `:not()`, `:is()`, `:where()`, `:has()` and the structural pseudo-classes; `DOMParser` and `XMLSerializer` | layout and paint by [litehtml](https://github.com/litehtml/litehtml), drawn over the canvas: see [The page's elements](#the-pages-elements). Element sizes as scripts read them (`clientWidth`, `getBoundingClientRect`) are the laid-out page's. `animate`, `getComputedStyle` (the element's own style), `ResizeObserver`, `MutationObserver`, `IntersectionObserver`, `FontFace` (a font loaded from script is not drawn: `@font-face`'s are) | `createRange`, `createEvent`, `elementFromPoint`, shadow DOM, custom elements, style sheets, `DOMMatrix`, `DOMRect` |
| **Code** | modules, classes, async functions, generators, typed arrays, `Proxy`, `Intl`, `WeakRef`: what porffor compiles. WebAssembly, compiled ahead of time when the build sees the module, else interpreted. `MessageChannel`, `crypto.getRandomValues` and `randomUUID`, timers, `queueMicrotask`, `structuredClone`, `performance.now` and `mark` | `Worker` started from `new URL('./x.js', import.meta.url)`, run in a process of its own | `eval` and `new Function`, any other `Worker` (throws), `SharedWorker`, `crypto.subtle`, `performance.measure`, `Float16Array`, `reportError`, `postMessage`, `BroadcastChannel` |

Present from porffor's runtime and not exercised by porth's own checks: `URL`, `URLSearchParams`, `Blob`, `File`, `FileReader`, `TextEncoder`, `TextDecoder`, `AbortController`, `EventTarget`, `Event`, `CustomEvent`, `DOMException`, `WritableStream`, `TransformStream`, `SharedArrayBuffer`, `Atomics`.

`navigator` has `userAgent` (`Mozilla/5.0 (<platform>) porth`), `platform`, `language`, `languages`, `onLine`, `hardwareConcurrency`, `maxTouchPoints` (0), `deviceMemory`, `getGamepads`, `gpu` in a WebGPU program, and `xr` in a WebXR one (see [WebXR](#webxr)). Nothing else: no `mediaDevices`, `serviceWorker`, `permissions`, `wakeLock`, `share` or `geolocation`.

Where it differs from a browser in ways a page can trip on:

- An unhandled promise rejection ends the program.
- Gamepad objects are live, as Firefox's are: `getGamepads()` returns the same objects each frame.
- Escape frees a locked pointer and is not delivered; F11 toggles fullscreen and is. A fullscreen switch from the keyboard or the system sets `document.fullscreenElement` to `<html>`, where a browser's F11 leaves it null.
- A refused pointer lock or fullscreen request fires its error event and the promise stays pending.
- `document.getElementById` makes the element when it isn't there: the page's markup isn't.
- `node:crypto`, `node:tls`, `node:zlib` and libuv-backed APIs are not linked.

## Not there yet, beyond the browser's APIs

- Linux builds link but have not been run. On iOS a WebGL2 page, three.js and a pixi.js game with on-screen touch pads run on a phone (rendering, bundled assets and fonts, multi-touch, rotation, safe-area insets through `env()` in `getComputedStyle`); audio, networking and storage were not tried there. On Windows the three.js examples run (rendering, input, the 2d canvas); networking, TLS, audio and bundling were tried on macOS only, and what went in since is listed in [docs/windows-checks.md](docs/windows-checks.md).
- WebGPU outside macOS: see [WebGPU](#webgpu).
- A macOS app's hardened runtime and notarization; signing a Windows executable.

## Writing inline C in `runtime/`

`Porffor.c` text takes JS values through `${…}`, and writes to a local the same way: `${out} = 1`. `NUM(${x})` reads one whether porffor typed it as a number or a JS value. Set globals with direct `globalThis.x = ...` writes: porffor binds free reads of `x` to those.
