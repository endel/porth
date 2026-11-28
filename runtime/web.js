// browser APIs around the page: fetch for local resources, image bitmaps, navigator, storage, observers.
// bin/porth.js renames the page's free uses of the fetch and crypto globals to the __porth_ names set here,
// which keeps porffor's node versions (and the network stack behind them) out of the program
import { DOMParser } from './xml.js';
import { decodeImageBytes, randomFill } from './native.js';
import { createObjectURL, revokeObjectURL, readUrl, isRemote } from './resources.js';
import { httpRequest } from './net.js';
import { DOMEvent, DOMEventTarget, DOMNode, HTMLElement, HTMLCanvasElement } from './dom.js';

// --- fetch

class FetchHeaders {
  constructor(init) {
    this._map = new Map();
    if (init instanceof FetchHeaders) for (const [ key, value ] of init._map) this._map.set(key, value);
      else if (Array.isArray(init)) for (const [ key, value ] of init) this.set(key, value);
      else if (init) for (const key in init) this.set(key, init[key]);
  }
  get(name) { return this._map.get(String(name).toLowerCase()) ?? null; }
  set(name, value) { this._map.set(String(name).toLowerCase(), String(value)); }
  append(name, value) { this.set(name, this.has(name) ? `${this.get(name)}, ${value}` : value); }
  has(name) { return this._map.has(String(name).toLowerCase()); }
  delete(name) { this._map.delete(String(name).toLowerCase()); }
  forEach(callback) { for (const [ key, value ] of this._map) callback(value, key, this); }
  entries() { return this._map.entries(); }
  keys() { return this._map.keys(); }
  values() { return this._map.values(); }
  [Symbol.iterator]() { return this._map.entries(); }
}

const contentTypes = {
  json: 'application/json', js: 'text/javascript', txt: 'text/plain', html: 'text/html', css: 'text/css', xml: 'application/xml',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', bin: 'application/octet-stream', wasm: 'application/wasm',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', woff2: 'font/woff2', ttf: 'font/ttf',
};
const contentType = url => contentTypes[/\.([a-z0-9]+)(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase()] ?? 'application/octet-stream';

// a queue of chunks: what fetch bodies and `new Response(stream)` need, no backpressure or byob readers
class ByteStream {
  constructor(source = {}) {
    this._chunks = [];
    this._waiting = [];
    this._closed = false;
    this._error = null;
    this.locked = false;
    this._source = source;
    const controller = {
      enqueue: chunk => { this._chunks.push(chunk); this._settle(); },
      close: () => { this._closed = true; this._settle(); },
      error: err => { this._error = err ?? new Error('stream errored'); this._closed = true; this._settle(); },
      desiredSize: 1,
    };
    this._controller = controller;
    if (typeof source.start === 'function') source.start(controller);
  }
  _settle() {
    while (this._waiting.length > 0 && (this._chunks.length > 0 || this._closed)) {
      const [ resolve, reject ] = this._waiting.shift();
      if (this._chunks.length > 0) resolve({ done: false, value: this._chunks.shift() });
      else if (this._error) reject(this._error);
      else resolve({ done: true, value: undefined });
    }
  }
  _read() {
    return new Promise((resolve, reject) => {
      this._waiting.push([ resolve, reject ]);
      if (this._chunks.length === 0 && !this._closed && typeof this._source.pull === 'function') this._source.pull(this._controller);
      this._settle();
    });
  }
  getReader() {
    this.locked = true;
    return {
      read: () => this._read(),
      releaseLock: () => { this.locked = false; },
      cancel: () => { this._closed = true; this._chunks.length = 0; this._settle(); return Promise.resolve(); },
      closed: Promise.resolve(),
    };
  }
  cancel() { return this.getReader().cancel(); }
  // every chunk, joined
  async _collect() {
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await this._read();
      if (done) break;
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value.buffer ?? value);
      parts.push(bytes);
      size += bytes.length;
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const part of parts) { all.set(part, at); at += part.length; }
    return all;
  }
}

class FetchResponse {
  constructor(body, init = {}) {
    // a stream's bytes arrive later: readers wait on _ready
    this._ready = body instanceof ByteStream ? body._collect().then(bytes => { this._bytes = bytes; }) : null;
    this._bytes = body == null || this._ready ? new Uint8Array(0) : typeof body === 'string' ? new TextEncoder().encode(body) :
      body instanceof Uint8Array ? body : new Uint8Array(body.buffer ?? body);
    this.status = init.status ?? 200;
    this.statusText = init.statusText ?? '';
    this.ok = this.status >= 200 && this.status < 300;
    this.headers = new FetchHeaders(init.headers);
    this.url = init.url ?? '';
    this.type = 'basic';
    this.redirected = false;
    this.bodyUsed = false;
    this._stream = null;
  }
  get body() {
    if (this._stream === null) {
      this._stream = new ByteStream({
        start: controller => {
          Promise.resolve(this._ready).then(() => {
            if (this._bytes.length > 0) controller.enqueue(this._bytes);
            controller.close();
          });
        },
      });
    }
    return this._stream;
  }
  arrayBuffer() {
    this.bodyUsed = true;
    return Promise.resolve(this._ready).then(() => {
      const bytes = this._bytes;
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    });
  }
  bytes() { return this.arrayBuffer().then(x => new Uint8Array(x)); }
  text() {
    this.bodyUsed = true;
    return Promise.resolve(this._ready).then(() => new TextDecoder().decode(this._bytes));
  }
  json() { return this.text().then(x => JSON.parse(x)); }
  blob() { return this.arrayBuffer().then(x => new Blob([ x ], { type: this.headers.get('content-type') ?? '' })); }
  clone() { return new FetchResponse(this._bytes, { status: this.status, statusText: this.statusText, headers: this.headers, url: this.url }); }
}

class FetchRequest {
  constructor(input, init = {}) {
    this.url = typeof input === 'string' ? input : input.url ?? String(input);
    this.method = init.method ?? 'GET';
    this.headers = new FetchHeaders(init.headers);
    this.signal = init.signal ?? null;
  }
}

const fetchLocal = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url ?? String(input);
  if (isRemote(url)) {
    const sent = new FetchHeaders(init?.headers ?? (typeof input === 'object' ? input.headers : undefined));
    const body = init?.body;
    if (typeof body === 'string' && !sent.has('content-type')) sent.set('content-type', 'text/plain;charset=UTF-8');
    const got = await httpRequest(url, (init?.method ?? 'GET').toUpperCase(), [ ...sent.entries() ], body);
    return new FetchResponse(got.body, { status: got.status, statusText: got.statusText, headers: got.headers, url });
  }
  // after the current task, like a network response
  await new Promise(resolve => setTimeout(resolve, 0));
  const bytes = await readUrl(url);
  if (bytes === null) {
    if (process.env.PORTH_DEBUG) console.error(`porth: fetch ${url} 404 (not found)`);
    return new FetchResponse(null, { status: 404, statusText: 'Not Found', url });
  }
  return new FetchResponse(bytes, { url, headers: { 'content-type': contentType(url), 'content-length': String(bytes.byteLength) } });
};

// porffor imports node's version of a global wherever its name appears as an identifier, even a local one:
// here they are only ever spelled as strings
globalThis.__porth_fetch = fetchLocal;
globalThis.__porth_Headers = FetchHeaders;
globalThis.__porth_Request = FetchRequest;
globalThis.__porth_Response = FetchResponse;
globalThis.__porth_ReadableStream = ByteStream;
globalThis['fetch'] = fetchLocal;
globalThis['Headers'] = FetchHeaders;
globalThis['Request'] = FetchRequest;
globalThis['Response'] = FetchResponse;

// --- crypto: the random half, subtle is not here

const randomCrypto = {
  getRandomValues(array) {
    randomFill(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    return array;
  },
  randomUUID() {
    const b = new Uint8Array(16);
    randomFill(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex = '';
    for (let i = 0; i < 16; i++) hex += (b[i] + 256).toString(16).slice(1);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  },
};
globalThis.__porth_crypto = randomCrypto;
globalThis['crypto'] = randomCrypto;

// --- images

class ImageBitmap {
  constructor(width, height, pixels) {
    this.width = width;
    this.height = height;
    this._pixels = pixels;
  }
  close() { this._pixels = null; }
}

const flipRows = (pixels, width, height) => {
  const out = new Uint8Array(pixels.length), row = width * 4;
  for (let y = 0; y < height; y++) out.set(pixels.subarray(y * row, (y + 1) * row), (height - 1 - y) * row);
  return out;
};

const createImageBitmap = async (source, ...rest) => {
  const options = (rest.length === 1 || rest.length === 5 ? rest[rest.length - 1] : null) ?? {};
  let width = 0, height = 0, pixels = null;
  if (source instanceof Blob) {
    const image = decodeImageBytes(new Uint8Array(await source.arrayBuffer()));
    if (image === null) throw new DOMException('The source image could not be decoded.', 'InvalidStateError');
    width = image.width; height = image.height; pixels = image.pixels;
  } else {
    width = source.naturalWidth || source.width;
    height = source.naturalHeight || source.height;
    const from = source._pixels ?? source.data ?? null;
    pixels = from === null ? new Uint8Array(width * height * 4) : new Uint8Array(from);
  }
  if (options.imageOrientation === 'flipY') pixels = flipRows(pixels, width, height);
  if (options.premultiplyAlpha === 'premultiply') {
    for (let i = 0; i < pixels.length; i += 4) {
      const a = pixels[i + 3];
      if (a === 255) continue;
      pixels[i] = (pixels[i] * a + 127) / 255; pixels[i + 1] = (pixels[i + 1] * a + 127) / 255; pixels[i + 2] = (pixels[i + 2] * a + 127) / 255;
    }
  }
  return new ImageBitmap(width, height, pixels);
};
globalThis.ImageBitmap = ImageBitmap;
globalThis.createImageBitmap = createImageBitmap;

class ImageData {
  constructor(a, b, c) {
    if (typeof a === 'number') {
      this.width = a; this.height = b; this.data = new Uint8ClampedArray(a * b * 4);
    } else {
      this.data = a; this.width = b; this.height = c ?? a.length / 4 / b;
    }
    this.colorSpace = 'srgb';
  }
}
globalThis.ImageData = ImageData;

// a canvas with no element behind it
class OffscreenCanvas extends HTMLCanvasElement {
  constructor(width, height) {
    super();
    this.width = width;
    this.height = height;
  }
  transferToImageBitmap() { return new ImageBitmap(this.width, this.height, new Uint8Array(this._pixels ?? this.width * this.height * 4)); }
  convertToBlob() { return Promise.resolve(new Blob([])); }
}
globalThis.OffscreenCanvas = OffscreenCanvas;

URL.createObjectURL = createObjectURL;
URL.revokeObjectURL = revokeObjectURL;

// --- navigator

const platform = process.platform === 'darwin' ? 'MacIntel' : process.platform === 'win32' ? 'Win32' : 'Linux x86_64';
globalThis.navigator = {
  userAgent: `Mozilla/5.0 (${platform}) porth`,
  platform,
  vendor: 'porth',
  language: 'en-US',
  languages: [ 'en-US', 'en' ],
  onLine: true,
  hardwareConcurrency: 4,
  maxTouchPoints: 0,
  deviceMemory: 8,
  getGamepads: () => [],
  vibrate: () => false,
  clipboard: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') },
};

// --- storage: lives as long as the process for now

class Storage {
  constructor() { this._map = new Map(); }
  get length() { return this._map.size; }
  key(at) { return [ ...this._map.keys() ][at] ?? null; }
  getItem(key) { return this._map.get(String(key)) ?? null; }
  setItem(key, value) { this._map.set(String(key), String(value)); }
  removeItem(key) { this._map.delete(String(key)); }
  clear() { this._map.clear(); }
}
globalThis.localStorage = new Storage();
globalThis.sessionStorage = new Storage();

// --- observers: nothing lays out or mutates behind the page's back, so they never fire

class Observer {
  constructor(callback) { this._callback = callback; }
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() { return []; }
}
globalThis.ResizeObserver = class ResizeObserver extends Observer {};
globalThis.MutationObserver = class MutationObserver extends Observer {};
globalThis.IntersectionObserver = class IntersectionObserver extends Observer {};

// --- fonts: text is drawn with the built-in face, so every font is as loaded as it gets

class FontFace {
  constructor(family, source, descriptors) {
    this.family = family;
    this.status = 'loaded';
    this.loaded = Promise.resolve(this);
  }
  load() { return Promise.resolve(this); }
}
globalThis.FontFace = FontFace;
document.fonts = {
  ready: Promise.resolve(),
  status: 'loaded',
  add() {},
  delete() { return true; },
  check: () => true,
  load: () => Promise.resolve([]),
  forEach() {},
  addEventListener() {},
  removeEventListener() {},
};

// --- workers: there is no second thread to start, and no compiler to run a blob of script on one.
// Constructing one fails the way a browser's does when its policy forbids workers
globalThis.Worker = class Worker {
  constructor(url) {
    throw new DOMException(`porth: Web Workers are not supported (new Worker(${String(url).slice(0, 60)}))`, 'SecurityError');
  }
};

// --- interfaces pages name without using: `x instanceof VideoFrame` must find a class to say no to

globalThis.Node = DOMNode;
globalThis.Element = HTMLElement;
globalThis.Document = document.constructor;
for (const name of [
  'HTMLVideoElement', 'HTMLMediaElement', 'HTMLDivElement', 'HTMLSpanElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'HTMLSelectElement', 'HTMLButtonElement', 'HTMLAnchorElement', 'HTMLScriptElement', 'HTMLLinkElement', 'HTMLStyleElement', 'HTMLIFrameElement',
  'SVGElement', 'SVGSVGElement', 'SVGImageElement', 'DocumentFragment', 'ShadowRoot', 'NodeList', 'HTMLCollection', 'VideoFrame', 'MediaStream',
  'TextMetrics', 'Gamepad', 'Touch', 'DataTransfer', 'File', 'FileList',
]) globalThis[name] ??= class {};

for (const name of [
  'UIEvent', 'MouseEvent', 'PointerEvent', 'WheelEvent', 'KeyboardEvent', 'TouchEvent', 'FocusEvent', 'InputEvent', 'ErrorEvent',
  'ProgressEvent', 'GamepadEvent', 'ClipboardEvent', 'DragEvent',
]) globalThis[name] = class extends DOMEvent {};

// paths keep no geometry until the 2d context can fill them
class Path2D {}
for (const name of [ 'addPath', 'closePath', 'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo', 'ellipse', 'rect', 'roundRect' ]) {
  Path2D.prototype[name] = function () {};
}
globalThis.Path2D = Path2D;
globalThis.OffscreenCanvasRenderingContext2D = globalThis.CanvasRenderingContext2D;

globalThis.CSS = { supports: () => false, escape: text => String(text) };

globalThis.DOMParser = DOMParser;
class XMLSerializer {
  serializeToString() { return ''; }
}
globalThis.XMLSerializer = XMLSerializer;

class FileReader extends DOMEventTarget {
  constructor() {
    super();
    this.result = null;
    this.readyState = 0;
  }
  _read(blob, convert) {
    blob.arrayBuffer().then(buffer => {
      this.result = convert(buffer);
      this.readyState = 2;
      this.dispatchEvent(new DOMEvent('load'));
      this.dispatchEvent(new DOMEvent('loadend'));
    });
  }
  readAsArrayBuffer(blob) { this._read(blob, x => x); }
  readAsText(blob) { this._read(blob, x => new TextDecoder().decode(x)); }
  readAsDataURL(blob) { this._read(blob, x => `data:${blob.type};base64,${Buffer.from(x).toString('base64')}`); }
}
globalThis.FileReader = FileReader;

globalThis.history = { length: 1, state: null, pushState() {}, replaceState() {}, back() {}, forward() {}, go() {} };
globalThis.alert = message => console.log(String(message));
globalThis.scrollX = 0;
globalThis.scrollY = 0;
globalThis.pageXOffset = 0;
globalThis.pageYOffset = 0;
globalThis.scrollTo = () => {};
globalThis.isSecureContext = true;
globalThis.requestIdleCallback = callback => setTimeout(() => callback({ didTimeout: false, timeRemaining: () => 8 }), 1);
globalThis.cancelIdleCallback = handle => clearTimeout(handle);

// --- no code is compiled at run time. bin/porth.js points the page's `Function` here, so a library probing
// for `new Function` finds it refused and takes its interpreted path (porffor itself compiles constant
// sources ahead of time, which makes such probes pass and the real, dynamic use fail)
const NoFunction = function () {
  throw new EvalError('porth: code cannot be generated at run time (new Function)');
};
NoFunction.prototype = Function.prototype;
globalThis.__porth_Function = NoFunction;

// --- more of what bin/porth.js renames away from porffor's node versions

class FormFields {
  constructor() { this._entries = []; }
  append(name, value) { this._entries.push([ String(name), value ]); }
  set(name, value) {
    this.delete(name);
    this.append(name, value);
  }
  get(name) { return this._entries.find(x => x[0] === name)?.[1] ?? null; }
  getAll(name) { return this._entries.filter(x => x[0] === name).map(x => x[1]); }
  has(name) { return this._entries.some(x => x[0] === name); }
  delete(name) { this._entries = this._entries.filter(x => x[0] !== name); }
  entries() { return this._entries[Symbol.iterator](); }
  [Symbol.iterator]() { return this._entries[Symbol.iterator](); }
}
globalThis.__porth_FormData = FormFields;
globalThis['FormData'] = FormFields;

// two ports in one thread: a message arrives in a later task, as between real ports
class MessagePort extends DOMEventTarget {
  constructor() {
    super();
    this._other = null;
    this.onmessage = null;
  }
  postMessage(data) {
    const other = this._other;
    if (other) setTimeout(() => other.dispatchEvent(new DOMEvent('message', { data })), 0);
  }
  start() {}
  close() { this._other = null; }
}
class PortPair {
  constructor() {
    this.port1 = new MessagePort();
    this.port2 = new MessagePort();
    this.port1._other = this.port2;
    this.port2._other = this.port1;
  }
}
globalThis.__porth_MessageChannel = PortPair;
globalThis['MessageChannel'] = PortPair;
