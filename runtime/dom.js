// the slice of the DOM that rendering code touches: elements, events with bubbling, document and window
import { decodeImageBytes, screenScale, setPointerLock, setFullscreen, safeArea, touchPrimary } from './native.js';
import { readUrl } from './resources.js';

// --- events

export class DOMEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
    this.cancelable = !!init.cancelable;
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
    this.timeStamp = performance.now();
    this.isTrusted = true;
    this._stopped = false;
    for (const key in init) if (!(key in this)) this[key] = init[key];
  }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this._stopped = true; }
  stopImmediatePropagation() { this._stopped = true; }
}

export class DOMEventTarget {
  constructor() {
    this._listeners = new Map();
  }
  addEventListener(type, listener, options) {
    if (!listener) return;
    let list = this._listeners.get(type);
    if (!list) this._listeners.set(type, list = []);
    if (list.some(x => x.listener === listener)) return;
    list.push({ listener, once: typeof options === 'object' && options !== null && !!options.once });
  }
  removeEventListener(type, listener) {
    const list = this._listeners.get(type);
    if (!list) return;
    const i = list.findIndex(x => x.listener === listener);
    if (i !== -1) list.splice(i, 1);
  }
  _invoke(event, thisArg) {
    event.currentTarget = thisArg;
    // image.onload = ... style handlers
    const handler = thisArg['on' + event.type];
    if (typeof handler === 'function') this._call(handler, thisArg, event);
    const list = this._listeners.get(event.type);
    if (!list || list.length === 0 || event._stopped) return;
    for (const entry of list.slice()) {
      if (entry.once) this.removeEventListener(event.type, entry.listener);
      if (typeof entry.listener === 'function') this._call(entry.listener, thisArg, event);
        else this._call(entry.listener.handleEvent, entry.listener, event);
      if (event._stopped) return;
    }
  }
  // a listener that throws is reported and the rest still run, as in a browser: one handler's bug
  // doesn't take the dispatch, or whoever dispatched, down with it
  _call(listener, thisArg, event) {
    try {
      listener.call(thisArg, event);
    } catch (err) {
      console.error(`Uncaught (in a ${event.type} listener)`, err);
    }
  }
  // target, its ancestors, then document and window
  dispatchEvent(event) {
    event.target = this;
    const path = [ this ];
    if (event.bubbles) {
      for (let node = this.parentNode; node; node = node.parentNode) path.push(node);
      if (this !== document && !path.includes(document) && this !== windowTarget) path.push(document);
      if (this !== windowTarget) path.push(windowTarget);
    }
    for (const node of path) {
      node._invoke(event, node === windowTarget ? globalThis : node);
      if (event._stopped) break;
    }
    return !event.defaultPrevented;
  }
}

const windowTarget = new DOMEventTarget();

// --- elements

export class DOMNode extends DOMEventTarget {
  constructor(nodeName) {
    super();
    this.nodeName = nodeName;
    this.parentNode = null;
    this.childNodes = [];
  }
  get children() { return this.childNodes; }
  get parentElement() { return this.parentNode; }
  get ownerDocument() { return document; }
  get firstChild() { return this.childNodes[0] ?? null; }
  appendChild(node) {
    node.parentNode?.removeChild(node);
    this.childNodes.push(node);
    node.parentNode = this;
    return node;
  }
  append(...nodes) { for (const node of nodes) if (typeof node === 'object') this.appendChild(node); }
  insertBefore(node, ref) {
    if (!ref) return this.appendChild(node);
    node.parentNode?.removeChild(node);
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i !== -1) this.childNodes.splice(i, 1);
    node.parentNode = null;
    return node;
  }
  remove() { this.parentNode?.removeChild(this); }
  contains(node) {
    for (let x = node; x; x = x.parentNode) if (x === this) return true;
    return false;
  }
  get isConnected() { return document.contains(this); }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get nextSibling() {
    const list = this.parentNode?.childNodes;
    return list ? list[list.indexOf(this) + 1] ?? null : null;
  }
  get previousSibling() {
    const list = this.parentNode?.childNodes;
    return list ? list[list.indexOf(this) - 1] ?? null : null;
  }
  prepend(...nodes) { for (const node of nodes.reverse()) if (typeof node === 'object') this.insertBefore(node, this.childNodes[0]); }
  replaceChildren(...nodes) {
    for (const child of this.childNodes.slice()) this.removeChild(child);
    this.append(...nodes);
  }
  hasChildNodes() { return this.childNodes.length > 0; }
  cloneNode() { return document.createElement(this.localName ?? 'div'); }
  getRootNode() { return document; }
  // depth-first search below this node
  _find(node, predicate) {
    for (const child of node.childNodes) {
      if (predicate(child)) return child;
      const found = this._find(child, predicate);
      if (found) return found;
    }
    return null;
  }
  querySelector(selector) { return this._find(this, x => matchesSelector(x, selector)); }
  querySelectorAll(selector) {
    const out = [];
    this._find(this, x => { if (matchesSelector(x, selector)) out.push(x); return false; });
    return out;
  }
  getElementsByTagName(name) { return this.querySelectorAll(name); }
  getElementsByClassName(name) { return this.querySelectorAll('.' + name); }
}

// simple selectors only: tag, #id, .class, [attr], [attr="value"], and comma lists of those
const matchesSelector = (node, selector) => {
  if (!node.tagName) return false;
  for (const part of String(selector).split(',')) {
    const one = part.trim().split(/\s+/).pop();
    if (one === '*') return true;
    let ok = true;
    for (const [ token ] of one.matchAll(/[#.]?[\w-]+|\[[^\]]+\]/g)) {
      if (token[0] === '#') ok &&= node.id === token.slice(1);
      else if (token[0] === '.') ok &&= node._classes.has(token.slice(1)) || node.className.split(/\s+/).includes(token.slice(1));
      else if (token[0] === '[') {
        const [ name, value ] = token.slice(1, -1).split('=');
        ok &&= value === undefined ? node.hasAttribute(name) : node.getAttribute(name) === value.replace(/^["']|["']$/g, '');
      } else ok &&= node.tagName === token.toUpperCase();
    }
    if (ok) return true;
  }
  return false;
};

// element.style: properties are plain fields, nothing lays out from them
class CSSStyleDeclaration {
  setProperty(name, value) { this[name] = String(value); }
  getPropertyValue(name) { return this[name] ?? ''; }
  removeProperty(name) {
    const old = this[name] ?? '';
    delete this[name];
    return old;
  }
}

export class HTMLElement extends DOMNode {
  constructor(tagName) {
    super(tagName.toUpperCase());
    this.tagName = tagName.toUpperCase();
    this.localName = tagName.toLowerCase();
    this.id = '';
    this.className = '';
    this.style = new CSSStyleDeclaration();
    this.dataset = {};
    this.textContent = '';
    this.innerHTML = '';
    this.tabIndex = -1;
    this._attributes = new Map();
    this._classes = new Set();
    this.classList = {
      add: (...names) => { for (const name of names) this._classes.add(name); },
      remove: (...names) => { for (const name of names) this._classes.delete(name); },
      contains: name => this._classes.has(name),
      toggle: name => this._classes.has(name) ? (this._classes.delete(name), false) : (this._classes.add(name), true),
    };
  }
  setAttribute(name, value) {
    this._attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }
  getAttribute(name) { return this._attributes.get(name) ?? null; }
  hasAttribute(name) { return this._attributes.has(name); }
  removeAttribute(name) { this._attributes.delete(name); }
  focus() { document.activeElement = this; }
  blur() { if (document.activeElement === this) document.activeElement = document.body; }
  setPointerCapture(pointerId) { pointerCapture.target = this; }
  releasePointerCapture(pointerId) { if (pointerCapture.target === this) pointerCapture.target = null; }
  hasPointerCapture(pointerId) { return pointerCapture.target === this; }
  // a refusal is heard as pointerlockerror, not a rejection: one left uncaught, as pages leave this, ends a porffor program
  requestPointerLock() {
    return lockPointer(this) ? Promise.resolve() : new Promise(() => {});
  }
  // the window is what goes fullscreen: the element is who document.fullscreenElement names
  // resolved once the window has changed, so the page can read its new size; a refusal is heard as fullscreenerror
  // only, as a locked pointer's is
  requestFullscreen() {
    return new Promise(resolve => {
      if (document.fullscreenElement !== null) {
        setTimeout(() => {
          setFullscreenElement(this);
          resolve();
        }, 0);
      } else if (setFullscreen(true)) {
        fullscreenAsker?.resolve();
        fullscreenAsker = { element: this, resolve };
      } else {
        setTimeout(() => this.dispatchEvent(new DOMEvent('fullscreenerror', { bubbles: true })), 0);
      }
    });
  }
  matches(selector) { return matchesSelector(this, selector); }
  closest(selector) {
    for (let x = this; x; x = x.parentNode) if (matchesSelector(x, selector)) return x;
    return null;
  }
  click() { this.dispatchEvent(new DOMEvent('click', { bubbles: true, cancelable: true })); }
  scrollIntoView() {}
  checkVisibility() { return this.isConnected; }
  animate() { return { cancel() {}, finish() {}, play() {}, pause() {}, finished: Promise.resolve(), addEventListener() {} }; }
  getAnimations() { return []; }
  insertAdjacentElement(position, element) { return this.appendChild(element); }
  insertAdjacentHTML() {}
  // <video>: nothing plays, and no format claims to
  canPlayType() { return ''; }
  play() { return Promise.resolve(); }
  pause() {}
  load() {}
  get clientWidth() { return this._cssWidth(); }
  get clientHeight() { return this._cssHeight(); }
  get offsetWidth() { return this._cssWidth(); }
  get offsetHeight() { return this._cssHeight(); }
  get offsetLeft() { return 0; }
  get offsetTop() { return 0; }
  _cssWidth() { return globalThis.innerWidth; }
  _cssHeight() { return globalThis.innerHeight; }
  getBoundingClientRect() {
    const width = this._cssWidth(), height = this._cssHeight();
    return { x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height };
  }
}

// which element a pointer is captured by, if any
export const pointerCapture = { target: null };

/** Locks the pointer to an element, or frees it with null: the window hides it and reports its motion only. */
export const lockPointer = element => {
  if (document.pointerLockElement === element) return true;
  // no window yet, or one that cannot: the page hears it failed, and keeps its pointer
  const ok = setPointerLock(element !== null) || element === null;
  if (ok) document.pointerLockElement = element;
  // in a task of its own, as a browser's is
  setTimeout(() => document.dispatchEvent(new DOMEvent(ok ? 'pointerlockchange' : 'pointerlockerror')), 0);
  return ok;
};

// the request the window has yet to act on: { element, resolve }
let fullscreenAsker = null;
const setFullscreenElement = element => {
  const was = document.fullscreenElement;
  if (element === was) return;
  document.fullscreenElement = element;
  (element ?? was).dispatchEvent(new DOMEvent('fullscreenchange', { bubbles: true }));
};
/** The window entered or left fullscreen, asked by an element or by the person at the keyboard. */
export const windowFullscreen = on => {
  const asker = fullscreenAsker;
  fullscreenAsker = null;
  setFullscreenElement(on ? asker?.element ?? document.documentElement : null);
  asker?.resolve();
};

// elements another module makes, by tag: audio by the audio module
export const elementFactories = {};

// canvas contexts are registered by type: webgl2 by the webgl module, 2d by canvas2d
export const contextFactories = {};

export class HTMLCanvasElement extends HTMLElement {
  constructor() {
    super('canvas');
    this.width = 300;
    this.height = 150;
    this._context = null;
    this._contextType = null;
  }
  getContext(type, attributes) {
    if (this._context !== null) return this._contextType === type ? this._context : null;
    const factory = contextFactories[type];
    if (!factory) return null;
    const context = factory(this, attributes ?? {});
    if (context === null) return null;
    this._context = context;
    this._contextType = type;
    return context;
  }
  // the window's canvas fills it; others report their buffer size in css pixels
  _cssWidth() { return this._surface ? globalThis.innerWidth : this.width / devicePixelRatio; }
  _cssHeight() { return this._surface ? globalThis.innerHeight : this.height / devicePixelRatio; }
  // what a texture upload or drawImage reads: a 2d canvas's drawing, as straight rgba
  get _pixels() { return this._contextType === '2d' ? this._context._readPixels() : null; }
  toDataURL() { return 'data:,'; }
  toBlob(callback) { setTimeout(() => callback(null), 0); }
}

export class HTMLImageElement extends HTMLElement {
  constructor(width, height) {
    super('img');
    this.width = width ?? 0;
    this.height = height ?? 0;
    this.naturalWidth = 0;
    this.naturalHeight = 0;
    this.complete = false;
    this.crossOrigin = null;
    this.decoding = 'auto';
    this._src = '';
    this._pixels = null;
  }
  get src() { return this._src; }
  // decode after the current task, then fire load or error like a browser
  set src(url) {
    this._src = url;
    this.complete = false;
    setTimeout(() => this._load(), 0);
  }
  async _load() {
    const src = this._src, bytes = await readUrl(src);
    // a newer src took over while this one was read
    if (src !== this._src) return;
    const image = bytes === null ? null : decodeImageBytes(bytes);
    this.complete = true;
    if (image === null) {
      this.dispatchEvent(new DOMEvent('error'));
      return;
    }
    this.naturalWidth = this.width = image.width;
    this.naturalHeight = this.height = image.height;
    this._pixels = image.pixels;
    this.dispatchEvent(new DOMEvent('load'));
  }
  decode() {
    return new Promise((resolve, reject) => {
      if (this.complete) return this._pixels ? resolve() : reject(new Error('image failed to load'));
      this.addEventListener('load', () => resolve(), { once: true });
      this.addEventListener('error', () => reject(new Error('image failed to load')), { once: true });
    });
  }
}

// --- document

class Document extends DOMNode {
  constructor() {
    super('#document');
    this.title = '';
    this.hidden = false;
    this.visibilityState = 'visible';
    this.readyState = 'complete';
    this.baseURI = `file://${process.cwd()}/`;
    this.documentElement = new HTMLElement('html');
    this.head = new HTMLElement('head');
    this.body = new HTMLElement('body');
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
    this.pointerLockElement = null;
    this.fullscreenElement = null;
    this.fullscreenEnabled = true;
    this._focused = true;
  }
  hasFocus() { return this._focused; }
  exitFullscreen() {
    setFullscreen(false);
    return Promise.resolve();
  }
  exitPointerLock() { lockPointer(null); }
  get defaultView() { return globalThis; }
  createElement(tagName) {
    const tag = String(tagName).toLowerCase();
    if (tag === 'canvas') return new HTMLCanvasElement();
    if (tag === 'img') return new HTMLImageElement();
    if (elementFactories[tag]) return elementFactories[tag]();
    return new HTMLElement(tag);
  }
  createElementNS(namespace, tagName) { return this.createElement(tagName); }
  createTextNode(text) {
    const node = new DOMNode('#text');
    node.textContent = String(text);
    return node;
  }
  // a page's static markup isn't here, so asking for an id makes that element in <body>
  getElementById(id) {
    const found = this._find(this, x => x.id === id);
    if (found) return found;
    const element = new HTMLElement('div');
    element.id = id;
    this.body.appendChild(element);
    return element;
  }
  querySelector(selector) {
    return /^#[\w-]+$/.test(selector) ? this.getElementById(selector.slice(1)) : super.querySelector(selector);
  }
}

export const document = new Document();

// --- window: globalThis plays it, like in a browser

const initialSize = (process.env.PORTH_WINDOW_SIZE ?? '1280x800').split('x').map(Number);

// direct globalThis.x writes: porffor binds free reads of x to those, and Object.assign would miss them
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.document = document;
globalThis.innerWidth = initialSize[0];
globalThis.innerHeight = initialSize[1];
globalThis.outerWidth = initialSize[0];
globalThis.outerHeight = initialSize[1];
globalThis.devicePixelRatio = screenScale();
globalThis.screen = { width: initialSize[0], height: initialSize[1], availWidth: initialSize[0], availHeight: initialSize[1] };
// PORTH_URL=http://localhost:2567/?name=x stands in for the address bar: pages read their server and options from it
const pageUrl = /^([a-z]+:)\/\/([^/:?#]*)(?::(\d+))?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(process.env.PORTH_URL ?? '');
globalThis.location = pageUrl ? {
  href: process.env.PORTH_URL, protocol: pageUrl[1], host: pageUrl[3] ? `${pageUrl[2]}:${pageUrl[3]}` : pageUrl[2], hostname: pageUrl[2],
  port: pageUrl[3] ?? '', origin: `${pageUrl[1]}//${pageUrl[3] ? `${pageUrl[2]}:${pageUrl[3]}` : pageUrl[2]}`, pathname: pageUrl[4] || '/',
  search: pageUrl[5] ?? '', hash: pageUrl[6] ?? '', reload() {}, assign() {}, replace() {},
} : { href: document.baseURI, protocol: 'file:', host: '', hostname: '', port: '', origin: 'null', pathname: process.cwd() + '/', search: '', hash: '', reload() {}, assign() {}, replace() {} };
globalThis.addEventListener = (type, listener, options) => windowTarget.addEventListener(type, listener, options);
globalThis.removeEventListener = (type, listener) => windowTarget.removeEventListener(type, listener);
globalThis.dispatchEvent = event => windowTarget.dispatchEvent(event);
// the element's own style, nothing inherited or laid out. What cssText declares is read too, with the four-sided
// shorthands spelled out and env(safe-area-inset-*) resolved: how a page measures the notch
const sides = [ 'Top', 'Right', 'Bottom', 'Left' ];
globalThis.getComputedStyle = element => {
  const style = element.style, text = style.cssText;
  if (typeof text !== 'string' || text === '') return style;
  const insets = text.includes('env(') ? safeArea() : null;
  const computed = new CSSStyleDeclaration();
  for (const name in style) computed[name] = style[name];
  for (const declaration of text.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const name = declaration.slice(0, colon).trim().replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    let value = declaration.slice(colon + 1).trim();
    if (insets) value = value.replace(/env\(\s*safe-area-inset-(top|right|bottom|left)[^)]*\)/g, (_, side) => `${insets[[ 'top', 'right', 'bottom', 'left' ].indexOf(side)]}px`);
    computed[name] = value;
    if (name === 'padding' || name === 'margin') {
      const parts = value.split(/\s+/);
      for (let i = 0; i < 4; i++) computed[name + sides[i]] = parts[i] ?? parts[i - 2] ?? parts[0];
    }
  }
  return computed;
};

// media queries over what is known here: the window's size and shape, and how the device is pointed at
const mediaLength = text => parseFloat(text) * (/r?em$/.test(text) ? 16 : 1);
const mediaFeature = (name, value) => {
  const touch = touchPrimary();
  switch (name) {
    case 'pointer': case 'any-pointer': return value === (touch ? 'coarse' : 'fine');
    case 'hover': case 'any-hover': return value === (touch ? 'none' : 'hover');
    case 'orientation': return value === (innerHeight >= innerWidth ? 'portrait' : 'landscape');
    case 'min-width': return innerWidth >= mediaLength(value);
    case 'max-width': return innerWidth <= mediaLength(value);
    case 'min-height': return innerHeight >= mediaLength(value);
    case 'max-height': return innerHeight <= mediaLength(value);
    case 'prefers-color-scheme': return value === 'light';
    case 'prefers-reduced-motion': return value === 'no-preference';
  }
  return false;
};
const mediaMatches = query => query.toLowerCase().split(',').some(alternative => alternative.split(/\s+and\s+/).every(term => {
  term = term.trim();
  if (term === 'all' || term === 'screen' || term === 'only screen') return true;
  const feature = /^\(\s*([a-z-]+)\s*:\s*([^)]+?)\s*\)$/.exec(term);
  return feature !== null && mediaFeature(feature[1], feature[2]);
}));
// `matches` is read live; listeners are never told of a change
globalThis.matchMedia = query => ({
  get matches() { return mediaMatches(query); },
  media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
});
globalThis.HTMLElement = HTMLElement;
globalThis.HTMLCanvasElement = HTMLCanvasElement;
globalThis.HTMLImageElement = HTMLImageElement;
globalThis.Image = HTMLImageElement;
