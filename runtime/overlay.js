// The page's elements, drawn. platform/porth_html.cpp lays the DOM out with litehtml and paints it into an overlay the
// window shows over the canvas. The document is written out as HTML, every element numbered (data-porth), with the
// styles scripts set on elements written into their style attributes: whole the first time, then only where the DOM
// marked it changed (runtime/dom-changes.js), the content of each element marked written again and made again by its
// number. A frame with no change writes nothing. The window's own canvas is under the overlay: it is written as a hole
// (src="porth-window"), which clears what was painted before it there, the page's background, and leaves what comes
// after it, the HUD, over it, as a browser paints them. CSS animations and transitions run in porth_html.cpp, which is
// asked each frame for their values (htmlTick).
//
// Pointer events go to the element under the pointer when one paints there or is there to be pressed (a button, a
// link, an input, an image, or anything with a background or a cursor of its own), and to the canvas otherwise: a
// page's full-window container, transparent, does not take the canvas's clicks. litehtml knows no pointer-events.
//
// PORTH_DOM_CHECK=1 writes the whole page every frame as well, and says when it changed with no mark, or when the
// parts written again do not make it (applied to the last frame's text), and how many parts were written for nothing.
// PORTH_DOM_WHOLE=1 writes and lays out the whole page whenever it changed, as before the marks: a frame to compare
// with one drawn from the parts (a page that draws the same each run, PORTH_DUMP).
import { htmlRender, htmlPatch, htmlStyle, htmlUpdate, htmlRepaint, htmlRepaintCanvases, htmlTick, htmlBox, htmlScroll, htmlComputed, htmlData, htmlHit, htmlCursor, htmlTransition, overlayUpdate } from './native.js';
import { voidTags, escapeText, escapeAttribute, layout, DOMEvent } from './dom.js';
import { changes, STYLE, ATTRS, CONTENT, checking, recentMarks, transitionWatch } from './dom-changes.js';
import { cssName } from './style.js';

const skipped = new Set([ 'script', 'template', 'noscript', 'iframe', 'video', 'audio', 'object' ]);

// the nodes written, by number: data-porth="n" is nodes.get(n). A node keeps its number for as long as it lives, so
// that a part of the page written again leaves the rest as it was
const nodes = new Map();
let lastId = 0;
const number = node => {
  const id = node._porthId ??= ++lastId;
  nodes.set(id, node);
  return id;
};
// the 2d canvases written in the page: each frame, those drawn on since (canvas2d.js's _version) are painted again
const pageCanvases = new Set();

// a canvas is an image of its pixels (porth_html.cpp makes it an image element that keeps its tag, so rules for canvas
// apply), at the size CSS gives it: the 2d ones, and the window's as a hole (WebGL's others are not drawn)
const canvasImage = canvas => {
  const context = canvas._context;
  const window = canvas._surface === true;
  // one with nothing to show (no context yet, or another API's) still takes its place, as in a browser
  // (a WebGPU canvas not the window's is read back into one: runtime/webgpu.js)
  const drawn = window || (context && (canvas._contextType === '2d' || context._mirror === true) && context._id);
  const id = number(canvas);
  if (drawn && !window) pageCanvases.add(canvas);
  const style = canvas._style.cssText;
  // its pixel size is its natural size, given as attributes so that a stylesheet's rule sizing it wins, as for a
  // canvas in a browser (an inline size would override the rule)
  let attributes = ` width="${canvas.width}" height="${canvas.height}"`;
  for (const name of canvas.getAttributeNames()) if (name !== 'style' && name !== 'width' && name !== 'height') attributes += ` ${name}="${escapeAttribute(String(canvas.getAttribute(name)))}"`;
  const src = window ? ' src="porth-window"' : drawn ? ` src="porth-canvas:${context._id}"` : '';
  return `<canvas data-porth="${id}"${src}${attributes}${style ? ` style="${escapeAttribute(style)}"` : ''}></canvas>`;
};

// a long data: URL (a picture a script made, canvas.toDataURL's) given to porth_html.cpp once and written as
// porth-data:id, not as the many kilobytes of its text in the page
const dataIds = new Map();
let lastDataId = 0;
const attributeValue = (name, value) => {
  if (value.length < 512 || !value.startsWith('data:') || (name !== 'src' && name !== 'href')) return value;
  let id = dataIds.get(value);
  if (id === undefined) {
    dataIds.set(value, id = ++lastDataId);
    htmlData(id, value);
  }
  return `porth-data:${id}`;
};

const write = node => {
  if (node.nodeType === 3) return escapeText(node._data);
  if (node.nodeType === 9 || node.nodeType === 11) return writeChildren(node);
  if (node.nodeType !== 1) return '';
  const tag = node.localName;
  if (skipped.has(tag)) return '';
  if (tag === 'canvas') return canvasImage(node);
  if (tag === 'style') {
    let css = '';
    for (const child of node.childNodes) if (child.nodeType === 3) css += child._data;
    return `<style>${css}</style>`;
  }
  const id = number(node);
  // a tree a script built that HTML's parser would rearrange (a button in a button: the parser closes the first)
  // is written with the inner tag under another name, which porth_html.cpp makes the element it is
  const written = reparented(node, tag) ? `porth-alias-${tag}` : tag;
  let out = `<${written} data-porth="${id}"`;
  // a field's value as it is now (a slider's as where its thumb is), and its focus, for the caret; a checkbox's and an
  // option's state as it is now, not as the markup had it
  const field = tag === 'input', option = tag === 'option';
  for (const name of node.getAttributeNames()) {
    if (name === 'style' || name === 'data-porth' || (field && (name === 'value' || name === 'checked')) || (option && name === 'selected')) continue;
    const value = node.getAttribute(name);
    if (value !== null) out += ` ${name}="${escapeAttribute(attributeValue(name, String(value)))}"`;
  }
  if (field) {
    if (node.type === 'range') out += ` data-porth-at="${node._at()}"`;
    else if (node.value !== '') out += ` value="${escapeAttribute(String(node.value))}"`;
    if (node.checked === true) out += ' checked';
    if (node === document.activeElement) out += ' data-porth-focus';
  } else if (option && node.selected) out += ' selected';
  const style = node._style.cssText;
  if (style !== '') out += ` style="${escapeAttribute(style)}"`;
  out += '>';
  if (voidTags.has(tag)) return out;
  // a select shows its option's label (litehtml draws no option, and keeps no element in a select, only text)
  if (tag === 'select' && !node._many()) {
    const at = node.selectedIndex;
    return `${out}${at === -1 ? '' : escapeText(node._options()[at].label)}${writeChildren(node)}</select>`;
  }
  if (tag === 'body' && popup.select !== null) return `${out}${writeChildren(node)}${popupMarkup()}</body>`;
  return `${out}${writeChildren(node)}</${written}>`;
};

// the start tags that close an open <p>, and what bounds the scope each rule looks in
const closesP = new Set([ 'address', 'article', 'aside', 'blockquote', 'center', 'details', 'dialog', 'dir', 'div', 'dl', 'dd', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main', 'menu',
  'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul' ]);
const scopeEnds = new Set([ 'html', 'table', 'td', 'th', 'caption', 'marquee', 'object', 'template', 'svg', 'math' ]);
const headings = new Set([ 'h1', 'h2', 'h3', 'h4', 'h5', 'h6' ]);
/** Whether HTML's parser, reading this element's start tag where it is, would close an ancestor or drop the tag. */
const reparented = (node, tag) => {
  const parent = node.parentNode;
  if (parent === null || parent.nodeType !== 1) return false;
  if (headings.has(tag)) return headings.has(parent.localName);
  const p = closesP.has(tag), same = tag === 'button' || tag === 'a' || tag === 'form' || tag === 'li';
  if (!p && !same) return false;
  for (let x = parent; x !== null && x.nodeType === 1; x = x.parentNode) {
    const name = x.localName;
    if (same && name === tag) return true;
    if (p && name === 'p') return true;
    if (scopeEnds.has(name) || (p && name === 'button') || (tag === 'li' && (name === 'ul' || name === 'ol' || name === 'menu'))) return false;
  }
  return false;
};

// --- a select's list, while it is open: drawn over the page as a browser draws its own, no part of the DOM. Its rows
// are numbered as elements are, from numbers no element has, so porth_html.cpp finds them under the pointer

/** select: the <select> whose list is open, or null. at: the row picked by the pointer or the arrow keys. */
export const popup = { select: null, at: -1, rows: [], box: null };

const ROW = 20;
const popupMarkup = () => {
  const select = popup.select, box = popup.box;
  if (!select.isConnected || select.disabled) {
    popup.select = null;
    return '';
  }
  const options = select._options(), rows = [];
  let body = '', group = null, headers = 0;
  for (let i = 0; i < options.length; i++) {
    const option = options[i], parent = option.parentNode;
    if (parent !== select && parent !== group) {
      group = parent;
      headers++;
      body += `<porth-row style="display:block;padding:0 10px;height:${ROW}px;line-height:${ROW}px;font-weight:bold;white-space:pre">${escapeText(parent.getAttribute('label') ?? '')}</porth-row>`;
    }
    const id = ++lastId, picked = i === popup.at, on = i === select.selectedIndex;
    rows.push(id);
    const colour = picked ? 'background:#0a62d6;color:#fff' : option.disabled ? 'color:#999' : '';
    body += `<porth-row data-porth="${id}" style="display:block;position:relative;padding:0 16px 0 ${group !== null ? 32 : 22}px;height:${ROW}px;line-height:${ROW}px;white-space:pre;border-radius:4px;margin:0 4px;${colour}">${on ? `<porth-row style="display:block;position:absolute;left:${group !== null ? 19 : 9}px;top:4px;width:4px;height:9px;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg)"></porth-row>` : ''}${escapeText(option.label)}</porth-row>`;
  }
  popup.rows = rows;
  // under the select, or over it where there is more room there
  const height = (rows.length + headers) * ROW + 10, below = globalThis.innerHeight - box.bottom;
  const top = below >= height || below >= box.top ? box.bottom + 2 : Math.max(0, box.top - 2 - height);
  return `<porth-popup style="display:block;position:fixed;left:${box.left}px;top:${top}px;min-width:${Math.max(0, box.width)}px;box-sizing:border-box;padding:4px 0;font:13px Arial, sans-serif;color:#222;background:#f4f4f4;border:1px solid rgba(0,0,0,0.25);border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,0.35);z-index:2147483647;text-align:left">${body}</porth-popup>`;
};

/** Opens a select's list, its option picked: the page is written again with it. */
export const openPopup = select => {
  popup.box = select.getBoundingClientRect();
  popup.select = select;
  popup.at = select.selectedIndex;
  writtenVersion = -1;
};

export const closePopup = () => {
  if (popup.select === null) return;
  popup.select = null;
  popup.rows = [];
  writtenVersion = -1;
};

/** The option index of the row under a point in the open list, or -1. */
export const popupRow = (x, y) => {
  if (!shown) return -1;
  const hit = htmlHit(x, y);
  return hit >= 2 ? popup.rows.indexOf(hit >> 1) : -1;
};

/** Picks a row of the open list, shown at once. */
export const popupPick = at => {
  if (at === popup.at) return;
  popup.at = at;
  writtenVersion = -1;
};

const writeChildren = node => {
  let out = '';
  for (const child of node.childNodes) out += write(child);
  return out;
};

// whether the body holds anything to draw: a page that is only its canvas leaves the overlay alone, and costs nothing
const drawable = node => {
  for (const child of node.childNodes) {
    if (child.nodeType === 3 && child._data.trim() !== '') return true;
    if (child.nodeType !== 1) continue;
    const tag = child.localName;
    if (skipped.has(tag) || tag === 'style' || tag === 'link') continue;
    if (tag === 'canvas' ? !child._surface && child._contextType === '2d' : true) return true;
  }
  return false;
};

// --- what the marks change

// an element the frame writes again, marked with this beside its kinds while the marks are read
const TARGET = 8;
// elements whose content litehtml makes otherwise than as the body's, or that are no part of the body: a change in
// them, or to the body's or the root's own content, writes the page whole (porth_html.cpp's patchable keeps to the same)
const wholeTags = new Set([ 'html', 'head', 'body', 'svg', 'math', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'select', 'style', 'title' ]);

const clearMarks = () => {
  const list = changes.list;
  for (let i = 0; i < list.length; i++) list[i]._dirty = 0;
  list.length = 0;
};

// the elements whose style alone changed, as markedParts last found them: set in place (porth_html.cpp computes their
// styles again from the rules they matched), no markup made again
let styled = [];

/** The elements whose content is to be written again for the marks since the last frame, outermost only, or null for
 * the whole page; and those whose style is set again (styled). Clears the marks. A changed attribute (a class) writes
 * its element's parent's content again, for now: litehtml matches selectors as it makes an element. */
const markedParts = () => {
  const list = changes.list, targets = [], out = [], restyled = [];
  styled = [];
  for (let i = 0; i < list.length; i++) {
    const node = list[i], kind = node._dirty;
    let target = null;
    if ((kind & ATTRS) !== 0) target = node.parentNode;
    else {
      if ((kind & STYLE) !== 0) restyled.push(node);
      if ((kind & CONTENT) !== 0) target = node;
    }
    if (target !== null && (target._dirty & TARGET) === 0) {
      target._dirty |= TARGET;
      targets.push(target);
    }
  }
  let whole = false;
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (target.nodeType === 9) {
      whole = true;
      break;
    }
    if (target.nodeType !== 1) continue;
    // in the page, in no part written again with it, and drawn
    let inPage = false, covered = false, hidden = false, context = wholeTags.has(target.localName);
    for (let x = target.parentNode; x !== null; x = x.parentNode) {
      if (x.nodeType === 9) {
        inPage = true;
        break;
      }
      if ((x._dirty & TARGET) !== 0) covered = true;
      const tag = x.localName;
      if (skipped.has(tag)) hidden = true;
      else if (tag !== 'html' && tag !== 'body' && wholeTags.has(tag)) context = true;
    }
    if (!inPage || covered || hidden) continue;
    if (context) {
      whole = true;
      break;
    }
    // never written: no part of the page (an element in the page is written with the first part around it to change).
    // A canvas or a void element is written with no content, whatever children a script gave it
    if (target._porthId === undefined || target.localName === 'canvas' || voidTags.has(target.localName)) continue;
    out.push(target);
  }
  for (let i = 0; i < restyled.length && !whole; i++) {
    const node = restyled[i];
    if (node.nodeType !== 1 || node._porthId === undefined) continue;
    let inPage = false, covered = false, hidden = false, svg = node.localName === 'svg' || node.localName === 'math';
    for (let x = node.parentNode; x !== null; x = x.parentNode) {
      if (x.nodeType === 9) {
        inPage = true;
        break;
      }
      if ((x._dirty & TARGET) !== 0) covered = true;
      const tag = x.localName;
      if (skipped.has(tag)) hidden = true;
      else if (tag === 'svg' || tag === 'math') svg = true;
    }
    if (!inPage || covered || hidden) continue;
    // an SVG is drawn from its markup
    if (svg) whole = true;
    else styled.push(node);
  }
  for (let i = 0; i < targets.length; i++) targets[i]._dirty = 0;
  clearMarks();
  return whole ? null : out;
};

// the nodes a part written again took out stay numbered here, harmless (porth_html.cpp no longer knows their numbers)
// until there are many: then those out of the page go
let nodesKept = 0;
const sweepNodes = () => {
  if (nodes.size < nodesKept * 2 + 1024) return;
  for (const [ id, node ] of [ ...nodes ]) if (!node.isConnected) nodes.delete(id);
  nodesKept = nodes.size;
};

// --- the frame

let lastText = '', lastWidth = 0, lastHeight = 0, lastScale = 0;
// the version the page was last written at: -1, written whole next. lastText is the page as last written whole, while
// porth_html.cpp holds it ('' once parts were made again): a whole page written the same is not laid out again
let writtenVersion = -1, wholeLength = 0;
const everyChange = !!process.env.PORTH_DOM_WHOLE;
const writeWhole = () => {
  nodes.clear();
  pageCanvases.clear();
  const text = '<!DOCTYPE html>' + write(document.documentElement);
  wholeLength = text.length;
  nodesKept = nodes.size;
  return text;
};
// each canvas's version when the page was last painted
const paintedVersions = new Map();

// PORTH_DEBUG: how long writing the page out takes, once a second
const debug = !!process.env.PORTH_DEBUG;
let debugSince = 0, debugFrames = 0, debugWhole = 0, debugParts = 0, debugStyles = 0, debugPartFrames = 0, debugCharacters = 0, debugWriting = 0;
const debugNote = () => {
  const now = performance.now();
  if (now - debugSince < 1000) return;
  if (debugFrames > 0) console.error(`porth: page written whole ${debugWhole} times, in ${debugParts} parts and ${debugStyles} styles in ${debugPartFrames} frames (${debugCharacters} characters in all), not at all in ${debugFrames - debugWhole - debugPartFrames} of ${debugFrames} frames; ${(debugWriting / debugFrames).toFixed(3)} ms a frame writing`);
  debugSince = now;
  debugFrames = debugWhole = debugParts = debugStyles = debugPartFrames = debugCharacters = debugWriting = 0;
};

let shown = false, repaint = false;

/** Lays out and paints the page's elements again where they changed: the frame loop calls it before each frame is
 * shown. Whether the overlay changed. */
export const overlayFrame = () => {
  if (!shown && !drawable(document.body)) {
    clearMarks();
    if (writtenVersion === -1) return false;
    writtenVersion = -1;
    lastText = '';
    overlayUpdate();
    return true;
  }
  const writeAt = debug ? performance.now() : 0;
  const width = globalThis.innerWidth, height = globalThis.innerHeight, scale = globalThis.devicePixelRatio;
  const resized = width !== lastWidth || height !== lastHeight || scale !== lastScale;
  lastWidth = width;
  lastHeight = height;
  lastScale = scale;
  // the whole page, written for the check before what changed is
  const full = checking ? writeWhole() : '';
  let text = null, parts = null, inners = null, styles = null;
  if (writtenVersion === -1 || (everyChange && changes.version !== writtenVersion)) {
    clearMarks();
    text = full || writeWhole();
  } else if (changes.version !== writtenVersion) {
    parts = markedParts();
    if (parts === null) text = full || writeWhole();
    else if (parts.length === 0 && styled.length === 0) parts = null;
    else {
      styles = styled.map(node => node._style.cssText);
      inners = [];
      let length = 0;
      for (let i = 0; i < parts.length; i++) length += (inners[i] = writeChildren(parts[i])).length;
      // most of the page: written whole
      if (length > wholeLength / 2) {
        text = full || writeWhole();
        parts = null;
      }
    }
  }
  writtenVersion = changes.version;
  if (checking && check(full, text, parts, inners, styles)) {
    text = full;
    parts = null;
  }
  if (debug) {
    debugFrames++;
    if (text !== null) {
      debugWhole++;
      debugCharacters += text.length;
    } else if (parts !== null) {
      debugPartFrames++;
      debugParts += parts.length;
      debugStyles += styled.length;
      for (const inner of inners) debugCharacters += inner.length;
    }
    debugWriting += performance.now() - writeAt;
    debugNote();
  }
  // the canvases drawn on since they were painted: only where they are is painted again
  const changed = [];
  let gone = null;
  for (const canvas of pageCanvases) {
    if (!canvas.isConnected) {
      (gone ??= []).push(canvas);
      continue;
    }
    const context = canvas._context, id = context._id, version = context._version;
    if (paintedVersions.get(id) !== version) {
      changed.push(id);
      paintedVersions.set(id, version);
    }
  }
  if (gone !== null) for (const canvas of gone) pageCanvases.delete(canvas);
  const changedCanvases = new Int32Array(changed);
  let laidOut = false;
  if (text !== null) {
    if (text !== lastText || resized) {
      lastText = text;
      shown = htmlRender(text, width, height, scale);
      laidOut = true;
    }
  } else if (parts !== null) {
    let made = true;
    for (let i = 0; i < parts.length && made; i++) made = htmlPatch(parts[i]._porthId, inners[i]);
    for (let i = 0; i < styled.length && made; i++) made = htmlStyle(styled[i]._porthId, styles[i]);
    lastText = '';
    if (made) {
      shown = htmlUpdate(width, height, scale, changedCanvases);
      sweepNodes();
    } else {
      // an element porth_html.cpp would not make again: the page, whole
      lastText = writeWhole();
      shown = htmlRender(lastText, width, height, scale);
    }
    laidOut = true;
  } else if (resized || scrolled) {
    shown = htmlUpdate(width, height, scale, changedCanvases);
    laidOut = true;
  }
  if (laidOut) {
    scrolled = false;
    repaint = false;
    if (transitionWatch.changed.length > 0) endTransitions();
    overlayUpdate();
    for (const listener of layout.after) listener();
    return true;
  }
  // what animates or is in a transition, at this frame's values (porth_html.cpp runs CSS animations and transitions)
  if (htmlTick()) repaint = true;
  if (repaint) {
    shown = htmlRepaint(changedCanvases);
    repaint = false;
    overlayUpdate();
    return true;
  }
  // only canvases in the page were drawn on: only where they are is painted again (nothing, when none was drawn)
  if (changedCanvases.length > 0 && htmlRepaintCanvases(changedCanvases)) {
    overlayUpdate();
    return true;
  }
  return false;
};

// --- transitionend: porth moves only opacity and the transforms, and every other property changes at once, but a page
// may wait for its transition to end (lil-gui's folders do, to free their height). Each inline property changed, once
// laid out, is told ended when its transition would end, timed from the element's transition, on the page's clock

const transitionTimers = new Map();
const endTransitions = () => {
  const list = transitionWatch.changed;
  for (let i = 0; i < list.length; i += 2) {
    const node = list[i], property = cssName(list[i + 1]);
    if (node._porthId === undefined) continue;
    const seconds = htmlTransition(node._porthId, property);
    if (seconds <= 0) continue;
    let timers = transitionTimers.get(node);
    if (timers === undefined) transitionTimers.set(node, timers = new Map());
    // changed again before it ended: it ends when the new one does
    if (timers.has(property)) clearTimeout(timers.get(property));
    timers.set(property, setTimeout(() => {
      timers.delete(property);
      if (timers.size === 0) transitionTimers.delete(node);
      if (node.isConnected) node.dispatchEvent(new DOMEvent('transitionend', { bubbles: true, propertyName: property, elapsedTime: seconds, pseudoElement: '' }));
    }, seconds * 1000));
  }
  list.length = 0;
};

// --- PORTH_DOM_CHECK=1

let lastFull = '', checkFrames = 0, checkChanged = 0, checkParts = 0, checkStyles = 0, checkSame = 0, checkWhole = 0, misses = 0, wrong = 0, reports = 0;
const untracked = new Set();

// an element as a selector names it
const describe = node => {
  if (!node || node.nodeType !== 1) return node ? node.nodeName : '?';
  const id = node._idValue, classes = node.classList._names;
  return `<${node.localName}${id ? `#${id}` : ''}${classes.length > 0 ? `.${classes.join('.')}` : ''}>`;
};
const kindNames = [ '', 'style', 'attributes', 'style+attributes', 'content', 'content+style', 'content+attributes', 'all' ];
const lastMarks = () => recentMarks().map(([ what, node, kind ]) => `${what} ${kindNames[kind]} ${describe(node)}`).join(', ') || 'none';

// where two texts first differ, and the numbered element around that place in the second
const difference = (a, b) => {
  let i = 0;
  while (i < a.length && i < b.length && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  const at = b.lastIndexOf(' data-porth="', i), id = at < 0 ? 0 : parseInt(b.slice(at + 13), 10);
  return `at ${JSON.stringify(`...${b.slice(Math.max(0, i - 80), i)}|${b.slice(i, i + 60)}...`)} (was ${JSON.stringify(`...${a.slice(i, i + 60)}...`)}), in ${describe(nodes.get(id))}`;
};

// where a tag that starts at `at` ends: past its '>', which quoted attribute values may hold
const tagEnd = (text, at) => {
  let quote = 0;
  for (let i = at; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (quote !== 0) { if (c === quote) quote = 0; }
    else if (c === 34 || c === 39) quote = c;
    else if (c === 62) return i + 1;
  }
  return text.length;
};
// [ start, end ] of the content of the element numbered id in a page's text, or null
const contentOf = (text, id) => {
  const at = text.indexOf(` data-porth="${id}"`);
  if (at < 0) return null;
  const open = tagEnd(text, at);
  let depth = 1, i = open;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) return null;
    if (text.charCodeAt(lt + 1) === 47) {
      if (--depth === 0) return [ open, lt ];
      i = tagEnd(text, lt);
      continue;
    }
    let k = lt + 1;
    while (k < text.length && /[A-Za-z0-9-]/.test(text[k])) k++;
    const tag = text.slice(lt + 1, k).toLowerCase();
    i = tagEnd(text, k);
    if (tag === 'style') i = tagEnd(text, text.indexOf('</style', i));
    else if (!voidTags.has(tag)) depth++;
  }
  return null;
};

const report = message => {
  if (reports++ < 40) console.error(`porth: DOM check: ${message}`);
};

/** Compares what the frame writes with the whole page: whether it is wrong (the whole page is laid out then). */
const check = (full, text, parts, inners, styles) => {
  checkFrames++;
  let bad = false;
  if (lastFull !== '' && text === null) {
    if (parts === null) {
      if (full !== lastFull) {
        misses++;
        bad = true;
        report(`the page changed with no mark ${difference(lastFull, full)}; the last marks: ${lastMarks()}`);
      }
    } else {
      checkChanged++;
      // the parts, put in last frame's text in place of what they replace
      let made = lastFull;
      for (let i = 0; i < parts.length; i++) {
        const range = contentOf(made, parts[i]._porthId);
        if (range === null) {
          report(`a part written again is not in last frame's page: ${describe(parts[i])} (${parts[i]._porthId})`);
          bad = true;
          continue;
        }
        if (made.slice(range[0], range[1]) === inners[i]) checkSame++;
        made = made.slice(0, range[0]) + inners[i] + made.slice(range[1]);
      }
      for (let i = 0; i < styled.length; i++) {
        const at = made.indexOf(` data-porth="${styled[i]._porthId}"`);
        if (at < 0) {
          report(`an element whose style was set is not in last frame's page: ${describe(styled[i])} (${styled[i]._porthId})`);
          bad = true;
          continue;
        }
        // its style attribute, which is written last in its tag
        const end = tagEnd(made, at), open = made.slice(at, end - 1), was = open.indexOf(' style="');
        const tag = (was < 0 ? open : open.slice(0, was)) + (styles[i] !== '' ? ` style="${escapeAttribute(styles[i])}"` : '');
        if (tag === open) checkSame++;
        made = made.slice(0, at) + tag + made.slice(end - 1);
      }
      checkParts += parts.length;
      checkStyles += styled.length;
      if (made !== full) {
        wrong++;
        bad = true;
        report(`the parts written again (${parts.map(describe).join(', ')}) and styles set (${styled.map(describe).join(', ')}) do not make the page ${difference(made, full)}; the last marks: ${lastMarks()}`);
      }
    }
  } else if (text !== null) checkWhole++;
  lastFull = full;
  // style properties set with no accessor, which are not drawn: once a second or so
  if (checkFrames % 120 === 1) findUntracked(document.documentElement);
  if (checkFrames % 600 === 0) console.error(`porth: DOM check: ${checkFrames} frames, ${checkWhole} written whole, ${checkChanged} in parts (${checkParts} parts and ${checkStyles} styles, ${checkSame} of them unchanged), ${misses} changes missed, ${wrong} wrong`);
  return bad;
};

const findUntracked = node => {
  if (node.nodeType !== 1) return;
  const style = node._style;
  if (style !== undefined) {
    for (const name in style) {
      if (name === '_v' || name === '_owner' || name === '_text' || name === '_source' || untracked.has(name)) continue;
      untracked.add(name);
      report(`style.${name} set on ${describe(node)} has no accessor: it is not drawn (scripts/gen-style.js lists them)`);
    }
  }
  for (const child of node.childNodes) findUntracked(child);
};

// --- sizes as scripts read them (clientWidth, getBoundingClientRect): as the page was laid out, laid out first once a
// task, as a browser lays out when a script asks after it changed the page

let measured = false;
layout.box = node => {
  if (!measured) {
    measured = true;
    setTimeout(() => { measured = false; }, 0);
    overlayFrame();
  }
  let box = node._porthId ? htmlBox(node._porthId) : null;
  // an element put in the page since then: laid out now, as a browser lays out what a script measures as it mounts
  if (box === null && changes.version !== writtenVersion && node.isConnected) {
    overlayFrame();
    box = node._porthId ? htmlBox(node._porthId) : null;
  }
  // written, laid out, and no box: display: none, or in one, measured as nothing as in a browser
  if (box === null && shown && node._porthId !== undefined && node.isConnected) box = noBox;
  return box;
};
const noBox = new Float64Array(10);

// an element scrolled: the page is told, and laid out again by the next frame
let scrolled = false;
layout.scroll = (node, x, y) => {
  if (!node._porthId) return;
  htmlScroll(node._porthId, x, y);
  scrolled = true;
};

// (laid out first, as for its box)
layout.computed = node => layout.box(node) === null ? null : htmlComputed(node._porthId);

// --- the pointer

let hovered = null, hoveredCursor = '';

const chain = node => {
  const out = [];
  for (let n = node; n; n = n.parentNode) out.push(n);
  return out;
};

const pointerInit = (x, y, related) => ({ bubbles: true, cancelable: true, clientX: x, clientY: y, pageX: x, pageY: y, x, y, relatedTarget: related, pointerId: 1, pointerType: 'mouse', isPrimary: true });

// the over, out, enter and leave events of the pointer moving from one element to another
const moveHover = (to, x, y, Event) => {
  if (to === hovered) return;
  const from = hovered;
  hovered = to;
  if (from) {
    from.dispatchEvent(new Event('pointerout', pointerInit(x, y, to)));
    from.dispatchEvent(new Event('mouseout', pointerInit(x, y, to)));
  }
  const left = from ? chain(from) : [], entered = to ? chain(to) : [];
  for (const node of left) {
    if (entered.includes(node)) break;
    node.dispatchEvent(new Event('pointerleave', { ...pointerInit(x, y, to), bubbles: false }));
    node.dispatchEvent(new Event('mouseleave', { ...pointerInit(x, y, to), bubbles: false }));
  }
  if (to) {
    to.dispatchEvent(new Event('pointerover', pointerInit(x, y, from)));
    to.dispatchEvent(new Event('mouseover', pointerInit(x, y, from)));
  }
  for (let i = entered.length - 1; i >= 0; i--) {
    const node = entered[i];
    if (left.includes(node)) continue;
    node.dispatchEvent(new Event('pointerenter', { ...pointerInit(x, y, from), bubbles: false }));
    node.dispatchEvent(new Event('mouseenter', { ...pointerInit(x, y, from), bubbles: false }));
  }
};

/** The element under a point in CSS pixels that takes the pointer there, or null for the canvas. Moves the hover with it. */
export const overlayTarget = (x, y, Event) => {
  if (!shown) {
    if (hovered) moveHover(null, x, y, Event);
    return null;
  }
  const hit = htmlHit(x, y);
  if (hit & 1) repaint = true;
  const target = hit >= 2 ? nodes.get(hit >> 1) ?? null : null;
  if (Event) {
    moveHover(target, x, y, Event);
    // the hit is what sets the cursor: asked for once here, not each frame
    hoveredCursor = target ? htmlCursor() : '';
  }
  return target;
};

/** The CSS cursor over the element last hit, '' over the canvas. */
export const overlayCursor = () => hovered ? hoveredCursor : '';
