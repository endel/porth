# litehtml fixes to send upstream

porth builds seven changed copies of litehtml files (`platform/litehtml/`). Each fixes a layout or
painting bug that is still on litehtml's master (`8cf3cbb41b6e`, 2026-12-07). This folder holds each
fix as a patch against that commit, a minimal reproduction, and a render test page in the form
[litehtml-tests](https://github.com/litehtml/litehtml-tests) uses.

## The issues

Each row is one pull request. "Upstream" is what master gives for the reproduction in `repro.cpp`;
"Browser" is Chrome's value for the same markup, and what the patch gives.

| Patch | Bug | Upstream | Browser |
| --- | --- | --- | --- |
| `flex-column-min-height` | An auto-height column flex container with `min-height: 50px` holding a 120px item stays near its min-height; centred items start above the box. | height 85, item top −35 | height 120, item top 0 |
| `flex-column-percent-width` | In a column flex container with `box-sizing: border-box`, a width and padding, an item's percentage width resolves against the border box. Shows when `align-items` is not `stretch`. | `100%` = 200 | `100%` = 160 |
| `overflow-min-content-width` | An `inline-flex` box with `overflow: hidden` and a `flex: 1` child has a min-content width of only its padding, so inside a shrink-to-fit parent it collapses. | width 0 | width of its text |
| `grid-item-min-height` | An auto-height grid item with a definite `min-height` gives its auto row all its content as the minimum, so a grid of definite height overflows. | 500 in a 180px grid | 180 |
| `subgrid-row-content` | A row subgrid's items do not size the parent's auto rows; a tall item overflows its row. | row 30 | row 80 |
| `gradient-stop-positions` | A colour stop placed at `0` after the first (`red 0 50%, blue 0 100%`) is treated as unplaced, and unplaced stops are spread by the sum of their neighbours' offsets instead of the difference. | `0 .5 0 1`; `.2 .53 .87 .8` | `0 .5 .5 1`; `.2 .4 .6 .8` |
| `atomic-line-strut` | In standards mode a line holding only an inline-block or image lacks the block's strut, so the gap under it is missing. | height 50 | 54 (50 + descent) |

Each patch, applied alone, fixes its own reproduction and none of the others. litehtml's local test
targets (grid, math, stacking, reflow, focus, controls, table) pass with all seven applied.

## Files

- `patches/<name>.patch`: the change against litehtml `8cf3cbb41b6e`, apply with `patch -p1`.
- `repro.cpp`: all seven reproductions as headless layout checks, using litehtml's own
  `tests/grid_test_container.h`. Prints PASS/FAIL per value.
- `render/<name>.htm` and `.htm.cfg`: a render test page per issue for litehtml-tests. The golden
  `.htm.png` files are not made yet (see below).

Running the reproductions against a litehtml checkout:

```sh
cmake -S litehtml -B build -G Ninja -DLITEHTML_ENABLE_LINT=OFF && cmake --build build --target litehtml
c++ -std=c++17 -Ilitehtml/include -Ilitehtml/include/litehtml -Ilitehtml/src -Ilitehtml/tests \
  repro.cpp build/liblitehtml.a build/src/gumbo/libgumbo.a -o repro && ./repro
```

## How litehtml takes contributions

From its recent merged pull requests by outside contributors (#512 with litehtml-tests #4, #509
with #3, #498):

- A fix is a pull request to `litehtml/litehtml`, with its tests as a companion pull request to
  `litehtml/litehtml-tests` that the first one links.
- A render test is `render/<name>.htm` plus its golden `render/<name>.htm.png`, and an optional
  `.htm.cfg` (`bestfit`, `width`, `height`). Goldens are environment-dependent: they are rendered on
  Ubuntu 24.04 through the tests repository's Docker image (`./run_render_tests.sh <litehtml> <threads>`).
- The description says the new tests fail without the change and the full suite passes with it, and
  names the spec section or the browser behaviour the change follows.
- litehtml pins the tests repository by commit (`GIT_TAG` in `CMakeLists.txt`); the pin is bumped
  after the tests pull request is merged.
- The maintainer accepts changed goldens when the new rendering is closer to a browser (his comment
  on #507).

## Before opening pull requests

- **Run the render suite in Docker with each patch.** This has not been done: it needs the Docker
  daemon. It produces the golden PNGs for the new pages and shows which of the 611 existing goldens
  a patch changes.
- **`atomic-line-strut` and `overflow-min-content-width` change behaviour upstream chose on purpose**
  and are the likeliest to move existing goldens. The strut line carries the comment "Keep
  atomic-only lines' sizing" (commit `efb0ec87`, 2026-11-20), and #507, a related line-box change,
  was withdrawn by its author over browser corner cases. The overflow rule came with "Rendering
  optimization" (`6fd7aaa6`, 2026-10-25). Send these two last, each with the Chrome measurements.
- The other five are plain bug fixes with no existing issue or pull request upstream.
- When a patch is merged and porth's litehtml pin moves past it, delete the matching file in
  `platform/litehtml/` and its lines in `build.zig` and `bin/porth.js`.
