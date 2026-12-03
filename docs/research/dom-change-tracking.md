# DOM change tracking for the overlay

Research for the roadmap's speed step 1, "The page written out every frame". Written 2026-12-03 from engine and framework
source and docs, listed at the end. Where a claim rests on source code, the file and function are named.

## The short answer

Mark changes; don't log them and don't diff text. Each mutation that the overlay's text depends on sets a dirty kind on
the element whose markup it changes. The first mark on an element adds it to a list, and every mark bumps a global
version. At frame time:

- If the version has not moved, the page is not written out at all.
- Otherwise the list becomes a few operations keyed by `data-porth` id: re-make this element's content, set its style,
  or set its attributes.
- litehtml applies each operation to the element it already holds under that number, and lays out again from the
  nearest relayout boundary.

A check mode keeps writing the whole page and proves that the operations reproduce it.

Blink, Lynx's main thread and Flutter all work this way. Mutation logs appear only where two threads have to be kept
apart, and none of these systems diffs serialized text.

## Built (2026-12-03)

Steps 1 and 2 of section 6.7, and most of step 3:

- **Marks.** `runtime/dom-changes.js` holds the version, the list and `touch`. The hooks are in `runtime/dom.js` (child
  lists, `_clear`, a text node's `data`, `setAttribute`/`removeAttribute`, `_flag`, `id`, `classList`, `dataset`, image
  `src`, canvas size and `getContext`) and `runtime/frames.js` (the window's canvas). Each compares before it marks.
- **Inline style** (6.3) is `runtime/style.js`: one store (`_v`), an accessor per property generated with literal names
  by `scripts/gen-style.js` (276, litehtml's list and porth's), `setProperty` by either name, `cssText` replacing,
  `el.style = text`. A setter costs about 30 ns against 8 for a plain field, at any depth of the prototype chain;
  `obj[key] =` and `Object.assign` reach it. `dataset` is a `Proxy` over the `data-*` attributes (120 ns a read).
- **The frame** (`runtime/overlay.js`). No mark: nothing written. Otherwise each marked element's content is written and
  made again by number (`porth_html_patch`), and an element whose style alone changed has it set in place
  (`porth_html_style`, litehtml's `:hover` recipe: `refresh_styles`, `compute_styles`, the render tree made again only
  when a `display` changed). A changed attribute or class still makes the parent's content again (step 3's ATTRS is
  not done: litehtml keeps an element's selector matches private). A stylesheet, the head, the body's or the root's
  own content, a table, an SVG, or most of the page: written whole.
- **Natively, after a change.** porth's collecting (boxes, text styles, motions, SVGs) runs only in the changed elements
  (`recollect_parts`), other elements' boxes kept in the page's order. The paint covers only where the changed
  elements were and are drawn and where any other element moved (`paint_changed`). Every draw callback skips what lies
  outside a partial paint's area: litehtml culls by its clip, but not positioned elements, which is most of a HUD.
- **Checks.** `PORTH_DOM_CHECK=1` (6.6, the text side: misses, wrong operations, over-marking, untracked style fields),
  `PORTH_DOM_WHOLE=1` (whole on every change, for frames to compare), `PORTH_COLLECT_CHECK=1` (a whole collect after
  each partial one, compared), `PORTH_REPAINT_CHECK=1` (partial paints of changes too). The native comparison of
  `dump_boxes` in 6.6 was not built: comparing frames drawn from parts and drawn whole covers it for a page that draws
  the same each run (`examples/checks/dom-changes.js`).

What birds showed: in flight the page changes in about 1 frame in 6 (the clock's text and class, gauges' custom
properties, the sky's `--shade`, a subtitle list). Before, every frame wrote 95K characters; now about 0.015 ms a frame
goes to writing. A frame with a change cost 8 ms natively (litehtml 0.3, porth's collecting 4.6, layout 0.4, paint
2.7); collecting is now 0.2 ms. The minimap's repaint each frame went from 1.2 ms to 0.6 with the culling, then to
0.19 with its square kept in two parts (702727d): what is under the canvas and what is over it are painted once, and
a frame that only drew on the canvas copies the one, draws the canvas, blends the other. That is most of what a GPU
layer for the canvas would have saved, without one.

Left, in order of payoff: ATTRS natively (re-matching an element's selectors, which needs a litehtml method or porth's
own element classes from `create_element`); layout from a relayout boundary (litehtml's `relayout_after_style_change`
is private); rebuilding part of the render tree; `MutationObserver` on the hooks.

## 1. What porth does now

- **Writing.** `runtime/overlay.js` `overlayFrame` writes out the whole document every frame, about 95K characters for
  birds. `layout.box` calls it again once per task, before the first size read.
- **Patching.** When the text changed, `platform/porth_html.cpp` `patch()` diffs the common prefix and suffix and scans
  the whole new text (`enclosing()`) for the innermost element around the change. It then calls litehtml's
  `append_children_from_string(el, inner, true)`. An attribute or `class` change re-makes the parent's content.
- **What litehtml does with that** (vendored commit a4df1a0e, `src/document.cpp`): it parses the fragment, applies the
  stylesheets to it, then calls `rebuild_render_tree()` **for the whole document**.
- **What porth does after.** `recollect()` (over the whole tree), `layout()` (the whole page, up to four passes) and
  `paint()` (the whole surface).

So patching saves parsing. Layout and paint stay whole-page.

litehtml already has more than porth uses:

- **Inline style.** `html_tag::compute_styles` re-reads the `style` attribute every time. An inline style change is
  `set_attr("style", …)`, then `refresh_styles(false)` (re-applying selectors already matched), then `compute_styles()`.
- **`document::update_styles`.** It fills a `styles_update` with:
  - the changed elements;
  - `render_tree_changed`, when a `display` changed;
  - `layout_changed`, when `css_properties::layout_signature()` changed. A change that only needs a repaint skips
    layout.

  Then `relayout_after_style_change` lays out only from `relayout_root_for`, the nearest ancestor of definite size
  that is not a flex or grid item or table part. If the root's box moves, it lays out the whole page. It reports
  redraw boxes.
- **Limits.** Those functions are private, and `m_used_styles` is protected. `find_styles_changes` re-checks only
  selectors that matched when `apply_stylesheet` ran, which suits `:hover`. Adding a class cannot make a new selector
  match through it.

Gaps in `runtime/dom.js` that tracking has to close anyway:

- `style.setProperty('background-color', v)` stores a kebab-case field that `style.backgroundColor` never reads.
- Setting `style.cssText` leaves older fields in place, and `styleText` lets those fields win.
- `el.style = '…'` replaces the declaration object. Preact Signals assigns `dom[prop] = value` when `prop in dom`.
- `el.id` is a plain field.
- `dataset` writes never reach `data-*` attributes, so a rule like `[data-state=open]` never matches.
- The image `src` setter and `_flag` (for `hidden`, `inert` and `disabled`) write `_attributes` directly.

## 2. Browser engines

**Blink**

- **Style.** `Node::SetNeedsStyleRecalc` keeps the strongest `StyleChangeType` on the node. On the first mark,
  `MarkAncestorsWithChildNeedsStyleRecalc` sets `ChildNeedsStyleRecalc` upward, stopping at the first ancestor already
  marked (`core/dom/node.cc`). Marking costs amortized O(1).
- **Class, id and attribute changes** go through invalidation sets compiled from the stylesheets ("a smaller set of
  elements which need recalculation"). Each node holds them as pending invalidations, and "when style is about to be
  read, the map of pending invalidations … needs to be pushed" (`style-invalidation.md`).
- **Inline style.** `Element::InlineStyleChanged` → `InvalidateStyleAttribute` sets `SetStyleAttributeIsDirty(true)`
  and marks `kLocalStyleChange`, with no selector invalidation. The attribute string is rebuilt only when someone reads
  it (`SynchronizeAttribute`). This is porth's case exactly: fields, serialized lazily.
- **Text.** `Text::UpdateTextLayoutObject` calls `LayoutText::SetTextWithOffset` directly. There is no style recalc.
- **Layout.** `MarkContainerChainForLayout` stops at a relayout boundary: per `ObjectIsRelayoutBoundary`, a
  formatting-context root with a fixed width and height that is not a flex or grid item or table part
  (`core/layout/layout_object.cc`). litehtml's `relayout_root_for` is a simpler version.

**WebKit** grades each node, from `Valid` up through `InlineOrPresentationalHintStyleInvalid` and `ElementInvalid` to
`SubtreeInvalid` (`style/StyleValidity.h`). `StyledElement::invalidateStyleAttribute` uses the inline grade unless a
selector mentions `[style]`. `StyleTreeResolver` then resolves the element with `FullWithMatchResultCache`, reusing the
cached rule matches and re-applying only the inline declarations (`MatchResultCache`). In litehtml terms that is
`refresh_styles` plus `compute_styles`, never `apply_stylesheet`.

**Gecko** turns a restyle into change hints (`layout/base/nsChangeHint.h`):

- `RepaintFrame` ("change was visual only");
- `NeedReflow`;
- `UpdateOpacityLayer` and `UpdateTransformLayer`, which touch layers only;
- `ReconstructFrame`, which subsumes the rest.

`PresShell::FrameNeedsReflow` sets `NS_FRAME_IS_DIRTY` and `NS_FRAME_HAS_DIRTY_CHILDREN`: "these bits allow coalescing
of multiple updates".

**Servo.** Stylo's `ServoRestyleDamage` (REPAINT ⊂ REBUILD_STACKING_CONTEXT ⊂ RECALCULATE_OVERFLOW ⊂ RELAYOUT) comes
from comparing computed values. Layout's `DescendantHasBoxDamage` means "rebuild this box and all of its ancestors. Do
not rebuild any children", for "when a box's content (such as text content) changes".

**What fits porth:**

1. Mark at the mutation and compute at the read, once per frame.
2. Classify each change by what it can affect: inline style (the element and its inheritance), selector inputs
   (class, id and attributes, which need matching again), or content (text and children, which re-make the boxes).
3. Grade the damage natively, as repaint, layout or rebuild. `layout_signature` already tells repaint from layout.

The engines need ancestor bits because they traverse from the root. porth's JS side never does, so a mark and a list
are enough.

## 3. Native renderers fed from a JS tree

| System | What crosses | Batching | Native dirty marking |
|---|---|---|---|
| React Native (Fabric) | React clones the path to the root of an immutable C++ shadow tree. A C++ diff of the old and new trees gives `ShadowViewMutation` Create, Delete, Insert, Remove and Update | per commit; the diff "can skip some intermediate versions" | Yoga's `markDirtyAndPropagate` goes up to the first dirty owner |
| Lynx / ReactLynx | `SnapshotOperation` lists (CreateElement, InsertBefore, RemoveChild, SetAttribute…), sent as JSON from the background thread and replayed as Element PAPI calls, then one `__FlushElementTree` | per Preact commit | `kDirtyStyle`, `kDirtyAttr` and `kDirtyTree` bits; the flush skips subtrees without `flush_required_`; Starlight's `MarkDirtyInternal` goes up to the first dirty parent |
| NativeScript | a native setter per property, called synchronously | `_batchUpdate`; `requestLayout` deduplicated per turn | platform `setNeedsLayout` / `requestLayout` |
| Flutter | (all Dart) | `scheduleBuildFor` keeps a dirty list sorted by depth | `markNeedsLayout` stops at a relayout boundary |
| Sciter | `element.patch(vnode)`: a native reconciliation of the virtual DOM against the real one | `post()` to the next event cycle | native |
| Coherent Gameface | data-binding attributes evaluated natively; models marked dirty | "multiple changes within the same frame won't trigger multiple syncs" | not documented |
| RmlUi | (C++) | per frame | dirty properties per element; one layout flag for the whole document |
| Ultralight | the DOM is native (WebCore) | WebKit's | WebKit's |

Two lessons:

- **Logs exist where a thread boundary forces serialization**, as on Lynx's background thread and React Native's JS
  thread. Lynx's own main thread uses dirty bits and a flush.
- **Style can travel as whole strings.** Lynx has a per-property call (`__AddInlineStyle(element, propertyId,
  value)`), yet ReactLynx sends whole strings (`__SetInlineStyles`). Gameface adds numeric setters (`el.leftPX`) to
  avoid parsing strings. For porth, one string per changed element is fine, since litehtml parses inline style from a
  string anyway.

## 4. What frameworks write

Read from each framework's current source:

| | Text | Class | Style | Attributes |
|---|---|---|---|---|
| React 19 | `textInstance.nodeValue =`; a lone text child via `firstChild.nodeValue`, else `textContent` | `setAttribute('class')` | `style[camel] =`; `--*` via `setProperty` | `setAttribute` |
| Solid 2.0 | `parent.firstChild.data =`, else `textContent` | a string: `setAttribute('class')`; an object: `classList.add/remove` | a string: `cssText`; an object: `setProperty`/`removeProperty` per key, kebab-case | `setAttribute` by default |
| Svelte 5.60 | `text.nodeValue =` | `className =`; `class:` → `classList.toggle` | a string: `cssText`; `style:` → `setProperty` | `setAttribute` |
| Vue 3.6 Vapor (RC) | `el.nodeValue =` | `className =` | a string: `cssText`; an object: `setProperty` or `style[prop] =` | `setAttribute` |
| Preact Signals | `Text.data =` | `dom[prop] =` when `prop in dom` | the same | otherwise `setAttribute` |
| birds (plain DOM, counted with grep) | 84 `textContent =` | 99 `classList.*`, 58 `className =` | 89 `style.x =`, 13 `setProperty`, 2 `cssText` | 14 `setAttribute`; also 108 append/insert, 55 `innerHTML =` |

**Solid 2.0, what I could confirm.**

- **Release.** GitHub releases show `solid-js@2.0.0` on 2026-11-17 and `2.0.4` on 2026-11-25.
- **From `documentation/solid-2.0/MIGRATION.md` and the beta notes:**
  - The web runtime is its own package, `@solidjs/web`. DOM Expressions was absorbed into the repo at rc.3.
  - "Built-in attributes are treated as attributes (not magically mapped properties)." `attr:` and `bool:` are
    removed; `prop:` remains.
  - Boolean attributes are present or absent.
  - `classList` is folded into `class`, which takes objects and arrays.
  - The `style:` and `class:` namespaces are no longer special.
  - Setters are batched to a microtask: "visible when the batch is flushed (next microtask), or immediately if you call
    `flush()`".
  - `createEffect` is split into compute and apply.
- **From `packages/web/src/client.ts` on main:**
  - `insertExpression` writes `parent.firstChild.data = value`.
  - `className()` uses `setAttribute` for strings and `classList` for objects.
  - `style()` diffs an object against the one it last applied, then calls `setProperty` or `removeProperty`.
- **Not found:** any other change in how many DOM writes Solid makes, or in what order.

Svelte's source also has a custom-renderer path (`current_renderer.setText` and `setAttribute`); I did not check
whether it is public.

**Which paths must be cheapest, in order:**

1. A text node's `data` / `nodeValue`.
2. Style one property at a time: the camelCase setter, or `setProperty` with kebab-case names.
3. `className =`, `setAttribute('class')` and `classList.toggle`.
4. `style.cssText`.
5. `innerHTML` and child-list calls.

Every framework compares against the last value before writing (Svelte's `TEXT_CACHE`, Vue's `$txt`, Solid's
`_$styles`). Plain game code often does not: `hp.style.width = pct + '%'` runs every frame. porth's hooks must compare,
or unchanged values will dirty every frame.

## 5. MutationObserver

**The spec.**

- The DOM standard's "queue a mutation record" collects interested observers from the target's inclusive ancestors:
  "If interestedObservers is empty, then return."
- Records carry the type, target, attribute name, old value, the added and removed nodes, and the siblings. They are
  delivered in a microtask.
- Setting an inline style property runs CSSOM's "update style attribute", which queues an `attributes` record for
  `style`. Blink builds that record only when observers exist.

**Should porth's tracking be MutationObserver records?** No. It should share their hooks and classification instead:

- **Records allocate,** and porffor's `new` is its slowest operation (123 ns, against 0.9 ns in V8).
- **A log grows with every mutation.** An `innerHTML` that builds a 1000-row list makes thousands of records, but one
  mark.
- **The overlay needs less:** only "this element's markup changed", coalesced per frame.
- **The types map one to one.** `attributes` on `style` → STYLE, any other `attributes` → ATTRS, `characterData` →
  CONTENT on the parent, `childList` → CONTENT on the target.

A real `MutationObserver` (a stub in `runtime/web.js` today) can then sit on the same hooks, at the cost of one counter
check per hook when nothing observes.

## 6. Recommendation

### 6.1 Shape

```js
// runtime/dom.js
export const changes = { version: 0, list: [] };
const STYLE = 1, ATTRS = 2, CONTENT = 4;
const touch = (element, kind) => {
  if (element._dirty === 0) changes.list.push(element);
  element._dirty |= kind;
  changes.version++;
};
```

There is no connectedness check at the mutation, since that costs O(depth). The frame filters marked nodes instead.

### 6.2 Hooks

Each hook compares the old and new values and returns when they are equal.

| Mutation | Hook | Marks |
|---|---|---|
| `appendChild`, `insertBefore`, `removeChild`, and so everything built on them (`replaceChild`, `remove`, `append`, `prepend`, `before`, `after`, `replaceWith`) | existing methods | parent CONTENT; on a move, the old parent too |
| `_clear` (`replaceChildren`, `textContent`, `innerHTML`, `outerHTML`) | existing | CONTENT, once |
| a text node's `data` (and through it `nodeValue` and `textContent`) | an accessor on `CharacterData.prototype` over `_data` | parent CONTENT; inside `<style>`, a stylesheet flag |
| `setAttribute`, `removeAttribute` (and so `toggleAttribute` and the `*NS` forms), `_flag`, image `src`, canvas `width`/`height` | existing | ATTRS |
| `id` (made an accessor), `className`, the `DOMTokenList` mutators (given an `_owner`) | | ATTRS |
| `dataset` (new: a lazily built reflecting object) | | ATTRS |
| the style accessors, `setProperty`, `removeProperty`, `cssText`, `el.style =` | 6.3 | STYLE |
| canvas `getContext`, `_surface` | | parent CONTENT |

### 6.3 Inline style, cheaply

- **One store.** The declaration keeps:
  - `_v`, a plain object keyed by camelCase name, with custom properties under their own name;
  - `_owner`, the element (null in `getComputedStyle`'s copies);
  - `_text`, a cached serialization.

  `setAttribute('style')` and the `cssText` setter clear `_v` and parse into it. The `cssText` getter and the overlay's
  `styleText` return `_text`. `getComputedStyle` and `_shallowClone` copy from `_v`.
- **Generated accessors on `CSSStyleDeclaration.prototype`**, each with a literal key so that porffor's inline cache
  hits:

  ```js
  set width(v) {
    v = String(v);
    if (this._v.width !== v) {
      this._v.width = v;
      this._text = null;
      if (this._owner !== null) touch(this._owner, STYLE);
    }
  }
  ```

  Generate them at build time for the properties porth's renderer reads: litehtml's table plus porth_html.cpp's own
  (transform, opacity, animation, transition, text-shadow). A `defineProperty` loop would need `this._v[name]`, which
  costs about what `Map.get` does (39 ns). A getter costs about 31 ns against about 4 ns for a field
  (`porffor-performance.md`), so 200 style writes a frame cost about 6 µs, against 1 ms now.
- **`setProperty` and `removeProperty`** canonicalize the name, with kebab-to-camel cached the way overlay.js caches
  `kebab()`.
- **`HTMLElement` gets a `style` accessor** whose setter forwards to `cssText`. That makes every `el.style` read cost
  about 30 ns, but there is no other way to catch an assignment.
- **Properties without an accessor** become untracked own fields. The renderer ignores them anyway. The check mode lists
  them, so the generated list can grow.

### 6.4 At the frame

**Same version and same window size:** skip writing, and run animations and canvases as now. `layout.box` stops paying
for a write each task.

**Otherwise, two passes over the list:** build the operations while the flags are still set, then clear the flags. A
node is skipped when:

- it has no `_porthId`, meaning it is new and its insertion marked an ancestor;
- it is disconnected;
- an ancestor is marked CONTENT.

**The operations,** all sent in one native call:

- CONTENT: `[id, inner markup]`, written with `writeChildren`, which numbers new nodes;
- STYLE alone: `[id, style text]`;
- ATTRS: `[id, attribute markup]`.

**Fall back to writing the whole text** for a stylesheet, `<link>`, `<head>`, `<html>` or `<body>` change; for an
operation inside a table, SVG or select (`patch()`'s list); or when the operations cover more than half the page.

**The hit-testing map** from id to node, rebuilt every frame today, must instead drop the nodes a CONTENT operation
removed; porth_html.cpp can return their ids.

### 6.5 litehtml side, by payoff

1. **Apply operations by number** (`numbered[id]`). This removes the 95K-character prefix scan and `enclosing()`.
   CONTENT stays today's `append_children_from_string`.
2. **STYLE:**
   1. Note the element's render items.
   2. Call `set_attr("style")`, then `refresh_styles(false)` (cached matches, like WebKit's `MatchResultCache`), then
      `compute_styles(true)`.
   3. Compare `display` (rebuild needed?) and `layout_signature` (layout needed?).
   4. Run `relayout_after_style_change`, or skip layout when only paint changed.

   This needs a public litehtml entry point, such as `document::element_style_changed(el, redraw_box)`: an upstream PR,
   or a patch carried in `build.zig`.
3. **ATTRS:** `set_attr`, then re-match the element's selectors. That needs a litehtml method that clears
   `m_used_styles` and runs `apply_stylesheet` again. Descendants and later siblings need it too when the stylesheet
   names the changed class or attribute left of a combinator. Those names can be computed once per stylesheet, as
   Blink's invalidation sets in miniature. Until then, re-make the parent's content as now.
4. **Scope porth's passes.** Run `recollect()` (boxes, text styles, motions, SVGs) over the changed subtree. Paint only
   the old and new redraw boxes, as animations have done since 54b5911.
5. **Rebuild part of the render tree.** `append_children_from_string` ends with `rebuild_render_tree()` for the whole
   document. Rebuilding only the element's render items makes text updates local. It is the largest piece.

### 6.6 Check mode: `PORTH_DOM_CHECK=1`

Like `PORTH_REPAINT_CHECK`:

- **Writing.** Every frame, the whole page is also written the old way.
- **Misses.** A miss is text that changed while the version did not. The report gives the `changedAt` context, the
  `data-porth` element around the change, and the last 16 hook calls (a ring buffer kept only in this mode).
- **Wrong operations.** When the version moved, the operations are applied to last frame's text in JS, splicing each
  `data-porth="id"` element's content, attributes or style, and the result must equal the new full text. This checks
  coverage and serialization at once.
- **Over-marking.** Operations whose region did not change are counted per second, as a statistic.
- **The native side.** Every Nth frame, and on a miss, the full text is laid out into a fresh document, and its
  `dump_boxes` output (`PORTH_PAGE_DUMP`) is compared with the incremental document's.
- **Untracked style fields.** Own fields on connected elements' declarations are listed.
- **What to run it on.** birds in flight, the examples, `tests/css`, and a small page per framework (React 19, Solid
  2.0, Svelte 5, Vue Vapor, Preact Signals) with a counter, a class toggle, a style object, a keyed reorder and an
  `innerHTML` replacement.

### 6.7 Order

1. Hooks, the version and the check mode, so that unchanged frames are skipped: the roadmap's step.
2. CONTENT operations by id, replacing the text diff.
3. STYLE and ATTRS natively, with a scoped `recollect` and partial paint.
4. Rebuilding only part of litehtml's render tree.
5. `MutationObserver` on the hooks.

## Sources

**porth:**
- `runtime/overlay.js`, `runtime/dom.js`, `runtime/web.js`
- `platform/porth_html.cpp` (`patch`, `enclosing`, `porth_html_render`, `layout`, `recollect`)
- `docs/roadmap.md`, `docs/porffor-performance.md`

**litehtml** a4df1a0e: https://github.com/litehtml/litehtml/tree/a4df1a0e3eb269f56682644517c0048ca3ffc56f
- `src/document.cpp`: `append_children_from_string`, `rebuild_render_tree`, `update_styles`, `relayout_root_for`,
  `relayout_after_style_change`
- `src/element.cpp`: `find_styles_changes`
- `src/html_tag.cpp`: `set_attr`, `apply_stylesheet`, `refresh_styles`, `compute_styles`
- `include/litehtml/element.h`: `styles_update`
- `src/css_properties.cpp`: `layout_signature`

**Blink:**
- https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/core/css/style-invalidation.md
- Under https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/:
  - `core/dom/node.cc`: `SetNeedsStyleRecalc`, `MarkAncestorsWithChildNeedsStyleRecalc`
  - `core/dom/element.cc`: `InlineStyleChanged`, `InvalidateStyleAttribute`
  - `core/dom/text.cc`: `UpdateTextLayoutObject`
  - `core/layout/layout_object.cc`: `ObjectIsRelayoutBoundary`, `MarkContainerChainForLayout`

**WebKit:**
- https://github.com/WebKit/WebKit/blob/main/Source/WebCore/style/StyleValidity.h
- `Source/WebCore/dom/StyledElement.cpp`
- `Source/WebCore/style/StyleTreeResolver.cpp`
- `Source/WebCore/style/MatchResultCache.h`

**Gecko:**
- https://github.com/mozilla/gecko-dev/blob/master/layout/base/nsChangeHint.h
- https://firefox-source-docs.mozilla.org/layout/LayoutOverview.html

**Servo:**
- https://github.com/servo/stylo/blob/main/style/servo/restyle_damage.rs
- https://doc.servo.org/src/layout_api/layout_damage.rs.html

**React Native:**
- https://reactnative.dev/architecture/render-pipeline
- https://github.com/facebook/react-native/blob/main/packages/react-native/ReactCommon/react/renderer/mounting/ShadowViewMutation.h
- https://github.com/facebook/yoga/blob/main/yoga/node/Node.cpp

**Lynx:**
- https://lynxjs.org/react/thinking-in-reactlynx
- https://lynxjs.org/next/api/engine/element-api/__AddInlineStyle
- https://lynxjs.org/next/api/engine/element-api/__SetInlineStyles
- https://github.com/lynx-family/lynx-stack: `packages/react/runtime/src/snapshot/lifecycle/patch/snapshotPatch.ts`,
  `commit.ts`, `updateMainThread.ts`
- https://github.com/lynx-family/lynx: `core/renderer/dom/element.h`, `fiber_element.cc`,
  `core/runtime/lepus/bindings/renderer_functions.cc`, `core/renderer/starlight/layout/layout_object.cc`

**NativeScript:** https://github.com/NativeScript/NativeScript: `packages/core/ui/core/properties/index.ts`,
`ui/core/view-base/index.ts`, `ui/core/view/index.ios.ts`

**Flutter:**
- https://github.com/flutter/flutter/blob/master/packages/flutter/lib/src/rendering/object.dart
- `packages/flutter/lib/src/widgets/framework.dart`

**Sciter:**
- https://docs.sciter.com/docs/Reactor/
- https://docs.sciter.com/docs/Reactor/component-update

**Coherent Gameface / Prysm:**
- https://docs.coherent-labs.com/cpp-prysm/integration/ui_scripting/htmldatabindingcpp_native/
- https://guide.coherent-labs.com/layout-assets-and-styling/dynamic-styling--variables/dynamic-styling-in-javascript/

**RmlUi:** https://github.com/mikke89/RmlUi: `Source/Core/Element.cpp`, `ElementDocument.cpp`, `ElementStyle.h`

**Ultralight:** https://docs.ultralig.ht/docs/architecture

**React:** https://github.com/facebook/react, `packages/react-dom-bindings/src/client/`:
- `ReactFiberConfigDOM.js`
- `setTextContent.js`
- `CSSPropertyOperations.js`
- `ReactDOMComponent.js`

**Solid:**
- https://github.com/solidjs/solid/releases
- https://github.com/solidjs/solid/blob/main/documentation/solid-2.0/MIGRATION.md
- https://github.com/solidjs/solid/releases/tag/v2.0.0-beta.0
- https://github.com/solidjs/solid/blob/main/packages/web/src/client.ts

**Svelte:** https://github.com/sveltejs/svelte, `packages/svelte/src/internal/client/`:
- `render.js`
- `dom/operations.js`
- `dom/elements/class.js`, `dom/elements/style.js`

**Vue:**
- https://github.com/vuejs/core/blob/minor/packages/runtime-vapor/src/dom/prop.ts
- `packages/runtime-dom/src/modules/style.ts`

**Preact Signals:** https://github.com/preactjs/signals/blob/main/packages/preact/src/index.ts

**Specifications:**
- https://dom.spec.whatwg.org/#queueing-a-mutation-record
- https://drafts.csswg.org/cssom/#update-style-attribute-for
