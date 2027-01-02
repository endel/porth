# Changelog

## Unreleased

- A Vite production build compiles and runs as it is: `porth build index.html` in its `dist`. Minified bundles, lazy chunks with their stylesheets, and workers made from blob or data URLs all load.
- Tailwind 4 stylesheets are compiled with the project's own Tailwind when a page is built from source.
- Text fields take typing (`<input>`, `<textarea>`: `input` events, Backspace, Enter submits a form, `maxlength`), and a phone shows its keyboard for them. `PORTH_INPUT` has a `type` verb.
- `<input type="range">` draws, styled through `::-webkit-slider-runnable-track` and `::-webkit-slider-thumb`, and follows the pointer and the arrow keys.
- CSS: `clip-path` (`polygon()`, `inset()`, `circle()`, `ellipse()`), `-webkit-text-stroke` with `paint-order`, `isolation: isolate`, and `em` or `%` sizes on an inline `<svg>`. A transformed element stays inside an ancestor's `overflow: hidden`.
- `ResizeObserver` reports sizes, `getComputedStyle` answers padding, margins, border widths, font size, line height and overflow from the layout, and `focus()` and `blur()` dispatch their events.
- WebGPU windows draw the page's elements over the canvas.
- WebGPU calls run on a thread of their own on macOS: a page making 20,000 draws a frame spends 1.0 ms of script on them instead of 6.6. `PORTH_GPU_THREAD=0` turns it off.
- WebGL uniform calls take unknown locations, offsets and lengths as a browser does, where some threw or set wrong values, and GL's constants are on the class (`WebGL2RenderingContext.DEPTH_TEST`). Uniform and draw calls also spend a third of the instructions they did.
- Elements with `overflow: auto` or `scroll` scroll: under the wheel and a finger, and through `scrollTop`, `scrollTo()`, `scrollBy()` and `scrollIntoView()`. `PORTH_INPUT` has a `wheel` verb.
- 2D canvas paths draw in a third to a half less time, and long lines across a large canvas in a fraction of it.
- CSS: `mask-image` of gradients, the colour functions and `drop-shadow()` of `filter`, conic gradients, gradients repeated by `background-size`, `@container` queries of a width, `@property` initial values, `background-clip: text`, `backface-visibility`, `-webkit-line-clamp`, and colour emoji on Apple systems.
- `pointer-events: auto` makes an element take the pointer where it paints nothing, so a panel's gaps no longer let clicks and the wheel through to the canvas.
- Text with characters past ASCII (`·`, `é`) set from a script is no longer drawn as `�`, and `text-transform` leaves such characters whole.
- `calc()`, `min()`, `max()` and `clamp()` work in `translate` and `transform` lengths: Tailwind's `-translate-y-1/2` no longer leaves its element unmoved.
- Layout fixes: a column flex container taller than its `min-height`, a percentage width inside a padded column flex container, a grid row whose item has `min-height: 0`, a subgrid's rows, and gradient stops placed at `0` after the first.
- Web fonts load from WOFF and WOFF2 files, split by `unicode-range` or variable ones too, and from `new FontFace(…)`. 2D canvas text draws with them.
- 2D canvas text uses the whole family list of `font` (`monospace` and `serif` included) at any weight, and takes a character the first font lacks from the next that has it.
- macOS: system fonts draw at the weight asked for. Default text came out in Helvetica Neue Thin and bold text in its Condensed Black.
- JavaScript runs about seven times as fast, measured over 152 small programs: the crashcat example spends 16 ms a frame in it instead of 129. Walking a generator with `for…of` takes longer than before.
- A program that gives a class methods under names it makes up at run time, in a way the compiler can't follow, stops with a message naming the method. `--porffor=--no-names` builds it.
- A loop over a `Set` or `Map` that deletes and adds entries as it goes no longer skips any.
- Arrays follow the standard in rarer cases: frozen ones refuse stores, getters and setters on an index run, an own `Symbol.iterator` is used, and a method replaced in a subclass is called. `a[50000000] = 1` no longer takes memory for all that lies before it.
- A `var` whose block never ran is `undefined` instead of 0.
- An object keeps more than 65,535 properties: past that, properties were lost.
- `WeakRef`, `WeakMap` and `WeakSet` let go of what nothing else holds, and `FinalizationRegistry` calls back.
- `new Function` works at run time (interpreted).
- A whole number taken through `>>> 0` and back, `(n >>> 0) | 0`, is signed again: for -8 it could give 4294967288.
- `CompressionStream` and `DecompressionStream` work with `gzip`, `deflate` and `deflate-raw`; a page that named one did not build. `Response` takes a `Blob`, and a `Blob`'s `stream()` pipes through a page's other streams.
- iOS apps can reach servers on the local network: they were refused without a prompt.
- `porth build --url <address>` sets the page's address at build time, for an app opened from its icon, where no `PORTH_URL` can be given.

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
