# litehtml fixes to send upstream

porth pins litehtml at `a044cde4fc7f` (2026-12-09) and builds two changed copies of its files in
`platform/litehtml/`: `render_grid.cpp` (subgrid rows) and `render_flex.cpp` (column max-height). Six
other fixes porth used to carry were merged upstream in litehtml#559 and #564 and their copies are gone.
This folder holds the two unmerged fixes as patches with render test pages, the reproductions, and the
record of what was sent.

## The issues

"Upstream" is what litehtml `8cf3cbb41b6e` gave for the reproduction in `repro.cpp`;
"Browser" is Chrome's value for the same markup, and what the patch gives.

| Patch | Bug | Upstream | Browser |
| --- | --- | --- | --- |
| `flex-column-min-height` | An auto-height column flex container with `min-height: 50px` holding a 120px item stays near its min-height; centred items start above the box. | height 85, item top −35 | height 120, item top 0 |
| `flex-column-percent-width` | In a column flex container with `box-sizing: border-box`, a width and padding, an item's percentage width resolves against the border box. Shows when `align-items` is not `stretch`. | `100%` = 200 | `100%` = 160 |
| `overflow-flex-used-width` | A row flex container reports the sum of its items' base sizes as the width it used. With a `flex: 1` child that is 0, so an `inline-flex` box is laid out again at no width; with `overflow: hidden` nothing holds it open. | width 0 | width of its text |
| `grid-item-min-height` | An auto-height grid item with a definite `min-height` gives its auto row all its content as the minimum, so a grid of definite height overflows. | 500 in a 180px grid | 180 |
| `subgrid-row-content` | A row subgrid's items do not size the parent's auto rows; a tall item overflows its row. | row 30 | row 80 |
| `gradient-stop-positions` | A colour stop placed at `0` after the first (`red 0 50%, blue 0 100%`) is treated as unplaced, and unplaced stops are spread by the sum of their neighbours' offsets instead of the difference. | `0 .5 0 1`; `.2 .53 .87 .8` | `0 .5 .5 1`; `.2 .4 .6 .8` |
| `flex-column-max-height` | An auto-height column flex container with a `max-height` wraps into a second column without `flex-wrap`, never shrinks its items to the max-height, and grows `flex: 1` items to it when they hold less. Found in lil-gui's panel. | scroller left 100, height 300; grown item 250 | left 0, height 80; item 30 |
| `atomic-line-strut` | In standards mode a line holding only an inline-block or image lacks the block's strut, so the gap under it is missing. | height 50 | 54 (50 + descent) |

Each patch, applied alone, fixes its own reproduction and none of the others. litehtml's local test
targets (grid, math, stacking, reflow, focus, controls, table) pass with all seven applied.

## Render suite results

litehtml-tests (`e7b45164dde3`) run in its Docker image on 2026-12-07, each patch applied alone.
Unpatched master passes all 8451 tests there (colima, aarch64), so a failure is the patch's.

| Patch | Existing tests that change |
| --- | --- |
| `flex-column-min-height` | none |
| `flex-column-percent-width` | none |
| `overflow-flex-used-width` | none |
| `grid-item-min-height` | none |
| `gradient-stop-positions` | none |
| `subgrid-row-content` | 1: `css-grid/subgrid/subgrid-paint-containment-change-crash.html` |
| `atomic-line-strut` | 397, across css-grid, flex and css21 |

The subgrid test that changes holds two items in a `subgrid [a] [b] [c]` with no span. Chrome gives
that subgrid one row, so the items overlap; litehtml gives it two (the count of its line names) and
overlapped them only because the first row had no height, which is the bug the patch fixes. With the
patch they stack. Sending it means updating that golden or making the automatic span 1 as well.

An earlier form of the overflow fix (dropping the rule that a scroll container's min-content width is
its padding, in `render_item.cpp`) changed 5 tests, among them `overflow-axes.htm` and three
`css21/floats-wrap-bfc-*`: other layout paths depend on that rule. It is not to be sent.

## Files

- `patches/subgrid-row-content.patch`: the unmerged change, against litehtml `8cf3cbb41b6e` (it applies
  to `a044cde4fc7f` too), apply with `patch -p1`.
- `patches/flex-column-max-height.patch`: against litehtml `a26bfb09` (it applies to `a044cde4fc7f` too).
- `repro.cpp`: all eight reproductions as headless layout checks, using litehtml's own
  `tests/grid_test_container.h`. Prints PASS/FAIL per value.
- `render/grid-subgrid-row-content.htm`, `render/flex-column-max-height.htm` and their `.htm.cfg`: the
  render test pages for the unmerged issues, for litehtml-tests.
- `render/grid-subgrid-row-content.htm.png`: its golden image, rendered in the Docker image with only
  that patch applied. It differs from what unpatched master renders.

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

## Sent upstream

- [litehtml#559](https://github.com/litehtml/litehtml/pull/559), merged 2026-12-08: `flex-column-min-height`,
  `flex-column-percent-width`, `overflow-flex-used-width`, `grid-item-min-height` and
  `gradient-stop-positions`, with their render tests in
  [litehtml-tests#8](https://github.com/litehtml/litehtml-tests/pull/8). Their patches and pages are no
  longer kept here.
- [litehtml#564](https://github.com/litehtml/litehtml/pull/564), merged 2026-12-08: `atomic-line-strut`,
  asked for by the maintainer in [#560](https://github.com/litehtml/litehtml/issues/560). He regenerated
  the goldens and fixed the atomic box baselines the strut exposed (`a044cde4`).
- [litehtml#571](https://github.com/litehtml/litehtml/pull/571), opened 2026-12-10: `flex-column-max-height`,
  with its render test in [litehtml-tests#9](https://github.com/litehtml/litehtml-tests/pull/9). The suite
  (8482 tests at `1fa49235`) passes with it; no golden changes.
- `subgrid-row-content` is held back.

When a patch is merged and porth's pin moves past it, delete its file in `platform/litehtml/` and its
lines in `build.zig` and `bin/porth.js`.
