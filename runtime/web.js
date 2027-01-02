// browser APIs around the page: fetch for local resources, image bitmaps, navigator, observers.
// bin/porth.js renames the page's free uses of the fetch and crypto globals to the __porth_ names set here,
// which keeps porffor's node versions (and the network stack behind them) out of the program
import { DOMParser } from './xml.js';
import { decodeImageBytes, fontFaces, randomFill, touchPoints, workerCores } from './native.js';
import { createObjectURL, revokeObjectURL, readUrl, isRemote } from './resources.js';
import { ReadableStream as ByteStream, collectBytes } from './streams.js';

// the legacy codes, where the DOMException at hand has none
if (DOMException.INVALID_STATE_ERR === undefined) {
  const codes = { INDEX_SIZE_ERR: 1, HIERARCHY_REQUEST_ERR: 3, WRONG_DOCUMENT_ERR: 4, INVALID_CHARACTER_ERR: 5, NO_MODIFICATION_ALLOWED_ERR: 7, NOT_FOUND_ERR: 8, NOT_SUPPORTED_ERR: 9, INUSE_ATTRIBUTE_ERR: 10, INVALID_STATE_ERR: 11, SYNTAX_ERR: 12, INVALID_MODIFICATION_ERR: 13, NAMESPACE_ERR: 14, INVALID_ACCESS_ERR: 15, TYPE_MISMATCH_ERR: 17, SECURITY_ERR: 18, NETWORK_ERR: 19, ABORT_ERR: 20, URL_MISMATCH_ERR: 21, QUOTA_EXCEEDED_ERR: 22, TIMEOUT_ERR: 23, INVALID_NODE_TYPE_ERR: 24, DATA_CLONE_ERR: 25 };
  for (const name in codes) DOMException[name] = codes[name];
}
import { httpRequest } from './net.js';
import { getGamepads } from './gamepads.js';
import './storage.js';
import { DOMEvent, DOMEventTarget, DOMNode, HTMLElement, HTMLCanvasElement, layout } from './dom.js';
import { stats } from './stats.js';
import { ProcessWorker, processWorkers, WorkerBase, WorkerScopeBase, transferList } from './workers.js';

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

class FetchResponse {
  constructor(body, init = {}) {
    // a stream's bytes arrive later: readers wait on _ready
    this._ready = body instanceof ByteStream ? collectBytes(body).then(bytes => { this._bytes = bytes; }) : body instanceof Blob ? body.arrayBuffer().then(bytes => { this._bytes = new Uint8Array(bytes); }) : null;
    this._bytes = body == null || this._ready ? new Uint8Array(0) : typeof body === 'string' ? new TextEncoder().encode(body) :
      body instanceof Uint8Array ? body : new Uint8Array(body.buffer ?? body);
    this.status = init.status ?? 200;
    this.statusText = init.statusText ?? '';
    this.ok = this.status >= 200 && this.status < 300;
    this.headers = new FetchHeaders(init.headers);
    if (body instanceof Blob && body.type !== '' && !this.headers.has('content-type')) this.headers.set('content-type', body.type);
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

// porffor's gives a stream of its node runtime, which doesn't go through these
Blob.prototype.stream = function () {
  return new ByteStream({
    type: 'bytes',
    start: controller => this.arrayBuffer().then(bytes => {
      if (bytes.byteLength > 0) controller.enqueue(new Uint8Array(bytes));
      controller.close();
    }),
  });
};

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

// porffor's process.platform tells darwin from everything else, so Windows is asked of the C compiler
const windows = (() => {
  let win32 = 0;
  Porffor.c`
#ifdef _WIN32
  ${win32} = 1;
#endif
`;
  return win32 ? true : false;
})();
const platform = process.platform === 'darwin' ? 'MacIntel' : windows ? 'Win32' : 'Linux x86_64';
// porffor has a navigator of its own, which only names its version: the page's is this one (bin/porth.js renames it)
globalThis.__porth_navigator = {
  userAgent: `Mozilla/5.0 (${platform}) porth`,
  platform,
  vendor: 'porth',
  language: 'en-US',
  languages: [ 'en-US', 'en' ],
  onLine: true,
  // the machine's cores when each worker is a process; 4 when they share the main thread, where more do not help
  hardwareConcurrency: processWorkers ? Math.max(1, workerCores()) : 4,
  maxTouchPoints: touchPoints(),
  deviceMemory: 8,
  getGamepads,
  vibrate: () => false,
  clipboard: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') },
};
// how a page asks whether there is a touch screen
if (globalThis.__porth_navigator.maxTouchPoints > 0) globalThis.ontouchstart = null;

// --- observers: of mutations and intersections, never fire

class Observer {
  constructor(callback) { this._callback = callback; }
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() { return []; }
}
// ResizeObserver does: each observed element's box is read after the page is laid out, and a change of size reported
// in a task of its own (first when it has a size)
const resizeObservers = new Set();
let resizeQueued = false;
const queueResizes = () => {
  if (resizeObservers.size === 0 || resizeQueued) return;
  resizeQueued = true;
  setTimeout(() => {
    resizeQueued = false;
    for (const observer of [ ...resizeObservers ]) observer._check();
  }, 0);
};
layout.after.push(queueResizes);
globalThis.ResizeObserver = class ResizeObserver {
  constructor(callback) {
    this._callback = callback;
    this._targets = new Map();
  }
  observe(target) {
    if (!target || this._targets.has(target)) return;
    this._targets.set(target, [ 0, 0 ]);
    resizeObservers.add(this);
    queueResizes();
  }
  unobserve(target) {
    this._targets.delete(target);
    if (this._targets.size === 0) resizeObservers.delete(this);
  }
  disconnect() {
    this._targets.clear();
    resizeObservers.delete(this);
  }
  takeRecords() { return []; }
  _check() {
    const entries = [];
    for (const [ target, last ] of this._targets) {
      const box = target.isConnected ? target._laidOut() : null;
      const width = box ? box[2] : 0, height = box ? box[3] : 0;
      if (width === last[0] && height === last[1]) continue;
      last[0] = width; last[1] = height;
      const inner = box ? box[2] - box[4] - box[6] : 0, innerHeight = box ? box[3] - box[5] - box[7] : 0;
      entries.push({
        target,
        contentRect: { x: 0, y: 0, left: 0, top: 0, width: inner, height: innerHeight, right: inner, bottom: innerHeight },
        borderBoxSize: [ { inlineSize: width, blockSize: height } ],
        contentBoxSize: [ { inlineSize: inner, blockSize: innerHeight } ],
        devicePixelContentBoxSize: [ { inlineSize: inner * globalThis.devicePixelRatio, blockSize: innerHeight * globalThis.devicePixelRatio } ],
      });
    }
    if (entries.length === 0) return;
    try {
      this._callback(entries, this);
    } catch (err) {
      console.error('Uncaught', err);
    }
  }
};
globalThis.MutationObserver = class MutationObserver extends Observer {};
globalThis.IntersectionObserver = class IntersectionObserver extends Observer {};

// --- fonts: a face given to document.fonts is a @font-face rule more (porth_html.cpp reads its file when text first
// asks for it), so every one is as loaded as it gets

const fontSource = source => {
  if (typeof source === 'string') return source;
  const bytes = new Uint8Array(source.buffer ?? source, source.byteOffset ?? 0, source.byteLength);
  let text = '';
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  return `url("data:font/ttf;base64,${btoa(text)}")`;
};
class FontFace {
  constructor(family, source, descriptors = {}) {
    this.family = String(family);
    this.style = descriptors.style ?? 'normal';
    this.weight = String(descriptors.weight ?? 'normal');
    this.stretch = descriptors.stretch ?? 'normal';
    this.unicodeRange = descriptors.unicodeRange ?? 'U+0-10FFFF';
    this.featureSettings = descriptors.featureSettings ?? 'normal';
    this.display = descriptors.display ?? 'auto';
    this.status = 'loaded';
    this.loaded = Promise.resolve(this);
    this._source = fontSource(source);
  }
  load() { return this.loaded; }
}
globalThis.FontFace = FontFace;

class FontFaceSet extends DOMEventTarget {
  constructor() {
    super();
    this.status = 'loaded';
    this.ready = Promise.resolve(this);
    this._faces = new Set();
  }
  get size() { return this._faces.size; }
  add(face) {
    if (this._faces.has(face)) return this;
    this._faces.add(face);
    const family = face.family.replace(/^\s*["']|["']\s*$/g, ''), [ low, high ] = face.weight.trim().split(/\s+/).map(Number);
    // a variable font: a file for each weight (load_font_source)
    const weights = high > low ? [ low ] : [ face.weight ];
    for (let w = (Math.floor(low / 100) + 1) * 100; w <= high; w += 100) weights.push(w);
    for (const weight of weights) {
      fontFaces(`@font-face { font-family: "${family}"; font-style: ${face.style}; font-weight: ${weight}; unicode-range: ${face.unicodeRange}; src: ${face._source} }`);
    }
    return this;
  }
  delete(face) { return this._faces.delete(face); }
  clear() { this._faces.clear(); }
  has(face) { return this._faces.has(face); }
  forEach(fn, self) { this._faces.forEach(face => fn.call(self, face, face, this)); }
  values() { return this._faces.values(); }
  keys() { return this._faces.values(); }
  entries() { return this._faces.entries(); }
  [Symbol.iterator]() { return this._faces.values(); }
  check() { return true; }
  load() { return Promise.resolve([ ...this._faces ]); }
}
globalThis.FontFaceSet = FontFaceSet;
document.fonts = new FontFaceSet();

// --- workers: there is no second thread to start, and no compiler to run a blob of script on one. A worker named
// the way bundlers find one, new Worker(new URL('./x.js', import.meta.url)), is compiled into the program by
// bin/porth.js as a function of its global scope, and runs here on the main thread: its own `self`, messages
// cloned and delivered in later tasks, as between threads. Any other worker fails the way a browser's does when its
// policy forbids workers

// a message's copy, as structuredClone makes one. What the transfer list names goes across as it is: there is no
// other thread to take it from the sender
const cloneMessage = (value, transfer) => {
  const kept = new Set(transfer ?? []);
  const seen = new Map();
  const copy = from => {
    if (from === null || typeof from !== 'object') return from;
    if (kept.has(from)) return from;
    const known = seen.get(from);
    if (known !== undefined) return known;
    let to;
    if (from instanceof ArrayBuffer) to = from.slice(0);
    else if (from instanceof DataView) to = new DataView(copy(from.buffer), from.byteOffset, from.byteLength);
    else if (ArrayBuffer.isView(from)) to = kept.has(from.buffer) ? from : new from.constructor(copy(from.buffer), from.byteOffset, from.length);
    else if (Array.isArray(from)) {
      to = new Array(from.length);
      seen.set(from, to);
      for (let i = 0; i < from.length; i++) to[i] = copy(from[i]);
      return to;
    } else if (from instanceof Map) {
      to = new Map();
      seen.set(from, to);
      for (const [ key, item ] of from) to.set(copy(key), copy(item));
      return to;
    } else if (from instanceof Set) {
      to = new Set();
      seen.set(from, to);
      for (const item of from) to.add(copy(item));
      return to;
    } else if (from instanceof Date) to = new Date(from.getTime());
    else if (from instanceof RegExp) to = new RegExp(from.source, from.flags);
    else if (from instanceof Error) {
      to = new Error(from.message);
      to.name = from.name;
    } else if (from instanceof ImageBitmap || from instanceof ImageData || (typeof Blob === 'function' && from instanceof Blob)) to = from;
    else {
      // a class's instance arrives as a plain object, its own fields copied
      to = {};
      seen.set(from, to);
      for (const key of Object.keys(from)) to[key] = copy(from[key]);
      return to;
    }
    seen.set(from, to);
    return to;
  };
  return copy(value);
};

// the workers' tasks, in order. A worker that has work queued runs up to a frame's slice of it, then lets a frame go by
// PORTH_DEBUG names each task that held the thread past a frame: the worker's script and the message's type
const workerDebug = !!process.env.PORTH_DEBUG;
const workerTasks = [];
let workerTaskHead = 0, workerPumping = false;
const pumpWorkers = () => {
  const began = performance.now(), until = began + 8;
  let at = began;
  do {
    const task = workerTasks[workerTaskHead];
    workerTasks[workerTaskHead++] = undefined;
    task.run();
    const now = performance.now(), took = now - at;
    if (took > stats.workerWorst) stats.workerWorst = took;
    if (workerDebug && took > 50) console.error(`porth: worker ${task.label} took ${took.toFixed(0)} ms`);
    stats.workerTasks++;
    at = now;
  } while (workerTaskHead < workerTasks.length && at < until);
  stats.workers += at - began;
  if (workerTaskHead < workerTasks.length) setTimeout(pumpWorkers, 10);
  else {
    workerTasks.length = 0;
    workerTaskHead = 0;
    workerPumping = false;
  }
};
const queueWorkerTask = (label, run) => {
  workerTasks.push({ label, run });
  if (!workerPumping) {
    workerPumping = true;
    setTimeout(pumpWorkers, 0);
  }
};
const messageLabel = (worker, toWorker, data) => workerDebug
  ? `${worker._script} ${toWorker ? '<-' : '->'} ${typeof data?.type === 'string' ? data.type : Array.isArray(data) ? 'array' : typeof data}`
  : '';

class WorkerScope extends WorkerScopeBase {
  constructor(worker) {
    super(worker._name);
    this._worker = worker;
    this.structuredClone = (value, options) => cloneMessage(value, transferList(options));
    this.postMessage = (data, options) => {
      if (this._closed) return;
      const message = cloneMessage(data, transferList(options));
      queueWorkerTask(messageLabel(worker, false, data), () => {
        if (!worker._terminated) worker.dispatchEvent(new DOMEvent('message', { data: message }));
      });
    };
    this.close = () => { this._closed = true; };
  }
  _uncaught(err) {
    this._worker._fail(err);
  }
}

class PageWorker extends WorkerBase {
  constructor(script, options) {
    super(script, options);
    const scope = this._scope = new WorkerScope(this);
    // the script starts after the constructor returns, as a worker's thread would; messages sent before then wait for it
    queueWorkerTask(workerDebug ? `${this._script} start` : '', () => {
      if (this._terminated) return;
      try {
        script(scope, scope.postMessage, scope.addEventListener, scope.removeEventListener, scope.close);
      } catch (err) {
        this._fail(err);
      }
    });
  }
  postMessage(data, options) {
    if (this._terminated) return;
    const message = cloneMessage(data, transferList(options));
    const scope = this._scope;
    queueWorkerTask(messageLabel(this, true, data), () => {
      if (!this._terminated && !scope._closed) scope.dispatchEvent(new DOMEvent('message', { data: message }));
    });
  }
  terminate() {
    this._terminated = true;
    this._scope._closed = true;
  }
}
// a process per worker where processes can be started (runtime/workers.js), else turns on the main thread
globalThis.Worker = processWorkers ? ProcessWorker : PageWorker;
// runtime/function.js runs a worker given as code on the page's thread
globalThis.__porth_PageWorker = PageWorker;
globalThis.__porth_readUrl = readUrl;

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
