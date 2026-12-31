// CanvasRenderingContext2D over platform/porth_canvas.c (plutovg): paths, gradients, patterns, images and text.
// The DOM's state lives here; drawing calls go down as numbers, and pixels come back for texture uploads
import { fontFaces } from './native.js';
import { stats } from './stats.js';
import { contextFactories, document } from './dom.js';

Porffor.c`
#include "porth_canvas.h"
#include "porth_html.h"
`;

// --- bindings

const SAVE = 0, RESTORE = 1, MATRIX = 2, COLOR = 3, ALPHA = 4, OPERATOR = 5, LINE = 6, BEGIN = 7, MOVE = 8, LINE_TO = 9, QUAD = 10,
  CUBIC = 11, ARC = 12, RECT = 13, ROUND_RECT = 14, CLOSE = 15, FILL = 16, STROKE = 17, CLIP = 18, FILL_RECT = 19, STROKE_RECT = 20,
  CLEAR_RECT = 21, RESIZE = 22, DESTROY = 23;

const op = (id, code, a, b, c, d, e, f) => {
  Porffor.c`porth_canvas_op((int)NUM(${id}), (int)NUM(${code}), (float)NUM(${a}), (float)NUM(${b}), (float)NUM(${c}), (float)NUM(${d}), (float)NUM(${e}), (float)NUM(${f}));`;
};
const createCanvas = (w, h) => {
  let out = 0;
  Porffor.c`${out} = porth_canvas_create((int)NUM(${w}), (int)NUM(${h}));`;
  return out;
};
// rows x cols rgba pixels from (sx, sy) of one image to (dx, dy) of another, each given with its width
const copyRows = (from, fromWidth, sx, sy, to, toWidth, dx, dy, cols, rows) => {
  Porffor.c`{
  const uint8_t *src = (const uint8_t *)PW_VIEW(${from}) + ((size_t)NUM(${sy}) * (size_t)NUM(${fromWidth}) + (size_t)NUM(${sx})) * 4;
  uint8_t *dst = (uint8_t *)PW_VIEW(${to}) + ((size_t)NUM(${dy}) * (size_t)NUM(${toWidth}) + (size_t)NUM(${dx})) * 4;
  for (int r = 0; r < (int)NUM(${rows}); r++) memcpy(dst + (size_t)r * (size_t)NUM(${toWidth}) * 4, src + (size_t)r * (size_t)NUM(${fromWidth}) * 4, (size_t)NUM(${cols}) * 4);
}`;
};
const readCanvas = (id, pixels) => {
  const capacity = pixels.byteLength;
  Porffor.c`porth_canvas_read((int)NUM(${id}), (uint8_t *)PW_VIEW(${pixels}), (size_t)NUM(${capacity}));`;
};
const writeCanvas = (id, pixels, x, y, w, h) => {
  Porffor.c`porth_canvas_write((int)NUM(${id}), (const uint8_t *)PW_VIEW(${pixels}), (int)NUM(${x}), (int)NUM(${y}), (int)NUM(${w}), (int)NUM(${h}));`;
};
const setGradient = (id, radial, geometry, stops, count) => {
  Porffor.c`porth_canvas_gradient((int)NUM(${id}), (int)NUM(${radial}), (const float *)PW_VIEW(${geometry}), (const float *)PW_VIEW(${stops}), (int)NUM(${count}));`;
};
const setDash = (id, offset, dashes, count) => {
  Porffor.c`porth_canvas_dash((int)NUM(${id}), (float)NUM(${offset}), (const float *)PW_VIEW(${dashes}), (int)NUM(${count}));`;
};
const drawPixels = (id, pixels, w, h, box) => {
  Porffor.c`{ const float *b = (const float *)PW_VIEW(${box}); porth_canvas_draw_image((int)NUM(${id}), (const uint8_t *)PW_VIEW(${pixels}), (int)NUM(${w}), (int)NUM(${h}), b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]); }`;
};
const drawPixelsKept = (id, pixels, w, h, key, box) => {
  Porffor.c`{ const float *b = (const float *)PW_VIEW(${box}); porth_canvas_draw_image_kept((int)NUM(${id}), (const uint8_t *)PW_VIEW(${pixels}), (int)NUM(${w}), (int)NUM(${h}), NUM(${key}), b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]); }`;
};
const drawCanvas = (id, src, box) => {
  Porffor.c`{ const float *b = (const float *)PW_VIEW(${box}); porth_canvas_draw_canvas((int)NUM(${id}), (int)NUM(${src}), b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]); }`;
};
const setPatternKept = (id, pixels, w, h, key) => {
  Porffor.c`porth_canvas_pattern_kept((int)NUM(${id}), (const uint8_t *)PW_VIEW(${pixels}), (int)NUM(${w}), (int)NUM(${h}), NUM(${key}));`;
};
// pixels that never change (an image's, a bitmap's, a pattern's copy) get a key once, which porth_canvas.c keeps
// their converted surface by; never reused, so a buffer freed and another at its address can't share one. Kept on
// what holds the pixels, with them (an <img> given another src has other pixels, and another key)
let nextPixelKey = 1;
const pixelKey = (owner, pixels) => {
  if (owner._keyedPixels !== pixels) {
    owner._keyedPixels = pixels;
    owner._pixelKey = nextPixelKey++;
  }
  return owner._pixelKey;
};
// the faces of a font-family list at a weight and style (porth_html.h's porth_font_list), and what moves when a list
// asked for again may have others
const fontList = (families, weight, italic) => {
  let out = 0;
  Porffor.c`{ char *s = pw_cstr(${families}); ${out} = (double)(uintptr_t)porth_font_list_of(s, (int)NUM(${weight}), (int)NUM(${italic})); free(s); }`;
  return out;
};
const fontsVersion = () => {
  let out = 0;
  Porffor.c`${out} = porth_fonts_version;`;
  return out;
};
const selectFont = (id, list, size) => {
  Porffor.c`porth_canvas_font((int)NUM(${id}), (struct porth_font_list *)(uintptr_t)NUM(${list}), (float)NUM(${size}));`;
};
const drawText = (id, text, x, y, stroke) => {
  Porffor.c`{ char *s = pw_cstr(${text}); porth_canvas_text((int)NUM(${id}), s, (float)NUM(${x}), (float)NUM(${y}), (int)NUM(${stroke})); free(s); }`;
};
// a Path2D's commands filled (0), stroked (1) or clipped (2)
const drawPath = (id, mode, evenOdd, path) => {
  const ops = path._buffer(), count = ops.length / 7;
  Porffor.c`porth_canvas_path((int)NUM(${id}), (int)NUM(${mode}), (int)NUM(${evenOdd}), (const float *)PW_VIEW(${ops}), (int)NUM(${count}));`;
};
// SVG path data's commands, as plutovg parses it
const parsePath = (data, into) => {
  let buffer = new Float32Array(7 * 64), n = 0, capacity = 0;
  for (;;) {
    capacity = buffer.length / 7;
    Porffor.c`{ char *s = pw_cstr(${data}); ${n} = porth_canvas_parse_path(s, (float *)PW_VIEW(${buffer}), (int)NUM(${capacity})); free(s); }`;
    if (n <= capacity) break;
    buffer = new Float32Array(7 * n);
  }
  for (let i = 0; i < n * 7; i++) into.push(buffer[i]);
};
const measure = (id, text, out) => {
  Porffor.c`{ char *s = pw_cstr(${text}); porth_canvas_measure((int)NUM(${id}), s, (float *)PW_VIEW(${out})); free(s); }`;
};

// --- colors

const named = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', lime: '#00ff00', blue: '#0000ff', yellow: '#ffff00',
  cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff', gray: '#808080', grey: '#808080', silver: '#c0c0c0',
  orange: '#ffa500', purple: '#800080', pink: '#ffc0cb', brown: '#a52a2a', navy: '#000080', teal: '#008080', maroon: '#800000',
  olive: '#808000', gold: '#ffd700', transparent: '#00000000',
};

const hslToRgb = (h, s, l) => {
  const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [ f(0), f(8), f(4) ];
};

const colorCache = new Map();
/** A css color as [ r, g, b, a ], each 0 to 1; what can't be read is opaque black. */
export const parseColor = style => {
  const cached = colorCache.get(style);
  if (cached) return cached;
  let out = [ 0, 0, 0, 1 ];
  let s = String(style).trim().toLowerCase();
  if (named[s]) s = named[s];
  if (s[0] === '#') {
    let hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) hex = [ ...hex ].map(x => x + x).join('');
    out = [ parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255, hex.length >= 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1 ];
  } else {
    const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(s);
    if (fn) {
      const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
      const alpha = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
      if (fn[1][0] === 'r') {
        const channel = x => (x.endsWith('%') ? parseFloat(x) * 2.55 : parseFloat(x)) / 255;
        out = [ channel(parts[0]), channel(parts[1]), channel(parts[2]), alpha ];
      } else {
        const [ r, g, b ] = hslToRgb(((parseFloat(parts[0]) % 360) + 360) % 360, parseFloat(parts[1]) / 100, parseFloat(parts[2]) / 100);
        out = [ r, g, b, alpha ];
      }
    }
  }
  if (colorCache.size < 4096) colorCache.set(style, out);
  return out;
};

// --- paints

class CanvasGradient {
  constructor(radial, geometry) {
    this._radial = radial;
    this._geometry = new Float32Array(geometry);
    this._stops = [];
  }
  addColorStop(offset, color) {
    const [ r, g, b, a ] = parseColor(color);
    this._stops.push([ offset, r, g, b, a ]);
    this._stops.sort((x, y) => x[0] - y[0]);
    this._packed = null;
  }
  _pack() {
    if (!this._packed) {
      this._packed = new Float32Array(Math.max(1, this._stops.length) * 5);
      for (let i = 0; i < this._stops.length; i++) this._packed.set(this._stops[i], i * 5);
    }
    return this._packed;
  }
}

class CanvasPattern {
  constructor(pixels, width, height) {
    this._pixels = pixels;
    this._width = width;
    this._height = height;
  }
  setTransform() {}
}

const sourcePixels = source => source._pixels ?? source.data ?? null;
const sourceWidth = source => source.naturalWidth || source.videoWidth || source.width;
const sourceHeight = source => source.naturalHeight || source.videoHeight || source.height;

const operators = {
  'source-over': 0, copy: 1, clear: 2, 'destination-over': 3, 'source-in': 4, 'destination-in': 5, 'source-out': 6,
  'destination-out': 7, 'source-atop': 8, 'destination-atop': 9, xor: 10,
};
const caps = { butt: 0, round: 1, square: 2 }, joins = { miter: 0, round: 1, bevel: 2 };

// "italic bold 24px/1.2 'Lilita One', sans-serif" -> what faces are chosen by
const fontCache = new Map();
const parseFont = font => {
  let out = fontCache.get(font);
  if (out) return out;
  out = { size: 10, families: 'sans-serif', weight: 400, italic: 0, list: 0, version: -1 };
  const m = /^(.*?)(\d+(?:\.\d+)?)(px|pt|em|rem)(?:\s*\/\s*[\d.a-z%]+)?\s+(.+)$/i.exec(font.trim());
  if (m) {
    const before = m[1].toLowerCase(), weight = /\b(\d{1,4})\b/.exec(before);
    out.size = parseFloat(m[2]) * (m[3] === 'pt' ? 4 / 3 : m[3] === 'px' ? 1 : 16);
    out.families = m[4];
    out.weight = weight ? Number(weight[1]) : /\bbold(er)?\b/.test(before) ? 700 : 400;
    out.italic = /\b(italic|oblique)\b/.test(before) ? 1 : 0;
  }
  fontCache.set(font, out);
  return out;
};

// the @font-face rules of the page's stylesheets, for text drawn before the page is laid out, or by a page with none:
// read again when the head has other children than it had
let headNodes = 0;
const readSheets = () => {
  const nodes = document.head.childNodes;
  if (nodes.length === headNodes) return;
  headNodes = nodes.length;
  for (const node of nodes) {
    const css = node.localName === 'style' ? node.textContent : '';
    if (css.includes('@font-face')) fontFaces(css);
  }
};

// a canvas dimension as the platform sees it: a whole number of pixels, never negative
const wholeSize = value => value > 0 ? Math.floor(value) : 0;

// what save() keeps, by name: the matrix and dash arrays are shared, as both are replaced, never changed in place
class SavedState {
  constructor(c) {
    this.fillStyle = c.fillStyle;
    this.strokeStyle = c.strokeStyle;
    this.globalAlpha = c.globalAlpha;
    this.lineWidth = c.lineWidth;
    this.lineCap = c.lineCap;
    this.lineJoin = c.lineJoin;
    this.miterLimit = c.miterLimit;
    this.lineDashOffset = c.lineDashOffset;
    this.font = c.font;
    this.textAlign = c.textAlign;
    this.textBaseline = c.textBaseline;
    this.direction = c.direction;
    this.letterSpacing = c.letterSpacing;
    this.globalCompositeOperation = c.globalCompositeOperation;
    this.imageSmoothingEnabled = c.imageSmoothingEnabled;
    this.shadowBlur = c.shadowBlur;
    this.shadowColor = c.shadowColor;
    this.shadowOffsetX = c.shadowOffsetX;
    this.shadowOffsetY = c.shadowOffsetY;
    this.filter = c.filter;
    this.matrix = c._matrix;
    this.dash = c._dash;
  }
}

// --- Path2D: a path of its own, its commands kept here (7 numbers each, an op's code and its numbers) and drawn by
// fill(path), stroke(path) or clip(path). new Path2D("M0 0L10 10") is SVG path data, as plutovg reads it

class Path2D {
  constructor(source) {
    this._ops = [];
    this._penX = 0;
    this._penY = 0;
    this._floats = null;
    if (source instanceof Path2D) {
      this._ops = source._ops.slice();
      this._penX = source._penX;
      this._penY = source._penY;
    } else if (typeof source === 'string' && source !== '') {
      parsePath(source, this._ops);
      const n = this._ops.length;
      if (n >= 7) {
        this._penX = this._ops[n - 6];
        this._penY = this._ops[n - 5];
      }
    }
  }
  _push(code, a, b, c, d, e, f) {
    this._ops.push(code, a, b, c, d, e, f);
    this._floats = null;
  }
  _buffer() {
    if (this._floats === null) this._floats = new Float32Array(this._ops);
    return this._floats;
  }
  moveTo(x, y) {
    this._penX = x; this._penY = y;
    this._push(MOVE, x, y, 0, 0, 0, 0);
  }
  lineTo(x, y) {
    this._penX = x; this._penY = y;
    this._push(LINE_TO, x, y, 0, 0, 0, 0);
  }
  quadraticCurveTo(cx, cy, x, y) {
    this._penX = x; this._penY = y;
    this._push(QUAD, cx, cy, x, y, 0, 0);
  }
  bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
    this._penX = x; this._penY = y;
    this._push(CUBIC, c1x, c1y, c2x, c2y, x, y);
  }
  arc(x, y, radius, start, end, counterclockwise) {
    this._penX = x + Math.cos(end) * radius; this._penY = y + Math.sin(end) * radius;
    this._push(ARC, x, y, radius, start, end, counterclockwise ? 1 : 0);
  }
  rect(x, y, w, h) {
    this._penX = x; this._penY = y;
    this._push(RECT, x, y, w, h, 0, 0);
  }
  roundRect(x, y, w, h, radii) {
    const first = Array.isArray(radii) ? radii[0] : radii, radius = typeof first === 'object' && first !== null ? first.x : first ?? 0;
    this._penX = x; this._penY = y;
    this._push(ROUND_RECT, x, y, w, h, Math.min(radius, Math.abs(w) / 2, Math.abs(h) / 2), 0);
  }
  closePath() { this._push(CLOSE, 0, 0, 0, 0, 0, 0); }
  // another path's commands after these, through a matrix ({ a, b, c, d, e, f }) when one is given
  addPath(path, m) {
    const ops = path._ops;
    const a = m?.a ?? 1, b = m?.b ?? 0, c = m?.c ?? 0, d = m?.d ?? 1, e = m?.e ?? 0, f = m?.f ?? 0;
    const identity = a === 1 && b === 0 && c === 0 && d === 1 && e === 0 && f === 0;
    for (let i = 0; i < ops.length; i += 7) {
      const code = ops[i];
      const v = [ ops[i + 1], ops[i + 2], ops[i + 3], ops[i + 4], ops[i + 5], ops[i + 6] ];
      if (!identity) {
        // the points' coordinates (an arc's or a rectangle's sizes are only scaled: the matrix is taken to be a
        // translation and a uniform scale there)
        const points = code === MOVE || code === LINE_TO ? 1 : code === QUAD ? 2 : code === CUBIC ? 3 : code === ARC || code === RECT || code === ROUND_RECT ? 1 : 0;
        for (let p = 0; p < points; p++) {
          const x = v[p * 2], y = v[p * 2 + 1];
          v[p * 2] = a * x + c * y + e;
          v[p * 2 + 1] = b * x + d * y + f;
        }
        const scale = Math.hypot(a, b);
        if (code === ARC) v[2] *= scale;
        else if (code === RECT || code === ROUND_RECT) { v[2] *= scale; v[3] *= scale; v[4] *= scale; }
      }
      this._push(code, v[0], v[1], v[2], v[3], v[4], v[5]);
    }
  }
}
globalThis.Path2D = Path2D;

class CanvasRenderingContext2D {
  constructor(canvas) {
    this.canvas = canvas;
    this._width = wholeSize(canvas.width);
    this._height = wholeSize(canvas.height);
    this._id = createCanvas(this._width, this._height);
    this._pixelCache = null;
    // what was drawn, counted: readback compares it, as does the page's overlay to repaint a canvas shown in the page
    // (runtime/overlay.js)
    this._version = 0;
    this._readVersion = -1;
    this._stack = [];
    this._reset();
  }
  _reset() {
    this.fillStyle = '#000000';
    this.strokeStyle = '#000000';
    this.globalAlpha = 1;
    this.lineWidth = 1;
    this.lineCap = 'butt';
    this.lineJoin = 'miter';
    this.miterLimit = 10;
    this.lineDashOffset = 0;
    this.font = '10px sans-serif';
    this.textAlign = 'start';
    this.textBaseline = 'alphabetic';
    this.direction = 'ltr';
    this.letterSpacing = '0px';
    this.globalCompositeOperation = 'source-over';
    this.imageSmoothingEnabled = true;
    this.shadowBlur = 0;
    this.shadowColor = 'rgba(0, 0, 0, 0)';
    this.shadowOffsetX = 0;
    this.shadowOffsetY = 0;
    this.filter = 'none';
    this._matrix = [ 1, 0, 0, 1, 0, 0 ];
    this._dash = [];
    this._fontSet = '';
    this._fontsVersion = 0;
    this._penX = 0;
    this._penY = 0;
  }

  // the canvas's width or height set: cleared, with fresh state
  _resized() {
    this._width = wholeSize(this.canvas.width);
    this._height = wholeSize(this.canvas.height);
    op(this._id, RESIZE, this._width, this._height, 0, 0, 0, 0);
    this._version++;
    this._pixelCache = null;
    this._stack = [];
    this._reset();
  }
  // every call starts here: a resized canvas is a cleared one with fresh state
  _begin() {
    const canvas = this.canvas;
    if (wholeSize(canvas.width) !== this._width || wholeSize(canvas.height) !== this._height) {
      this._width = wholeSize(canvas.width);
      this._height = wholeSize(canvas.height);
      op(this._id, RESIZE, this._width, this._height, 0, 0, 0, 0);
      this._version++;
      this._pixelCache = null;
      this._stack = [];
      this._reset();
    }
    return this._id;
  }
  _draw() {
    this._version++;
    const id = this._begin();
    op(id, ALPHA, this.globalAlpha, 0, 0, 0, 0, 0);
    op(id, OPERATOR, operators[this.globalCompositeOperation] ?? 0, 0, 0, 0, 0, 0);
    return id;
  }
  _paint(id, style) {
    if (style instanceof CanvasGradient) setGradient(id, style._radial ? 1 : 0, style._geometry, style._pack(), style._stops.length);
    else if (style instanceof CanvasPattern) setPatternKept(id, style._pixels, style._width, style._height, pixelKey(style, style._pixels));
    else {
      const color = parseColor(style);
      op(id, COLOR, color[0], color[1], color[2], color[3], 0, 0);
    }
  }
  _line(id) {
    op(id, LINE, this.lineWidth, caps[this.lineCap] ?? 0, joins[this.lineJoin] ?? 0, this.miterLimit, 0, 0);
    const dash = new Float32Array(Math.max(1, this._dash.length));
    dash.set(this._dash);
    setDash(id, this.lineDashOffset, dash, this._dash.length);
  }
  // the canvas's pixels as straight rgba, read back only after something drew
  _readPixels() {
    const id = this._begin(), size = this._width * this._height * 4;
    if (this._pixelCache === null || this._pixelCache.length !== size) {
      this._pixelCache = new Uint8Array(size);
      this._readVersion = -1;
    }
    if (this._readVersion !== this._version) {
      const start = performance.now();
      readCanvas(id, this._pixelCache);
      this._readVersion = this._version;
      stats.canvas += performance.now() - start;
    }
    return this._pixelCache;
  }

  // state
  save() {
    const id = this._begin();
    this._stack.push(new SavedState(this));
    op(id, SAVE, 0, 0, 0, 0, 0, 0);
  }
  restore() {
    const id = this._begin(), state = this._stack.pop();
    if (!state) return;
    this.fillStyle = state.fillStyle;
    this.strokeStyle = state.strokeStyle;
    this.globalAlpha = state.globalAlpha;
    this.lineWidth = state.lineWidth;
    this.lineCap = state.lineCap;
    this.lineJoin = state.lineJoin;
    this.miterLimit = state.miterLimit;
    this.lineDashOffset = state.lineDashOffset;
    this.font = state.font;
    this.textAlign = state.textAlign;
    this.textBaseline = state.textBaseline;
    this.direction = state.direction;
    this.letterSpacing = state.letterSpacing;
    this.globalCompositeOperation = state.globalCompositeOperation;
    this.imageSmoothingEnabled = state.imageSmoothingEnabled;
    this.shadowBlur = state.shadowBlur;
    this.shadowColor = state.shadowColor;
    this.shadowOffsetX = state.shadowOffsetX;
    this.shadowOffsetY = state.shadowOffsetY;
    this.filter = state.filter;
    this._matrix = state.matrix;
    this._dash = state.dash;
    this._fontSet = '';
    op(id, RESTORE, 0, 0, 0, 0, 0, 0);
  }
  reset() {
    const id = this._begin();
    op(id, RESIZE, this._width, this._height, 0, 0, 0, 0);
    this._stack = [];
    this._reset();
    this._version++;
  }

  // transforms
  _setMatrix(m) {
    this._matrix = m;
    op(this._begin(), MATRIX, m[0], m[1], m[2], m[3], m[4], m[5]);
  }
  transform(a, b, c, d, e, f) {
    const m = this._matrix;
    this._setMatrix([ m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5] ]);
  }
  setTransform(a, b, c, d, e, f) {
    this._setMatrix(typeof a === 'object' && a !== null ? [ a.a, a.b, a.c, a.d, a.e, a.f ] : [ a ?? 1, b ?? 0, c ?? 0, d ?? 1, e ?? 0, f ?? 0 ]);
  }
  resetTransform() { this._setMatrix([ 1, 0, 0, 1, 0, 0 ]); }
  translate(x, y) { this.transform(1, 0, 0, 1, x, y); }
  scale(x, y) { this.transform(x, 0, 0, y, 0, 0); }
  rotate(angle) { this.transform(Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0); }
  getTransform() {
    const m = this._matrix;
    return { a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5], is2D: true, isIdentity: m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0 };
  }

  // paths
  beginPath() { op(this._begin(), BEGIN, 0, 0, 0, 0, 0, 0); }
  closePath() { op(this._begin(), CLOSE, 0, 0, 0, 0, 0, 0); }
  moveTo(x, y) {
    this._penX = x; this._penY = y;
    op(this._begin(), MOVE, x, y, 0, 0, 0, 0);
  }
  lineTo(x, y) {
    this._penX = x; this._penY = y;
    op(this._begin(), LINE_TO, x, y, 0, 0, 0, 0);
  }
  quadraticCurveTo(cx, cy, x, y) {
    this._penX = x; this._penY = y;
    op(this._begin(), QUAD, cx, cy, x, y, 0, 0);
  }
  bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
    this._penX = x; this._penY = y;
    op(this._begin(), CUBIC, c1x, c1y, c2x, c2y, x, y);
  }
  arc(x, y, radius, start, end, counterclockwise) {
    this._penX = x + Math.cos(end) * radius; this._penY = y + Math.sin(end) * radius;
    op(this._begin(), ARC, x, y, radius, start, end, counterclockwise ? 1 : 0);
  }
  // the arc of this radius tangent to the lines pen->(x1,y1) and (x1,y1)->(x2,y2)
  arcTo(x1, y1, x2, y2, radius) {
    const x0 = this._penX, y0 = this._penY;
    const ax = x0 - x1, ay = y0 - y1, bx = x2 - x1, by = y2 - y1, la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    const cross = ax * by - ay * bx;
    if (la === 0 || lb === 0 || radius === 0 || Math.abs(cross) < 1e-9) return this.lineTo(x1, y1);
    const angle = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)))), distance = radius / Math.tan(angle / 2);
    const sx = x1 + ax / la * distance, sy = y1 + ay / la * distance, ex = x1 + bx / lb * distance, ey = y1 + by / lb * distance;
    const side = cross < 0 ? 1 : -1, cx = sx + side * -ay / la * radius, cy = sy + side * ax / la * radius;
    this.lineTo(sx, sy);
    this.arc(cx, cy, radius, Math.atan2(sy - cy, sx - cx), Math.atan2(ey - cy, ex - cx), cross > 0);
  }
  ellipse(x, y, radiusX, radiusY, rotation, start, end, counterclockwise) {
    if (radiusX === radiusY) return this.arc(x, y, radiusX, start + rotation, end + rotation, counterclockwise);
    // short chords: plutovg's arc is circular, and the matrix can't change inside a path
    let sweep = end - start;
    if (counterclockwise) { if (sweep > 0) sweep -= Math.PI * 2 * Math.ceil(sweep / (Math.PI * 2)); }
      else if (sweep < 0) sweep += Math.PI * 2 * Math.ceil(-sweep / (Math.PI * 2));
    if (Math.abs(end - start) >= Math.PI * 2) sweep = counterclockwise ? -Math.PI * 2 : Math.PI * 2;
    const steps = Math.max(8, Math.ceil(Math.abs(sweep) / (Math.PI / 24))), cos = Math.cos(rotation), sin = Math.sin(rotation);
    for (let i = 0; i <= steps; i++) {
      const t = start + sweep * i / steps, px = Math.cos(t) * radiusX, py = Math.sin(t) * radiusY;
      this.lineTo(x + px * cos - py * sin, y + px * sin + py * cos);
    }
  }
  rect(x, y, w, h) {
    this._penX = x; this._penY = y;
    op(this._begin(), RECT, x, y, w, h, 0, 0);
  }
  roundRect(x, y, w, h, radii) {
    const first = Array.isArray(radii) ? radii[0] : radii, radius = typeof first === 'object' && first !== null ? first.x : first ?? 0;
    this._penX = x; this._penY = y;
    op(this._begin(), ROUND_RECT, x, y, w, h, Math.min(radius, Math.abs(w) / 2, Math.abs(h) / 2), 0);
  }

  // each with a Path2D, or the current path
  fill(a, b) {
    const id = this._draw(), path = a instanceof Path2D ? a : null, rule = path ? b : typeof a === 'string' ? a : b;
    this._paint(id, this.fillStyle);
    if (path) drawPath(id, 0, rule === 'evenodd' ? 1 : 0, path);
      else op(id, FILL, rule === 'evenodd' ? 1 : 0, 0, 0, 0, 0, 0);
  }
  stroke(path) {
    const id = this._draw();
    this._paint(id, this.strokeStyle);
    this._line(id);
    if (path instanceof Path2D) drawPath(id, 1, 0, path);
      else op(id, STROKE, 0, 0, 0, 0, 0, 0);
  }
  clip(a, b) {
    const path = a instanceof Path2D ? a : null, rule = path ? b : typeof a === 'string' ? a : b;
    if (path) drawPath(this._begin(), 2, rule === 'evenodd' ? 1 : 0, path);
      else op(this._begin(), CLIP, rule === 'evenodd' ? 1 : 0, 0, 0, 0, 0, 0);
  }
  isPointInPath() { return false; }
  isPointInStroke() { return false; }

  fillRect(x, y, w, h) {
    const id = this._draw();
    this._paint(id, this.fillStyle);
    op(id, FILL_RECT, x, y, w, h, 0, 0);
  }
  strokeRect(x, y, w, h) {
    const id = this._draw();
    this._paint(id, this.strokeStyle);
    this._line(id);
    op(id, STROKE_RECT, x, y, w, h, 0, 0);
  }
  clearRect(x, y, w, h) {
    this._version++;
    op(this._begin(), CLEAR_RECT, x, y, w, h, 0, 0);
  }

  setLineDash(segments) { this._dash = [ ...segments ]; }
  getLineDash() { return this._dash.slice(); }

  // images
  drawImage(source, ...a) {
    const w = sourceWidth(source), h = sourceHeight(source);
    const box = () => new Float32Array(a.length === 2 ? [ 0, 0, w, h, a[0], a[1], w, h ] : a.length === 4 ? [ 0, 0, w, h, a[0], a[1], a[2], a[3] ] : a);
    // another 2d canvas: drawn from its own surface, not read back to rgba and converted again
    if (source?._contextType === '2d' && source._context instanceof CanvasRenderingContext2D) {
      if (!w || !h) return;
      const src = source._context._begin();
      drawCanvas(this._draw(), src, box());
      return;
    }
    const pixels = sourcePixels(source);
    if (pixels === null || !w || !h) return;
    // an image's or a bitmap's pixels never change: converted once
    if (source.naturalWidth > 0 || source instanceof globalThis.ImageBitmap) drawPixelsKept(this._draw(), pixels, w, h, pixelKey(source, pixels), box());
      else drawPixels(this._draw(), pixels, w, h, box());
  }
  createPattern(source) {
    const pixels = sourcePixels(source);
    return pixels === null ? null : new CanvasPattern(new Uint8Array(pixels), sourceWidth(source), sourceHeight(source));
  }
  createLinearGradient(x0, y0, x1, y1) { return new CanvasGradient(false, [ x0, y0, x1, y1, 0, 0 ]); }
  createRadialGradient(x0, y0, r0, x1, y1, r1) { return new CanvasGradient(true, [ x0, y0, r0, x1, y1, r1 ]); }
  createConicGradient() { return new CanvasGradient(false, [ 0, 0, 0, 0, 0, 0 ]); }

  getImageData(x, y, w, h) {
    const pixels = this._readPixels(), cw = this._width, ch = this._height, data = new Uint8ClampedArray(w * h * 4);
    // the part of the rectangle that lies on the canvas; the rest stays transparent
    const x0 = Math.max(0, x), x1 = Math.min(cw, x + w), y0 = Math.max(0, y), y1 = Math.min(ch, y + h);
    if (x1 > x0 && y1 > y0) copyRows(pixels, cw, x0, y0, data, w, x0 - x, y0 - y, x1 - x0, y1 - y0);
    return new ImageData(data, w, h);
  }
  createImageData(w, h) { return new ImageData(typeof w === 'number' ? w : w.width, typeof w === 'number' ? h : w.height); }
  putImageData(image, dx, dy) {
    this._version++;
    writeCanvas(this._begin(), image.data, dx, dy, image.width, image.height);
  }

  // text
  _useFont(id) {
    readSheets();
    const version = fontsVersion();
    if (this._fontSet === this.font && this._fontsVersion === version) return;
    const font = parseFont(this.font);
    if (font.version !== version) {
      font.list = fontList(font.families, font.weight, font.italic);
      font.version = version;
    }
    selectFont(id, font.list, font.size);
    this._fontSet = this.font;
    this._fontsVersion = version;
  }
  _metrics(id, text) {
    const out = new Float32Array(7);
    measure(id, text, out);
    return out;
  }
  _text(text, x, y, stroke) {
    const start = performance.now();
    this._drawText(text, x, y, stroke);
    stats.canvas += performance.now() - start;
  }
  _drawText(text, x, y, stroke) {
    const id = this._draw(), string = String(text);
    this._useFont(id);
    const m = this._metrics(id, string), align = this.textAlign, baseline = this.textBaseline;
    const ox = align === 'center' ? -m[0] / 2 : align === 'right' || align === 'end' ? -m[0] : 0;
    const oy = baseline === 'top' || baseline === 'hanging' ? m[1] : baseline === 'middle' ? (m[1] - m[2]) / 2 :
      baseline === 'bottom' || baseline === 'ideographic' ? -m[2] : 0;
    this._paint(id, stroke ? this.strokeStyle : this.fillStyle);
    if (stroke) this._line(id);
    drawText(id, string, x + ox, y + oy, stroke);
  }
  fillText(text, x, y) { this._text(text, x, y, 0); }
  strokeText(text, x, y) { this._text(text, x, y, 1); }
  measureText(text) {
    const id = this._begin();
    this._useFont(id);
    const m = this._metrics(id, String(text));
    return {
      width: m[0],
      actualBoundingBoxLeft: -m[3], actualBoundingBoxRight: m[3] + m[5],
      actualBoundingBoxAscent: -m[4], actualBoundingBoxDescent: m[4] + m[6],
      fontBoundingBoxAscent: m[1], fontBoundingBoxDescent: m[2],
      emHeightAscent: m[1], emHeightDescent: m[2], alphabeticBaseline: 0, hangingBaseline: m[1], ideographicBaseline: -m[2],
    };
  }

  getContextAttributes() { return { alpha: true, colorSpace: 'srgb', desynchronized: false, willReadFrequently: false }; }
}

contextFactories['2d'] = canvas => new CanvasRenderingContext2D(canvas);
// a path's arcTo and ellipse, as the context's: drawn with its lineTo and arc, from its pen
Path2D.prototype.arcTo = CanvasRenderingContext2D.prototype.arcTo;
Path2D.prototype.ellipse = CanvasRenderingContext2D.prototype.ellipse;
globalThis.CanvasRenderingContext2D = CanvasRenderingContext2D;
globalThis.CanvasGradient = CanvasGradient;
globalThis.CanvasPattern = CanvasPattern;
