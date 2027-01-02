// the slice of the DOM that rendering code touches: elements, events with bubbling, document and window
import { handlerOf } from './handlers.js';
import { decodeImageBytes, encodePng, pngUrl, screenScale, setPointerLock, setFullscreen, safeArea, touchPrimary } from './native.js';
import { readUrl, fileUrlPath } from './resources.js';
import { touch, ATTRS, CONTENT, transitionWatch } from './dom-changes.js';
import { CSSStyleDeclaration } from './style.js';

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
    // made on the first listener: most nodes never get one
    this._listeners = null;
  }
  addEventListener(type, listener, options) {
    if (!listener) return;
    if (this._listeners === null) this._listeners = new Map();
    let list = this._listeners.get(type);
    if (!list) this._listeners.set(type, list = []);
    if (list.some(x => x.listener === listener)) return;
    if (type === 'transitionend') transitionWatch.on = true;
    list.push({ listener, once: typeof options === 'object' && options !== null && !!options.once });
  }
  removeEventListener(type, listener) {
    const list = this._listeners?.get(type);
    if (!list) return;
    const i = list.findIndex(x => x.listener === listener);
    if (i !== -1) list.splice(i, 1);
  }
  _invoke(event, thisArg) {
    event.currentTarget = thisArg;
    // image.onload = ... style handlers
    const handler = handlerOf(thisArg, event.type);
    if (typeof handler === 'function') this._call(handler, thisArg, event);
    const list = this._listeners?.get(event.type);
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
    // a click does what its element does (a checkbox toggles, a label clicks its control), unless a listener cancels it:
    // a checkbox is toggled before the listeners hear the click, and back if they cancel it, as in a browser
    const activated = event.type === 'click' ? activationTarget(path, event.bubbles) : null;
    const undo = activated === null ? null : activated._preActivate();
    for (const node of path) {
      node._invoke(event, node === windowTarget ? globalThis : node);
      if (event._stopped) break;
    }
    if (activated !== null) {
      if (event.defaultPrevented) activated._cancelActivation(undo);
      else activated._activate(event, undo);
    }
    return !event.defaultPrevented;
  }
}

const windowTarget = new DOMEventTarget();
/** Whether an event of the type sent to the window would be heard: by a listener, or by an on<type> handler. */
export const windowHears = type => typeof handlerOf(globalThis, type) === 'function' || (windowTarget._listeners?.get(type)?.length ?? 0) > 0;

// the element whose activation a click runs: its target's own, else (when it bubbles) its nearest ancestor's
const activationTarget = (path, bubbles) => {
  const count = bubbles ? path.length : 1;
  for (let i = 0; i < count; i++) {
    const node = path[i];
    if (node._activates !== undefined && node._activates()) return node;
  }
  return null;
};

// --- nodes

// a <link rel=stylesheet> added by a script (a bundler's lazy chunks wait on its load event): its sheet becomes a
// <style>, unless the build put that file in the page already
const linked = link => {
  if (link._linked || !/\bstylesheet\b/i.test(link.getAttribute('rel') ?? '')) return;
  const href = link.getAttribute('href');
  if (!href) return;
  link._linked = true;
  const done = ok => setTimeout(() => link.dispatchEvent(new DOMEvent(ok ? 'load' : 'error')), 0);
  let file = href;
  try { file = new URL(href, globalThis.location?.href).pathname; } catch {}
  for (const style of document.head.childNodes) if (style.localName === 'style' && style.getAttribute('data-href') === file) return done(true);
  const add = css => {
    const style = document.createElement('style');
    style.setAttribute('data-href', file);
    style.textContent = css;
    document.head.appendChild(style);
    done(true);
  };
  let bytes = null;
  try { bytes = readUrl(file); } catch {}
  if (bytes !== null) return Promise.resolve(bytes).then(x => x === null ? done(false) : add(new TextDecoder().decode(x)), () => done(false));
  globalThis.__porth_fetch(href).then(res => res.ok ? res.text().then(add) : done(false)).catch(() => done(false));
};

export class DOMNode extends DOMEventTarget {
  constructor(nodeName, nodeType) {
    super();
    this.nodeName = nodeName;
    // 1 element, 3 text, 8 comment, 9 document, 11 fragment
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
    // the kinds of change marked on it since the overlay last wrote the page (runtime/dom-changes.js)
    this._dirty = 0;
  }
  // the child list itself when it holds elements only, as it mostly does
  get children() {
    const nodes = this.childNodes;
    for (let i = 0; i < nodes.length; i++) if (nodes[i].nodeType !== 1) return nodes.filter(x => x.nodeType === 1);
    return nodes;
  }
  get childElementCount() { return this.children.length; }
  get parentElement() {
    const parent = this.parentNode;
    return parent !== null && parent.nodeType === 1 ? parent : null;
  }
  get ownerDocument() { return document; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get firstElementChild() { return this.childNodes.find(x => x.nodeType === 1) ?? null; }
  get lastElementChild() { return this.childNodes.findLast(x => x.nodeType === 1) ?? null; }
  get nextSibling() {
    const list = this.parentNode?.childNodes;
    return list ? list[list.indexOf(this) + 1] ?? null : null;
  }
  get previousSibling() {
    const list = this.parentNode?.childNodes;
    return list ? list[list.indexOf(this) - 1] ?? null : null;
  }
  get nextElementSibling() {
    for (let x = this.nextSibling; x !== null; x = x.nextSibling) if (x.nodeType === 1) return x;
    return null;
  }
  get previousElementSibling() {
    for (let x = this.previousSibling; x !== null; x = x.previousSibling) if (x.nodeType === 1) return x;
    return null;
  }
  // a fragment gives its children instead of itself
  appendChild(node) {
    if (node.nodeType === 11) {
      for (const child of node.childNodes.slice()) this.appendChild(child);
      return node;
    }
    node.parentNode?.removeChild(node);
    this.childNodes.push(node);
    node.parentNode = this;
    touch(this, CONTENT, 'appendChild');
    if (node.localName === 'link') linked(node);
    return node;
  }
  insertBefore(node, ref) {
    if (!ref) return this.appendChild(node);
    if (node.nodeType === 11) {
      for (const child of node.childNodes.slice()) this.insertBefore(child, ref);
      return node;
    }
    node.parentNode?.removeChild(node);
    const i = this.childNodes.indexOf(ref);
    if (i === -1) this.childNodes.push(node);
      else this.childNodes.splice(i, 0, node);
    node.parentNode = this;
    touch(this, CONTENT, 'insertBefore');
    if (node.localName === 'link') linked(node);
    return node;
  }
  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i !== -1) {
      this.childNodes.splice(i, 1);
      touch(this, CONTENT, 'removeChild');
    }
    node.parentNode = null;
    return node;
  }
  replaceChild(node, old) {
    this.insertBefore(node, old);
    return this.removeChild(old);
  }
  remove() { this.parentNode?.removeChild(this); }
  append(...nodes) { for (const node of nodes) this.appendChild(toNode(node)); }
  prepend(...nodes) {
    const first = this.firstChild;
    for (const node of nodes) this.insertBefore(toNode(node), first);
  }
  before(...nodes) { for (const node of nodes) this.parentNode?.insertBefore(toNode(node), this); }
  after(...nodes) {
    const next = this.nextSibling;
    for (const node of nodes) this.parentNode?.insertBefore(toNode(node), next);
  }
  replaceWith(...nodes) {
    this.before(...nodes);
    this.remove();
  }
  replaceChildren(...nodes) {
    this._clear();
    this.append(...nodes);
  }
  _clear() {
    const nodes = this.childNodes;
    if (nodes.length === 0) return;
    for (let i = 0; i < nodes.length; i++) nodes[i].parentNode = null;
    nodes.splice(0, nodes.length);
    touch(this, CONTENT, 'clear');
  }
  contains(node) {
    for (let x = node; x; x = x.parentNode) if (x === this) return true;
    return false;
  }
  get isConnected() { return document.contains(this); }
  hasChildNodes() { return this.childNodes.length > 0; }
  cloneNode(deep) {
    const copy = this._shallowClone();
    if (deep) for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
    return copy;
  }
  _shallowClone() { return new DOMNode(this.nodeName, this.nodeType); }
  getRootNode() { return document; }
  // the text of everything below, comments aside
  get textContent() {
    let out = '';
    for (const child of this.childNodes) if (child.nodeType !== 8) out += child.textContent;
    return out;
  }
  set textContent(value) {
    const text = value === null || value === undefined ? '' : String(value);
    const only = this.childNodes.length === 1 ? this.childNodes[0] : null;
    // a counter rewritten each frame keeps its one text node (which marks this only when its text changed)
    if (only !== null && only.nodeType === 3 && text !== '') {
      only.data = text;
      return;
    }
    this._clear();
    if (text !== '') this.appendChild(new CharacterData('#text', 3, text));
  }
  // depth-first search below this node
  _find(node, predicate) {
    for (const child of node.childNodes) {
      if (predicate(child)) return child;
      const found = this._find(child, predicate);
      if (found) return found;
    }
    return null;
  }
  querySelector(selector) {
    const alternatives = compileSelector(selector);
    return this._find(this, x => matchesCompiled(x, alternatives));
  }
  querySelectorAll(selector) {
    const alternatives = compileSelector(selector), out = [];
    this._find(this, x => { if (matchesCompiled(x, alternatives)) out.push(x); return false; });
    return out;
  }
  getElementsByTagName(name) { return this.querySelectorAll(name); }
  getElementsByClassName(name) { return this.querySelectorAll('.' + String(name).trim().split(/\s+/).join('.')); }
}

/** A text node or a comment. A text node's change marks its parent's content. */
export class CharacterData extends DOMNode {
  constructor(nodeName, nodeType, data) {
    super(nodeName, nodeType);
    this._data = data;
  }
  get data() { return this._data; }
  set data(value) {
    value = value === null || value === undefined ? '' : String(value);
    if (value === this._data) return;
    this._data = value;
    const parent = this.parentNode;
    if (parent !== null && this.nodeType === 3) touch(parent, CONTENT, 'data');
  }
  get nodeValue() { return this._data; }
  set nodeValue(value) { this.data = value; }
  get textContent() { return this._data; }
  set textContent(value) { this.data = value; }
  get length() { return this._data.length; }
  _shallowClone() { return new CharacterData(this.nodeName, this.nodeType, this._data); }
}

// what append() and its kin take: nodes, and strings as text
const toNode = x => typeof x === 'object' && x !== null ? x : new CharacterData('#text', 3, String(x));

// --- selectors: tag, #id, .class, [attr] and its value tests, a few pseudo-classes (the structural ones, :checked,
// :disabled, and :not(), :is(), :where() and :has() of selector lists), joined by descendant, child (>) and sibling
// (+, ~) combinators, in comma lists

// where the bracket opened at `from` closes, past nested ones and quoted text; the text's end when it never does
const closingOf = (text, from) => {
  let depth = 0, quote = '';
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quote !== '') { if (c === quote) quote = ''; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if ((c === ')' || c === ']') && --depth === 0) return i;
  }
  return text.length;
};
// a comma list: one alternative per comma that is outside brackets and quotes. Kept by its text: a page asks the
// same few selectors over and over, closest() once an ancestor
const compiledSelectors = new Map();
const compileSelector = selector => {
  const text = String(selector), known = compiledSelectors.get(text);
  if (known !== undefined) return known;
  const out = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[') i = closingOf(text, i);
    else if (c === '"' || c === "'") { for (i++; i < text.length && text[i] !== c; i++); }
    else if (i === text.length || c === ',') {
      out.push(compileComplex(text.slice(start, i)));
      start = i + 1;
    }
  }
  if (compiledSelectors.size >= 512) compiledSelectors.clear();
  compiledSelectors.set(text, out);
  return out;
};
// one alternative: its compounds left to right, each a list of [ kind, name, value ] checks, and the combinator
// between each two (' ', '>', '+' or '~'). `lead` is the one written before the first, as :has(> a) does.
const compileComplex = part => {
  const compounds = [], joins = [];
  let lead = ' ', i = 0;
  while (i < part.length) {
    let join = '';
    for (; i < part.length; i++) {
      const c = part[i];
      if (c === '>' || c === '+' || c === '~') join = c;
      else if (isSpace(part.charCodeAt(i))) { if (join === '') join = ' '; }
      else break;
    }
    if (i >= part.length) {
      // a combinator with nothing after it: the selector matches nothing
      if (join !== '' && join !== ' ') compounds.length = 0;
      break;
    }
    if (compounds.length > 0) joins.push(join);
    else if (join !== '') lead = join;
    const start = i;
    for (; i < part.length; i++) {
      const c = part[i];
      if (c === '(' || c === '[') i = closingOf(part, i);
      else if (c === '>' || c === '+' || c === '~' || isSpace(part.charCodeAt(i))) break;
    }
    compounds.push(compileCompound(part.slice(start, i)));
  }
  return { compounds, joins, lead };
};
const listPseudos = [ 'not', 'is', 'where', 'matches', 'has' ];
const compileCompound = word => {
  const checks = [];
  let i = 0;
  while (i < word.length) {
    const c = word[i];
    if (c === '*') {
      i++;
    } else if (c === '[') {
      const end = closingOf(word, i);
      const parts = /^\[\s*([^\s~|^$*=\]]+)\s*(?:([~|^$*]?=)\s*(.*?)\s*)?\]$/.exec(word.slice(i, end + 1));
      if (parts === null) checks.push([ 'never' ]);
        else checks.push([ '[', parts[1], parts[2] ?? null, (parts[3] ?? '').replace(/^["']|["']$/g, '') ]);
      i = end + 1;
    } else if (c === ':') {
      // a pseudo-element (::before) is no element
      const element = word[i + 1] === ':' ? 1 : 0, name = /^[\w-]*/.exec(word.slice(i + 1 + element))[0];
      let end = i + 1 + element + name.length, inner = '';
      if (word[end] === '(') {
        const close = closingOf(word, end);
        inner = word.slice(end + 1, close).trim();
        end = close + 1;
      }
      checks.push(element === 1 ? [ 'never' ] : [ ':', name, listPseudos.includes(name) ? compileSelector(inner) : inner ]);
      i = end;
    } else {
      const token = /^[#.]?[\w-]+/.exec(word.slice(i));
      // nothing a selector is made of: it matches nothing
      if (token === null) return [ [ 'never' ] ];
      const text = token[0];
      if (c === '#') checks.push([ '#', text.slice(1) ]);
      else if (c === '.') checks.push([ '.', text.slice(1) ]);
      else checks.push([ 'tag', text.toUpperCase() ]);
      i += text.length;
    }
  }
  return checks;
};
const attributeMatches = (value, operator, wanted) => {
  if (value === null) return false;
  switch (operator) {
    case null: return true;
    case '=': return value === wanted;
    case '^=': return wanted !== '' && value.startsWith(wanted);
    case '$=': return wanted !== '' && value.endsWith(wanted);
    case '*=': return wanted !== '' && value.includes(wanted);
    case '~=': return value.split(/\s+/).includes(wanted);
    case '|=': return value === wanted || value.startsWith(wanted + '-');
  }
  return false;
};
// 1-based place among the parent's elements, from either end, or among those of its own tag
const placeOf = (node, fromEnd, sameTag) => {
  const siblings = node.parentNode === null ? [ node ] : node.parentNode.childNodes;
  let place = 0;
  for (let i = 0; i < siblings.length; i++) {
    const x = siblings[fromEnd ? siblings.length - 1 - i : i];
    if (x.nodeType !== 1 || (sameTag && x.tagName !== node.tagName)) continue;
    place++;
    if (x === node) break;
  }
  return place;
};
// an+b, odd, even or a number
const nthMatches = (place, formula) => {
  if (formula === 'odd') return place % 2 === 1;
  if (formula === 'even') return place % 2 === 0;
  const parts = /^([+-]?\d*)n\s*(?:([+-])\s*(\d+))?$/.exec(formula);
  if (parts === null) return place === parseInt(formula, 10);
  const a = parts[1] === '' || parts[1] === '+' ? 1 : parts[1] === '-' ? -1 : parseInt(parts[1], 10);
  const b = parts[3] === undefined ? 0 : parseInt(parts[3], 10) * (parts[2] === '-' ? -1 : 1);
  return a === 0 ? place === b : (place - b) % a === 0 && (place - b) / a >= 0;
};
// a state nothing here tracks (:hover, :focus-visible) matches no element
const pseudoMatches = (node, name, argument) => {
  switch (name) {
    case 'not': return !matchesCompiled(node, argument);
    case 'is': case 'where': case 'matches': return matchesCompiled(node, argument);
    case 'has': return hasMatch(node, argument);
    case 'first-child': return placeOf(node, false, false) === 1;
    case 'last-child': return placeOf(node, true, false) === 1;
    case 'only-child': return placeOf(node, false, false) === 1 && placeOf(node, true, false) === 1;
    case 'first-of-type': return placeOf(node, false, true) === 1;
    case 'last-of-type': return placeOf(node, true, true) === 1;
    case 'nth-child': return nthMatches(placeOf(node, false, false), argument);
    case 'nth-last-child': return nthMatches(placeOf(node, true, false), argument);
    case 'nth-of-type': return nthMatches(placeOf(node, false, true), argument);
    case 'empty': return node.childNodes.length === 0;
    case 'checked': return node.checked === true || node.selected === true;
    case 'disabled': return node.disabled === true;
    case 'enabled': return node.disabled !== true;
    case 'root': return node === document.documentElement;
    case 'scope': return true;
    case 'focus': return document.activeElement === node;
  }
  return false;
};
const matchesChecks = (node, checks) => {
  for (let i = 0; i < checks.length; i++) {
    const check = checks[i], kind = check[0];
    if (kind === '#') { if (node._idValue !== check[1]) return false; }
    else if (kind === '.') { if (!node.classList.contains(check[1])) return false; }
    else if (kind === '[') { if (!attributeMatches(node.getAttribute(check[1]), check[2], check[3])) return false; }
    else if (kind === ':') { if (!pseudoMatches(node, check[1], check[2])) return false; }
    else if (kind === 'tag') { if (node.tagName !== check[1]) return false; }
    else return false;
  }
  return true;
};
// whether the node is the compound at `at` and what is to its left is found around it. `anchor`, when there is one,
// is the element a :has() is asked of: it stands where a compound before the first would, joined by the lead.
const matchesComplex = (node, complex, at, anchor) => {
  if (at < 0) return node === anchor;
  if (!matchesChecks(node, complex.compounds[at])) return false;
  if (at === 0 && anchor === null) return true;
  const join = at === 0 ? complex.lead : complex.joins[at - 1];
  if (join === '>') {
    const parent = node.parentNode;
    return parent !== null && parent.nodeType === 1 && matchesComplex(parent, complex, at - 1, anchor);
  }
  if (join === '+') {
    const before = node.previousElementSibling;
    return before !== null && matchesComplex(before, complex, at - 1, anchor);
  }
  if (join === '~') {
    // by index: each previousElementSibling would look the node up among its siblings again
    const siblings = node.parentNode === null ? [] : node.parentNode.childNodes;
    for (let i = siblings.indexOf(node) - 1; i >= 0; i--) {
      if (siblings[i].nodeType === 1 && matchesComplex(siblings[i], complex, at - 1, anchor)) return true;
    }
    return false;
  }
  for (let up = node.parentNode; up !== null && up.nodeType === 1; up = up.parentNode) if (matchesComplex(up, complex, at - 1, anchor)) return true;
  return false;
};
// a selector that ends on a combinator, or is empty, has no compounds and matches nothing
const matchesCompiled = (node, alternatives) => {
  if (node.nodeType !== 1) return false;
  for (let i = 0; i < alternatives.length; i++) {
    const complex = alternatives[i], count = complex.compounds.length;
    if (count > 0 && matchesComplex(node, complex, count - 1, null)) return true;
  }
  return false;
};
// :has(): whether an element below the node, or after it for a sibling lead, ends one of the alternatives
const hasMatch = (node, alternatives) => {
  for (let i = 0; i < alternatives.length; i++) {
    const complex = alternatives[i], last = complex.compounds.length - 1;
    if (last < 0) continue;
    const ends = x => x.nodeType === 1 && matchesComplex(x, complex, last, node);
    if (complex.lead !== '+' && complex.lead !== '~') {
      if (node._find(node, ends) !== null) return true;
      continue;
    }
    const siblings = node.parentNode === null ? [] : node.parentNode.childNodes;
    for (let k = siblings.indexOf(node) + 1; k < siblings.length; k++) {
      if (ends(siblings[k]) || siblings[k]._find(siblings[k], ends) !== null) return true;
    }
  }
  return false;
};
const matchesSelector = (node, selector) => matchesCompiled(node, compileSelector(selector));

// --- markup: innerHTML and its kin build and read the tree. Nothing is drawn from it.

export const voidTags = new Set([ 'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr' ]);
// nothing inside these is markup
const rawTextTags = new Set([ 'script', 'style', 'textarea', 'title' ]);
// an open element that ends where one of these begins: <li>a<li>b
const endedBy = new Map([
  [ 'li', [ 'li' ] ], [ 'p', [ 'p' ] ], [ 'option', [ 'option', 'optgroup' ] ], [ 'optgroup', [ 'optgroup' ] ],
  [ 'dt', [ 'dt', 'dd' ] ], [ 'dd', [ 'dt', 'dd' ] ], [ 'tr', [ 'tr' ] ], [ 'td', [ 'td', 'th', 'tr' ] ], [ 'th', [ 'td', 'th', 'tr' ] ],
]);
const entities = new Map([
  [ 'amp', '&' ], [ 'lt', '<' ], [ 'gt', '>' ], [ 'quot', '"' ], [ 'apos', '\'' ], [ 'nbsp', ' ' ], [ 'copy', '©' ],
  [ 'reg', '®' ], [ 'deg', '°' ], [ 'middot', '·' ], [ 'times', '×' ], [ 'laquo', '«' ], [ 'raquo', '»' ],
  [ 'ndash', '–' ], [ 'mdash', '—' ], [ 'hellip', '…' ], [ 'bull', '•' ], [ 'larr', '←' ], [ 'uarr', '↑' ],
  [ 'rarr', '→' ], [ 'darr', '↓' ],
]);

const decodeEntities = text => {
  let amp = text.indexOf('&');
  if (amp === -1) return text;
  let out = '', at = 0;
  while (amp !== -1) {
    const end = text.indexOf(';', amp);
    let char = null;
    if (end !== -1 && end - amp <= 10) {
      const name = text.slice(amp + 1, end);
      if (name[0] === '#') {
        const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        if (code > 0 && code <= 0x10ffff) char = String.fromCodePoint(code);
      } else char = entities.get(name) ?? null;
    }
    // an unknown name stays as written
    if (char === null) {
      out += text.slice(at, amp + 1);
      at = amp + 1;
    } else {
      out += text.slice(at, amp) + char;
      at = end + 1;
    }
    amp = text.indexOf('&', at);
  }
  return out + text.slice(at);
};
// text and attribute values written as markup: most have nothing to escape, and are returned as they are
export const escapeText = text => text.indexOf('&') < 0 && text.indexOf('<') < 0 && text.indexOf('>') < 0 ? text : text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escapeAttribute = text => text.indexOf('&') < 0 && text.indexOf('"') < 0 ? text : text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

const isLetter = code => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const isSpace = code => code === 32 || code === 10 || code === 9 || code === 13 || code === 12;
// SVG's element names that are not all lower case, kept so inside an <svg> as the HTML parser keeps them (an SVG
// renderer knows linearGradient, not lineargradient)
const svgNames = new Map([ 'altGlyph', 'altGlyphDef', 'altGlyphItem', 'animateColor', 'animateMotion', 'animateTransform', 'clipPath', 'feBlend',
  'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight', 'feDropShadow',
  'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feImage', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset',
  'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence', 'foreignObject', 'glyphRef', 'linearGradient', 'radialGradient',
  'textPath' ].map(name => [ name.toLowerCase(), name ]));
const svgName = (element, name) => {
  element.localName = element.tagName = element.nodeName = name;
  return element;
};

const inSvg = node => {
  for (let x = node; x !== null && x.nodeType === 1; x = x.parentNode) if (x.localName === 'svg' || x.localName === 'math') return true;
  return false;
};

/**
 * Parses markup and appends its nodes to `parent`.
 *
 * Covers what scripts write: elements, attributes, text, comments, entities, void and raw-text elements, and the
 * end tags left out of lists and tables. Markup a browser would repair (misnested tags, a missing <tbody>) is taken
 * as written. Inside <svg> names keep their case and `/>` closes an element, as in XML.
 *
 * @param {DOMNode} parent where the nodes go
 * @param {string} html the markup
 * @param {boolean} foreign whether it is read as svg content from the start
 */
const parseMarkup = (parent, html, foreign) => {
  const stack = [ parent ], length = html.length;
  // the stack's length with the outermost <svg> on it: 0 outside one
  let svgDepth = foreign ? 1 : 0, at = 0, lower = null;
  const text = (from, to) => {
    if (to > from) stack[stack.length - 1].appendChild(new CharacterData('#text', 3, decodeEntities(html.slice(from, to))));
  };
  const pop = to => {
    stack.splice(to, stack.length - to);
    if (svgDepth > stack.length) svgDepth = 0;
  };
  while (at < length) {
    // the next '<' that begins a tag, a comment or a declaration: any other is text
    let open = html.indexOf('<', at), next = 0;
    while (open !== -1) {
      next = html.charCodeAt(open + 1);
      if (isLetter(next) || next === 33 || next === 63 || (next === 47 && isLetter(html.charCodeAt(open + 2)))) break;
      open = html.indexOf('<', open + 1);
    }
    if (open === -1) {
      text(at, length);
      break;
    }
    text(at, open);

    if (next === 33 || next === 63) {
      if (html.startsWith('<!--', open)) {
        const end = html.indexOf('-->', open + 4), stop = end === -1 ? length : end;
        stack[stack.length - 1].appendChild(new CharacterData('#comment', 8, html.slice(open + 4, stop)));
        at = stop + 3;
      } else {
        const end = html.indexOf('>', open);
        at = end === -1 ? length : end + 1;
      }
      continue;
    }

    if (next === 47) {
      const end = html.indexOf('>', open), stop = end === -1 ? length : end;
      const name = html.slice(open + 2, stop).trim().toLowerCase();
      // an end tag with nothing open to end is dropped
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].localName.toLowerCase() === name) {
          pop(i);
          break;
        }
      }
      at = stop + 1;
      continue;
    }

    let i = open + 1, code = next;
    while (i < length && !isSpace(code) && code !== 47 && code !== 62) code = html.charCodeAt(++i);
    const tag = html.slice(open + 1, i).toLowerCase(), svg = svgDepth !== 0 || tag === 'svg' || tag === 'math';
    const element = svg && svgNames.has(tag) ? svgName(document.createElement(tag), svgNames.get(tag)) : document.createElement(tag);
    let selfClosing = false;
    while (i < length) {
      code = html.charCodeAt(i);
      if (isSpace(code)) {
        i++;
        continue;
      }
      if (code === 62) {
        i++;
        break;
      }
      if (code === 47) {
        selfClosing = html.charCodeAt(i + 1) === 62;
        i++;
        continue;
      }
      const nameAt = i;
      while (i < length && !isSpace(code) && code !== 61 && code !== 62 && code !== 47) code = html.charCodeAt(++i);
      const name = html.slice(nameAt, i);
      while (i < length && isSpace(code)) code = html.charCodeAt(++i);
      let value = '';
      if (code === 61) {
        code = html.charCodeAt(++i);
        while (i < length && isSpace(code)) code = html.charCodeAt(++i);
        if (code === 34 || code === 39) {
          const end = html.indexOf(code === 34 ? '"' : '\'', i + 1), stop = end === -1 ? length : end;
          value = html.slice(i + 1, stop);
          i = stop + 1;
        } else {
          const valueAt = i;
          while (i < length && !isSpace(code) && code !== 62) code = html.charCodeAt(++i);
          value = html.slice(valueAt, i);
        }
      }
      if (name !== '') element.setAttribute(svg ? name : name.toLowerCase(), decodeEntities(value));
    }
    at = i;

    if (svgDepth === 0) {
      for (;;) {
        const top = stack[stack.length - 1];
        if (stack.length === 1 || !endedBy.get(top.localName)?.includes(tag)) break;
        pop(stack.length - 1);
      }
    }
    stack[stack.length - 1].appendChild(element);
    if (svg ? selfClosing : voidTags.has(tag)) continue;
    if (!svg && rawTextTags.has(tag)) {
      lower ??= html.toLowerCase();
      const close = lower.indexOf(`</${tag}`, at), stop = close === -1 ? length : close;
      const raw = html.slice(at, stop);
      if (raw !== '') element.appendChild(new CharacterData('#text', 3, tag === 'script' || tag === 'style' ? raw : decodeEntities(raw)));
      const end = close === -1 ? -1 : html.indexOf('>', close);
      at = end === -1 ? length : end + 1;
      continue;
    }
    stack.push(element);
    if (svgDepth === 0 && svg) svgDepth = stack.length;
  }
};

const serialize = node => {
  if (node.nodeType === 3) return escapeText(node._data);
  if (node.nodeType === 8) return `<!--${node._data}-->`;
  if (node.nodeType !== 1) return serializeChildren(node);
  const tag = node.localName;
  let out = '<' + tag;
  for (const name of node.getAttributeNames()) out += ` ${name}="${escapeAttribute(node.getAttribute(name))}"`;
  out += '>';
  if (voidTags.has(tag)) return out;
  if (tag === 'script' || tag === 'style') {
    for (const child of node.childNodes) if (child.nodeType === 3) out += child._data;
  } else out += serializeChildren(node);
  return `${out}</${tag}>`;
};
const serializeChildren = node => {
  let out = '';
  for (const child of node.childNodes) out += serialize(child);
  return out;
};

// --- elements

// element.style: runtime/style.js. An attribute's or class's change marks the element's attributes (ATTRS), for
// runtime/overlay.js: each mutation below compares, and marks only what changed

/** element.classList: the names className reads and writes. */
class DOMTokenList {
  constructor(owner) {
    this._names = [];
    this._owner = owner;
  }
  _changed() { touch(this._owner, ATTRS, 'class'); }
  get length() { return this._names.length; }
  get value() { return this._names.join(' '); }
  set value(text) {
    const names = String(text).split(/\s+/).filter(x => x !== ''), old = this._names;
    this._names = names;
    if (names.length !== old.length) return this._changed();
    for (let i = 0; i < names.length; i++) if (names[i] !== old[i]) return this._changed();
  }
  item(i) { return this._names[i] ?? null; }
  contains(name) { return this._names.includes(name); }
  add(...names) {
    let added = false;
    for (const name of names) {
      if (this._names.includes(name)) continue;
      this._names.push(name);
      added = true;
    }
    if (added) this._changed();
  }
  remove(...names) {
    let removed = false;
    for (const name of names) {
      const i = this._names.indexOf(name);
      if (i === -1) continue;
      this._names.splice(i, 1);
      removed = true;
    }
    if (removed) this._changed();
  }
  toggle(name, force) {
    const on = force === undefined ? !this._names.includes(name) : !!force;
    if (on) this.add(name);
      else this.remove(name);
    return on;
  }
  replace(old, name) {
    const i = this._names.indexOf(old);
    if (i === -1) return false;
    if (name !== old) {
      this._names[i] = name;
      this._changed();
    }
    return true;
  }
  forEach(callback) { this._names.slice().forEach((name, i) => callback(name, i, this)); }
  values() { return this._names[Symbol.iterator](); }
  [Symbol.iterator]() { return this._names[Symbol.iterator](); }
  toString() { return this._names.join(' '); }
}

// element.dataset: the data-* attributes, read and written through (made on first use: few elements are asked)
const dataNames = new Map();
const dataName = key => {
  let out = dataNames.get(key);
  if (out === undefined) dataNames.set(key, out = 'data-' + key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()));
  return out;
};
const dataKey = name => name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
const datasetHandler = {
  get(target, key) {
    const value = typeof key === 'string' ? target.element._attributes.get(dataName(key)) : undefined;
    return typeof value === 'string' ? value : undefined; // never a function, or any method of anything could come from here
  },
  set(target, key, value) {
    if (typeof key === 'string') target.element.setAttribute(dataName(key), value);
    return true;
  },
  has(target, key) { return typeof key === 'string' && target.element._attributes.has(dataName(key)); },
  deleteProperty(target, key) {
    if (typeof key === 'string') target.element.removeAttribute(dataName(key));
    return true;
  },
  ownKeys(target) {
    const out = [];
    for (const name of target.element._attributes.keys()) if (name.startsWith('data-')) out.push(dataKey(name));
    return out;
  },
  getOwnPropertyDescriptor(target, key) {
    const value = typeof key === 'string' ? target.element._attributes.get(dataName(key)) : undefined;
    return value === undefined ? undefined : { value, writable: true, enumerable: true, configurable: true };
  },
};

// attributes that are also a property of the same name: text, and present-or-absent ones
const textProperties = new Set([ 'value', 'type', 'name', 'min', 'max', 'step', 'href', 'src', 'title', 'placeholder' ]);
const flagProperties = new Set([ 'checked', 'selected' ]);

export class HTMLElement extends DOMNode {
  constructor(tagName) {
    super(tagName.toUpperCase(), 1);
    this.tagName = tagName.toUpperCase();
    this.localName = tagName.toLowerCase();
    this._idValue = '';
    this._style = new CSSStyleDeclaration(this);
    this._dataset = null;
    this.tabIndex = -1;
    this._attributes = new Map();
    this.classList = new DOMTokenList(this);
  }
  get id() { return this._idValue; }
  set id(value) {
    value = String(value);
    if (value === this._idValue) return;
    this._idValue = value;
    touch(this, ATTRS, 'id');
  }
  // an assignment sets its text: el.style = 'color: red'
  get style() { return this._style; }
  set style(text) { this._style.cssText = text; }
  get dataset() { return this._dataset ??= new Proxy({ element: this }, datasetHandler); }
  // hidden, inert and disabled are their attributes, as in a browser: setting one false takes the attribute away
  // (<div inert> made live with div.inert = false is not inert)
  get hidden() { return this._attributes.has('hidden'); }
  set hidden(on) { this._flag('hidden', on); }
  get inert() { return this._attributes.has('inert'); }
  set inert(on) { this._flag('inert', on); }
  get disabled() { return this._attributes.has('disabled'); }
  set disabled(on) { this._flag('disabled', on); }
  _flag(name, on) {
    if (!on) {
      if (this._attributes.delete(name)) touch(this, ATTRS, name);
    } else if (!this._attributes.has(name)) {
      this._attributes.set(name, '');
      touch(this, ATTRS, name);
    }
  }
  get className() { return this.classList.value; }
  set className(text) { this.classList.value = text; }
  get innerText() { return this.textContent; }
  set innerText(value) { this.textContent = value; }
  /** The markup of what is inside. Setting it replaces the children with what the markup describes. */
  get innerHTML() { return serializeChildren(this); }
  set innerHTML(html) {
    this._clear();
    parseMarkup(this, html === null || html === undefined ? '' : String(html), inSvg(this));
  }
  get outerHTML() { return serialize(this); }
  set outerHTML(html) {
    const parent = this.parentNode;
    if (parent === null) return;
    const fragment = document.createDocumentFragment();
    parseMarkup(fragment, String(html), inSvg(parent));
    parent.insertBefore(fragment, this);
    parent.removeChild(this);
  }
  // the style attribute is the style's text (it is not kept here); id and class are kept here and where scripts read
  // them, which a change marks
  setAttribute(name, value) {
    value = String(value);
    if (name === 'style') {
      this._style.cssText = value;
      return;
    }
    if (this._attributes.get(name) !== value) {
      this._attributes.set(name, value);
      touch(this, ATTRS, name);
    }
    if (name === 'id') this.id = value;
    else if (name === 'class') this.className = value;
    else if (textProperties.has(name)) this[name] = value;
    else if (flagProperties.has(name) && this._ownsFlags !== true) this[name] = true;
    // a canvas's or an image's size
    else if ((name === 'width' || name === 'height') && typeof this[name] === 'number') this[name] = parseInt(value, 10) || 0;
  }
  getAttribute(name) {
    if (name === 'id') return this._idValue !== '' || this._attributes.has('id') ? this._idValue : null;
    if (name === 'class') return this.classList.length > 0 || this._attributes.has('class') ? this.className : null;
    if (name === 'style') {
      const style = this._style, text = style._source ?? style.cssText;
      return text !== '' ? text : null;
    }
    return this._attributes.get(name) ?? null;
  }
  hasAttribute(name) { return this.getAttribute(name) !== null; }
  removeAttribute(name) {
    if (name === 'style') {
      this._style.cssText = '';
      return;
    }
    if (this._attributes.delete(name)) touch(this, ATTRS, name);
    if (name === 'id') this.id = '';
    else if (name === 'class') this.className = '';
    else if (flagProperties.has(name) && this._ownsFlags !== true) this[name] = false;
  }
  toggleAttribute(name, force) {
    const on = force === undefined ? !this.hasAttribute(name) : !!force;
    if (on) this.setAttribute(name, '');
      else this.removeAttribute(name);
    return on;
  }
  getAttributeNames() {
    const names = [ ...this._attributes.keys() ];
    if (this._idValue !== '' && !this._attributes.has('id')) names.push('id');
    if (this.classList.length > 0 && !this._attributes.has('class')) names.push('class');
    if (this._style.cssText !== '') names.push('style');
    return names;
  }
  setAttributeNS(namespace, name, value) { this.setAttribute(name, value); }
  getAttributeNS(namespace, name) { return this.getAttribute(name); }
  hasAttributeNS(namespace, name) { return this.hasAttribute(name); }
  removeAttributeNS(namespace, name) { this.removeAttribute(name); }
  _shallowClone() {
    const copy = document.createElement(this.localName);
    for (const [ name, value ] of this._attributes) copy.setAttribute(name, value);
    copy.id = this._idValue;
    copy.className = this.className;
    copy._style.cssText = this._style.cssText;
    return copy;
  }
  focus() { moveFocus(this); }
  blur() { if (document.activeElement === this) moveFocus(document.body); }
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
  // (a disabled control is not clicked at all)
  click() { if (!(this.disabled && formTags.has(this.localName))) this.dispatchEvent(new DOMEvent('click', { bubbles: true, cancelable: true })); }
  checkVisibility() { return this.isConnected; }
  animate() { return { cancel() {}, finish() {}, play() {}, pause() {}, finished: Promise.resolve(), addEventListener() {} }; }
  getAnimations() { return []; }
  insertAdjacentElement(position, element) {
    this._insertAdjacent(position, element);
    return element;
  }
  insertAdjacentText(position, text) { this._insertAdjacent(position, new CharacterData('#text', 3, String(text))); }
  insertAdjacentHTML(position, html) {
    const fragment = document.createDocumentFragment(), outside = /^(beforebegin|afterend)$/i.test(position);
    parseMarkup(fragment, String(html), inSvg(outside ? this.parentNode : this));
    this._insertAdjacent(position, fragment);
  }
  _insertAdjacent(position, node) {
    switch (String(position).toLowerCase()) {
      case 'beforebegin': this.parentNode?.insertBefore(node, this); break;
      case 'afterbegin': this.insertBefore(node, this.firstChild); break;
      case 'beforeend': this.appendChild(node); break;
      case 'afterend': this.parentNode?.insertBefore(node, this.nextSibling); break;
    }
  }
  // <video>: nothing plays, and no format claims to
  canPlayType() { return ''; }
  play() { return Promise.resolve(); }
  pause() {}
  load() {}
  // sizes as the page laid it out (runtime/overlay.js, layout.box): [x, y, width, height] of the border box, then the
  // borders' widths. An element not drawn there (the window's canvas, one not in the page) is the window's size
  _laidOut() { return layout.box === null ? null : layout.box(this); }
  get clientWidth() { const b = this._laidOut(); return b ? Math.round(b[2] - b[4] - b[6]) : this._cssWidth(); }
  get clientHeight() { const b = this._laidOut(); return b ? Math.round(b[3] - b[5] - b[7]) : this._cssHeight(); }
  get clientLeft() { const b = this._laidOut(); return b ? Math.round(b[4]) : 0; }
  get clientTop() { const b = this._laidOut(); return b ? Math.round(b[5]) : 0; }
  get offsetWidth() { const b = this._laidOut(); return b ? Math.round(b[2]) : this._cssWidth(); }
  get offsetHeight() { const b = this._laidOut(); return b ? Math.round(b[3]) : this._cssHeight(); }
  get offsetLeft() { const b = this._laidOut(); return b ? Math.round(b[0]) : 0; }
  get offsetTop() { const b = this._laidOut(); return b ? Math.round(b[1]) : 0; }
  // scrolling: the offsets are kept here and given to the page (layout.scroll), which moves what the element holds.
  // Only an element that clips what it holds scrolls (overflow other than visible)
  _clips() { const c = layout.computed === null ? null : layout.computed(this); return c !== null && c[16] >= 1; }
  // (by the wheel or a finger: overflow auto or scroll)
  _scrolls() { const c = layout.computed === null ? null : layout.computed(this); return c !== null && c[16] >= 2; }
  get scrollWidth() { const b = this._laidOut(); return b ? Math.max(Math.round(b[8]), this.clientWidth) : this._cssWidth(); }
  get scrollHeight() { const b = this._laidOut(); return b ? Math.max(Math.round(b[9]), this.clientHeight) : this._cssHeight(); }
  get scrollLeft() { return this._scrollX ?? 0; }
  set scrollLeft(x) { this.scrollTo(x, this.scrollTop); }
  get scrollTop() { return this._scrollY ?? 0; }
  set scrollTop(y) { this.scrollTo(this.scrollLeft, y); }
  scrollTo(x, y) {
    if (x !== null && typeof x === 'object') {
      y = x.top ?? this.scrollTop;
      x = x.left ?? this.scrollLeft;
    }
    if (!this._clips()) return;
    x = Math.min(Math.max(Number(x) || 0, 0), this.scrollWidth - this.clientWidth);
    y = Math.min(Math.max(Number(y) || 0, 0), this.scrollHeight - this.clientHeight);
    if (x === this.scrollLeft && y === this.scrollTop) return;
    this._scrollX = x;
    this._scrollY = y;
    if (layout.scroll !== null) layout.scroll(this, x, y);
    this.dispatchEvent(new DOMEvent('scroll', { bubbles: false, cancelable: false }));
  }
  scroll(x, y) { this.scrollTo(x, y); }
  scrollBy(x, y) {
    if (x !== null && typeof x === 'object') {
      y = x.top ?? 0;
      x = x.left ?? 0;
    }
    this.scrollTo(this.scrollLeft + (Number(x) || 0), this.scrollTop + (Number(y) || 0));
  }
  // each element around it that scrolls, scrolled to show it: at its top by default, as scrollIntoView(true) asks
  scrollIntoView(how) {
    const block = how === false ? 'end' : (how !== null && typeof how === 'object' ? how.block : undefined) ?? 'start';
    const inline = (how !== null && typeof how === 'object' ? how.inline : undefined) ?? 'nearest';
    const shift = (align, from, to, outerFrom, outerTo) =>
      align === 'start' ? from - outerFrom : align === 'end' ? to - outerTo : align === 'center' ? (from + to - outerFrom - outerTo) / 2 :
      from < outerFrom ? from - outerFrom : to > outerTo ? Math.min(to - outerTo, from - outerFrom) : 0;
    for (let outer = this.parentNode; outer && outer.nodeType === 1; outer = outer.parentNode) {
      if (!outer._scrolls()) continue;
      const mine = this.getBoundingClientRect(), b = outer._laidOut();
      if (!b) continue;
      const left = b[0] + b[4], top = b[1] + b[5];
      outer.scrollBy(shift(inline, mine.left, mine.right, left, left + outer.clientWidth), shift(block, mine.top, mine.bottom, top, top + outer.clientHeight));
    }
  }
  _cssWidth() { return globalThis.innerWidth; }
  _cssHeight() { return globalThis.innerHeight; }
  getBoundingClientRect() {
    const b = this._laidOut();
    const x = b ? b[0] : 0, y = b ? b[1] : 0, width = b ? b[2] : this._cssWidth(), height = b ? b[3] : this._cssHeight();
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height };
  }
}

/** focus.changed, when set, hears the element focus moved to. */
export const focus = { changed: null };

// focus moved, as a browser tells it: blur and focusout where it was, focus and focusin where it is
const moveFocus = to => {
  const from = document.activeElement;
  if (from === to) return;
  document.activeElement = to;
  // a field is written with its focus, for its caret
  if (from instanceof HTMLInputElement) touch(from, ATTRS, 'focus');
  if (to instanceof HTMLInputElement) touch(to, ATTRS, 'focus');
  if (from && from !== document.body) {
    from.dispatchEvent(new DOMEvent('blur', { relatedTarget: to }));
    from.dispatchEvent(new DOMEvent('focusout', { bubbles: true, relatedTarget: to }));
  }
  if (to !== document.body && document.activeElement === to) {
    to.dispatchEvent(new DOMEvent('focus', { relatedTarget: from }));
    to.dispatchEvent(new DOMEvent('focusin', { bubbles: true, relatedTarget: from }));
  }
  if (focus.changed !== null) focus.changed(document.activeElement);
};

// which element a pointer is captured by, if any
export const pointerCapture = { target: null };

// the page's layout, for an element's size as scripts read it: runtime/overlay.js sets box, which gives an element's
// border box and borders as laid out (or null)
// (after: called when the page was laid out again)
// (computed: an element's padding, margin, border widths, font size, line height and content size as laid out)
export const layout = { box: null, computed: null, scroll: null, after: [] };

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
export const elementFactories = { __proto__: null };

// canvas contexts are registered by type: webgl2 by the webgl module, 2d by canvas2d
export const contextFactories = { __proto__: null };

export class HTMLCanvasElement extends HTMLElement {
  constructor() {
    super('canvas');
    this._context = null;
    this._contextType = null;
    this._width = 300;
    this._height = 150;
  }
  // a size set clears a 2d canvas and resets its context's state then, as in a browser (even to the size it has): not
  // at the context's next call, after the script set its styles again
  get width() { return this._width; }
  set width(value) {
    if (value !== this._width) touch(this, ATTRS, 'width');
    this._width = value;
    const context = this._context;
    if (context !== null && context._resized) context._resized();
  }
  get height() { return this._height; }
  set height(value) {
    if (value !== this._height) touch(this, ATTRS, 'height');
    this._height = value;
    const context = this._context;
    if (context !== null && context._resized) context._resized();
  }
  _shallowClone() {
    const copy = super._shallowClone();
    copy.width = this.width;
    copy.height = this.height;
    return copy;
  }
  getContext(type, attributes) {
    if (this._context !== null) return this._contextType === type ? this._context : null;
    const factory = contextFactories[type];
    if (!factory) return null;
    const context = factory(this, attributes ?? {});
    if (context === null) return null;
    this._context = context;
    this._contextType = type;
    // a 2d canvas is drawn in the page from now on
    touch(this, ATTRS, 'getContext');
    return context;
  }
  // the window's canvas fills it; others report their buffer size in css pixels
  _cssWidth() { return this._surface ? globalThis.innerWidth : this.width / globalThis.devicePixelRatio; }
  _cssHeight() { return this._surface ? globalThis.innerHeight : this.height / globalThis.devicePixelRatio; }
  // what a texture upload or drawImage reads: a 2d canvas's drawing, as straight rgba
  get _pixels() { return this._contextType === '2d' ? this._context._readPixels() : null; }
  // a 2d canvas's drawing as a PNG (the type asked for is not looked at): a data: URL an <img> can show, or a Blob
  toDataURL() {
    const pixels = this._pixels;
    return pixels === null ? 'data:,' : pngUrl(pixels, this.width, this.height);
  }
  toBlob(callback) {
    const pixels = this._pixels, png = pixels === null ? null : encodePng(pixels, this.width, this.height);
    setTimeout(() => callback(png === null ? null : new Blob([ png ], { type: 'image/png' })), 0);
  }
}

/** A <link>: rel, href and as are its attributes; a stylesheet's is read when it is in the page (linked, above). */
export class HTMLLinkElement extends HTMLElement {
  constructor() {
    super('link');
    this.crossOrigin = null;
  }
  // (setAttribute sets some of these properties back: each setter stops at a value it already holds)
  get rel() { return this.getAttribute('rel') ?? ''; }
  set rel(value) { if (this._attributes.get('rel') !== String(value)) this.setAttribute('rel', String(value)); if (this.parentNode) linked(this); }
  get as() { return this.getAttribute('as') ?? ''; }
  set as(value) { if (this._attributes.get('as') !== String(value)) this.setAttribute('as', String(value)); }
  get href() {
    const href = this.getAttribute('href');
    if (href === null) return '';
    try { return new URL(href, globalThis.location?.href).href; } catch { return href; }
  }
  set href(value) { if (this._attributes.get('href') !== String(value)) this.setAttribute('href', String(value)); if (this.parentNode) linked(this); }
}
elementFactories.link = () => new HTMLLinkElement();

const textTypes = new Set([ 'text', 'search', 'password', 'email', 'url', 'tel', 'number' ]);

/**
 * An <input> or a <textarea>. value is what it holds now, the attribute until a script or the keyboard sets one; the
 * page is drawn with it. What the user does (typing, a slider dragged) goes through _edit, which tells the page with
 * an input event and does not pass by the value property: a framework that wraps the property to know what it set
 * itself (React) then sees a change that is not its own.
 */
export class HTMLInputElement extends HTMLElement {
  constructor(tag = 'input') {
    super(tag);
    this._value = null;
    // checked, once a script or a click set it: the attribute until then
    this._checked = null;
    this.indeterminate = false;
  }
  /** Whether a checkbox or a radio button is checked. Drawn as the checked attribute (porth_html.cpp matches :checked by it). */
  get checked() { return this._checked ?? this._attributes.has('checked'); }
  set checked(on) {
    on = !!on;
    if (this._checked === on) return;
    this._checked = on;
    touch(this, ATTRS, 'checked');
    if (on && this.type === 'radio') for (const other of radioGroup(this)) if (other !== this) other.checked = false;
  }
  // (the attribute is only the default: setting it leaves a checked a script or a click gave alone)
  get _ownsFlags() { return true; }
  get defaultChecked() { return this._attributes.has('checked'); }
  set defaultChecked(on) { this._flag('checked', on); }
  // a click's: a checkbox toggles, a radio button is checked (and back, when the click is cancelled), a submit button
  // submits its form, a reset button resets it
  _activates() { return !this.disabled && this.localName === 'input' && activatedTypes.has(this.type); }
  _preActivate() {
    const type = this.type;
    if (type === 'checkbox') {
      const was = [ this.checked, this.indeterminate ];
      this.checked = !this.checked;
      this.indeterminate = false;
      return was;
    }
    if (type !== 'radio') return null;
    const was = radioGroup(this).find(x => x.checked) ?? null;
    this.checked = true;
    return [ was ];
  }
  _cancelActivation(undo) {
    if (this.type === 'checkbox') {
      this.checked = undo[0];
      this.indeterminate = undo[1];
    } else if (this.type === 'radio') {
      if (undo[0] !== null) undo[0].checked = true;
      else this.checked = false;
    }
  }
  _activate(event, undo) {
    const type = this.type;
    if (type === 'checkbox' || type === 'radio') {
      if (type === 'radio' && undo[0] === this) return;
      this.dispatchEvent(new DOMEvent('input', { bubbles: true }));
      this.dispatchEvent(new DOMEvent('change', { bubbles: true }));
    } else if (type === 'submit' || type === 'image') submitForm(this.form, this);
    else if (type === 'reset') this.form?.reset?.();
  }
  // (React sets the property, not the attribute; setAttribute sets the property back, which stops at the same value)
  get type() { return this.localName === 'input' ? (this._attributes.get('type') ?? 'text').toLowerCase() : this.localName; }
  set type(value) { if (this.localName === 'input' && this._attributes.get('type') !== String(value)) this.setAttribute('type', String(value)); }
  get name() { return this._attributes.get('name') ?? ''; }
  set name(value) { if (this._attributes.get('name') !== String(value)) this.setAttribute('name', String(value)); }
  get value() { return this._value ?? this._attributes.get('value') ?? ''; }
  set value(value) {
    value = String(value ?? '');
    if (value === this._value) return;
    this._value = value;
    touch(this, ATTRS, 'value');
  }
  get defaultValue() { return this._attributes.get('value') ?? ''; }
  set defaultValue(value) { this._attributes.set('value', String(value)); }
  get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); }
  set valueAsNumber(value) { this.value = String(value); }
  get form() { return this.closest('form'); }
  // the caret is always at the end
  get selectionStart() { return this.value.length; }
  get selectionEnd() { return this.value.length; }
  set selectionStart(at) {}
  set selectionEnd(at) {}
  setSelectionRange() {}
  select() {}
  /** Whether typing goes into it. */
  _typed() { return !this.disabled && !this._attributes.has('readonly') && (this.localName === 'textarea' || textTypes.has(String(this.type).toLowerCase())); }
  _edit(value, inputType, data) {
    if (value === this.value) return false;
    this._value = value;
    touch(this, ATTRS, 'value');
    this.dispatchEvent(new DOMEvent('input', { bubbles: true, inputType, data, isComposing: false }));
    return true;
  }
  _type(text) {
    const max = parseInt(this._attributes.get('maxlength') ?? '', 10);
    let characters = [ ...this.value, ...text ];
    if (max >= 0 && characters.length > max) characters = characters.slice(0, max);
    this._edit(characters.join(''), 'insertText', text);
  }
  _erase() { this._edit([ ...this.value ].slice(0, -1).join(''), 'deleteContentBackward', null); }
  // a slider: where its value is in its range (0 to 1), and its value set from where the pointer is or by steps
  _range() {
    const min = Number(this._attributes.get('min') ?? 0) || 0, max = Number(this._attributes.get('max') ?? 100);
    const step = Number(this._attributes.get('step') ?? 1);
    return [ min, Number.isFinite(max) && max > min ? max : min + 100, step > 0 ? step : 1 ];
  }
  _at() {
    const [ min, max ] = this._range(), value = this.value === '' ? (min + max) / 2 : Number(this.value) || 0;
    return Math.min(1, Math.max(0, (value - min) / (max - min)));
  }
  _set(value) {
    const [ min, max, step ] = this._range();
    value = Math.min(max, Math.max(min, min + Math.round((value - min) / step) * step));
    return this._edit(String(Number(value.toFixed(6))), 'insertReplacementText', null);
  }
  _slide(x) {
    const box = this._laidOut();
    if (box === null || this.disabled) return false;
    const [ min, max ] = this._range(), thumb = Math.min(box[3], box[2] / 2);
    return this._set(min + (x - box[0] - thumb / 2) / Math.max(1, box[2] - thumb) * (max - min));
  }
  _step(by) {
    const [ min, max, step ] = this._range();
    return this._set(min + this._at() * (max - min) + by * step);
  }
}
const activatedTypes = new Set([ 'checkbox', 'radio', 'submit', 'image', 'reset' ]);

// the radio buttons of the same name as one, in its form or, outside any, in the page (or its own detached tree)
const radioGroup = input => {
  const name = input.name, form = input.form, out = [];
  if (name === '') return [ input ];
  let root = form ?? input;
  if (form === null) while (root.parentNode !== null) root = root.parentNode;
  const visit = node => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      if (child instanceof HTMLInputElement && child.type === 'radio' && child.name === name && child.form === form) out.push(child);
      visit(child);
    }
  };
  visit(root);
  return out.includes(input) ? out : [ ...out, input ];
};

// a form submitted by a button or by Enter in a field: the page hears submit, and nothing navigates
export const submitForm = (form, submitter) => {
  if (form) form.dispatchEvent(new DOMEvent('submit', { bubbles: true, cancelable: true, submitter }));
};

elementFactories.input = () => new HTMLInputElement();
elementFactories.textarea = () => new HTMLInputElement('textarea');

const formTags = new Set([ 'input', 'button', 'select', 'textarea', 'option', 'optgroup', 'fieldset' ]);
const labelable = new Set([ 'input', 'button', 'select', 'textarea', 'meter', 'output', 'progress' ]);
// what a press elsewhere in a label does not pass to its control: a press on the control, or on another control in it
const interactive = new Set([ 'a', 'button', 'input', 'select', 'textarea', 'label', 'details', 'iframe', 'video', 'audio' ]);

/** A <label>: a click on it, outside its control, clicks the control (a field takes the focus instead). */
export class HTMLLabelElement extends HTMLElement {
  constructor() { super('label'); }
  get htmlFor() { return this._attributes.get('for') ?? ''; }
  set htmlFor(id) { this.setAttribute('for', id); }
  get control() {
    const id = this._attributes.get('for');
    if (id !== undefined) {
      const found = document._find(document, x => x._idValue === id);
      return found !== null && labelable.has(found.localName) && !(found.localName === 'input' && found.type === 'hidden') ? found : null;
    }
    const visit = node => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (labelable.has(child.localName) && !(child.localName === 'input' && child.type === 'hidden')) return child;
        const deeper = visit(child);
        if (deeper !== null) return deeper;
      }
      return null;
    };
    return visit(this);
  }
  get form() { return this.control?.form ?? null; }
  _activates() { return true; }
  _preActivate() { return null; }
  _cancelActivation() {}
  _activate(event) {
    const control = this.control;
    if (control === null || control.disabled) return;
    for (let x = event.target; x !== null && x !== this; x = x.parentNode) if (x === control || interactive.has(x.localName)) return;
    if (control instanceof HTMLInputElement && control._typed()) control.focus();
    else control.click();
  }
}
elementFactories.label = () => new HTMLLabelElement();

/** A <button>: in a form, a click submits it (type=submit, the default) or resets it. */
export class HTMLButtonElement extends HTMLElement {
  constructor() { super('button'); }
  get type() {
    const type = (this._attributes.get('type') ?? '').toLowerCase();
    return type === 'button' || type === 'reset' ? type : 'submit';
  }
  set type(value) { if (this._attributes.get('type') !== String(value)) this.setAttribute('type', value); }
  get value() { return this._attributes.get('value') ?? ''; }
  set value(value) { if (this._attributes.get('value') !== String(value)) this.setAttribute('value', value); }
  get name() { return this._attributes.get('name') ?? ''; }
  set name(value) { if (this._attributes.get('name') !== String(value)) this.setAttribute('name', value); }
  get form() { return this.closest('form'); }
  _activates() { return !this.disabled; }
  _preActivate() { return null; }
  _cancelActivation() {}
  _activate() {
    if (this.type === 'submit') submitForm(this.form, this);
    else if (this.type === 'reset') this.form?.reset?.();
  }
}
elementFactories.button = () => new HTMLButtonElement();

/** An <option>. selected is the attribute until a script or the user picks one; a <select> shows one at a time. */
export class HTMLOptionElement extends HTMLElement {
  constructor() {
    super('option');
    this._selected = null;
  }
  get _ownsFlags() { return true; }
  get _select() {
    const parent = this.parentNode;
    if (parent instanceof HTMLSelectElement) return parent;
    return parent?.localName === 'optgroup' && parent.parentNode instanceof HTMLSelectElement ? parent.parentNode : null;
  }
  _own() { return this._selected ?? this._attributes.has('selected'); }
  get selected() {
    const select = this._select;
    return select === null || select._many() ? this._own() : select.selectedIndex === this.index;
  }
  set selected(on) {
    on = !!on;
    const select = this._select;
    if (on && select !== null && !select._many()) for (const other of select._options()) if (other !== this && other._own()) other._mark(false);
    this._mark(on);
  }
  _mark(on) {
    if (this._selected === on) return;
    this._selected = on;
    touch(this, ATTRS, 'selected');
  }
  get defaultSelected() { return this._attributes.has('selected'); }
  set defaultSelected(on) { this._flag('selected', on); }
  get value() { return this._attributes.get('value') ?? this.text; }
  set value(value) { if (this._attributes.get('value') !== String(value)) this.setAttribute('value', value); }
  /** Its text, its white space collapsed. */
  get text() { return this.textContent.replace(/\s+/g, ' ').trim(); }
  set text(value) { this.textContent = value; }
  get label() { return this._attributes.get('label') ?? this.text; }
  set label(value) { this.setAttribute('label', value); }
  get index() { return this._select?._options().indexOf(this) ?? 0; }
  get form() { return this._select?.form ?? null; }
  get disabled() { return this._attributes.has('disabled') || (this.parentNode?.localName === 'optgroup' && this.parentNode._attributes.has('disabled')); }
  set disabled(on) { this._flag('disabled', on); }
}
elementFactories.option = () => new HTMLOptionElement();

/** A <select> that shows one option at a time: runtime/overlay.js draws its list when it is pressed. */
export class HTMLSelectElement extends HTMLElement {
  constructor() { super('select'); }
  /** Its options, those in its optgroups among them, in order. */
  _options() {
    const out = [];
    for (const child of this.childNodes) {
      if (child instanceof HTMLOptionElement) out.push(child);
      else if (child.localName === 'optgroup') for (const inner of child.childNodes) if (inner instanceof HTMLOptionElement) out.push(inner);
    }
    return out;
  }
  // a list box, which porth does not draw as one: several options picked, or several rows shown
  _many() { return this.multiple || (parseInt(this._attributes.get('size') ?? '', 10) || 1) > 1; }
  get options() {
    const list = this._options();
    list.item = i => list[i] ?? null;
    list.namedItem = name => list.find(x => x._idValue === name || x.getAttribute('name') === name) ?? null;
    list.selectedIndex = this.selectedIndex;
    return list;
  }
  get length() { return this._options().length; }
  item(i) { return this._options()[i] ?? null; }
  namedItem(name) { return this.options.namedItem(name); }
  get selectedOptions() { return this._options().filter(x => x.selected); }
  // one shown: the last marked selected, else the first that can be
  get selectedIndex() {
    const options = this._options();
    let at = -1;
    for (let i = 0; i < options.length; i++) {
      if (!options[i]._own()) continue;
      at = i;
      if (this._many()) break;
    }
    if (at === -1 && !this._many()) at = options.findIndex(x => !x.disabled);
    return at;
  }
  set selectedIndex(at) {
    const options = this._options();
    for (let i = 0; i < options.length; i++) options[i]._mark(i === at);
  }
  get value() {
    const at = this.selectedIndex;
    return at === -1 ? '' : this._options()[at].value;
  }
  set value(value) {
    value = String(value);
    let found = false;
    for (const option of this._options()) {
      const pick = !found && option.value === value;
      if (pick) found = true;
      option._mark(pick);
    }
  }
  get type() { return this.multiple ? 'select-multiple' : 'select-one'; }
  get multiple() { return this._attributes.has('multiple'); }
  set multiple(on) { this._flag('multiple', on); }
  get name() { return this._attributes.get('name') ?? ''; }
  set name(value) { if (this._attributes.get('name') !== String(value)) this.setAttribute('name', value); }
  get form() { return this.closest('form'); }
  add(option, before) {
    const ref = typeof before === 'number' ? this._options()[before] ?? null : before ?? null;
    if (ref !== null && ref.parentNode !== null) ref.parentNode.insertBefore(option, ref);
    else this.appendChild(option);
  }
  // remove() with no index takes the select itself away, as an element's does
  remove(...index) {
    if (index.length === 0) return super.remove();
    this._options()[index[0]]?.remove();
  }
}
elementFactories.select = () => new HTMLSelectElement();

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
  // decode after the current task, then fire load or error like a browser. The attribute is set too, as a browser
  // reflects it (the page's markup, which the overlay draws, has it)
  set src(url) {
    this._src = url;
    const value = String(url);
    if (this._attributes.get('src') !== value) {
      this._attributes.set('src', value);
      touch(this, ATTRS, 'src');
    }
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
    super('#document', 9);
    this.title = '';
    this.hidden = false;
    this.visibilityState = 'visible';
    this.readyState = 'complete';
    this.baseURI = `file://${fileUrlPath(process.cwd())}/`;
    this.documentElement = new HTMLElement('html');
    this.head = new HTMLElement('head');
    this.body = new HTMLElement('body');
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
    // how a page asks whether input events exist ('oninput' in document): React takes an old browser's path without
    this.oninput = null;
    this.pointerLockElement = null;
    this.fullscreenElement = null;
    this.fullscreenEnabled = true;
    this._focused = true;
    // the classic script running, set by a page's markup as it runs each one where it stands
    this.currentScript = null;
  }
  get scripts() { return this.getElementsByTagName('script'); }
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
  createElementNS(namespace, tagName) {
    const element = this.createElement(tagName);
    return svgNames.has(String(tagName).toLowerCase()) ? svgName(element, svgNames.get(String(tagName).toLowerCase())) : element;
  }
  createTextNode(text) { return new CharacterData('#text', 3, String(text)); }
  createComment(text) { return new CharacterData('#comment', 8, String(text)); }
  createDocumentFragment() { return new DOMNode('#document-fragment', 11); }
  // a page's static markup isn't here, so asking for an id makes that element in <body>
  getElementById(id) {
    const found = this._find(this, x => x._idValue === id);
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
// read when first asked: the screen's scale starts the window system (~80 ms on macOS), which a program that never
// opens a window does not wait for
let pixelRatio;
Object.defineProperty(globalThis, 'devicePixelRatio', { get() { return pixelRatio ?? (pixelRatio = screenScale()); }, set(v) { pixelRatio = v; }, configurable: true, enumerable: true });
// the window's scale changed: set here, not by `globalThis.devicePixelRatio =` elsewhere, which porffor makes a
// variable of its own that bare reads of devicePixelRatio would see in place of this getter
export const setPixelRatio = scale => { pixelRatio = scale; };
globalThis.screen = { width: initialSize[0], height: initialSize[1], availWidth: initialSize[0], availHeight: initialSize[1] };
// PORTH_URL=http://localhost:2567/?name=x stands in for the address bar: pages read their server and options from it
const pageUrl = /^([a-z]+:)\/\/([^/:?#]*)(?::(\d+))?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(process.env.PORTH_URL ?? '');
globalThis.location = pageUrl ? {
  href: process.env.PORTH_URL, protocol: pageUrl[1], host: pageUrl[3] ? `${pageUrl[2]}:${pageUrl[3]}` : pageUrl[2], hostname: pageUrl[2],
  port: pageUrl[3] ?? '', origin: `${pageUrl[1]}//${pageUrl[3] ? `${pageUrl[2]}:${pageUrl[3]}` : pageUrl[2]}`, pathname: pageUrl[4] || '/',
  search: pageUrl[5] ?? '', hash: pageUrl[6] ?? '', reload() {}, assign() {}, replace() {}, toString() { return this.href; },
} : { href: document.baseURI, protocol: 'file:', host: '', hostname: '', port: '', origin: 'null', pathname: `${fileUrlPath(process.cwd())}/`, search: '', hash: '', reload() {}, assign() {}, replace() {} };
globalThis.addEventListener = (type, listener, options) => windowTarget.addEventListener(type, listener, options);
globalThis.removeEventListener = (type, listener) => windowTarget.removeEventListener(type, listener);
globalThis.dispatchEvent = event => windowTarget.dispatchEvent(event);
// the page's scripts have all run once the first task does: then DOMContentLoaded and the window's load, as a browser
// fires them (pages start from `window.onload = init`)
document.readyState = 'loading';
setTimeout(() => {
  document.readyState = 'interactive';
  document.dispatchEvent(new DOMEvent('DOMContentLoaded', { bubbles: true }));
  document.readyState = 'complete';
  document.dispatchEvent(new DOMEvent('readystatechange'));
  windowTarget.dispatchEvent(new DOMEvent('load'));
}, 0);
// the element's own style, nothing inherited or laid out. What cssText declares is read too, with the four-sided
// shorthands spelled out and env(safe-area-inset-*) resolved: how a page measures the notch
const sides = [ 'Top', 'Right', 'Bottom', 'Left' ];
globalThis.getComputedStyle = element => {
  // a copy, which a change does not mark: no element's style
  const computed = new CSSStyleDeclaration(null), values = element?._style?._v;
  if (values === undefined) return computed;
  const insets = element._style.cssText.includes('env(') ? safeArea() : null, out = computed._v;
  for (const name in values) {
    let value = values[name];
    if (insets !== null) value = value.replace(/env\(\s*safe-area-inset-(top|right|bottom|left)[^)]*\)/g, (_, side) => `${insets[[ 'top', 'right', 'bottom', 'left' ].indexOf(side)]}px`);
    out[name] = value;
    if (name === 'padding' || name === 'margin') {
      const parts = value.split(/\s+/);
      for (let i = 0; i < 4; i++) out[name + sides[i]] = parts[i] ?? parts[i - 2] ?? parts[0];
    }
  }
  // what the page's CSS gave it, as laid out: lengths in px, as a browser computes them
  const laid = layout.computed === null ? null : layout.computed(element);
  if (laid !== null) {
    for (let i = 0; i < 4; i++) {
      out['padding' + sides[i]] = `${laid[i]}px`;
      out['margin' + sides[i]] = `${laid[4 + i]}px`;
      out[`border${sides[i]}Width`] = `${laid[8 + i]}px`;
    }
    out.fontSize = `${laid[12]}px`;
    out.lineHeight = `${laid[13]}px`;
    out.width = `${laid[14]}px`;
    out.height = `${laid[15]}px`;
    out.overflow = out.overflowX = out.overflowY = [ 'visible', 'hidden', 'scroll', 'auto' ][laid[16]];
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
// no text is ever selected: what a page that asks (React, on a mouse button's release in a field) is told
const selection = {
  anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, isCollapsed: true, rangeCount: 0, type: 'None',
  removeAllRanges() {}, addRange() {}, collapse() {}, toString() { return ''; },
};
globalThis.getSelection = () => selection;
document.getSelection = globalThis.getSelection;
globalThis.HTMLInputElement = HTMLInputElement;
globalThis.HTMLTextAreaElement = HTMLInputElement;
globalThis.HTMLLabelElement = HTMLLabelElement;
globalThis.HTMLButtonElement = HTMLButtonElement;
globalThis.HTMLSelectElement = HTMLSelectElement;
globalThis.HTMLOptionElement = HTMLOptionElement;
globalThis.Option = class Option extends HTMLOptionElement {
  constructor(text = '', value, defaultSelected = false, selected = false) {
    super();
    if (text !== '') this.text = text;
    if (value !== undefined) this.value = value;
    if (defaultSelected) this.defaultSelected = true;
    if (selected) this.selected = true;
  }
};
globalThis.HTMLImageElement = HTMLImageElement;
globalThis.Image = HTMLImageElement;
