// DOMParser for XML: the tree loaders read (Collada, 3MF, SVG, XMP metadata). Names keep their case and prefixes;
// no namespaces resolved, no DTDs, and selectors are compounds of tag, #id, .class and [attr] joined by space or >.
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const decode = text => text.indexOf('&') === -1 ? text : text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, x) =>
  x[0] === '#' ? String.fromCodePoint(x[1] === 'x' ? parseInt(x.slice(2), 16) : Number(x.slice(1))) : entities[x] ?? all);

const matchCompound = (node, compound) => {
  for (const [ token ] of compound.matchAll(/\[[^\]]+\]|[#.]?[^#.\[]+/g)) {
    if (token === '*') continue;
    if (token[0] === '#') { if (node.getAttribute('id') !== token.slice(1)) return false; }
    else if (token[0] === '.') { if (!(node.getAttribute('class') ?? '').split(/\s+/).includes(token.slice(1))) return false; }
    else if (token[0] === '[') {
      const eq = token.indexOf('='), name = token.slice(1, eq === -1 ? -1 : eq).trim();
      if (!node.hasAttribute(name)) return false;
      if (eq !== -1 && node.getAttribute(name) !== token.slice(eq + 1, -1).trim().replace(/^["']|["']$/g, '')) return false;
    } else if (node.nodeName !== token.replace(/\\/g, '')) return false;
  }
  return true;
};

// steps right to left: [ compound, combinator to the step on its left ]
const matchSteps = (node, steps, at, scope) => {
  if (!matchCompound(node, steps[at][0])) return false;
  if (at === 0) return true;
  const left = steps[at - 1][0];
  if (steps[at][1] === '>') {
    if (left === ':scope') return node.parentNode === scope;
    return node.parentNode !== null && node.parentNode.nodeType === 1 && matchSteps(node.parentNode, steps, at - 1, scope);
  }
  for (let up = node.parentNode; up !== null && up.nodeType === 1; up = up.parentNode) {
    if (left === ':scope' ? up === scope : matchSteps(up, steps, at - 1, scope)) return true;
  }
  return false;
};

const parseSelector = selector => String(selector).split(',').map(part => {
  const steps = [];
  let combinator = ' ';
  for (const word of part.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/)) {
    if (word === '>') combinator = '>';
    else { steps.push([ word, combinator ]); combinator = ' '; }
  }
  return steps;
});

class XMLNode {
  constructor(nodeType, nodeName) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.parentNode = null;
    this.childNodes = [];
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
  get parentElement() { return this.parentNode !== null && this.parentNode.nodeType === 1 ? this.parentNode : null; }
  get children() { return this.childNodes.filter(x => x.nodeType === 1); }
  get firstElementChild() { return this.childNodes.find(x => x.nodeType === 1) ?? null; }
  get childElementCount() { return this.children.length; }
  get nextSibling() {
    const list = this.parentNode?.childNodes;
    return list ? list[list.indexOf(this) + 1] ?? null : null;
  }
  get textContent() {
    if (this.nodeType === 3) return this.nodeValue;
    let out = '';
    for (const child of this.childNodes) out += child.textContent;
    return out;
  }
  hasChildNodes() { return this.childNodes.length > 0; }
  appendChild(node) {
    this.childNodes.push(node);
    node.parentNode = this;
    return node;
  }
  _walk(visit) {
    for (const child of this.childNodes) {
      if (child.nodeType !== 1) continue;
      if (visit(child) === true) return true;
      if (child._walk(visit)) return true;
    }
    return false;
  }
  getElementsByTagName(name) {
    const out = [];
    this._walk(x => { if (name === '*' || x.nodeName === name) out.push(x); });
    return out;
  }
  getElementsByTagNameNS(namespace, name) {
    const out = [];
    this._walk(x => { if (name === '*' || x.localName === name) out.push(x); });
    return out;
  }
  getElementById(id) { return this.querySelector(`[id="${id}"]`); }
  querySelectorAll(selector) {
    const alternatives = parseSelector(selector), out = [];
    this._walk(x => { if (alternatives.some(steps => matchSteps(x, steps, steps.length - 1, this))) out.push(x); });
    return out;
  }
  querySelector(selector) {
    const alternatives = parseSelector(selector);
    let found = null;
    this._walk(x => {
      if (!alternatives.some(steps => matchSteps(x, steps, steps.length - 1, this))) return false;
      found = x;
      return true;
    });
    return found;
  }
}

class XMLElement extends XMLNode {
  constructor(name) {
    super(1, name);
    this.tagName = name;
    this.localName = name.slice(name.indexOf(':') + 1);
    this.prefix = name.includes(':') ? name.slice(0, name.indexOf(':')) : null;
    this.namespaceURI = null;
    this.attributes = [];
    this._values = new Map();
    // what SVG readers ask of an element that was never styled or laid out
    this.style = { getPropertyValue: () => '' };
  }
  get id() { return this.getAttribute('id') ?? ''; }
  getAttribute(name) { return this._values.get(name) ?? null; }
  getAttributeNS(namespace, name) {
    for (const attribute of this.attributes) if (attribute.localName === name) return attribute.value;
    return null;
  }
  hasAttribute(name) { return this._values.has(name); }
  hasAttributes() { return this.attributes.length > 0; }
  getAttributeNames() { return this.attributes.map(x => x.name); }
  setAttribute(name, value) {
    const text = String(value), known = this.attributes.find(x => x.name === name);
    if (known) known.value = known.nodeValue = text;
    else this.attributes.push({ name, nodeName: name, localName: name.slice(name.indexOf(':') + 1), value: text, nodeValue: text });
    this._values.set(name, text);
  }
  matches(selector) { return parseSelector(selector).some(steps => matchSteps(this, steps, steps.length - 1, this)); }
}

class XMLDocument extends XMLNode {
  constructor() {
    super(9, '#document');
  }
  get documentElement() { return this.childNodes.find(x => x.nodeType === 1) ?? null; }
}

const parseXml = text => {
  const document = new XMLDocument(), length = text.length;
  let node = document, at = 0;
  const addText = (value, type) => {
    const child = new XMLNode(type, type === 3 ? '#text' : type === 4 ? '#cdata-section' : '#comment');
    child.nodeValue = child.data = value;
    // cdata reads as text
    if (type === 4) child.nodeType = 3;
    node.appendChild(child);
  };
  while (at < length) {
    const open = text.indexOf('<', at);
    if (open === -1) {
      if (node !== document && at < length) addText(decode(text.slice(at)), 3);
      break;
    }
    if (open > at && node !== document) addText(decode(text.slice(at, open)), 3);
    if (text.startsWith('<!--', open)) {
      const end = text.indexOf('-->', open + 4);
      addText(text.slice(open + 4, end === -1 ? length : end), 8);
      at = end === -1 ? length : end + 3;
    } else if (text.startsWith('<![CDATA[', open)) {
      const end = text.indexOf(']]>', open + 9);
      addText(text.slice(open + 9, end === -1 ? length : end), 4);
      at = end === -1 ? length : end + 3;
    } else if (text[open + 1] === '?') {
      const end = text.indexOf('?>', open);
      at = end === -1 ? length : end + 2;
    } else if (text[open + 1] === '!') {
      // doctype, with its internal subset if it has one
      let end = open, depth = 0;
      for (; end < length; end++) {
        if (text[end] === '[') depth++;
        else if (text[end] === ']') depth--;
        else if (text[end] === '>' && depth <= 0) break;
      }
      at = end + 1;
    } else if (text[open + 1] === '/') {
      const end = text.indexOf('>', open);
      if (node.parentNode !== null) node = node.parentNode;
      at = end === -1 ? length : end + 1;
    } else {
      // the tag ends at the first > outside a quoted value
      let end = open + 1, quote = '';
      for (; end < length; end++) {
        const c = text[end];
        if (quote) { if (c === quote) quote = ''; }
        else if (c === '"' || c === '\'') quote = c;
        else if (c === '>') break;
      }
      const closed = text[end - 1] === '/', inner = text.slice(open + 1, closed ? end - 1 : end);
      const name = /^[^\s/]+/.exec(inner)?.[0] ?? '';
      const element = new XMLElement(name);
      for (const [ , key, a, b ] of inner.slice(name.length).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) element.setAttribute(key, decode(a ?? b));
      node.appendChild(element);
      if (!closed) node = element;
      at = end + 1;
    }
  }
  return document;
};

export class DOMParser {
  parseFromString(text) { return parseXml(String(text)); }
}
