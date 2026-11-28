# Roadmap: what a game still cannot do

Written on 2026-11-28 from a search of `runtime/` and `platform/` for each API and from the README's own list, not from running a game against each one: confirm an item before starting on it.
Speed is a separate list, in `porffor-performance.md`.

Ordered by how much a game is held back, then by how little the fix takes.

## 1. Input beyond mouse and keys

- **Touch.** Touches arrive as mouse events: no `touchstart`/`touchmove`, no multi-touch pointer events, so no twin-stick or pinch controls on iOS. Needs SDL's finger events as `TouchEvent`s and as pointer events with their own `pointerId`.
- **Text input.** Keys arrive as key events only: no IME, no composed characters, no `input` events. Needs SDL's text input and a focused element to receive it, and an on-screen keyboard on iOS.

## 2. Audio

Gain, stereo panner, buffer source, oscillator and `<audio>` work.

- `BiquadFilterNode`, `DynamicsCompressorNode`, `DelayNode`, `ConvolverNode`, `WaveShaperNode` pass sound through unchanged.
- `PannerNode` does not position sound: 3D audio (three.js's `PositionalAudio`) plays flat.
- `AnalyserNode` reports silence.
- No `AudioWorklet`, no params driven by another node's signal.
- AAC does not decode (`canPlayType` says so; Ogg Vorbis, MP3 and WAV do).

Filters and the 3D panner first: they are what games reach for (muffling, distance, direction).

## 3. Assets

- **Compressed textures.** No `WEBGL_compressed_texture_*` extension is offered, so KTX2/Basis assets have to transcode to plain RGBA, which costs memory. three.js's Basis and Draco decoders also failed to load in its example pages (a fetch of the decoder from `three/examples/jsm/libs` that fails): untraced.
- **Images.** PNG, JPEG, GIF and BMP only: no WebP, AVIF or SVG.
- **Fonts.** A family named in CSS or loaded with `FontFace` is not fetched: only system fonts and files in `fonts/`.
- **Video.** No `<video>`: no cutscenes, no video textures, no `importExternalTexture`.
- **2d canvas.** Shadows, `Path2D`, conic gradients, `letterSpacing`, per-corner `roundRect` radii.

## 4. Things a page runs code in

- **Workers.** `new Worker` throws. A game that puts physics or asset decoding on one has to run it on the main thread, or the worker has to become a second compiled program with messages between them.
- **WebAssembly is interpreted.** Fine for a decoder at load time, costly per frame: a wasm physics engine (Rapier, Ammo, Jolt) stepping every frame is the case to measure. See the README for what crosses the boundary and what does not.
- **No code at run time.** `eval` and `new Function` refuse, by design: a library that needs them needs its interpreted path or a prelude (`runtime/preludes/`).

## 5. Interface

Elements exist and hold state, and nothing draws them: an HTML and CSS HUD, or a React one, is invisible. Only what the game draws into its canvas shows.
This is the largest item here by far, and deferred: a layout and paint engine for the DOM.
Until then a game's interface has to be canvas-drawn (pixi, three.js sprites, the 2d canvas as a texture).

A smaller step that unblocks many pages: `innerHTML` that builds elements. three.js's `Inspector` addon dies at startup on a null `.style` because its interface is made that way, which takes about 150 of the 243 `webgpu_*` example pages down with it.

## 6. Networking

`fetch`, HTTP and WebSocket work.

- TLS 1.3 only: a server limited to 1.2 fails the handshake.
- HTTP/1.1, one request per connection.
- WebSocket compression is not negotiated.
- No WebRTC: no peer-to-peer, no voice.
- No IndexedDB or Cache API, for games that keep downloaded assets.

## 7. Graphics

- **WebGPU on Linux, Windows and iOS.** macOS only: Dawn's prebuilt libraries for the others cannot be linked by zig, and need Dawn built as a shared library behind its C API.
- **A window draws with WebGL or WebGPU, not both.** A page that opens one context of each gets `null` for the second.
- **One canvas is the window.** No second visible canvas; a canvas smaller than the window draws in its corner.
- **WebGPU objects are never freed by garbage collection** (porffor has no finalizers): a game that makes bind groups or pipelines continuously grows.
- **The window is opaque**, whatever `alpha` or `alphaMode` asks for.

## 8. Shipping

- macOS: no `.app` bundle, icon or signing.
- Windows: a console window opens with the game (no GUI subsystem), no icon.
- Linux and iOS builds link and have never been run.
- No `index.html` entry: what the page's markup provides has to be set by a script imported first.
- Nothing for a store's requirements: Steam's overlay and input, iOS's launch screen and orientation beyond the defaults, controller glyphs.
