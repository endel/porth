// element.style: an inline style's declarations, kept in one place (_v, by camelCase name, a custom property by its
// own) that cssText, the style attribute, getComputedStyle and runtime/overlay.js all read. Each property is an
// accessor, generated below with a literal name (scripts/gen-style.js) so that porffor's inline caches hit; a write
// that changes a value marks the element for the overlay (runtime/dom-changes.js). A property with no accessor is a
// plain field: the page reads it back, but it is not drawn (PORTH_DOM_CHECK=1 names those set on the page's elements).
import { touch, STYLE, transitionWatch } from './dom-changes.js';

// a page's few names, each worked out once
const fields = new Map(), names = new Map();
/** A CSS property's name as a style field: background-color is backgroundColor, a custom property its own name. */
export const styleField = name => {
  let out = fields.get(name);
  if (out === undefined) fields.set(name, out = name.startsWith('--') ? name : name.toLowerCase().replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()));
  return out;
};
/** A style field's CSS name: backgroundColor is background-color, WebkitMask -webkit-mask. */
export const cssName = field => {
  let out = names.get(field);
  if (out === undefined) names.set(field, out = field.startsWith('--') ? field : field.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()));
  return out;
};

const serialize = values => {
  let out = '';
  for (const name in values) {
    const value = values[name];
    if (value !== '') out += `${cssName(name)}:${value};`;
  }
  return out;
};

// a declaration list as a store of values
const parse = text => {
  const out = {};
  for (const declaration of text.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const name = declaration.slice(0, colon).trim(), value = declaration.slice(colon + 1).trim();
    if (name !== '' && value !== '') out[styleField(name)] = value;
  }
  return out;
};

export class CSSStyleDeclaration {
  /** owner: the element whose style it is, which a change marks; null for getComputedStyle's copies. */
  constructor(owner) {
    this._v = {};
    this._owner = owner;
    // cssText, written out when asked after a change (null until then)
    this._text = '';
    // the text it was set from, until a property changes: what the style attribute reads, as written
    this._source = null;
  }
  _changed(name) {
    this._text = null;
    this._source = null;
    const owner = this._owner;
    if (owner === null) return;
    touch(owner, STYLE, name);
    // (one never laid out has no style to move from, so no transition)
    if (transitionWatch.on && owner._porthId !== undefined) transitionWatch.changed.push(owner, name);
  }
  _set(field, value) {
    if ((this._v[field] ?? '') === value) return;
    this._v[field] = value;
    this._changed(field);
  }
  setProperty(name, value, priority) {
    let text = value === null || value === undefined ? '' : String(value).trim();
    if (text !== '' && priority === 'important') text += ' !important';
    this._set(styleField(String(name)), text);
  }
  getPropertyValue(name) { return this._v[styleField(String(name))] ?? ''; }
  getPropertyPriority(name) { return this.getPropertyValue(name).endsWith('!important') ? 'important' : ''; }
  removeProperty(name) {
    const field = styleField(String(name)), old = this._v[field] ?? '';
    this._set(field, '');
    return old;
  }
  /** The declarations as text, what the style attribute holds. Setting it replaces them all. */
  get cssText() { return this._text ??= serialize(this._v); }
  set cssText(text) {
    const old = this.cssText, source = text === null || text === undefined ? '' : String(text);
    this._v = parse(source);
    this._text = null;
    this._source = source;
    if (this._owner !== null && this.cssText !== old) touch(this._owner, STYLE, 'cssText');
  }
  get length() {
    let n = 0;
    for (const name in this._v) if (this._v[name] !== '') n++;
    return n;
  }
  item(i) {
    let n = 0;
    for (const name in this._v) if (this._v[name] !== '' && n++ === i) return cssName(name);
    return '';
  }
  get parentRule() { return null; }
  // generated: begin (scripts/gen-style.js writes what is between these lines)
  get alignContent() { return this._v.alignContent ?? ''; }
  set alignContent(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.alignContent ?? '') !== value) { this._v.alignContent = value; this._changed('alignContent'); } }
  get alignItems() { return this._v.alignItems ?? ''; }
  set alignItems(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.alignItems ?? '') !== value) { this._v.alignItems = value; this._changed('alignItems'); } }
  get alignSelf() { return this._v.alignSelf ?? ''; }
  set alignSelf(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.alignSelf ?? '') !== value) { this._v.alignSelf = value; this._changed('alignSelf'); } }
  get appearance() { return this._v.appearance ?? ''; }
  set appearance(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.appearance ?? '') !== value) { this._v.appearance = value; this._changed('appearance'); } }
  get background() { return this._v.background ?? ''; }
  set background(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.background ?? '') !== value) { this._v.background = value; this._changed('background'); } }
  get backgroundAttachment() { return this._v.backgroundAttachment ?? ''; }
  set backgroundAttachment(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backgroundAttachment ?? '') !== value) { this._v.backgroundAttachment = value; this._changed('backgroundAttachment'); } }
  get backgroundClip() { return this._v.backgroundClip ?? ''; }
  set backgroundClip(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backgroundClip ?? '') !== value) { this._v.backgroundClip = value; this._changed('backgroundClip'); } }
  get backgroundColor() { return this._v.backgroundColor ?? ''; }
  set backgroundColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backgroundColor ?? '') !== value) { this._v.backgroundColor = value; this._changed('backgroundColor'); } }
  get backgroundImage() { return this._v.backgroundImage ?? ''; }
  set backgroundImage(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backgroundImage ?? '') !== value) { this._v.backgroundImage = value; this._changed('backgroundImage'); } }
  get backgroundOrigin() { return this._v.backgroundOrigin ?? ''; }
  set backgroundOrigin(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backgroundOrigin ?? '') !== value) { this._v.backgroundOrigin = value; this._changed('backgroundOrigin'); } }
  get backgroundPosition() { return this._v.backgroundPosition ?? ''; }
  set backgroundPosition(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backgroundPosition ?? '') !== value) { this._v.backgroundPosition = value; this._changed('backgroundPosition'); } }
  get backgroundRepeat() { return this._v.backgroundRepeat ?? ''; }
  set backgroundRepeat(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backgroundRepeat ?? '') !== value) { this._v.backgroundRepeat = value; this._changed('backgroundRepeat'); } }
  get backgroundSize() { return this._v.backgroundSize ?? ''; }
  set backgroundSize(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backgroundSize ?? '') !== value) { this._v.backgroundSize = value; this._changed('backgroundSize'); } }
  get blockSize() { return this._v.blockSize ?? ''; }
  set blockSize(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.blockSize ?? '') !== value) { this._v.blockSize = value; this._changed('blockSize'); } }
  get border() { return this._v.border ?? ''; }
  set border(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.border ?? '') !== value) { this._v.border = value; this._changed('border'); } }
  get borderBlock() { return this._v.borderBlock ?? ''; }
  set borderBlock(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlock ?? '') !== value) { this._v.borderBlock = value; this._changed('borderBlock'); } }
  get borderBlockColor() { return this._v.borderBlockColor ?? ''; }
  set borderBlockColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockColor ?? '') !== value) { this._v.borderBlockColor = value; this._changed('borderBlockColor'); } }
  get borderBlockEnd() { return this._v.borderBlockEnd ?? ''; }
  set borderBlockEnd(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockEnd ?? '') !== value) { this._v.borderBlockEnd = value; this._changed('borderBlockEnd'); } }
  get borderBlockEndColor() { return this._v.borderBlockEndColor ?? ''; }
  set borderBlockEndColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockEndColor ?? '') !== value) { this._v.borderBlockEndColor = value; this._changed('borderBlockEndColor'); } }
  get borderBlockEndStyle() { return this._v.borderBlockEndStyle ?? ''; }
  set borderBlockEndStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockEndStyle ?? '') !== value) { this._v.borderBlockEndStyle = value; this._changed('borderBlockEndStyle'); } }
  get borderBlockEndWidth() { return this._v.borderBlockEndWidth ?? ''; }
  set borderBlockEndWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockEndWidth ?? '') !== value) { this._v.borderBlockEndWidth = value; this._changed('borderBlockEndWidth'); } }
  get borderBlockStart() { return this._v.borderBlockStart ?? ''; }
  set borderBlockStart(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockStart ?? '') !== value) { this._v.borderBlockStart = value; this._changed('borderBlockStart'); } }
  get borderBlockStartColor() { return this._v.borderBlockStartColor ?? ''; }
  set borderBlockStartColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockStartColor ?? '') !== value) { this._v.borderBlockStartColor = value; this._changed('borderBlockStartColor'); } }
  get borderBlockStartStyle() { return this._v.borderBlockStartStyle ?? ''; }
  set borderBlockStartStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockStartStyle ?? '') !== value) { this._v.borderBlockStartStyle = value; this._changed('borderBlockStartStyle'); } }
  get borderBlockStartWidth() { return this._v.borderBlockStartWidth ?? ''; }
  set borderBlockStartWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockStartWidth ?? '') !== value) { this._v.borderBlockStartWidth = value; this._changed('borderBlockStartWidth'); } }
  get borderBlockStyle() { return this._v.borderBlockStyle ?? ''; }
  set borderBlockStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockStyle ?? '') !== value) { this._v.borderBlockStyle = value; this._changed('borderBlockStyle'); } }
  get borderBlockWidth() { return this._v.borderBlockWidth ?? ''; }
  set borderBlockWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBlockWidth ?? '') !== value) { this._v.borderBlockWidth = value; this._changed('borderBlockWidth'); } }
  get borderBottom() { return this._v.borderBottom ?? ''; }
  set borderBottom(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBottom ?? '') !== value) { this._v.borderBottom = value; this._changed('borderBottom'); } }
  get borderBottomColor() { return this._v.borderBottomColor ?? ''; }
  set borderBottomColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBottomColor ?? '') !== value) { this._v.borderBottomColor = value; this._changed('borderBottomColor'); } }
  get borderBottomLeftRadius() { return this._v.borderBottomLeftRadius ?? ''; }
  set borderBottomLeftRadius(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBottomLeftRadius ?? '') !== value) { this._v.borderBottomLeftRadius = value; this._changed('borderBottomLeftRadius'); } }
  get borderBottomRightRadius() { return this._v.borderBottomRightRadius ?? ''; }
  set borderBottomRightRadius(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBottomRightRadius ?? '') !== value) { this._v.borderBottomRightRadius = value; this._changed('borderBottomRightRadius'); } }
  get borderBottomStyle() { return this._v.borderBottomStyle ?? ''; }
  set borderBottomStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBottomStyle ?? '') !== value) { this._v.borderBottomStyle = value; this._changed('borderBottomStyle'); } }
  get borderBottomWidth() { return this._v.borderBottomWidth ?? ''; }
  set borderBottomWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderBottomWidth ?? '') !== value) { this._v.borderBottomWidth = value; this._changed('borderBottomWidth'); } }
  get borderCollapse() { return this._v.borderCollapse ?? ''; }
  set borderCollapse(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderCollapse ?? '') !== value) { this._v.borderCollapse = value; this._changed('borderCollapse'); } }
  get borderColor() { return this._v.borderColor ?? ''; }
  set borderColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderColor ?? '') !== value) { this._v.borderColor = value; this._changed('borderColor'); } }
  get borderInline() { return this._v.borderInline ?? ''; }
  set borderInline(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInline ?? '') !== value) { this._v.borderInline = value; this._changed('borderInline'); } }
  get borderInlineColor() { return this._v.borderInlineColor ?? ''; }
  set borderInlineColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineColor ?? '') !== value) { this._v.borderInlineColor = value; this._changed('borderInlineColor'); } }
  get borderInlineEnd() { return this._v.borderInlineEnd ?? ''; }
  set borderInlineEnd(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineEnd ?? '') !== value) { this._v.borderInlineEnd = value; this._changed('borderInlineEnd'); } }
  get borderInlineEndColor() { return this._v.borderInlineEndColor ?? ''; }
  set borderInlineEndColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineEndColor ?? '') !== value) { this._v.borderInlineEndColor = value; this._changed('borderInlineEndColor'); } }
  get borderInlineEndStyle() { return this._v.borderInlineEndStyle ?? ''; }
  set borderInlineEndStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineEndStyle ?? '') !== value) { this._v.borderInlineEndStyle = value; this._changed('borderInlineEndStyle'); } }
  get borderInlineEndWidth() { return this._v.borderInlineEndWidth ?? ''; }
  set borderInlineEndWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineEndWidth ?? '') !== value) { this._v.borderInlineEndWidth = value; this._changed('borderInlineEndWidth'); } }
  get borderInlineStart() { return this._v.borderInlineStart ?? ''; }
  set borderInlineStart(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineStart ?? '') !== value) { this._v.borderInlineStart = value; this._changed('borderInlineStart'); } }
  get borderInlineStartColor() { return this._v.borderInlineStartColor ?? ''; }
  set borderInlineStartColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineStartColor ?? '') !== value) { this._v.borderInlineStartColor = value; this._changed('borderInlineStartColor'); } }
  get borderInlineStartStyle() { return this._v.borderInlineStartStyle ?? ''; }
  set borderInlineStartStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineStartStyle ?? '') !== value) { this._v.borderInlineStartStyle = value; this._changed('borderInlineStartStyle'); } }
  get borderInlineStartWidth() { return this._v.borderInlineStartWidth ?? ''; }
  set borderInlineStartWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineStartWidth ?? '') !== value) { this._v.borderInlineStartWidth = value; this._changed('borderInlineStartWidth'); } }
  get borderInlineStyle() { return this._v.borderInlineStyle ?? ''; }
  set borderInlineStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineStyle ?? '') !== value) { this._v.borderInlineStyle = value; this._changed('borderInlineStyle'); } }
  get borderInlineWidth() { return this._v.borderInlineWidth ?? ''; }
  set borderInlineWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderInlineWidth ?? '') !== value) { this._v.borderInlineWidth = value; this._changed('borderInlineWidth'); } }
  get borderLeft() { return this._v.borderLeft ?? ''; }
  set borderLeft(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderLeft ?? '') !== value) { this._v.borderLeft = value; this._changed('borderLeft'); } }
  get borderLeftColor() { return this._v.borderLeftColor ?? ''; }
  set borderLeftColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderLeftColor ?? '') !== value) { this._v.borderLeftColor = value; this._changed('borderLeftColor'); } }
  get borderLeftStyle() { return this._v.borderLeftStyle ?? ''; }
  set borderLeftStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderLeftStyle ?? '') !== value) { this._v.borderLeftStyle = value; this._changed('borderLeftStyle'); } }
  get borderLeftWidth() { return this._v.borderLeftWidth ?? ''; }
  set borderLeftWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderLeftWidth ?? '') !== value) { this._v.borderLeftWidth = value; this._changed('borderLeftWidth'); } }
  get borderRadius() { return this._v.borderRadius ?? ''; }
  set borderRadius(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderRadius ?? '') !== value) { this._v.borderRadius = value; this._changed('borderRadius'); } }
  get borderRight() { return this._v.borderRight ?? ''; }
  set borderRight(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderRight ?? '') !== value) { this._v.borderRight = value; this._changed('borderRight'); } }
  get borderRightColor() { return this._v.borderRightColor ?? ''; }
  set borderRightColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderRightColor ?? '') !== value) { this._v.borderRightColor = value; this._changed('borderRightColor'); } }
  get borderRightStyle() { return this._v.borderRightStyle ?? ''; }
  set borderRightStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderRightStyle ?? '') !== value) { this._v.borderRightStyle = value; this._changed('borderRightStyle'); } }
  get borderRightWidth() { return this._v.borderRightWidth ?? ''; }
  set borderRightWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderRightWidth ?? '') !== value) { this._v.borderRightWidth = value; this._changed('borderRightWidth'); } }
  get borderSpacing() { return this._v.borderSpacing ?? ''; }
  set borderSpacing(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderSpacing ?? '') !== value) { this._v.borderSpacing = value; this._changed('borderSpacing'); } }
  get borderStyle() { return this._v.borderStyle ?? ''; }
  set borderStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderStyle ?? '') !== value) { this._v.borderStyle = value; this._changed('borderStyle'); } }
  get borderTop() { return this._v.borderTop ?? ''; }
  set borderTop(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderTop ?? '') !== value) { this._v.borderTop = value; this._changed('borderTop'); } }
  get borderTopColor() { return this._v.borderTopColor ?? ''; }
  set borderTopColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderTopColor ?? '') !== value) { this._v.borderTopColor = value; this._changed('borderTopColor'); } }
  get borderTopLeftRadius() { return this._v.borderTopLeftRadius ?? ''; }
  set borderTopLeftRadius(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderTopLeftRadius ?? '') !== value) { this._v.borderTopLeftRadius = value; this._changed('borderTopLeftRadius'); } }
  get borderTopRightRadius() { return this._v.borderTopRightRadius ?? ''; }
  set borderTopRightRadius(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderTopRightRadius ?? '') !== value) { this._v.borderTopRightRadius = value; this._changed('borderTopRightRadius'); } }
  get borderTopStyle() { return this._v.borderTopStyle ?? ''; }
  set borderTopStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderTopStyle ?? '') !== value) { this._v.borderTopStyle = value; this._changed('borderTopStyle'); } }
  get borderTopWidth() { return this._v.borderTopWidth ?? ''; }
  set borderTopWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderTopWidth ?? '') !== value) { this._v.borderTopWidth = value; this._changed('borderTopWidth'); } }
  get borderWidth() { return this._v.borderWidth ?? ''; }
  set borderWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.borderWidth ?? '') !== value) { this._v.borderWidth = value; this._changed('borderWidth'); } }
  get bottom() { return this._v.bottom ?? ''; }
  set bottom(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.bottom ?? '') !== value) { this._v.bottom = value; this._changed('bottom'); } }
  get boxDecorationBreak() { return this._v.boxDecorationBreak ?? ''; }
  set boxDecorationBreak(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.boxDecorationBreak ?? '') !== value) { this._v.boxDecorationBreak = value; this._changed('boxDecorationBreak'); } }
  get boxShadow() { return this._v.boxShadow ?? ''; }
  set boxShadow(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.boxShadow ?? '') !== value) { this._v.boxShadow = value; this._changed('boxShadow'); } }
  get boxSizing() { return this._v.boxSizing ?? ''; }
  set boxSizing(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.boxSizing ?? '') !== value) { this._v.boxSizing = value; this._changed('boxSizing'); } }
  get captionSide() { return this._v.captionSide ?? ''; }
  set captionSide(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.captionSide ?? '') !== value) { this._v.captionSide = value; this._changed('captionSide'); } }
  get clear() { return this._v.clear ?? ''; }
  set clear(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.clear ?? '') !== value) { this._v.clear = value; this._changed('clear'); } }
  get color() { return this._v.color ?? ''; }
  set color(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.color ?? '') !== value) { this._v.color = value; this._changed('color'); } }
  get columnCount() { return this._v.columnCount ?? ''; }
  set columnCount(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.columnCount ?? '') !== value) { this._v.columnCount = value; this._changed('columnCount'); } }
  get columnFill() { return this._v.columnFill ?? ''; }
  set columnFill(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.columnFill ?? '') !== value) { this._v.columnFill = value; this._changed('columnFill'); } }
  get columnGap() { return this._v.columnGap ?? ''; }
  set columnGap(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.columnGap ?? '') !== value) { this._v.columnGap = value; this._changed('columnGap'); } }
  get columnRule() { return this._v.columnRule ?? ''; }
  set columnRule(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.columnRule ?? '') !== value) { this._v.columnRule = value; this._changed('columnRule'); } }
  get columnRuleColor() { return this._v.columnRuleColor ?? ''; }
  set columnRuleColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.columnRuleColor ?? '') !== value) { this._v.columnRuleColor = value; this._changed('columnRuleColor'); } }
  get columnRuleStyle() { return this._v.columnRuleStyle ?? ''; }
  set columnRuleStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.columnRuleStyle ?? '') !== value) { this._v.columnRuleStyle = value; this._changed('columnRuleStyle'); } }
  get columnRuleWidth() { return this._v.columnRuleWidth ?? ''; }
  set columnRuleWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.columnRuleWidth ?? '') !== value) { this._v.columnRuleWidth = value; this._changed('columnRuleWidth'); } }
  get columnSpan() { return this._v.columnSpan ?? ''; }
  set columnSpan(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.columnSpan ?? '') !== value) { this._v.columnSpan = value; this._changed('columnSpan'); } }
  get columnWidth() { return this._v.columnWidth ?? ''; }
  set columnWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.columnWidth ?? '') !== value) { this._v.columnWidth = value; this._changed('columnWidth'); } }
  get columns() { return this._v.columns ?? ''; }
  set columns(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.columns ?? '') !== value) { this._v.columns = value; this._changed('columns'); } }
  get containerType() { return this._v.containerType ?? ''; }
  set containerType(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.containerType ?? '') !== value) { this._v.containerType = value; this._changed('containerType'); } }
  get content() { return this._v.content ?? ''; }
  set content(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.content ?? '') !== value) { this._v.content = value; this._changed('content'); } }
  get counterIncrement() { return this._v.counterIncrement ?? ''; }
  set counterIncrement(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.counterIncrement ?? '') !== value) { this._v.counterIncrement = value; this._changed('counterIncrement'); } }
  get counterReset() { return this._v.counterReset ?? ''; }
  set counterReset(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.counterReset ?? '') !== value) { this._v.counterReset = value; this._changed('counterReset'); } }
  get cursor() { return this._v.cursor ?? ''; }
  set cursor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.cursor ?? '') !== value) { this._v.cursor = value; this._changed('cursor'); } }
  get display() { return this._v.display ?? ''; }
  set display(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.display ?? '') !== value) { this._v.display = value; this._changed('display'); } }
  get emptyCells() { return this._v.emptyCells ?? ''; }
  set emptyCells(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.emptyCells ?? '') !== value) { this._v.emptyCells = value; this._changed('emptyCells'); } }
  get flex() { return this._v.flex ?? ''; }
  set flex(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.flex ?? '') !== value) { this._v.flex = value; this._changed('flex'); } }
  get flexBasis() { return this._v.flexBasis ?? ''; }
  set flexBasis(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.flexBasis ?? '') !== value) { this._v.flexBasis = value; this._changed('flexBasis'); } }
  get flexDirection() { return this._v.flexDirection ?? ''; }
  set flexDirection(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.flexDirection ?? '') !== value) { this._v.flexDirection = value; this._changed('flexDirection'); } }
  get flexFlow() { return this._v.flexFlow ?? ''; }
  set flexFlow(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.flexFlow ?? '') !== value) { this._v.flexFlow = value; this._changed('flexFlow'); } }
  get flexGrow() { return this._v.flexGrow ?? ''; }
  set flexGrow(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.flexGrow ?? '') !== value) { this._v.flexGrow = value; this._changed('flexGrow'); } }
  get flexShrink() { return this._v.flexShrink ?? ''; }
  set flexShrink(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.flexShrink ?? '') !== value) { this._v.flexShrink = value; this._changed('flexShrink'); } }
  get flexWrap() { return this._v.flexWrap ?? ''; }
  set flexWrap(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.flexWrap ?? '') !== value) { this._v.flexWrap = value; this._changed('flexWrap'); } }
  get float() { return this._v.float ?? ''; }
  set float(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.float ?? '') !== value) { this._v.float = value; this._changed('float'); } }
  get font() { return this._v.font ?? ''; }
  set font(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.font ?? '') !== value) { this._v.font = value; this._changed('font'); } }
  get fontFamily() { return this._v.fontFamily ?? ''; }
  set fontFamily(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.fontFamily ?? '') !== value) { this._v.fontFamily = value; this._changed('fontFamily'); } }
  get fontSize() { return this._v.fontSize ?? ''; }
  set fontSize(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.fontSize ?? '') !== value) { this._v.fontSize = value; this._changed('fontSize'); } }
  get fontStyle() { return this._v.fontStyle ?? ''; }
  set fontStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.fontStyle ?? '') !== value) { this._v.fontStyle = value; this._changed('fontStyle'); } }
  get fontVariant() { return this._v.fontVariant ?? ''; }
  set fontVariant(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.fontVariant ?? '') !== value) { this._v.fontVariant = value; this._changed('fontVariant'); } }
  get fontWeight() { return this._v.fontWeight ?? ''; }
  set fontWeight(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.fontWeight ?? '') !== value) { this._v.fontWeight = value; this._changed('fontWeight'); } }
  get gap() { return this._v.gap ?? ''; }
  set gap(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gap ?? '') !== value) { this._v.gap = value; this._changed('gap'); } }
  get grid() { return this._v.grid ?? ''; }
  set grid(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.grid ?? '') !== value) { this._v.grid = value; this._changed('grid'); } }
  get gridArea() { return this._v.gridArea ?? ''; }
  set gridArea(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridArea ?? '') !== value) { this._v.gridArea = value; this._changed('gridArea'); } }
  get gridAutoColumns() { return this._v.gridAutoColumns ?? ''; }
  set gridAutoColumns(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridAutoColumns ?? '') !== value) { this._v.gridAutoColumns = value; this._changed('gridAutoColumns'); } }
  get gridAutoFlow() { return this._v.gridAutoFlow ?? ''; }
  set gridAutoFlow(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridAutoFlow ?? '') !== value) { this._v.gridAutoFlow = value; this._changed('gridAutoFlow'); } }
  get gridAutoRows() { return this._v.gridAutoRows ?? ''; }
  set gridAutoRows(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridAutoRows ?? '') !== value) { this._v.gridAutoRows = value; this._changed('gridAutoRows'); } }
  get gridColumn() { return this._v.gridColumn ?? ''; }
  set gridColumn(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridColumn ?? '') !== value) { this._v.gridColumn = value; this._changed('gridColumn'); } }
  get gridColumnEnd() { return this._v.gridColumnEnd ?? ''; }
  set gridColumnEnd(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridColumnEnd ?? '') !== value) { this._v.gridColumnEnd = value; this._changed('gridColumnEnd'); } }
  get gridColumnStart() { return this._v.gridColumnStart ?? ''; }
  set gridColumnStart(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridColumnStart ?? '') !== value) { this._v.gridColumnStart = value; this._changed('gridColumnStart'); } }
  get gridRow() { return this._v.gridRow ?? ''; }
  set gridRow(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridRow ?? '') !== value) { this._v.gridRow = value; this._changed('gridRow'); } }
  get gridRowEnd() { return this._v.gridRowEnd ?? ''; }
  set gridRowEnd(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridRowEnd ?? '') !== value) { this._v.gridRowEnd = value; this._changed('gridRowEnd'); } }
  get gridRowStart() { return this._v.gridRowStart ?? ''; }
  set gridRowStart(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridRowStart ?? '') !== value) { this._v.gridRowStart = value; this._changed('gridRowStart'); } }
  get gridTemplate() { return this._v.gridTemplate ?? ''; }
  set gridTemplate(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridTemplate ?? '') !== value) { this._v.gridTemplate = value; this._changed('gridTemplate'); } }
  get gridTemplateAreas() { return this._v.gridTemplateAreas ?? ''; }
  set gridTemplateAreas(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridTemplateAreas ?? '') !== value) { this._v.gridTemplateAreas = value; this._changed('gridTemplateAreas'); } }
  get gridTemplateColumns() { return this._v.gridTemplateColumns ?? ''; }
  set gridTemplateColumns(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridTemplateColumns ?? '') !== value) { this._v.gridTemplateColumns = value; this._changed('gridTemplateColumns'); } }
  get gridTemplateRows() { return this._v.gridTemplateRows ?? ''; }
  set gridTemplateRows(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.gridTemplateRows ?? '') !== value) { this._v.gridTemplateRows = value; this._changed('gridTemplateRows'); } }
  get height() { return this._v.height ?? ''; }
  set height(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.height ?? '') !== value) { this._v.height = value; this._changed('height'); } }
  get inlineSize() { return this._v.inlineSize ?? ''; }
  set inlineSize(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.inlineSize ?? '') !== value) { this._v.inlineSize = value; this._changed('inlineSize'); } }
  get inset() { return this._v.inset ?? ''; }
  set inset(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.inset ?? '') !== value) { this._v.inset = value; this._changed('inset'); } }
  get insetBlock() { return this._v.insetBlock ?? ''; }
  set insetBlock(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.insetBlock ?? '') !== value) { this._v.insetBlock = value; this._changed('insetBlock'); } }
  get insetBlockEnd() { return this._v.insetBlockEnd ?? ''; }
  set insetBlockEnd(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.insetBlockEnd ?? '') !== value) { this._v.insetBlockEnd = value; this._changed('insetBlockEnd'); } }
  get insetBlockStart() { return this._v.insetBlockStart ?? ''; }
  set insetBlockStart(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.insetBlockStart ?? '') !== value) { this._v.insetBlockStart = value; this._changed('insetBlockStart'); } }
  get insetInline() { return this._v.insetInline ?? ''; }
  set insetInline(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.insetInline ?? '') !== value) { this._v.insetInline = value; this._changed('insetInline'); } }
  get insetInlineEnd() { return this._v.insetInlineEnd ?? ''; }
  set insetInlineEnd(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.insetInlineEnd ?? '') !== value) { this._v.insetInlineEnd = value; this._changed('insetInlineEnd'); } }
  get insetInlineStart() { return this._v.insetInlineStart ?? ''; }
  set insetInlineStart(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.insetInlineStart ?? '') !== value) { this._v.insetInlineStart = value; this._changed('insetInlineStart'); } }
  get justifyContent() { return this._v.justifyContent ?? ''; }
  set justifyContent(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.justifyContent ?? '') !== value) { this._v.justifyContent = value; this._changed('justifyContent'); } }
  get justifyItems() { return this._v.justifyItems ?? ''; }
  set justifyItems(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.justifyItems ?? '') !== value) { this._v.justifyItems = value; this._changed('justifyItems'); } }
  get justifySelf() { return this._v.justifySelf ?? ''; }
  set justifySelf(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.justifySelf ?? '') !== value) { this._v.justifySelf = value; this._changed('justifySelf'); } }
  get left() { return this._v.left ?? ''; }
  set left(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.left ?? '') !== value) { this._v.left = value; this._changed('left'); } }
  get lineHeight() { return this._v.lineHeight ?? ''; }
  set lineHeight(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.lineHeight ?? '') !== value) { this._v.lineHeight = value; this._changed('lineHeight'); } }
  get listStyle() { return this._v.listStyle ?? ''; }
  set listStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.listStyle ?? '') !== value) { this._v.listStyle = value; this._changed('listStyle'); } }
  get listStyleImage() { return this._v.listStyleImage ?? ''; }
  set listStyleImage(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.listStyleImage ?? '') !== value) { this._v.listStyleImage = value; this._changed('listStyleImage'); } }
  get listStylePosition() { return this._v.listStylePosition ?? ''; }
  set listStylePosition(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.listStylePosition ?? '') !== value) { this._v.listStylePosition = value; this._changed('listStylePosition'); } }
  get listStyleType() { return this._v.listStyleType ?? ''; }
  set listStyleType(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.listStyleType ?? '') !== value) { this._v.listStyleType = value; this._changed('listStyleType'); } }
  get margin() { return this._v.margin ?? ''; }
  set margin(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.margin ?? '') !== value) { this._v.margin = value; this._changed('margin'); } }
  get marginBlock() { return this._v.marginBlock ?? ''; }
  set marginBlock(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.marginBlock ?? '') !== value) { this._v.marginBlock = value; this._changed('marginBlock'); } }
  get marginBlockEnd() { return this._v.marginBlockEnd ?? ''; }
  set marginBlockEnd(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.marginBlockEnd ?? '') !== value) { this._v.marginBlockEnd = value; this._changed('marginBlockEnd'); } }
  get marginBlockStart() { return this._v.marginBlockStart ?? ''; }
  set marginBlockStart(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.marginBlockStart ?? '') !== value) { this._v.marginBlockStart = value; this._changed('marginBlockStart'); } }
  get marginBottom() { return this._v.marginBottom ?? ''; }
  set marginBottom(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.marginBottom ?? '') !== value) { this._v.marginBottom = value; this._changed('marginBottom'); } }
  get marginInline() { return this._v.marginInline ?? ''; }
  set marginInline(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.marginInline ?? '') !== value) { this._v.marginInline = value; this._changed('marginInline'); } }
  get marginInlineEnd() { return this._v.marginInlineEnd ?? ''; }
  set marginInlineEnd(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.marginInlineEnd ?? '') !== value) { this._v.marginInlineEnd = value; this._changed('marginInlineEnd'); } }
  get marginInlineStart() { return this._v.marginInlineStart ?? ''; }
  set marginInlineStart(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.marginInlineStart ?? '') !== value) { this._v.marginInlineStart = value; this._changed('marginInlineStart'); } }
  get marginLeft() { return this._v.marginLeft ?? ''; }
  set marginLeft(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.marginLeft ?? '') !== value) { this._v.marginLeft = value; this._changed('marginLeft'); } }
  get marginRight() { return this._v.marginRight ?? ''; }
  set marginRight(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.marginRight ?? '') !== value) { this._v.marginRight = value; this._changed('marginRight'); } }
  get marginTop() { return this._v.marginTop ?? ''; }
  set marginTop(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.marginTop ?? '') !== value) { this._v.marginTop = value; this._changed('marginTop'); } }
  get mask() { return this._v.mask ?? ''; }
  set mask(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.mask ?? '') !== value) { this._v.mask = value; this._changed('mask'); } }
  get maskClip() { return this._v.maskClip ?? ''; }
  set maskClip(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maskClip ?? '') !== value) { this._v.maskClip = value; this._changed('maskClip'); } }
  get maskComposite() { return this._v.maskComposite ?? ''; }
  set maskComposite(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maskComposite ?? '') !== value) { this._v.maskComposite = value; this._changed('maskComposite'); } }
  get maskImage() { return this._v.maskImage ?? ''; }
  set maskImage(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maskImage ?? '') !== value) { this._v.maskImage = value; this._changed('maskImage'); } }
  get maskMode() { return this._v.maskMode ?? ''; }
  set maskMode(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maskMode ?? '') !== value) { this._v.maskMode = value; this._changed('maskMode'); } }
  get maskOrigin() { return this._v.maskOrigin ?? ''; }
  set maskOrigin(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maskOrigin ?? '') !== value) { this._v.maskOrigin = value; this._changed('maskOrigin'); } }
  get maskPosition() { return this._v.maskPosition ?? ''; }
  set maskPosition(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maskPosition ?? '') !== value) { this._v.maskPosition = value; this._changed('maskPosition'); } }
  get maskRepeat() { return this._v.maskRepeat ?? ''; }
  set maskRepeat(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maskRepeat ?? '') !== value) { this._v.maskRepeat = value; this._changed('maskRepeat'); } }
  get maskSize() { return this._v.maskSize ?? ''; }
  set maskSize(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maskSize ?? '') !== value) { this._v.maskSize = value; this._changed('maskSize'); } }
  get maxBlockSize() { return this._v.maxBlockSize ?? ''; }
  set maxBlockSize(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maxBlockSize ?? '') !== value) { this._v.maxBlockSize = value; this._changed('maxBlockSize'); } }
  get maxHeight() { return this._v.maxHeight ?? ''; }
  set maxHeight(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maxHeight ?? '') !== value) { this._v.maxHeight = value; this._changed('maxHeight'); } }
  get maxInlineSize() { return this._v.maxInlineSize ?? ''; }
  set maxInlineSize(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maxInlineSize ?? '') !== value) { this._v.maxInlineSize = value; this._changed('maxInlineSize'); } }
  get maxWidth() { return this._v.maxWidth ?? ''; }
  set maxWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maxWidth ?? '') !== value) { this._v.maxWidth = value; this._changed('maxWidth'); } }
  get minBlockSize() { return this._v.minBlockSize ?? ''; }
  set minBlockSize(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.minBlockSize ?? '') !== value) { this._v.minBlockSize = value; this._changed('minBlockSize'); } }
  get minHeight() { return this._v.minHeight ?? ''; }
  set minHeight(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.minHeight ?? '') !== value) { this._v.minHeight = value; this._changed('minHeight'); } }
  get minInlineSize() { return this._v.minInlineSize ?? ''; }
  set minInlineSize(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.minInlineSize ?? '') !== value) { this._v.minInlineSize = value; this._changed('minInlineSize'); } }
  get minWidth() { return this._v.minWidth ?? ''; }
  set minWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.minWidth ?? '') !== value) { this._v.minWidth = value; this._changed('minWidth'); } }
  get opacity() { return this._v.opacity ?? ''; }
  set opacity(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.opacity ?? '') !== value) { this._v.opacity = value; this._changed('opacity'); } }
  get order() { return this._v.order ?? ''; }
  set order(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.order ?? '') !== value) { this._v.order = value; this._changed('order'); } }
  get outline() { return this._v.outline ?? ''; }
  set outline(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.outline ?? '') !== value) { this._v.outline = value; this._changed('outline'); } }
  get outlineColor() { return this._v.outlineColor ?? ''; }
  set outlineColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.outlineColor ?? '') !== value) { this._v.outlineColor = value; this._changed('outlineColor'); } }
  get outlineOffset() { return this._v.outlineOffset ?? ''; }
  set outlineOffset(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.outlineOffset ?? '') !== value) { this._v.outlineOffset = value; this._changed('outlineOffset'); } }
  get outlineStyle() { return this._v.outlineStyle ?? ''; }
  set outlineStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.outlineStyle ?? '') !== value) { this._v.outlineStyle = value; this._changed('outlineStyle'); } }
  get outlineWidth() { return this._v.outlineWidth ?? ''; }
  set outlineWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.outlineWidth ?? '') !== value) { this._v.outlineWidth = value; this._changed('outlineWidth'); } }
  get overflow() { return this._v.overflow ?? ''; }
  set overflow(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.overflow ?? '') !== value) { this._v.overflow = value; this._changed('overflow'); } }
  get padding() { return this._v.padding ?? ''; }
  set padding(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.padding ?? '') !== value) { this._v.padding = value; this._changed('padding'); } }
  get paddingBlock() { return this._v.paddingBlock ?? ''; }
  set paddingBlock(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.paddingBlock ?? '') !== value) { this._v.paddingBlock = value; this._changed('paddingBlock'); } }
  get paddingBlockEnd() { return this._v.paddingBlockEnd ?? ''; }
  set paddingBlockEnd(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.paddingBlockEnd ?? '') !== value) { this._v.paddingBlockEnd = value; this._changed('paddingBlockEnd'); } }
  get paddingBlockStart() { return this._v.paddingBlockStart ?? ''; }
  set paddingBlockStart(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.paddingBlockStart ?? '') !== value) { this._v.paddingBlockStart = value; this._changed('paddingBlockStart'); } }
  get paddingBottom() { return this._v.paddingBottom ?? ''; }
  set paddingBottom(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.paddingBottom ?? '') !== value) { this._v.paddingBottom = value; this._changed('paddingBottom'); } }
  get paddingInline() { return this._v.paddingInline ?? ''; }
  set paddingInline(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.paddingInline ?? '') !== value) { this._v.paddingInline = value; this._changed('paddingInline'); } }
  get paddingInlineEnd() { return this._v.paddingInlineEnd ?? ''; }
  set paddingInlineEnd(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.paddingInlineEnd ?? '') !== value) { this._v.paddingInlineEnd = value; this._changed('paddingInlineEnd'); } }
  get paddingInlineStart() { return this._v.paddingInlineStart ?? ''; }
  set paddingInlineStart(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.paddingInlineStart ?? '') !== value) { this._v.paddingInlineStart = value; this._changed('paddingInlineStart'); } }
  get paddingLeft() { return this._v.paddingLeft ?? ''; }
  set paddingLeft(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.paddingLeft ?? '') !== value) { this._v.paddingLeft = value; this._changed('paddingLeft'); } }
  get paddingRight() { return this._v.paddingRight ?? ''; }
  set paddingRight(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.paddingRight ?? '') !== value) { this._v.paddingRight = value; this._changed('paddingRight'); } }
  get paddingTop() { return this._v.paddingTop ?? ''; }
  set paddingTop(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.paddingTop ?? '') !== value) { this._v.paddingTop = value; this._changed('paddingTop'); } }
  get position() { return this._v.position ?? ''; }
  set position(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.position ?? '') !== value) { this._v.position = value; this._changed('position'); } }
  get quotes() { return this._v.quotes ?? ''; }
  set quotes(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.quotes ?? '') !== value) { this._v.quotes = value; this._changed('quotes'); } }
  get right() { return this._v.right ?? ''; }
  set right(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.right ?? '') !== value) { this._v.right = value; this._changed('right'); } }
  get rowGap() { return this._v.rowGap ?? ''; }
  set rowGap(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.rowGap ?? '') !== value) { this._v.rowGap = value; this._changed('rowGap'); } }
  get tableLayout() { return this._v.tableLayout ?? ''; }
  set tableLayout(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.tableLayout ?? '') !== value) { this._v.tableLayout = value; this._changed('tableLayout'); } }
  get textAlign() { return this._v.textAlign ?? ''; }
  set textAlign(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textAlign ?? '') !== value) { this._v.textAlign = value; this._changed('textAlign'); } }
  get textDecoration() { return this._v.textDecoration ?? ''; }
  set textDecoration(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textDecoration ?? '') !== value) { this._v.textDecoration = value; this._changed('textDecoration'); } }
  get textDecorationColor() { return this._v.textDecorationColor ?? ''; }
  set textDecorationColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textDecorationColor ?? '') !== value) { this._v.textDecorationColor = value; this._changed('textDecorationColor'); } }
  get textDecorationLine() { return this._v.textDecorationLine ?? ''; }
  set textDecorationLine(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textDecorationLine ?? '') !== value) { this._v.textDecorationLine = value; this._changed('textDecorationLine'); } }
  get textDecorationStyle() { return this._v.textDecorationStyle ?? ''; }
  set textDecorationStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textDecorationStyle ?? '') !== value) { this._v.textDecorationStyle = value; this._changed('textDecorationStyle'); } }
  get textDecorationThickness() { return this._v.textDecorationThickness ?? ''; }
  set textDecorationThickness(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textDecorationThickness ?? '') !== value) { this._v.textDecorationThickness = value; this._changed('textDecorationThickness'); } }
  get textEmphasis() { return this._v.textEmphasis ?? ''; }
  set textEmphasis(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textEmphasis ?? '') !== value) { this._v.textEmphasis = value; this._changed('textEmphasis'); } }
  get textEmphasisColor() { return this._v.textEmphasisColor ?? ''; }
  set textEmphasisColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textEmphasisColor ?? '') !== value) { this._v.textEmphasisColor = value; this._changed('textEmphasisColor'); } }
  get textEmphasisPosition() { return this._v.textEmphasisPosition ?? ''; }
  set textEmphasisPosition(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textEmphasisPosition ?? '') !== value) { this._v.textEmphasisPosition = value; this._changed('textEmphasisPosition'); } }
  get textEmphasisStyle() { return this._v.textEmphasisStyle ?? ''; }
  set textEmphasisStyle(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textEmphasisStyle ?? '') !== value) { this._v.textEmphasisStyle = value; this._changed('textEmphasisStyle'); } }
  get textIndent() { return this._v.textIndent ?? ''; }
  set textIndent(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textIndent ?? '') !== value) { this._v.textIndent = value; this._changed('textIndent'); } }
  get textTransform() { return this._v.textTransform ?? ''; }
  set textTransform(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textTransform ?? '') !== value) { this._v.textTransform = value; this._changed('textTransform'); } }
  get top() { return this._v.top ?? ''; }
  set top(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.top ?? '') !== value) { this._v.top = value; this._changed('top'); } }
  get verticalAlign() { return this._v.verticalAlign ?? ''; }
  set verticalAlign(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.verticalAlign ?? '') !== value) { this._v.verticalAlign = value; this._changed('verticalAlign'); } }
  get visibility() { return this._v.visibility ?? ''; }
  set visibility(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.visibility ?? '') !== value) { this._v.visibility = value; this._changed('visibility'); } }
  get whiteSpace() { return this._v.whiteSpace ?? ''; }
  set whiteSpace(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.whiteSpace ?? '') !== value) { this._v.whiteSpace = value; this._changed('whiteSpace'); } }
  get width() { return this._v.width ?? ''; }
  set width(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.width ?? '') !== value) { this._v.width = value; this._changed('width'); } }
  get zIndex() { return this._v.zIndex ?? ''; }
  set zIndex(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.zIndex ?? '') !== value) { this._v.zIndex = value; this._changed('zIndex'); } }
  get aspectRatio() { return this._v.aspectRatio ?? ''; }
  set aspectRatio(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.aspectRatio ?? '') !== value) { this._v.aspectRatio = value; this._changed('aspectRatio'); } }
  get transformOrigin() { return this._v.transformOrigin ?? ''; }
  set transformOrigin(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.transformOrigin ?? '') !== value) { this._v.transformOrigin = value; this._changed('transformOrigin'); } }
  get transform() { return this._v.transform ?? ''; }
  set transform(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.transform ?? '') !== value) { this._v.transform = value; this._changed('transform'); } }
  get translate() { return this._v.translate ?? ''; }
  set translate(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.translate ?? '') !== value) { this._v.translate = value; this._changed('translate'); } }
  get rotate() { return this._v.rotate ?? ''; }
  set rotate(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.rotate ?? '') !== value) { this._v.rotate = value; this._changed('rotate'); } }
  get scale() { return this._v.scale ?? ''; }
  set scale(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.scale ?? '') !== value) { this._v.scale = value; this._changed('scale'); } }
  get letterSpacing() { return this._v.letterSpacing ?? ''; }
  set letterSpacing(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.letterSpacing ?? '') !== value) { this._v.letterSpacing = value; this._changed('letterSpacing'); } }
  get textShadow() { return this._v.textShadow ?? ''; }
  set textShadow(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textShadow ?? '') !== value) { this._v.textShadow = value; this._changed('textShadow'); } }
  get animation() { return this._v.animation ?? ''; }
  set animation(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.animation ?? '') !== value) { this._v.animation = value; this._changed('animation'); } }
  get animationName() { return this._v.animationName ?? ''; }
  set animationName(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.animationName ?? '') !== value) { this._v.animationName = value; this._changed('animationName'); } }
  get animationDuration() { return this._v.animationDuration ?? ''; }
  set animationDuration(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.animationDuration ?? '') !== value) { this._v.animationDuration = value; this._changed('animationDuration'); } }
  get animationDelay() { return this._v.animationDelay ?? ''; }
  set animationDelay(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.animationDelay ?? '') !== value) { this._v.animationDelay = value; this._changed('animationDelay'); } }
  get animationTimingFunction() { return this._v.animationTimingFunction ?? ''; }
  set animationTimingFunction(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.animationTimingFunction ?? '') !== value) { this._v.animationTimingFunction = value; this._changed('animationTimingFunction'); } }
  get animationIterationCount() { return this._v.animationIterationCount ?? ''; }
  set animationIterationCount(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.animationIterationCount ?? '') !== value) { this._v.animationIterationCount = value; this._changed('animationIterationCount'); } }
  get animationDirection() { return this._v.animationDirection ?? ''; }
  set animationDirection(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.animationDirection ?? '') !== value) { this._v.animationDirection = value; this._changed('animationDirection'); } }
  get animationFillMode() { return this._v.animationFillMode ?? ''; }
  set animationFillMode(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.animationFillMode ?? '') !== value) { this._v.animationFillMode = value; this._changed('animationFillMode'); } }
  get animationPlayState() { return this._v.animationPlayState ?? ''; }
  set animationPlayState(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.animationPlayState ?? '') !== value) { this._v.animationPlayState = value; this._changed('animationPlayState'); } }
  get transition() { return this._v.transition ?? ''; }
  set transition(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.transition ?? '') !== value) { this._v.transition = value; this._changed('transition'); } }
  get transitionProperty() { return this._v.transitionProperty ?? ''; }
  set transitionProperty(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.transitionProperty ?? '') !== value) { this._v.transitionProperty = value; this._changed('transitionProperty'); } }
  get transitionDuration() { return this._v.transitionDuration ?? ''; }
  set transitionDuration(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.transitionDuration ?? '') !== value) { this._v.transitionDuration = value; this._changed('transitionDuration'); } }
  get transitionDelay() { return this._v.transitionDelay ?? ''; }
  set transitionDelay(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.transitionDelay ?? '') !== value) { this._v.transitionDelay = value; this._changed('transitionDelay'); } }
  get transitionTimingFunction() { return this._v.transitionTimingFunction ?? ''; }
  set transitionTimingFunction(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.transitionTimingFunction ?? '') !== value) { this._v.transitionTimingFunction = value; this._changed('transitionTimingFunction'); } }
  get fill() { return this._v.fill ?? ''; }
  set fill(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.fill ?? '') !== value) { this._v.fill = value; this._changed('fill'); } }
  get fillOpacity() { return this._v.fillOpacity ?? ''; }
  set fillOpacity(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.fillOpacity ?? '') !== value) { this._v.fillOpacity = value; this._changed('fillOpacity'); } }
  get fillRule() { return this._v.fillRule ?? ''; }
  set fillRule(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.fillRule ?? '') !== value) { this._v.fillRule = value; this._changed('fillRule'); } }
  get stroke() { return this._v.stroke ?? ''; }
  set stroke(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.stroke ?? '') !== value) { this._v.stroke = value; this._changed('stroke'); } }
  get strokeWidth() { return this._v.strokeWidth ?? ''; }
  set strokeWidth(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.strokeWidth ?? '') !== value) { this._v.strokeWidth = value; this._changed('strokeWidth'); } }
  get strokeLinecap() { return this._v.strokeLinecap ?? ''; }
  set strokeLinecap(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.strokeLinecap ?? '') !== value) { this._v.strokeLinecap = value; this._changed('strokeLinecap'); } }
  get strokeLinejoin() { return this._v.strokeLinejoin ?? ''; }
  set strokeLinejoin(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.strokeLinejoin ?? '') !== value) { this._v.strokeLinejoin = value; this._changed('strokeLinejoin'); } }
  get strokeDasharray() { return this._v.strokeDasharray ?? ''; }
  set strokeDasharray(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.strokeDasharray ?? '') !== value) { this._v.strokeDasharray = value; this._changed('strokeDasharray'); } }
  get strokeDashoffset() { return this._v.strokeDashoffset ?? ''; }
  set strokeDashoffset(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.strokeDashoffset ?? '') !== value) { this._v.strokeDashoffset = value; this._changed('strokeDashoffset'); } }
  get strokeOpacity() { return this._v.strokeOpacity ?? ''; }
  set strokeOpacity(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.strokeOpacity ?? '') !== value) { this._v.strokeOpacity = value; this._changed('strokeOpacity'); } }
  get strokeMiterlimit() { return this._v.strokeMiterlimit ?? ''; }
  set strokeMiterlimit(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.strokeMiterlimit ?? '') !== value) { this._v.strokeMiterlimit = value; this._changed('strokeMiterlimit'); } }
  get stopColor() { return this._v.stopColor ?? ''; }
  set stopColor(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.stopColor ?? '') !== value) { this._v.stopColor = value; this._changed('stopColor'); } }
  get stopOpacity() { return this._v.stopOpacity ?? ''; }
  set stopOpacity(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.stopOpacity ?? '') !== value) { this._v.stopOpacity = value; this._changed('stopOpacity'); } }
  get objectFit() { return this._v.objectFit ?? ''; }
  set objectFit(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.objectFit ?? '') !== value) { this._v.objectFit = value; this._changed('objectFit'); } }
  get objectPosition() { return this._v.objectPosition ?? ''; }
  set objectPosition(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.objectPosition ?? '') !== value) { this._v.objectPosition = value; this._changed('objectPosition'); } }
  get pointerEvents() { return this._v.pointerEvents ?? ''; }
  set pointerEvents(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.pointerEvents ?? '') !== value) { this._v.pointerEvents = value; this._changed('pointerEvents'); } }
  get placeItems() { return this._v.placeItems ?? ''; }
  set placeItems(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.placeItems ?? '') !== value) { this._v.placeItems = value; this._changed('placeItems'); } }
  get placeSelf() { return this._v.placeSelf ?? ''; }
  set placeSelf(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.placeSelf ?? '') !== value) { this._v.placeSelf = value; this._changed('placeSelf'); } }
  get placeContent() { return this._v.placeContent ?? ''; }
  set placeContent(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.placeContent ?? '') !== value) { this._v.placeContent = value; this._changed('placeContent'); } }
  get filter() { return this._v.filter ?? ''; }
  set filter(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.filter ?? '') !== value) { this._v.filter = value; this._changed('filter'); } }
  get backdropFilter() { return this._v.backdropFilter ?? ''; }
  set backdropFilter(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backdropFilter ?? '') !== value) { this._v.backdropFilter = value; this._changed('backdropFilter'); } }
  get overflowX() { return this._v.overflowX ?? ''; }
  set overflowX(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.overflowX ?? '') !== value) { this._v.overflowX = value; this._changed('overflowX'); } }
  get overflowY() { return this._v.overflowY ?? ''; }
  set overflowY(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.overflowY ?? '') !== value) { this._v.overflowY = value; this._changed('overflowY'); } }
  get textOverflow() { return this._v.textOverflow ?? ''; }
  set textOverflow(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.textOverflow ?? '') !== value) { this._v.textOverflow = value; this._changed('textOverflow'); } }
  get wordBreak() { return this._v.wordBreak ?? ''; }
  set wordBreak(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.wordBreak ?? '') !== value) { this._v.wordBreak = value; this._changed('wordBreak'); } }
  get wordSpacing() { return this._v.wordSpacing ?? ''; }
  set wordSpacing(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.wordSpacing ?? '') !== value) { this._v.wordSpacing = value; this._changed('wordSpacing'); } }
  get overflowWrap() { return this._v.overflowWrap ?? ''; }
  set overflowWrap(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.overflowWrap ?? '') !== value) { this._v.overflowWrap = value; this._changed('overflowWrap'); } }
  get userSelect() { return this._v.userSelect ?? ''; }
  set userSelect(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.userSelect ?? '') !== value) { this._v.userSelect = value; this._changed('userSelect'); } }
  get touchAction() { return this._v.touchAction ?? ''; }
  set touchAction(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.touchAction ?? '') !== value) { this._v.touchAction = value; this._changed('touchAction'); } }
  get willChange() { return this._v.willChange ?? ''; }
  set willChange(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.willChange ?? '') !== value) { this._v.willChange = value; this._changed('willChange'); } }
  get mixBlendMode() { return this._v.mixBlendMode ?? ''; }
  set mixBlendMode(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.mixBlendMode ?? '') !== value) { this._v.mixBlendMode = value; this._changed('mixBlendMode'); } }
  get clipPath() { return this._v.clipPath ?? ''; }
  set clipPath(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.clipPath ?? '') !== value) { this._v.clipPath = value; this._changed('clipPath'); } }
  get direction() { return this._v.direction ?? ''; }
  set direction(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.direction ?? '') !== value) { this._v.direction = value; this._changed('direction'); } }
  get writingMode() { return this._v.writingMode ?? ''; }
  set writingMode(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.writingMode ?? '') !== value) { this._v.writingMode = value; this._changed('writingMode'); } }
  get fontStretch() { return this._v.fontStretch ?? ''; }
  set fontStretch(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.fontStretch ?? '') !== value) { this._v.fontStretch = value; this._changed('fontStretch'); } }
  get imageRendering() { return this._v.imageRendering ?? ''; }
  set imageRendering(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.imageRendering ?? '') !== value) { this._v.imageRendering = value; this._changed('imageRendering'); } }
  get backfaceVisibility() { return this._v.backfaceVisibility ?? ''; }
  set backfaceVisibility(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backfaceVisibility ?? '') !== value) { this._v.backfaceVisibility = value; this._changed('backfaceVisibility'); } }
  get perspective() { return this._v.perspective ?? ''; }
  set perspective(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.perspective ?? '') !== value) { this._v.perspective = value; this._changed('perspective'); } }
  get cssFloat() { return this._v.float ?? ''; }
  set cssFloat(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.float ?? '') !== value) { this._v.float = value; this._changed('float'); } }
  get webkitTransform() { return this._v.transform ?? ''; }
  set webkitTransform(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.transform ?? '') !== value) { this._v.transform = value; this._changed('transform'); } }
  get webkitTransformOrigin() { return this._v.transformOrigin ?? ''; }
  set webkitTransformOrigin(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.transformOrigin ?? '') !== value) { this._v.transformOrigin = value; this._changed('transformOrigin'); } }
  get webkitTransition() { return this._v.transition ?? ''; }
  set webkitTransition(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.transition ?? '') !== value) { this._v.transition = value; this._changed('transition'); } }
  get webkitAnimation() { return this._v.animation ?? ''; }
  set webkitAnimation(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.animation ?? '') !== value) { this._v.animation = value; this._changed('animation'); } }
  get webkitUserSelect() { return this._v.userSelect ?? ''; }
  set webkitUserSelect(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.userSelect ?? '') !== value) { this._v.userSelect = value; this._changed('userSelect'); } }
  get webkitBackdropFilter() { return this._v.backdropFilter ?? ''; }
  set webkitBackdropFilter(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.backdropFilter ?? '') !== value) { this._v.backdropFilter = value; this._changed('backdropFilter'); } }
  get webkitFilter() { return this._v.filter ?? ''; }
  set webkitFilter(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.filter ?? '') !== value) { this._v.filter = value; this._changed('filter'); } }
  get webkitMaskImage() { return this._v.maskImage ?? ''; }
  set webkitMaskImage(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.maskImage ?? '') !== value) { this._v.maskImage = value; this._changed('maskImage'); } }
  // generated: end
}
