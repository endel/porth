// The page's elements, drawn. platform/porth_html.cpp lays the DOM out with litehtml and paints it into an overlay the
// window shows over the canvas. Each frame the document is written out as HTML, every element numbered (data-porth),
// with the styles scripts set on elements written into their style attributes; it is laid out and painted again only
// when that text, or the window, changed. The window's own canvas is under the overlay: it is written as a hole
// (src="porth-window"), which clears what was painted before it there, the page's background, and leaves what comes
// after it, the HUD, over it, as a browser paints them. CSS animations
// and transitions run in porth_html.cpp, which is asked each frame for their values (htmlTick).
//
// Pointer events go to the element under the pointer when one paints there or is there to be pressed (a button, a
// link, an input, an image, or anything with a background or a cursor of its own), and to the canvas otherwise: a
// page's full-window container, transparent, does not take the canvas's clicks. litehtml knows no pointer-events.
import { htmlRender, htmlRepaint, htmlRepaintCanvases, htmlTick, htmlBox, htmlData, htmlHit, htmlCursor, overlayUpdate } from './native.js';
import { voidTags, escapeText, escapeAttribute, styleField, layout } from './dom.js';

const skipped = new Set([ 'script', 'template', 'noscript', 'iframe', 'video', 'audio', 'object' ]);

// a style field's CSS name: a page's few properties, each worked out once (this runs for every one, every frame)
const kebabs = new Map();
const kebab = name => {
  let out = kebabs.get(name);
  if (out === undefined) kebabs.set(name, out = name.startsWith('--') ? name : name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()));
  return out;
};

// a cssText's declarations as [name, field, value], parsed once per text (kept for the last few hundred texts)
const parsedStyles = new Map();
const declarations = text => {
  let out = parsedStyles.get(text);
  if (out !== undefined) return out;
  out = [];
  for (const declaration of text.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const name = declaration.slice(0, colon).trim();
    if (name !== '') out.push([ name, styleField(name), declaration.slice(colon + 1).trim() ]);
  }
  if (parsedStyles.size >= 512) parsedStyles.clear();
  parsedStyles.set(text, out);
  return out;
};

// the nodes the last text numbered: data-porth="n" is nodes.get(n). A node keeps its number for as long as it lives, so
// that a change to one part of the page leaves the rest of its text as it was, and porth_html.cpp makes only that part
// again
const nodes = new Map();
let lastId = 0;
const number = node => {
  const id = node._porthId ??= ++lastId;
  nodes.set(id, node);
  return id;
};
// the drawing count (canvas2d.js's _version) of each canvas in it, to repaint only those when only they changed
// the 2d canvases in the page and their versions as written this frame, as [id, version] pairs
let canvasVersions = [];

// an element's style: what cssText holds, unless a field (what scripts set since) names the same property, then the fields
const styleText = style => {
  let out = '';
  const text = style.cssText;
  if (typeof text === 'string' && text !== '') {
    for (const [ name, field, value ] of declarations(text)) if (!(field in style)) out += `${name}:${value};`;
  }
  for (const name in style) {
    if (name === 'cssText') continue;
    const value = style[name];
    if ((typeof value === 'string' && value !== '') || typeof value === 'number') out += `${kebab(name)}:${value};`;
  }
  return out;
};

// a canvas is an image of its pixels (porth_html.cpp makes it an image element that keeps its tag, so rules for canvas
// apply), at the size CSS gives it: the 2d ones, and the window's as a hole (WebGL's others are not drawn)
const canvasImage = canvas => {
  const context = canvas._context;
  const window = canvas._surface === true;
  if (!window && (!context || canvas._contextType !== '2d' || !context._id)) return '';
  const id = number(canvas);
  if (!window) canvasVersions.push(context._id, context._version);
  const style = styleText(canvas.style);
  // its pixel size is its natural size, given as attributes so that a stylesheet's rule sizing it wins, as for a
  // canvas in a browser (an inline size would override the rule)
  let attributes = ` width="${canvas.width}" height="${canvas.height}"`;
  for (const name of canvas.getAttributeNames()) if (name !== 'style' && name !== 'width' && name !== 'height') attributes += ` ${name}="${escapeAttribute(String(canvas.getAttribute(name)))}"`;
  return `<canvas data-porth="${id}" src="${window ? 'porth-window' : `porth-canvas:${context._id}`}"${attributes}${style ? ` style="${escapeAttribute(style)}"` : ''}></canvas>`;
};

// a long data: URL (a picture a script made, canvas.toDataURL's) given to porth_html.cpp once and written as
// porth-data:id, not as the many kilobytes of its text in the page each frame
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
  if (node.nodeType === 3) return escapeText(node.data);
  if (node.nodeType === 9 || node.nodeType === 11) return writeChildren(node);
  if (node.nodeType !== 1) return '';
  const tag = node.localName;
  if (skipped.has(tag)) return '';
  if (tag === 'canvas') return canvasImage(node);
  if (tag === 'style') {
    let css = '';
    for (const child of node.childNodes) if (child.nodeType === 3) css += child.data;
    return `<style>${css}</style>`;
  }
  const id = number(node);
  let out = `<${tag} data-porth="${id}"`;
  for (const name of node.getAttributeNames()) {
    if (name === 'style' || name === 'data-porth') continue;
    const value = node.getAttribute(name);
    if (value !== null) out += ` ${name}="${escapeAttribute(attributeValue(name, String(value)))}"`;
  }
  const style = styleText(node.style);
  if (style !== '') out += ` style="${escapeAttribute(style)}"`;
  out += '>';
  if (voidTags.has(tag)) return out;
  return `${out}${writeChildren(node)}</${tag}>`;
};

const writeChildren = node => {
  let out = '';
  for (const child of node.childNodes) out += write(child);
  return out;
};

// whether the body holds anything to draw: a page that is only its canvas leaves the overlay alone, and costs nothing
const drawable = node => {
  for (const child of node.childNodes) {
    if (child.nodeType === 3 && child.data.trim() !== '') return true;
    if (child.nodeType !== 1) continue;
    const tag = child.localName;
    if (skipped.has(tag) || tag === 'style' || tag === 'link') continue;
    if (tag === 'canvas' ? !child._surface && child._contextType === '2d' : true) return true;
  }
  return false;
};

let lastText = '', lastWidth = 0, lastHeight = 0, lastScale = 0;
// each canvas's version when the page was last painted
const paintedVersions = new Map();

// PORTH_DEBUG: how long writing the page out takes, and where its text last changed, once a second
const debug = !!process.env.PORTH_DEBUG;
let debugSince = 0, debugWrites = 0, debugWriting = 0, debugChange = '';
const changedAt = (a, b) => {
  let i = 0;
  while (i < a.length && i < b.length && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return `...${b.slice(Math.max(0, i - 80), i + 60)}...`;
};
let shown = false, repaint = false;

/** Lays out and paints the page's elements again where they changed: the frame loop calls it before each frame is
 * shown. Whether the overlay changed. */
export const overlayFrame = () => {
  if (!shown && !drawable(document.body)) {
    if (lastText === '') return false;
    lastText = '';
    overlayUpdate();
    return true;
  }
  nodes.clear();
  canvasVersions = [];
  const writeAt = debug ? performance.now() : 0;
  const text = '<!DOCTYPE html>' + write(document.documentElement);
  if (debug) {
    const now = performance.now();
    debugWriting += now - writeAt;
    debugWrites++;
    if (text !== lastText && lastText !== '') debugChange = changedAt(lastText, text);
    if (now - debugSince > 1000) {
      console.error(`porth: page written ${debugWrites} times, ${text.length} characters, ${(debugWriting / debugWrites).toFixed(2)} ms each${debugChange ? `; it last changed at ${JSON.stringify(debugChange)}` : ''}`);
      debugSince = now;
      debugWrites = 0;
      debugWriting = 0;
      debugChange = '';
    }
  }
  // the canvases drawn on since: only where they are is painted again
  let changed = [];
  for (let i = 0; i < canvasVersions.length; i += 2) {
    const id = canvasVersions[i], version = canvasVersions[i + 1];
    if (paintedVersions.get(id) !== version) {
      changed.push(id);
      paintedVersions.set(id, version);
    }
  }
  const changedCanvases = new Int32Array(changed);
  const width = globalThis.innerWidth, height = globalThis.innerHeight, scale = globalThis.devicePixelRatio;
  if (text !== lastText || width !== lastWidth || height !== lastHeight || scale !== lastScale) {
    lastText = text;
    lastWidth = width;
    lastHeight = height;
    lastScale = scale;
    shown = htmlRender(text, width, height, scale);
    repaint = false;
    overlayUpdate();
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

// --- sizes as scripts read them (clientWidth, getBoundingClientRect): as the page was laid out, laid out first once a
// task, as a browser lays out when a script asks after it changed the page

let measured = false;
layout.box = node => {
  if (!measured) {
    measured = true;
    setTimeout(() => { measured = false; }, 0);
    overlayFrame();
  }
  return node._porthId ? htmlBox(node._porthId) : null;
};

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
