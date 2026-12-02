// the slice of the DOM that rendering code touches: elements, events with bubbling, document and window
import { decodeImageBytes, encodePng, pngUrl, screenScale, setPointerLock, setFullscreen, safeArea, touchPrimary } from './native.js';
import { readUrl, fileUrlPath } from './resources.js';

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
    const handler = thisArg['on' + event.type];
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
    for (const node of path) {
      node._invoke(event, node === windowTarget ? globalThis : node);
      if (event._stopped) break;
    }
    return !event.defaultPrevented;
  }
}

const windowTarget = new DOMEventTarget();
/** Whether an event of the type sent to the window would be heard: by a listener, or by an on<type> handler. */
export const windowHears = type => typeof globalThis['on' + type] === 'function' || (windowTarget._listeners?.get(type)?.length ?? 0) > 0;

// --- nodes

export class DOMNode extends DOMEventTarget {
  constructor(nodeName, nodeType) {
    super();
    this.nodeName = nodeName;
    // 1 element, 3 text, 8 comment, 9 document, 11 fragment
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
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
    return node;
  }
  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i !== -1) this.childNodes.splice(i, 1);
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
    for (let i = 0; i < nodes.length; i++) nodes[i].parentNode = null;
    nodes.splice(0, nodes.length);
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
    // a counter rewritten each frame keeps its one text node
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

/** A text node or a comment. */
export class CharacterData extends DOMNode {
  constructor(nodeName, nodeType, data) {
    super(nodeName, nodeType);
    this.data = data;
  }
  get nodeValue() { return this.data; }
  set nodeValue(value) { this.data = String(value); }
  get textContent() { return this.data; }
  set textContent(value) { this.data = String(value); }
  get length() { return this.data.length; }
  _shallowClone() { return new CharacterData(this.nodeName, this.nodeType, this.data); }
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
    if (kind === '#') { if (node.id !== check[1]) return false; }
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
  if (node.nodeType === 3) return escapeText(node.data);
  if (node.nodeType === 8) return `<!--${node.data}-->`;
  if (node.nodeType !== 1) return serializeChildren(node);
  const tag = node.localName;
  let out = '<' + tag;
  for (const name of node.getAttributeNames()) out += ` ${name}="${escapeAttribute(node.getAttribute(name))}"`;
  out += '>';
  if (voidTags.has(tag)) return out;
  if (tag === 'script' || tag === 'style') {
    for (const child of node.childNodes) if (child.nodeType === 3) out += child.data;
  } else out += serializeChildren(node);
  return `${out}</${tag}>`;
};
const serializeChildren = node => {
  let out = '';
  for (const child of node.childNodes) out += serialize(child);
  return out;
};

// --- elements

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

// a CSS property's name as a style field: background-color is backgroundColor, a custom property its own name
export const styleField = name => name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());

// a style attribute: kept whole as cssText, where getComputedStyle reads it, and as a field per declaration
const setStyleText = (style, text) => {
  style.cssText = text;
  for (const declaration of text.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const name = declaration.slice(0, colon).trim();
    if (name === '') continue;
    style[styleField(name)] = declaration.slice(colon + 1).trim();
  }
};

/** element.classList: the names className reads and writes. */
class DOMTokenList {
  constructor() {
    this._names = [];
  }
  get length() { return this._names.length; }
  get value() { return this._names.join(' '); }
  set value(text) { this._names = String(text).split(/\s+/).filter(x => x !== ''); }
  item(i) { return this._names[i] ?? null; }
  contains(name) { return this._names.includes(name); }
  add(...names) { for (const name of names) if (!this._names.includes(name)) this._names.push(name); }
  remove(...names) {
    for (const name of names) {
      const i = this._names.indexOf(name);
      if (i !== -1) this._names.splice(i, 1);
    }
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
    this._names[i] = name;
    return true;
  }
  forEach(callback) { this._names.slice().forEach((name, i) => callback(name, i, this)); }
  values() { return this._names[Symbol.iterator](); }
  [Symbol.iterator]() { return this._names[Symbol.iterator](); }
  toString() { return this._names.join(' '); }
}

// attributes that are also a property of the same name: text, and present-or-absent ones
const textProperties = new Set([ 'value', 'type', 'name', 'min', 'max', 'step', 'href', 'src', 'title', 'placeholder' ]);
const flagProperties = new Set([ 'checked', 'selected' ]);

export class HTMLElement extends DOMNode {
  constructor(tagName) {
    super(tagName.toUpperCase(), 1);
    this.tagName = tagName.toUpperCase();
    this.localName = tagName.toLowerCase();
    this.id = '';
    this.style = new CSSStyleDeclaration();
    this.dataset = {};
    this.tabIndex = -1;
    this._attributes = new Map();
    this.classList = new DOMTokenList();
  }
  // hidden, inert and disabled are their attributes, as in a browser: setting one false takes the attribute away
  // (<div inert> made live with div.inert = false is not inert)
  get hidden() { return this._attributes.has('hidden'); }
  set hidden(on) { this._flag('hidden', on); }
  get inert() { return this._attributes.has('inert'); }
  set inert(on) { this._flag('inert', on); }
  get disabled() { return this._attributes.has('disabled'); }
  set disabled(on) { this._flag('disabled', on); }
  _flag(name, on) {
    if (!on) this._attributes.delete(name);
    else if (!this._attributes.has(name)) this._attributes.set(name, '');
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
  setAttribute(name, value) {
    value = String(value);
    this._attributes.set(name, value);
    if (name === 'id') this.id = value;
    else if (name === 'class') this.className = value;
    else if (name === 'style') setStyleText(this.style, value);
    else if (textProperties.has(name)) this[name] = value;
    else if (flagProperties.has(name)) this[name] = true;
    // a canvas's or an image's size
    else if ((name === 'width' || name === 'height') && typeof this[name] === 'number') this[name] = parseInt(value, 10) || 0;
    else if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  }
  // id and class are read where scripts write them
  getAttribute(name) {
    if (name === 'id') return this.id !== '' || this._attributes.has('id') ? this.id : null;
    if (name === 'class') return this.classList.length > 0 || this._attributes.has('class') ? this.className : null;
    return this._attributes.get(name) ?? null;
  }
  hasAttribute(name) { return this.getAttribute(name) !== null; }
  removeAttribute(name) {
    this._attributes.delete(name);
    if (name === 'id') this.id = '';
    else if (name === 'class') this.className = '';
    else if (flagProperties.has(name)) this[name] = false;
  }
  toggleAttribute(name, force) {
    const on = force === undefined ? !this.hasAttribute(name) : !!force;
    if (on) this.setAttribute(name, '');
      else this.removeAttribute(name);
    return on;
  }
  getAttributeNames() {
    const names = [ ...this._attributes.keys() ];
    if (this.id !== '' && !this._attributes.has('id')) names.push('id');
    if (this.classList.length > 0 && !this._attributes.has('class')) names.push('class');
    return names;
  }
  setAttributeNS(namespace, name, value) { this.setAttribute(name, value); }
  getAttributeNS(namespace, name) { return this.getAttribute(name); }
  hasAttributeNS(namespace, name) { return this.hasAttribute(name); }
  removeAttributeNS(namespace, name) { this.removeAttribute(name); }
  _shallowClone() {
    const copy = document.createElement(this.localName);
    for (const [ name, value ] of this._attributes) copy.setAttribute(name, value);
    copy.id = this.id;
    copy.className = this.className;
    for (const name in this.style) copy.style[name] = this.style[name];
    for (const name in this.dataset) copy.dataset[name] = this.dataset[name];
    return copy;
  }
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
  _cssWidth() { return globalThis.innerWidth; }
  _cssHeight() { return globalThis.innerHeight; }
  getBoundingClientRect() {
    const b = this._laidOut();
    const x = b ? b[0] : 0, y = b ? b[1] : 0, width = b ? b[2] : this._cssWidth(), height = b ? b[3] : this._cssHeight();
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height };
  }
}

// which element a pointer is captured by, if any
export const pointerCapture = { target: null };

// the page's layout, for an element's size as scripts read it: runtime/overlay.js sets box, which gives an element's
// border box and borders as laid out (or null)
export const layout = { box: null };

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
    this._context = null;
    this._contextType = null;
    this._width = 300;
    this._height = 150;
  }
  // a size set clears a 2d canvas and resets its context's state then, as in a browser (even to the size it has): not
  // at the context's next call, after the script set its styles again
  get width() { return this._width; }
  set width(value) {
    this._width = value;
    const context = this._context;
    if (context !== null && context._resized) context._resized();
  }
  get height() { return this._height; }
  set height(value) {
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
    return context;
  }
  // the window's canvas fills it; others report their buffer size in css pixels
  _cssWidth() { return this._surface ? globalThis.innerWidth : this.width / devicePixelRatio; }
  _cssHeight() { return this._surface ? globalThis.innerHeight : this.height / devicePixelRatio; }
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
    this._attributes.set('src', String(url));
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
  createElementNS(namespace, tagName) {
    const element = this.createElement(tagName);
    return svgNames.has(String(tagName).toLowerCase()) ? svgName(element, svgNames.get(String(tagName).toLowerCase())) : element;
  }
  createTextNode(text) { return new CharacterData('#text', 3, String(text)); }
  createComment(text) { return new CharacterData('#comment', 8, String(text)); }
  createDocumentFragment() { return new DOMNode('#document-fragment', 11); }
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
  search: pageUrl[5] ?? '', hash: pageUrl[6] ?? '', reload() {}, assign() {}, replace() {}, toString() { return this.href; },
} : { href: document.baseURI, protocol: 'file:', host: '', hostname: '', port: '', origin: 'null', pathname: `${fileUrlPath(process.cwd())}/`, search: '', hash: '', reload() {}, assign() {}, replace() {} };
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
