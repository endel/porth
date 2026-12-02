// Workers as processes (platform/porth_workers.c): a Worker is a process of the program's own executable, which runs
// its script and nothing of the page, so that a worker's work runs beside the page's frames, not in slices of them.
// Messages cross as bytes, a structured clone of what was posted: what the transfer list names is copied, and detached
// in the sender. bin/porth.js puts a module before the page's that calls workerChild with every worker's script: in a
// worker's process it runs the script, turns the event loop until the worker is done, and ends the process there, so
// the page's own modules never run. Where processes cannot be started (iOS), runtime/web.js runs workers in turns on
// the main thread, as it did before. PORTH_WORKERS=thread does that everywhere.
import { workerSupported, workerSpawn, workerSend, workerNext, workerTake, workerKill, workerExit, workerStatus } from './native.js';
import { DOMEvent, DOMEventTarget } from './dom.js';

// --- the bytes of a message

const UNDEFINED = 0, NULL = 1, FALSE = 2, TRUE = 3, NUMBER = 4, STRING8 = 5, STRING16 = 6, ARRAY = 7, OBJECT = 8,
  BUFFER = 9, VIEW = 10, MAP = 11, SET = 12, DATE = 13, REGEXP = 14, ERROR = 15, REF = 16, BIGINT = 17, HOLE = 18,
  IMAGEDATA = 19;
const views = [ Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView ];

const cloneError = what => new DOMException(`${what} could not be cloned`, 'DataCloneError');

class Writer {
  constructor() {
    this.bytes = new Uint8Array(256);
    this.view = new DataView(this.bytes.buffer);
    this.at = 0;
  }
  room(n) {
    if (this.at + n <= this.bytes.length) return;
    let size = this.bytes.length * 2;
    while (size < this.at + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.bytes.subarray(0, this.at));
    this.bytes = next;
    this.view = new DataView(next.buffer);
  }
  u8(x) {
    this.room(1);
    this.bytes[this.at++] = x;
  }
  u32(x) {
    this.room(4);
    this.view.setUint32(this.at, x, true);
    this.at += 4;
  }
  f64(x) {
    this.room(8);
    this.view.setFloat64(this.at, x, true);
    this.at += 8;
  }
  // a byte a character where every one fits in one, else two
  string(text) {
    const n = text.length;
    let wide = false;
    for (let i = 0; i < n; i++) {
      if (text.charCodeAt(i) > 255) {
        wide = true;
        break;
      }
    }
    this.u8(wide ? STRING16 : STRING8);
    this.u32(n);
    this.room(wide ? n * 2 : n);
    const bytes = this.bytes;
    let at = this.at;
    if (wide) {
      for (let i = 0; i < n; i++) {
        const c = text.charCodeAt(i);
        bytes[at++] = c & 255;
        bytes[at++] = c >> 8;
      }
    } else for (let i = 0; i < n; i++) bytes[at++] = text.charCodeAt(i);
    this.at = at;
  }
  raw(source) {
    this.room(source.length);
    this.bytes.set(source, this.at);
    this.at += source.length;
  }
}

/** A message as bytes: kind (0 a message, 1 an error's text), then the value. */
export const encodeMessage = (kind, value) => {
  const out = new Writer();
  const seen = new Map();
  out.u8(kind);
  const write = v => {
    if (v === undefined) return out.u8(UNDEFINED);
    if (v === null) return out.u8(NULL);
    if (v === true) return out.u8(TRUE);
    if (v === false) return out.u8(FALSE);
    const type = typeof v;
    if (type === 'number') {
      out.u8(NUMBER);
      return out.f64(v);
    }
    if (type === 'string') return out.string(v);
    if (type === 'bigint') {
      out.u8(BIGINT);
      return out.string(String(v));
    }
    if (type !== 'object') throw cloneError(type === 'function' ? 'A function' : `A ${type}`);
    const known = seen.get(v);
    if (known !== undefined) {
      out.u8(REF);
      return out.u32(known);
    }
    seen.set(v, seen.size);
    if (v instanceof ArrayBuffer) {
      out.u8(BUFFER);
      out.u32(v.byteLength);
      return out.raw(new Uint8Array(v));
    }
    if (ArrayBuffer.isView(v)) {
      let kind = -1;
      for (let i = 0; i < views.length; i++) {
        if (v instanceof views[i]) {
          kind = i;
          break;
        }
      }
      if (kind < 0) throw cloneError('A view');
      out.u8(VIEW);
      out.u8(kind);
      write(v.buffer);
      out.u32(v.byteOffset);
      return out.u32(kind === 11 ? v.byteLength : v.length);
    }
    if (Array.isArray(v)) {
      out.u8(ARRAY);
      out.u32(v.length);
      for (let i = 0; i < v.length; i++) {
        if (!(i in v)) out.u8(HOLE);
          else write(v[i]);
      }
      return;
    }
    if (v instanceof Map) {
      out.u8(MAP);
      out.u32(v.size);
      for (const [ key, item ] of v) {
        write(key);
        write(item);
      }
      return;
    }
    if (v instanceof Set) {
      out.u8(SET);
      out.u32(v.size);
      for (const item of v) write(item);
      return;
    }
    if (v instanceof Date) {
      out.u8(DATE);
      return out.f64(v.getTime());
    }
    if (v instanceof RegExp) {
      out.u8(REGEXP);
      out.string(v.source);
      return out.string(v.flags);
    }
    if (v instanceof Error) {
      out.u8(ERROR);
      out.string(String(v.name));
      out.string(String(v.message));
      return out.string(String(v.stack ?? ''));
    }
    if (typeof ImageData === 'function' && v instanceof ImageData) {
      out.u8(IMAGEDATA);
      out.u32(v.width);
      out.u32(v.height);
      return write(v.data);
    }
    if ((typeof ImageBitmap === 'function' && v instanceof ImageBitmap) || (typeof Blob === 'function' && v instanceof Blob) || v instanceof DOMEventTarget) {
      throw cloneError(`porth: ${v.constructor?.name ?? 'this object'}, in a message to another process,`);
    }
    // a class's instance arrives as a plain object, its own fields copied
    const keys = Object.keys(v);
    out.u8(OBJECT);
    out.u32(keys.length);
    for (const key of keys) {
      out.string(key);
      write(v[key]);
    }
  };
  write(value);
  return out;
};

/** The value of a message's bytes, after its kind. */
export const decodeMessage = bytes => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const refs = [];
  let at = 1;
  const u32 = () => {
    const x = view.getUint32(at, true);
    at += 4;
    return x;
  };
  const text = tag => {
    const n = u32();
    let s = '';
    if (tag === STRING8) {
      for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[at + i]);
      at += n;
    } else {
      for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[at + i * 2] | (bytes[at + i * 2 + 1] << 8));
      at += n * 2;
    }
    return s;
  };
  const string = () => text(bytes[at++]);
  const read = () => {
    const tag = bytes[at++];
    switch (tag) {
      case UNDEFINED: return undefined;
      case NULL: return null;
      case TRUE: return true;
      case FALSE: return false;
      case NUMBER: {
        const x = view.getFloat64(at, true);
        at += 8;
        return x;
      }
      case STRING8:
      case STRING16: return text(tag);
      case BIGINT: return BigInt(string());
      case REF: return refs[u32()];
      case BUFFER: {
        const n = u32();
        const buffer = new ArrayBuffer(n);
        new Uint8Array(buffer).set(bytes.subarray(at, at + n));
        at += n;
        refs.push(buffer);
        return buffer;
      }
      case VIEW: {
        const kind = bytes[at++];
        const slot = refs.length;
        refs.push(null);
        const buffer = read(), offset = u32(), length = u32();
        const made = new views[kind](buffer, offset, length);
        refs[slot] = made;
        return made;
      }
      case ARRAY: {
        const n = u32();
        const array = new Array(n);
        refs.push(array);
        for (let i = 0; i < n; i++) {
          if (bytes[at] === HOLE) at++;
            else array[i] = read();
        }
        return array;
      }
      case MAP: {
        const map = new Map();
        refs.push(map);
        for (let n = u32(); n > 0; n--) {
          const key = read();
          map.set(key, read());
        }
        return map;
      }
      case SET: {
        const set = new Set();
        refs.push(set);
        for (let n = u32(); n > 0; n--) set.add(read());
        return set;
      }
      case DATE: {
        const date = new Date(view.getFloat64(at, true));
        at += 8;
        refs.push(date);
        return date;
      }
      case REGEXP: {
        const slot = refs.length;
        refs.push(null);
        const source = string();
        const made = new RegExp(source, string());
        refs[slot] = made;
        return made;
      }
      case ERROR: {
        const slot = refs.length;
        refs.push(null);
        const name = string(), message = string(), stack = string();
        const error = new Error(message);
        error.name = name;
        if (stack) error.stack = stack;
        refs[slot] = error;
        return error;
      }
      case IMAGEDATA: {
        const slot = refs.length;
        refs.push(null);
        const width = u32(), height = u32();
        const made = new ImageData(read(), width, height);
        refs[slot] = made;
        return made;
      }
      case OBJECT: {
        const object = {};
        refs.push(object);
        for (let n = u32(); n > 0; n--) {
          const key = string();
          object[key] = read();
        }
        return object;
      }
      default: throw new Error(`porth: a worker's message has a value of kind ${tag}, which no version of porth writes`);
    }
  };
  return read();
};

const transferList = options => Array.isArray(options) ? options : options?.transfer ?? [];

// what the transfer list named is the other process's now: detached here, as a browser does
const detach = transfer => {
  for (const item of transfer) {
    if (item instanceof ArrayBuffer && typeof item.transfer === 'function') item.transfer();
  }
};

const send = (handle, kind, value, transfer) => {
  const out = encodeMessage(kind, value);
  if (!workerSend(handle, out.bytes, out.at)) return false;
  detach(transfer);
  return true;
};

// a message waiting on a link: its bytes, null for none, false once the other process is gone
const receive = handle => {
  const n = workerNext(handle);
  if (n === -1) return null;
  if (n === -2) return false;
  const bytes = new Uint8Array(n);
  workerTake(handle, bytes);
  return bytes;
};

// --- the page's side

export const processWorkers = (process.env.PORTH_WORKERS ?? '') !== 'thread' && workerSupported();
const workerDebug = !!process.env.PORTH_DEBUG;

const running = new Set();
let polling = false;
// the workers' messages, between the loop's turns: the frame loop's and any others
const poll = () => {
  for (const worker of running) worker._poll();
  if (running.size > 0) setTimeout(poll, 1);
    else polling = false;
};

export class ProcessWorker extends DOMEventTarget {
  constructor(script, options) {
    super();
    if (typeof script !== 'function') {
      throw new DOMException(`porth: this worker cannot be compiled in (new Worker(${String(script).slice(0, 60)})): only new Worker(new URL('./file', import.meta.url)) can`, 'SecurityError');
    }
    this._name = options?.name ?? '';
    this._script = script.name.replace(/^porth_worker_/, '') || 'worker';
    this._terminated = false;
    this.onmessage = null;
    this.onmessageerror = null;
    this.onerror = null;
    this._handle = workerSpawn(script.name);
    if (this._handle < 0) throw new DOMException(`porth: the worker ${this._script} could not be started`, 'OperationError');
    if (workerDebug) console.error(`porth: worker ${this._script} started as a process`);
    // its name goes first: what it sees as self.name
    send(this._handle, 2, this._name, []);
    running.add(this);
    if (!polling) {
      polling = true;
      setTimeout(poll, 1);
    }
  }
  postMessage(data, options) {
    if (this._terminated) return;
    const transfer = transferList(options);
    send(this._handle, 0, data, transfer);
  }
  terminate() {
    if (this._terminated) return;
    this._terminated = true;
    running.delete(this);
    workerKill(this._handle);
  }
  _poll() {
    // a listener may terminate it (once it has what it wanted): nothing more is read, or said
    while (!this._terminated) {
      const bytes = receive(this._handle);
      if (bytes === null) return;
      if (bytes === false) {
        // gone: closed by its script, or ended by an error that left it
        running.delete(this);
        const closed = this._closed, status = workerStatus(this._handle);
        this.terminate();
        if (!closed) this._fail(new Error(`porth: the worker ${this._script}'s process ended${status >= 0 ? ` (exit code ${status >>> 0 > 0xffff ? '0x' + (status >>> 0).toString(16) : status})` : ''}`));
        return;
      }
      const kind = bytes[0];
      if (kind === 3) {
        this._closed = true;
        continue;
      }
      let data;
      try {
        data = decodeMessage(bytes);
      } catch (err) {
        this.dispatchEvent(new DOMEvent('messageerror', { data: null }));
        continue;
      }
      if (kind === 1) this._fail(data);
        else this.dispatchEvent(new DOMEvent('message', { data }));
    }
  }
  _fail(err) {
    console.error('Uncaught (in a worker)', err);
    this.dispatchEvent(new globalThis.ErrorEvent('error', { message: String(err?.message ?? err), error: err, filename: '', lineno: 0, colno: 0 }));
  }
}

// --- the worker's side

class ChildScope extends DOMEventTarget {
  constructor() {
    super();
    this._closed = false;
    this.self = this;
    this.name = '';
    this.onmessage = null;
    this.onmessageerror = null;
    this.onerror = null;
    this.location = globalThis.location;
    this.navigator = globalThis.__porth_navigator;
    this.performance = performance;
    this.console = console;
    this.fetch = globalThis.__porth_fetch;
    this.crypto = globalThis.__porth_crypto;
    this.setTimeout = (callback, delay, ...args) => setTimeout(callback, delay, ...args);
    this.clearTimeout = handle => clearTimeout(handle);
    this.setInterval = (callback, delay, ...args) => setInterval(callback, delay, ...args);
    this.clearInterval = handle => clearInterval(handle);
    this.queueMicrotask = callback => queueMicrotask(callback);
    this.structuredClone = value => decodeMessage(encodeMessage(0, value).bytes);
    // what the worker's script calls by bare name: bound, so they work torn off the scope
    this.postMessage = (data, options) => {
      if (this._closed) return;
      send(0, 0, data, transferList(options));
    };
    this.close = () => {
      if (this._closed) return;
      this._closed = true;
      send(0, 3, null, []);
    };
    this.addEventListener = (type, listener, options) => DOMEventTarget.prototype.addEventListener.call(this, type, listener, options);
    this.removeEventListener = (type, listener) => DOMEventTarget.prototype.removeEventListener.call(this, type, listener);
  }
  importScripts() {
    throw new DOMException('porth: importScripts cannot load code at run time', 'NetworkError');
  }
  // an error the script lets out of a listener is the page's error event on the Worker, as in a browser (the page
  // prints it)
  _call(listener, thisArg, event) {
    try {
      listener.call(thisArg, event);
    } catch (err) {
      send(0, 1, err instanceof Error ? err : new Error(String(err)), []);
    }
  }
}

/** In a worker's process (PORTH_WORKER names its script): runs that script with messages from the page, and ends the
 * process when it is done. Elsewhere returns at once. */
export const workerChild = scripts => {
  const name = process.env.PORTH_WORKER;
  if (!name) return;
  let script = null;
  for (const candidate of scripts) {
    if (candidate.name === name) script = candidate;
  }
  if (script === null) {
    console.error(`porth: this program has no worker ${name}`);
    workerExit(1);
  }
  const scope = new ChildScope();
  let started = false;
  const start = () => {
    started = true;
    try {
      script(scope, scope.postMessage, scope.addEventListener, scope.removeEventListener, scope.close);
    } catch (err) {
      send(0, 1, err instanceof Error ? err : new Error(String(err)), []);
    }
  };
  // messages from the page, between the loop's turns; the first is the worker's name, then the script starts
  const pump = () => {
    for (;;) {
      const bytes = receive(0);
      if (bytes === null) break;
      if (bytes === false) workerExit(0);
      const kind = bytes[0], data = decodeMessage(bytes);
      if (kind === 2) {
        scope.name = data;
        if (!started) start();
        continue;
      }
      if (!started) start();
      if (!scope._closed) scope.dispatchEvent(new DOMEvent('message', { data }));
    }
    if (scope._closed) workerExit(0);
    setTimeout(pump, 1);
  };
  setTimeout(pump, 0);
  globalThis.__porffor_node_loop?.();
  workerExit(0);
};
