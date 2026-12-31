// WHATWG streams: ReadableStream (with byte sources and BYOB readers), WritableStream, TransformStream and the
// text and compression streams over them. The queues and promises follow the standard; transferring buffers does
// not happen, so a view handed to a BYOB read stays usable.

import { flateClose, flateFinish, flateOpen, flateTake, flateWrite } from './native.js';

const noop = () => {};

// a promise with its settlers, marked handled: a stream's `closed` may reject with nobody listening
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  promise.catch(noop);
  return { promise, resolve, reject };
};
const rejectedWith = error => {
  const promise = Promise.reject(error);
  promise.catch(noop);
  return promise;
};

const highWaterMarkOf = (strategy, fallback) => {
  if (strategy?.highWaterMark === undefined) return fallback;
  const mark = Number(strategy.highWaterMark);
  if (mark !== mark || mark < 0) throw new RangeError('The highWaterMark must be a non-negative number.');
  return mark;
};

const isView = chunk => ArrayBuffer.isView(chunk);
const bytesOf = chunk => chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);

// --- readable

class ReadableStreamDefaultController {
  constructor(stream) {
    this._stream = stream;
  }
  get desiredSize() {
    const s = this._stream;
    return s._state === 'errored' ? null : s._state === 'closed' ? 0 : s._highWaterMark - s._queueSize;
  }
  enqueue(chunk) {
    const s = this._stream;
    if (s._state !== 'readable' || s._closeRequested) throw new TypeError('The stream is not in a state that permits enqueue.');
    if (s._bytes && !isView(chunk)) throw new TypeError('A byte stream takes ArrayBufferView chunks.');
    let size = 1;
    if (s._bytes) size = chunk.byteLength;
    else if (s._sizeOf !== null) {
      try {
        size = Number(s._sizeOf(chunk));
        if (!(size >= 0) || size === Infinity) throw new RangeError('The chunk size must be a finite, non-negative number.');
      } catch (e) {
        errorReadable(s, e);
        throw e;
      }
    }
    s._queue.push(chunk);
    s._sizes.push(size);
    s._queueSize += size;
    fulfilReads(s);
    pullIfNeeded(s);
  }
  close() {
    const s = this._stream;
    if (s._state !== 'readable' || s._closeRequested) throw new TypeError('The stream is not in a state that permits close.');
    s._closeRequested = true;
    if (s._queue.length === 0) closeReadable(s);
  }
  error(e) {
    errorReadable(this._stream, e);
  }
}

// byte sources fill a BYOB read through enqueue here: there is no pull-into request to respond to
class ReadableByteStreamController extends ReadableStreamDefaultController {
  get byobRequest() { return null; }
}

// reads waiting, served from the queue in order
const fulfilReads = s => {
  while (s._requests.length > 0 && s._queue.length > 0) {
    const request = s._requests.shift();
    if (request.view === null) {
      const chunk = s._queue.shift();
      s._queueSize -= s._sizes.shift();
      request.resolve({ value: chunk, done: false });
    } else request.resolve({ value: fillView(s, request.view), done: false });
  }
  if (s._queueSize < 0) s._queueSize = 0;
  if (s._closeRequested && s._queue.length === 0 && s._state === 'readable') closeReadable(s);
};

// as many queued bytes as the view holds; what is left of a chunk stays first in the queue
const fillView = (s, view) => {
  const into = new Uint8Array(view.buffer, view.byteOffset, view.byteLength), unit = view.BYTES_PER_ELEMENT ?? 1;
  let filled = 0;
  while (filled < into.length && s._queue.length > 0) {
    const chunk = bytesOf(s._queue[0]), take = Math.min(chunk.length, into.length - filled);
    into.set(chunk.subarray(0, take), filled);
    filled += take;
    s._queueSize -= take;
    if (take === chunk.length) {
      s._queue.shift();
      s._sizes.shift();
    } else {
      s._queue[0] = chunk.subarray(take);
      s._sizes[0] -= take;
    }
  }
  return view instanceof DataView ? new DataView(view.buffer, view.byteOffset, filled) : new view.constructor(view.buffer, view.byteOffset, Math.floor(filled / unit));
};

const pullIfNeeded = s => {
  if (!s._started || s._state !== 'readable' || s._closeRequested) return;
  if (s._requests.length === 0 && s._highWaterMark - s._queueSize <= 0) return;
  if (s._pulling) {
    s._pullAgain = true;
    return;
  }
  if (typeof s._source.pull !== 'function') return;
  s._pulling = true;
  let result;
  try {
    result = s._source.pull(s._controller);
  } catch (e) {
    return errorReadable(s, e);
  }
  Promise.resolve(result).then(() => {
    s._pulling = false;
    if (s._pullAgain) {
      s._pullAgain = false;
      pullIfNeeded(s);
    }
  }, e => errorReadable(s, e));
};

const closeReadable = s => {
  if (s._state !== 'readable') return;
  s._state = 'closed';
  for (const request of s._requests.splice(0)) {
    request.resolve({ value: request.view === null ? undefined : new request.view.constructor(request.view.buffer, request.view.byteOffset, 0), done: true });
  }
  s._reader?._closed.resolve(undefined);
};

const errorReadable = (s, e) => {
  if (s._state !== 'readable') return;
  s._state = 'errored';
  s._error = e;
  s._queue = [];
  s._sizes = [];
  s._queueSize = 0;
  for (const request of s._requests.splice(0)) request.reject(e);
  s._reader?._closed.reject(e);
};

const cancelReadable = (s, reason) => {
  s._disturbed = true;
  if (s._state === 'closed') return Promise.resolve(undefined);
  if (s._state === 'errored') return rejectedWith(s._error);
  s._unread = s._queueSize; // for a source that counts what was read
  s._queue = [];
  s._sizes = [];
  s._queueSize = 0;
  closeReadable(s);
  try {
    return Promise.resolve(typeof s._source.cancel === 'function' ? s._source.cancel(reason) : undefined).then(noop);
  } catch (e) {
    return rejectedWith(e);
  }
};

const readInto = (reader, view) => {
  const s = reader._stream;
  if (s === null) return rejectedWith(new TypeError('This reader has released its lock.'));
  s._disturbed = true;
  if (s._state === 'errored') return rejectedWith(s._error);
  if (s._queue.length > 0 && s._requests.length === 0) {
    let result;
    if (view === null) {
      const chunk = s._queue.shift();
      s._queueSize -= s._sizes.shift();
      result = { value: chunk, done: false };
    } else result = { value: fillView(s, view), done: false };
    if (s._closeRequested && s._queue.length === 0) closeReadable(s);
    else pullIfNeeded(s);
    return Promise.resolve(result);
  }
  if (s._state === 'closed') return Promise.resolve({ value: view === null ? undefined : new view.constructor(view.buffer, view.byteOffset, 0), done: true });
  const request = deferred();
  s._requests.push({ resolve: request.resolve, reject: request.reject, view });
  pullIfNeeded(s);
  return request.promise;
};

const lockReader = (reader, stream) => {
  if (!(stream instanceof ReadableStream)) throw new TypeError('A reader reads a ReadableStream.');
  if (stream._reader !== null) throw new TypeError('This stream is already locked to a reader.');
  reader._stream = stream;
  reader._closed = deferred();
  stream._reader = reader;
  if (stream._state === 'closed') reader._closed.resolve(undefined);
  else if (stream._state === 'errored') reader._closed.reject(stream._error);
};
const unlockReader = reader => {
  const s = reader._stream;
  if (s === null) return;
  const released = new TypeError('The reader released its lock.');
  for (const request of s._requests.splice(0)) request.reject(released);
  if (s._state === 'readable') reader._closed.reject(released);
  else {
    reader._closed = deferred();
    reader._closed.reject(released);
  }
  s._reader = null;
  reader._stream = null;
};

export class ReadableStreamDefaultReader {
  constructor(stream) {
    lockReader(this, stream);
  }
  get closed() { return this._closed.promise; }
  read() { return readInto(this, null); }
  cancel(reason) {
    if (this._stream === null) return rejectedWith(new TypeError('This reader has released its lock.'));
    return cancelReadable(this._stream, reason);
  }
  releaseLock() { unlockReader(this); }
}

export class ReadableStreamBYOBReader {
  constructor(stream) {
    if (stream instanceof ReadableStream && !stream._bytes) throw new TypeError('A BYOB reader needs a byte stream.');
    lockReader(this, stream);
  }
  get closed() { return this._closed.promise; }
  read(view) {
    if (!isView(view)) return rejectedWith(new TypeError('read() takes an ArrayBufferView.'));
    if (view.byteLength === 0) return rejectedWith(new TypeError('read() takes a view with room in it.'));
    return readInto(this, view);
  }
  cancel(reason) {
    if (this._stream === null) return rejectedWith(new TypeError('This reader has released its lock.'));
    return cancelReadable(this._stream, reason);
  }
  releaseLock() { unlockReader(this); }
}

export class ReadableStream {
  constructor(source = {}, strategy = {}) {
    if (source === null) source = {};
    const bytes = source.type === 'bytes';
    if (!bytes && source.type !== undefined) throw new TypeError(`The source type '${source.type}' is not known.`);
    this._state = 'readable';
    this._error = undefined;
    this._bytes = bytes;
    this._queue = [];
    this._sizes = [];
    this._queueSize = 0;
    this._unread = 0;
    this._requests = [];
    this._reader = null;
    this._disturbed = false;
    this._closeRequested = false;
    this._started = false;
    this._pulling = false;
    this._pullAgain = false;
    this._source = source;
    this._highWaterMark = highWaterMarkOf(strategy, bytes ? 0 : 1);
    this._sizeOf = typeof strategy?.size === 'function' ? strategy.size : null;
    this._controller = bytes ? new ReadableByteStreamController(this) : new ReadableStreamDefaultController(this);
    const started = typeof source.start === 'function' ? source.start(this._controller) : undefined;
    Promise.resolve(started).then(() => {
      this._started = true;
      pullIfNeeded(this);
    }, e => errorReadable(this, e));
  }
  get locked() { return this._reader !== null; }
  cancel(reason) {
    if (this._reader !== null) return rejectedWith(new TypeError('A locked stream cannot be cancelled.'));
    return cancelReadable(this, reason);
  }
  getReader(options) {
    const mode = options?.mode;
    if (mode === undefined) return new ReadableStreamDefaultReader(this);
    if (String(mode) !== 'byob') throw new TypeError(`The reader mode '${mode}' is not known.`);
    return new ReadableStreamBYOBReader(this);
  }
  pipeThrough(transform, options) {
    const piped = this.pipeTo(transform.writable, options);
    piped.catch(noop);
    return transform.readable;
  }
  pipeTo(destination, options = {}) {
    if (this.locked || destination.locked) return rejectedWith(new TypeError('pipeTo() needs both streams unlocked.'));
    const reader = this.getReader(), writer = destination.getWriter(), done = deferred();
    let finished = false;
    const finish = (error, failed) => {
      if (finished) return;
      finished = true;
      reader.releaseLock();
      writer.releaseLock();
      if (failed) done.reject(error);
      else done.resolve(undefined);
    };
    // a destination that fails ends the source, unless told to leave it
    writer.closed.catch(e => {
      if (finished) return;
      if (!options.preventCancel) reader.cancel(e).catch(noop);
      finish(e, true);
    });
    const step = () => {
      if (finished) return;
      writer.ready.then(() => reader.read()).then(result => {
        if (finished) return;
        if (result.done) {
          if (options.preventClose) return finish(undefined, false);
          return writer.close().then(() => finish(undefined, false), e => finish(e, true));
        }
        writer.write(result.value).catch(noop);
        step();
      }, e => {
        if (finished) return;
        if (!options.preventAbort) writer.abort(e).catch(noop);
        finish(e, true);
      });
    };
    step();
    return done.promise;
  }
  tee() {
    const reader = this.getReader(), branches = [ null, null ], cancelled = [ false, false ], reasons = [ undefined, undefined ], whenCancelled = deferred();
    let reading = false;
    const pull = () => {
      if (reading) return;
      reading = true;
      reader.read().then(result => {
        reading = false;
        for (let i = 0; i < 2; i++) {
          if (cancelled[i]) continue;
          if (result.done) branches[i]._controller.close();
          else branches[i]._controller.enqueue(result.value);
        }
      }, e => {
        for (let i = 0; i < 2; i++) branches[i]._controller.error(e);
      });
    };
    const branch = i => new ReadableStream({
      pull,
      cancel: reason => {
        cancelled[i] = true;
        reasons[i] = reason;
        if (cancelled[1 - i]) reader.cancel(reasons).then(whenCancelled.resolve, whenCancelled.reject);
        return whenCancelled.promise;
      },
    });
    branches[0] = branch(0);
    branches[1] = branch(1);
    return branches;
  }
  values(options) {
    const reader = this.getReader(), preventCancel = !!options?.preventCancel;
    return {
      next() {
        return reader.read().then(result => {
          if (result.done) reader.releaseLock();
          return result;
        }, e => {
          reader.releaseLock();
          throw e;
        });
      },
      return(value) {
        if (reader._stream === null) return Promise.resolve({ value, done: true });
        const cancelled = preventCancel ? Promise.resolve() : reader.cancel(value);
        reader.releaseLock();
        return cancelled.then(() => ({ value, done: true }));
      },
      [Symbol.asyncIterator]() { return this; },
    };
  }
  [Symbol.asyncIterator]() { return this.values(); }
}

/** Every chunk of a stream of bytes, joined. */
export const collectBytes = async stream => {
  const reader = stream.getReader(), parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value.buffer ?? value);
    parts.push(bytes);
    size += bytes.length;
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
};

// --- writable

class WritableStreamDefaultController {
  constructor(stream) {
    this._stream = stream;
  }
  error(e) {
    if (this._stream._state === 'writable') failWritable(this._stream, e);
  }
}

const closeSentinel = {};

// a ready promise that is pending under backpressure, and settled otherwise
const updateReady = s => {
  const writer = s._writer;
  if (writer === null) return;
  const backpressure = s._state === 'writable' && !s._closeQueued && s._highWaterMark - s._queueSize <= 0;
  if (backpressure && writer._readySettled) {
    writer._ready = deferred();
    writer._readySettled = false;
  } else if (!backpressure && !writer._readySettled) {
    writer._readySettled = true;
    writer._ready.resolve(undefined);
  }
};

// the stream is over with an error: whatever waited is rejected with it
const failWritable = (s, e) => {
  if (s._state === 'errored' || s._state === 'closed') return;
  s._state = 'errored';
  s._error = e;
  for (const item of s._writes.splice(0)) item.reject(e);
  s._queueSize = 0;
  s._closing?.reject(e);
  const writer = s._writer;
  if (writer !== null) {
    writer._closed.reject(e);
    if (writer._readySettled) writer._ready = deferred();
    writer._readySettled = true;
    writer._ready.reject(e);
  }
};

const advanceWritable = s => {
  if (!s._started || s._inFlight || s._state !== 'writable' || s._writes.length === 0) return;
  const item = s._writes[0];
  s._inFlight = true;
  let result;
  try {
    result = item.chunk === closeSentinel ? (typeof s._sink.close === 'function' ? s._sink.close() : undefined) : (typeof s._sink.write === 'function' ? s._sink.write(item.chunk, s._controller) : undefined);
  } catch (e) {
    result = Promise.reject(e);
  }
  Promise.resolve(result).then(() => {
    s._inFlight = false;
    if (s._state !== 'writable') return item.resolve(undefined);
    s._writes.shift();
    s._queueSize -= item.size;
    if (item.chunk === closeSentinel) {
      s._state = 'closed';
      item.resolve(undefined);
      s._writer?._closed.resolve(undefined);
      return;
    }
    item.resolve(undefined);
    updateReady(s);
    advanceWritable(s);
  }, e => {
    s._inFlight = false;
    failWritable(s, e);
  });
};

const abortWritable = (s, reason) => {
  if (s._state === 'closed' || s._state === 'errored') return Promise.resolve(undefined);
  // a close that had not finished is undone by the abort, and the abort reports it
  const closing = s._closeQueued;
  failWritable(s, reason);
  try {
    return Promise.resolve(typeof s._sink.abort === 'function' ? s._sink.abort(reason) : undefined).then(() => {
      if (closing) throw reason;
    });
  } catch (e) {
    return rejectedWith(e);
  }
};

const closeWritable = s => {
  if (s._state === 'errored') return rejectedWith(s._error);
  if (s._state === 'closed' || s._closeQueued) return rejectedWith(new TypeError('The stream is already closing or closed.'));
  s._closeQueued = true;
  s._closing = deferred();
  s._writes.push({ chunk: closeSentinel, size: 0, resolve: s._closing.resolve, reject: s._closing.reject });
  updateReady(s);
  advanceWritable(s);
  return s._closing.promise;
};

export class WritableStreamDefaultWriter {
  constructor(stream) {
    if (!(stream instanceof WritableStream)) throw new TypeError('A writer writes a WritableStream.');
    if (stream._writer !== null) throw new TypeError('This stream is already locked to a writer.');
    this._stream = stream;
    this._closed = deferred();
    this._ready = deferred();
    this._readySettled = true;
    stream._writer = this;
    if (stream._state === 'closed') {
      this._closed.resolve(undefined);
      this._ready.resolve(undefined);
    } else if (stream._state === 'errored') {
      this._closed.reject(stream._error);
      this._ready.reject(stream._error);
    } else {
      this._ready.resolve(undefined);
      updateReady(stream);
    }
  }
  get closed() { return this._closed.promise; }
  get ready() { return this._ready.promise; }
  get desiredSize() {
    const s = this._stream;
    if (s === null) throw new TypeError('This writer has released its lock.');
    return s._state === 'errored' ? null : s._state === 'closed' ? 0 : s._highWaterMark - s._queueSize;
  }
  abort(reason) {
    if (this._stream === null) return rejectedWith(new TypeError('This writer has released its lock.'));
    return abortWritable(this._stream, reason);
  }
  close() {
    if (this._stream === null) return rejectedWith(new TypeError('This writer has released its lock.'));
    return closeWritable(this._stream);
  }
  write(chunk) {
    const s = this._stream;
    if (s === null) return rejectedWith(new TypeError('This writer has released its lock.'));
    if (s._state === 'errored') return rejectedWith(s._error);
    if (s._state === 'closed' || s._closeQueued) return rejectedWith(new TypeError('The stream is closing or closed.'));
    let size = 1;
    if (s._sizeOf !== null) {
      try {
        size = Number(s._sizeOf(chunk));
        if (!(size >= 0) || size === Infinity) throw new RangeError('The chunk size must be a finite, non-negative number.');
      } catch (e) {
        failWritable(s, e);
        return rejectedWith(e);
      }
    }
    const written = deferred();
    s._writes.push({ chunk, size, resolve: written.resolve, reject: written.reject });
    s._queueSize += size;
    updateReady(s);
    advanceWritable(s);
    return written.promise;
  }
  releaseLock() {
    const s = this._stream;
    if (s === null) return;
    const released = new TypeError('The writer released its lock.');
    if (s._state === 'writable') {
      this._closed.reject(released);
      if (this._readySettled) this._ready = deferred();
      this._readySettled = true;
      this._ready.reject(released);
    }
    s._writer = null;
    this._stream = null;
  }
}

export class WritableStream {
  constructor(sink = {}, strategy = {}) {
    if (sink === null) sink = {};
    if (sink.type !== undefined) throw new RangeError('A sink has no type.');
    this._state = 'writable';
    this._error = undefined;
    this._writes = [];
    this._queueSize = 0;
    this._writer = null;
    this._inFlight = false;
    this._closeQueued = false;
    this._closing = null;
    this._started = false;
    this._sink = sink;
    this._highWaterMark = highWaterMarkOf(strategy, 1);
    this._sizeOf = typeof strategy?.size === 'function' ? strategy.size : null;
    this._controller = new WritableStreamDefaultController(this);
    const started = typeof sink.start === 'function' ? sink.start(this._controller) : undefined;
    Promise.resolve(started).then(() => {
      this._started = true;
      advanceWritable(this);
    }, e => failWritable(this, e));
  }
  get locked() { return this._writer !== null; }
  abort(reason) {
    if (this._writer !== null) return rejectedWith(new TypeError('A locked stream cannot be aborted.'));
    return abortWritable(this, reason);
  }
  close() {
    if (this._writer !== null) return rejectedWith(new TypeError('A locked stream cannot be closed.'));
    return closeWritable(this);
  }
  getWriter() { return new WritableStreamDefaultWriter(this); }
}

// --- transform

class TransformStreamDefaultController {
  constructor(readable) {
    this._readable = readable;
  }
  get desiredSize() { return this._readable.desiredSize; }
  enqueue(chunk) { this._readable.enqueue(chunk); }
  error(e) { this._readable.error(e); }
  terminate() {
    try {
      this._readable.close();
    } catch {}
  }
}

// what a transformer throws fails both sides: the writable by the rejection, the readable here
const transforming = (controller, run) => {
  const failed = e => {
    controller.error(e);
    throw e;
  };
  try {
    const result = run();
    return typeof result?.then === 'function' ? Promise.resolve(result).catch(failed) : result;
  } catch (e) {
    failed(e);
  }
};

export class TransformStream {
  constructor(transformer = {}, writableStrategy = {}, readableStrategy = {}) {
    if (transformer === null) transformer = {};
    let controller = null;
    this.readable = new ReadableStream({
      start: readable => { controller = new TransformStreamDefaultController(readable); },
      cancel: reason => this.writable._state === 'writable' ? abortWritable(this.writable, reason) : undefined, // ends in abort below
    }, { highWaterMark: readableStrategy?.highWaterMark ?? 0, size: readableStrategy?.size });
    this.writable = new WritableStream({
      start: () => typeof transformer.start === 'function' ? transformer.start(controller) : undefined,
      write: chunk => typeof transformer.transform === 'function' ? transforming(controller, () => transformer.transform(chunk, controller)) : controller.enqueue(chunk),
      close: () => Promise.resolve(typeof transformer.flush === 'function' ? transforming(controller, () => transformer.flush(controller)) : undefined).then(() => controller.terminate()),
      abort: reason => {
        controller.error(reason);
        return typeof transformer.cancel === 'function' ? transformer.cancel(reason) : undefined;
      },
    }, writableStrategy);
  }
}

export class TextDecoderStream {
  constructor(label = 'utf-8', options = {}) {
    const text = new TextDecoder(label, options);
    this.encoding = text.encoding;
    this.fatal = !!options.fatal;
    this.ignoreBOM = !!options.ignoreBOM;
    const stream = new TransformStream({
      transform: (chunk, controller) => {
        const decoded = text.decode(chunk, { stream: true });
        if (decoded.length > 0) controller.enqueue(decoded);
      },
      flush: controller => {
        const rest = text.decode();
        if (rest.length > 0) controller.enqueue(rest);
      },
    });
    this.readable = stream.readable;
    this.writable = stream.writable;
  }
}

export class TextEncoderStream {
  constructor() {
    const text = new TextEncoder();
    this.encoding = 'utf-8';
    const stream = new TransformStream({
      transform: (chunk, controller) => {
        const encoded = text.encode(String(chunk));
        if (encoded.length > 0) controller.enqueue(encoded);
      },
    });
    this.readable = stream.readable;
    this.writable = stream.writable;
  }
}

// --- compression: the work is platform/porth_flate.zig's

const flateFormats = [ 'deflate-raw', 'deflate', 'gzip' ]; // by its numbers

const flateStream = (name, given, format, inflating) => {
  if (given === 0) throw new TypeError(`Failed to construct '${name}': 1 argument required, but only 0 present.`);
  const number = flateFormats.indexOf(`${format}`);
  if (number === -1) throw new TypeError(`Failed to construct '${name}': Unsupported compression format: '${format}'`);
  const handle = flateOpen(number, inflating);
  if (handle === -1) throw new RangeError('Out of memory');
  let open = true;
  const close = () => {
    if (open) flateClose(handle);
    open = false;
  };
  const refuse = why => {
    close();
    throw new TypeError(why);
  };
  return new TransformStream({
    transform: (chunk, controller) => {
      const view = ArrayBuffer.isView(chunk);
      const shared = view && typeof SharedArrayBuffer === 'function' && chunk.buffer instanceof SharedArrayBuffer;
      if (shared || !view && !(chunk instanceof ArrayBuffer)) refuse('A chunk must be an ArrayBuffer or a view of one.');
      const bytes = view ? bytesOf(chunk) : new Uint8Array(chunk);
      for (let at = 0; at < bytes.byteLength;) {
        const used = flateWrite(handle, bytes, at);
        if (used < 0) refuse('The compressed data was not valid.');
        at += used;
        const out = flateTake(handle);
        if (out !== null) controller.enqueue(out);
        else if (used === 0) refuse('Junk found after end of compressed data.');
      }
    },
    flush: controller => {
      if (!flateFinish(handle)) refuse('Compressed input was truncated.');
      const out = flateTake(handle);
      if (out !== null) controller.enqueue(out);
      close();
    },
    cancel: close,
  });
};

export class CompressionStream {
  constructor(format) {
    const stream = flateStream('CompressionStream', arguments.length, format, false);
    this.readable = stream.readable;
    this.writable = stream.writable;
  }
}

export class DecompressionStream {
  constructor(format) {
    const stream = flateStream('DecompressionStream', arguments.length, format, true);
    this.readable = stream.readable;
    this.writable = stream.writable;
  }
}

export class CountQueuingStrategy {
  constructor(init) {
    this.highWaterMark = init.highWaterMark;
  }
  size() { return 1; }
}
export class ByteLengthQueuingStrategy {
  constructor(init) {
    this.highWaterMark = init.highWaterMark;
  }
  size(chunk) { return chunk.byteLength; }
}

// the __porth_ ones are names porffor binds to its node runtime: the CLI points a page's uses here instead
globalThis.__porth_ReadableStream = ReadableStream;
globalThis.__porth_ReadableStreamDefaultReader = ReadableStreamDefaultReader;
globalThis.__porth_WritableStream = WritableStream;
globalThis.__porth_WritableStreamDefaultWriter = WritableStreamDefaultWriter;
globalThis.__porth_TransformStream = TransformStream;
globalThis.__porth_CompressionStream = CompressionStream;
globalThis.__porth_DecompressionStream = DecompressionStream;
globalThis.ReadableStreamBYOBReader = ReadableStreamBYOBReader;
globalThis.TextDecoderStream = TextDecoderStream;
globalThis.TextEncoderStream = TextEncoderStream;
globalThis.CountQueuingStrategy = CountQueuingStrategy;
globalThis.ByteLengthQueuingStrategy = ByteLengthQueuingStrategy;
