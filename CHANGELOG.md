# Changelog

## 0.0.3

- A page that imports npm packages (three.js, say) now compiles in a project made by `npm init -y`. It failed with `'import' and 'export' may appear only with 'sourceType: module'`.
- The first build for a target says that it is fetching and compiling its libraries, instead of sitting silent for minutes.
- Selectors: `+`, `~`, `:is()`, `:where()`, `:has()` and `:not()` of a list.
- `fillText` of upright, unclipped, plain-colour text is about 15× faster.
- A mono source through `StereoPannerNode` is no longer 3 dB too loud when centred.
- WebTransport: `exportKeyingMaterial` works, and any 2xx response opens a session.
- A `WebAssembly.Memory` asked for as shared has a `SharedArrayBuffer`.
- Gamepads start on the page's first `getGamepads()` call or `gamepadconnected` listener, not with every program.
- Windows: `navigator.platform` and the user agent say `Win32`, not `Linux x86_64`.
