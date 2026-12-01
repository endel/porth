// WebTransport over the platform's QUIC client (platform/porth_wt.zig): one connection per session, polled with
// the other sockets. What the connection reports arrives as records: a kind, an id, a code and a payload.
import { wtConnect, wtPoll, wtOpen, wtSend, wtEnd, wtDatagram, wtMaxDatagram, wtDatagramOption, wtStats, wtStreamStats, wtExport, wtClose, wtDestroy } from './native.js';
import { startPolling, stopPolling } from './net.js';
import { ReadableStream, WritableStream } from './streams.js';

const encoder = new TextEncoder(), decoder = new TextDecoder();
const debug = process.env.PORTH_DEBUG ? message => console.error(`porth: ${message}`) : () => {};

// record kinds, as porth_wt.zig numbers them
const READY = 1, REJECTED = 2, CLOSED = 3, DRAINING = 4, BIDI_STREAM = 5, UNI_STREAM = 6, STREAM_DATA = 7, STREAM_RESET = 8, STOP_SENDING = 9, DATAGRAM = 10, FAILED = 12;

let record = new Uint8Array(1 << 17), recordView = new DataView(record.buffer);
const statsOut = new Float64Array(11);

const handled = promise => {
  promise.catch(() => {});
  return promise;
};
const deferred = () => {
  let resolve, reject;
  const promise = handled(new Promise((a, b) => { resolve = a; reject = b; }));
  return { promise, resolve, reject };
};

export class WebTransportError extends DOMException {
  // (message, options), or the options alone as the standard first had it: web-platform-tests' own stream tests
  // still abort with the old form, though its historical.https test wants it gone
  constructor(message = '', init = {}) {
    if (message !== null && typeof message === 'object') [ message, init ] = [ message.message ?? '', message ];
    super(String(message), 'WebTransportError');
    const source = init?.source ?? 'stream';
    if (source !== 'stream' && source !== 'session') throw new TypeError(`The source '${source}' is neither 'stream' nor 'session'.`);
    this.source = source;
    this.streamErrorCode = init?.streamErrorCode ?? null;
  }
}

// a hint of how many streams the server may open: null, or WebIDL's [EnforceRange] unsigned short
const streamHint = value => {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  if (number !== number || number === Infinity || number === -Infinity || Math.trunc(number) < 0 || Math.trunc(number) > 65535) throw new TypeError('An anticipated stream count must be an integer between 0 and 65535.');
  return Math.trunc(number);
};
// WebIDL's [EnforceRange] unsigned long
const enforceRange = (value, what) => {
  const number = Number(value);
  if (number !== number || number === Infinity || number === -Infinity || Math.trunc(number) < 0 || Math.trunc(number) > 4294967295) throw new TypeError(`${what} must be an integer between 0 and 4294967295.`);
  return Math.trunc(number);
};
const bytesOfSource = chunk => {
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (typeof SharedArrayBuffer !== 'undefined' && chunk instanceof SharedArrayBuffer) return new Uint8Array(chunk);
  throw new TypeError('A WebTransport stream takes ArrayBuffer and ArrayBufferView chunks.');
};
const isShared = value => value !== null && typeof value === 'object' && (value.constructor?.name === 'SharedArrayBuffer' || Object.prototype.toString.call(value) === '[object SharedArrayBuffer]');
// the code a stream is reset or stopped with when the page gave an error
const codeOf = reason => reason instanceof WebTransportError && reason.streamErrorCode !== null ? reason.streamErrorCode : 0;

export class WebTransportSendGroup {
  constructor(transport) {
    this._transport = transport;
    this._streams = new Set();
  }
  // the sum over the streams in the group
  getStats() {
    const total = { bytesWritten: 0, bytesSent: 0, bytesAcknowledged: 0 };
    for (const stream of this._streams) {
      const stats = stream._stats();
      total.bytesWritten += stats.bytesWritten;
      total.bytesSent += stats.bytesSent;
      total.bytesAcknowledged += stats.bytesAcknowledged;
    }
    return Promise.resolve(total);
  }
}

// another transport's group is a TypeError where it is an option, an InvalidStateError where it is assigned
const checkGroup = (value, transport, assigned) => {
  if (value !== null && !(value instanceof WebTransportSendGroup)) throw new TypeError('sendGroup takes a WebTransportSendGroup or null.');
  if (value !== null && value._transport !== transport) {
    const message = 'The send group belongs to another WebTransport.';
    throw assigned ? new DOMException(message, 'InvalidStateError') : new TypeError(message);
  }
};

export class WebTransportSendStream extends WritableStream {
  constructor(transport, id) {
    const state = { pending: null, sent: 0, done: null, failed: false };
    super({
      // resolves once the connection has taken every byte: that is the stream's backpressure
      write: chunk => {
        const bytes = bytesOfSource(chunk).slice();
        if (state.failed) throw new WebTransportError('The stream is gone.', { source: 'stream' });
        if (bytes.length === 0) return undefined;
        state.pending = bytes;
        state.sent = 0;
        this._written += bytes.length;
        const done = deferred();
        state.done = done;
        // may finish at once, and clear state.done
        this._flush();
        return done.promise;
      },
      close: () => {
        if (!state.failed) wtEnd(transport._handle, id, 0, 0);
        transport._sending.delete(id);
      },
      abort: reason => {
        if (!state.failed && transport._handle >= 0) wtEnd(transport._handle, id, 1, codeOf(reason));
        state.failed = true;
        transport._sending.delete(id);
      },
    }, { highWaterMark: 1 });
    this._transport = transport;
    this._id = id;
    this._send = state;
    this._sendOrder = 0;
    this._sendGroup = null;
    this._written = 0;
    this._lastStats = { bytesWritten: 0, bytesSent: 0, bytesAcknowledged: 0 };
  }
  get sendOrder() { return this._sendOrder; }
  set sendOrder(value) { this._sendOrder = Number(value) || 0; }
  get sendGroup() { return this._sendGroup; }
  set sendGroup(value) {
    checkGroup(value, this._transport, true);
    this._sendGroup?._streams.delete(this);
    this._sendGroup = value;
    value?._streams.add(this);
  }
  // what the connection will take of the chunk being written
  _flush() {
    const state = this._send;
    if (state.pending === null) return;
    while (state.sent < state.pending.length) {
      const took = wtSend(this._transport._handle, this._id, state.pending, state.sent);
      if (took === 0) return;
      if (took < 0) return this._fail(new WebTransportError('The stream is gone.', { source: 'stream' }));
      state.sent += took;
    }
    const done = state.done;
    state.pending = null;
    state.done = null;
    done.resolve(undefined);
  }
  // the peer stopped reading, or the session ended
  _fail(error) {
    const state = this._send;
    if (state.failed) return;
    state.failed = true;
    this._transport._sending.delete(this._id);
    const done = state.done;
    state.pending = null;
    state.done = null;
    this._controller.error(error);
    if (done !== null) done.reject(error);
  }
  // the page's bytes: the connection's own counts include the stream's header
  _stats() {
    const out = new Float64Array(3), written = this._written;
    if (this._transport._handle >= 0 && wtStreamStats(this._transport._handle, this._id, true, out)) {
      const header = Math.max(0, out[0] - (written - (this._send.pending === null ? 0 : this._send.pending.length - this._send.sent)));
      const sent = Math.min(written, Math.max(0, out[1] - header));
      this._lastStats = { bytesWritten: written, bytesSent: sent, bytesAcknowledged: Math.min(sent, Math.max(0, out[2] - header)) };
    } else this._lastStats = { bytesWritten: written, bytesSent: this._lastStats.bytesSent, bytesAcknowledged: this._lastStats.bytesAcknowledged };
    return this._lastStats;
  }
  getStats() {
    const stats = this._stats();
    return Promise.resolve({ bytesWritten: stats.bytesWritten, bytesSent: stats.bytesSent, bytesAcknowledged: stats.bytesAcknowledged });
  }
  getWriter() {
    const writer = super.getWriter();
    // WebTransportWriter's atomicWrite: all of the chunk, or none of it. Here a write is never split
    writer.atomicWrite = chunk => writer.write(chunk);
    return writer;
  }
}

export class WebTransportReceiveStream extends ReadableStream {
  constructor(transport, id) {
    super({
      type: 'bytes',
      cancel: reason => {
        if (this._open && transport._handle >= 0) wtEnd(transport._handle, id, 2, codeOf(reason));
        this._open = false;
        transport._receiving.delete(id);
      },
    }, { highWaterMark: 0 });
    this._transport = transport;
    this._id = id;
    this._open = true;
    this._received = 0;
  }
  _data(bytes, fin) {
    if (!this._open) return;
    this._received += bytes.length;
    if (bytes.length > 0) this._controller.enqueue(bytes);
    if (fin) {
      this._open = false;
      this._transport._receiving.delete(this._id);
      this._controller.close();
    }
  }
  _fail(error) {
    if (!this._open) return;
    this._open = false;
    this._transport._receiving.delete(this._id);
    this._controller.error(error);
  }
  // read: what has left the queue for the page. A cancel keeps the count it had
  getStats() {
    const unread = this._state === 'readable' ? this._queueSize : this._unread;
    return Promise.resolve({ bytesReceived: this._received, bytesRead: this._received - unread });
  }
}

export class WebTransportBidirectionalStream {
  constructor(readable, writable) {
    this.readable = readable;
    this.writable = writable;
  }
}

export class WebTransportDatagramsWritable extends WritableStream {
  constructor(transport, options) {
    super({
      write: chunk => {
        const bytes = bytesOfSource(chunk).slice();
        const send = () => {
          if (transport._handle < 0) return undefined;
          // one too large for a packet is dropped, as the standard has it: datagrams promise no delivery
          if (bytes.length <= transport.datagrams.maxDatagramSize) wtDatagram(transport._handle, bytes);
          // as many as may be buffered go out between polls; the one that fills the buffer waits for the next,
          // once the connection has had its turn: a page writing in a loop yields to it
          if (++transport._datagramsBuffered < transport.datagrams._outgoingMax) return undefined;
          const sent = deferred();
          transport._datagramsSent.push(sent);
          return sent.promise;
        };
        // written before the session is up: held until it is
        return transport._state === 'connecting' ? transport.ready.then(send) : send();
      },
    });
    this._transport = transport;
    this._sendGroup = options?.sendGroup ?? null;
    this._sendOrder = Number(options?.sendOrder ?? 0) || 0;
  }
  get sendOrder() { return this._sendOrder; }
  set sendOrder(value) { this._sendOrder = Number(value) || 0; }
  get sendGroup() { return this._sendGroup; }
  set sendGroup(value) {
    checkGroup(value, this._transport, true);
    this._sendGroup = value;
  }
}

class WebTransportDatagramDuplexStream {
  constructor(transport, bytes) {
    this._transport = transport;
    this._incomingMaxAge = null;
    this._outgoingMaxAge = null;
    this._waiting = [];
    this._dropped = 0;
    this._incomingMax = 64;
    this._outgoingMax = 64;
    // a stream of bytes only when the page asked for one: then BYOB readers work
    this.readable = new ReadableStream({
      type: bytes ? 'bytes' : undefined,
      pull: () => this._deliver(),
    }, { highWaterMark: 0 });
  }
  // one datagram per read, the oldest first, and never split: a view too small for one fails its read
  _deliver() {
    const readable = this.readable;
    while (readable._state === 'readable' && readable._requests.length > 0 && this._waiting.length > 0) {
      const request = readable._requests[0], next = this._waiting[0];
      if (request.view !== null && request.view.byteLength < next.length) {
        readable._requests.shift();
        request.reject(new RangeError(`The view holds ${request.view.byteLength} bytes, and the datagram is ${next.length}.`));
        continue;
      }
      this._waiting.shift();
      readable._controller.enqueue(next);
    }
  }
  _received(bytes) {
    if (this.readable._state !== 'readable') return;
    this._waiting.push(bytes);
    this._deliver();
    // the oldest go first when the page falls behind
    while (this._waiting.length > this._incomingMax) {
      this._waiting.shift();
      this._dropped++;
    }
  }
  createWritable(options) {
    const transport = this._transport;
    checkGroup(options?.sendGroup ?? null, transport);
    if (transport._state === 'closed' || transport._state === 'failed') throw new DOMException('The WebTransport is closed.', 'InvalidStateError');
    const writable = new WebTransportDatagramsWritable(transport, options);
    transport._datagramWritables.push(writable);
    return writable;
  }
  // datagrams held for the page, or for the network: past these the oldest are dropped
  get incomingMaxBufferedDatagrams() { return this._incomingMax; }
  set incomingMaxBufferedDatagrams(value) { this._incomingMax = Math.max(1, Number(value) >>> 0); }
  get outgoingMaxBufferedDatagrams() { return this._outgoingMax; }
  set outgoingMaxBufferedDatagrams(value) {
    // WebIDL's unsigned long, and never under one
    this._outgoingMax = Math.max(1, Number(value) >>> 0);
    if (this._transport._handle >= 0) wtDatagramOption(this._transport._handle, 3, Math.min(this._outgoingMax, 65536));
  }
  get maxDatagramSize() {
    const transport = this._transport;
    return transport._state === 'connected' ? wtMaxDatagram(transport._handle) || 1024 : 1024;
  }
  get incomingMaxAge() { return this._incomingMaxAge; }
  set incomingMaxAge(value) {
    const age = this._age(value);
    if (age === undefined) return;
    this._incomingMaxAge = age;
    if (this._transport._state === 'connected') wtDatagramOption(this._transport._handle, 0, age ?? 0);
  }
  get outgoingMaxAge() { return this._outgoingMaxAge; }
  set outgoingMaxAge(value) {
    const age = this._age(value);
    if (age === undefined) return;
    this._outgoingMaxAge = age;
    if (this._transport._state === 'connected') wtDatagramOption(this._transport._handle, 1, age ?? 0);
  }
  // null, or a positive number of ms: anything else leaves the setting as it was (0 means none)
  _age(value) {
    if (value === null) return null;
    const age = Number(value);
    if (age !== age || age < 0) throw new RangeError('A max age must not be negative.');
    return age === 0 ? null : age;
  }
}

// RFC 8941 strings: printable ASCII, with " and \ escaped
const structuredString = text => `"${text.replace(/[\\"]/g, '\\$&')}"`;
// the string of an RFC 8941 item, its parameters dropped: null when the field is anything else
const structuredItem = field => {
  const m = /^\s*"((?:[\x20\x21\x23-\x5b\x5d-\x7e]|\\["\\])*)"\s*(?:;\s*[a-z*][a-z0-9_.*-]*(?:=[^;]*)?\s*)*$/.exec(field);
  return m ? m[1].replace(/\\(.)/g, '$1') : null;
};

// Fetch's forbidden request headers: a page's are dropped without a word, here as in a browser
const forbiddenHeader = /^(accept-charset|accept-encoding|access-control-request-headers|access-control-request-method|connection|content-length|cookie|cookie2|date|dnt|expect|host|keep-alive|origin|referer|set-cookie|te|trailer|transfer-encoding|upgrade|via|proxy-.*|sec-.*)$/i;

// the page's headers for the CONNECT request, as [ name, value ] pairs with the names in lower case
const requestHeaders = init => {
  if (init === undefined || init === null) return [];
  let pairs;
  if (typeof init.forEach === 'function' && typeof init.append === 'function') {
    pairs = [];
    init.forEach((value, name) => pairs.push([ name, value ]));
  } else if (typeof init[Symbol.iterator] === 'function') {
    pairs = [ ...init ].map(pair => {
      const items = pair === null || typeof pair !== 'object' ? null : [ ...pair ];
      if (items === null || items.length !== 2) throw new TypeError('A header is a name and a value.');
      return items;
    });
  } else pairs = Object.keys(init).map(name => [ name, init[name] ]);
  return pairs.filter(pair => !forbiddenHeader.test(String(pair[0]))).map(pair => {
    const name = String(pair[0]).toLowerCase(), value = String(pair[1]).replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
    if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/.test(name)) throw new TypeError(`The header name '${pair[0]}' is invalid.`);
    if (/[\0\r\n]/.test(value)) throw new TypeError(`The value of the header '${name}' is invalid.`);
    if (name === 'wt-available-protocols') throw new TypeError('wt-available-protocols is set through the protocols option.');
    return [ name, value ];
  });
};

export class WebTransport {
  constructor(url, options = {}) {
    if (options === null || options === undefined) options = {};
    let parsed;
    try {
      parsed = new URL(String(url));
    } catch {
      throw new DOMException(`The URL '${url}' is invalid.`, 'SyntaxError');
    }
    if (parsed.protocol !== 'https:') throw new DOMException(`The URL's scheme must be 'https': '${parsed.protocol.slice(0, -1)}' is not allowed.`, 'SyntaxError');
    if (parsed.href.includes('#')) throw new DOMException('The URL contains a fragment identifier, which WebTransport URLs do not allow.', 'SyntaxError');
    if (parsed.hostname === '') throw new DOMException(`The URL '${url}' names no host.`, 'SyntaxError');

    const protocols = options.protocols === undefined ? [] : [ ...options.protocols ].map(String), seen = [];
    for (const name of protocols) {
      if (name.length === 0 || name.length > 512 || !/^[\x20-\x7e]+$/.test(name) || seen.includes(name)) throw new DOMException(`The protocol '${name}' is empty, too long, not printable ASCII, or given twice.`, 'SyntaxError');
      seen.push(name);
    }
    const congestionControl = options.congestionControl === undefined ? 'default' : String(options.congestionControl);
    if (![ 'default', 'throughput', 'low-latency' ].includes(congestionControl)) throw new TypeError(`The congestionControl '${congestionControl}' is not known.`);
    const hashes = options.serverCertificateHashes === undefined ? [] : [ ...options.serverCertificateHashes ];
    if (hashes.length > 0 && options.allowPooling) throw new DOMException('serverCertificateHashes cannot be used with allowPooling.', 'NotSupportedError');
    const pins = [];
    for (const hash of hashes) {
      if (hash === null || typeof hash !== 'object' || hash.algorithm === undefined || hash.value === undefined) throw new TypeError('A certificate hash needs an algorithm and a value.');
      if (isShared(hash.value) || isShared(hash.value.buffer)) throw new TypeError('A certificate hash cannot be shared memory.');
      const value = bytesOfSource(hash.value);
      // only SHA-256 is known: the others match no certificate, so the connection cannot be trusted through them
      if (String(hash.algorithm).toLowerCase() === 'sha-256' && value.length === 32) pins.push(value);
    }
    if (hashes.length > 0 && pins.length === 0) throw new DOMException('No certificate hash uses a supported algorithm (sha-256, 32 bytes).', 'NotSupportedError');
    const custom = requestHeaders(options.headers);
    const readableType = options.datagramsReadableType === undefined ? undefined : String(options.datagramsReadableType);
    if (readableType !== undefined && readableType !== 'bytes') throw new TypeError(`The datagramsReadableType '${readableType}' is not known.`);
    const anticipatedBidi = streamHint(options.anticipatedConcurrentIncomingBidirectionalStreams), anticipatedUni = streamHint(options.anticipatedConcurrentIncomingUnidirectionalStreams);
    const pinned = new Uint8Array(pins.length * 32);
    pins.forEach((pin, i) => pinned.set(pin, i * 32));

    this._state = 'connecting';
    this._handle = -1;
    this._ready = deferred();
    this._closed = deferred();
    this._draining = deferred();
    this._sending = new Map();
    this._receiving = new Map();
    this._datagramWritables = [];
    this._datagramsSent = [];
    this._datagramsBuffered = 0;
    this._incomingBidi = null;
    this._incomingUni = null;
    this._closeDeadline = 0;
    this._protocol = '';
    this._offered = protocols;
    this._lastStats = null;
    this._responseHeaders = null;
    this._reliability = 'pending';
    this._congestionControl = congestionControl;
    this._anticipatedBidi = anticipatedBidi;
    this._anticipatedUni = anticipatedUni;
    this.datagrams = new WebTransportDatagramDuplexStream(this, readableType === 'bytes');
    this.incomingBidirectionalStreams = new ReadableStream({ start: controller => { this._incomingBidi = controller; } }, { highWaterMark: 0 });
    this.incomingUnidirectionalStreams = new ReadableStream({ start: controller => { this._incomingUni = controller; } }, { highWaterMark: 0 });

    const href = parsed.href, query = href.indexOf('?'), path = parsed.pathname + (query === -1 ? '' : href.slice(query));
    const host = parsed.hostname.replace(/^\[|\]$/g, ''), port = parsed.port ? Number(parsed.port) : 443;
    const headers = [];
    if (/^https?:$/.test(location.protocol)) headers.push('origin', location.origin);
    if (protocols.length > 0) headers.push('wt-available-protocols', protocols.map(structuredString).join(', '));
    for (const pair of custom) headers.push(pair[0], pair[1]);
    this._url = href;
    debug(`webtransport ${href} connecting`);
    // after the constructor returns: the page has not attached to the promises yet
    setTimeout(() => {
      if (this._state !== 'connecting') return;
      this._handle = port > 0 && port < 65536 ? wtConnect(host, port, path, encoder.encode(headers.map(x => x + '\0').join('')), pinned, anticipatedBidi ?? 0, anticipatedUni ?? 0) : -1;
      if (this._handle < 0) return this._end(new WebTransportError(`porth: could not connect to ${parsed.host}`, { source: 'session' }), null);
      startPolling(this);
    }, 0);
  }

  get ready() { return this._ready.promise; }
  get closed() { return this._closed.promise; }
  get draining() { return this._draining.promise; }
  get reliability() { return this._reliability; }
  get congestionControl() { return this._congestionControl; }
  get protocol() { return this._protocol; }
  get responseHeaders() { return this._responseHeaders; }
  get anticipatedConcurrentIncomingBidirectionalStreams() { return this._anticipatedBidi; }
  set anticipatedConcurrentIncomingBidirectionalStreams(value) { this._anticipatedBidi = streamHint(value); }
  get anticipatedConcurrentIncomingUnidirectionalStreams() { return this._anticipatedUni; }
  set anticipatedConcurrentIncomingUnidirectionalStreams(value) { this._anticipatedUni = streamHint(value); }

  // from the sockets' poll loop: every record the connection has, then what the streams can send
  _poll() {
    if (this._handle < 0) return;
    for (let rounds = 0; rounds < 256 && this._handle >= 0; rounds++) {
      const size = wtPoll(this._handle, record);
      if (size === 0) break;
      if (size < 0) {
        record = new Uint8Array(-size * 2);
        recordView = new DataView(record.buffer);
        continue;
      }
      const kind = record[0], id = recordView.getUint32(1, true) + recordView.getUint32(5, true) * 4294967296, code = recordView.getUint32(9, true);
      this._record(kind, id, code, record.slice(13, size));
    }
    if (this._handle < 0) return;
    this._datagramsBuffered = 0;
    for (const sent of this._datagramsSent.splice(0)) sent.resolve(undefined);
    for (const stream of [ ...this._sending.values() ]) stream._flush();
    // closed from this end: the server's own close ends the wait, or the deadline does
    if (this._closeDeadline > 0 && performance.now() > this._closeDeadline) this._release();
  }

  _record(kind, id, code, payload) {
    if (this._state === 'closed' || this._state === 'failed') {
      if (kind === CLOSED || kind === REJECTED || kind === FAILED) this._release();
      return;
    }
    if (kind === READY) {
      const fields = decoder.decode(payload).split('\0'), headers = new Headers();
      for (let i = 0; i + 1 < fields.length; i += 2) {
        // the page sees neither the negotiation nor cookies
        if (fields[i][0] !== ':' && fields[i] !== 'wt-protocol' && fields[i] !== 'set-cookie' && fields[i] !== 'set-cookie2') headers.append(fields[i], fields[i + 1]);
        // only one of those offered counts
        if (fields[i] === 'wt-protocol') {
          const chosen = structuredItem(fields[i + 1]);
          if (chosen !== null && this._offered.includes(chosen)) this._protocol = chosen;
        }
      }
      // the page reads them, and no more
      headers.append = headers.set = headers.delete = () => { throw new TypeError('These headers are immutable.'); };
      this._responseHeaders = headers;
      this._state = 'connected';
      this._reliability = 'supports-unreliable';
      debug(`webtransport ${this._url} ready`);
      const datagrams = this.datagrams;
      if (datagrams._incomingMaxAge !== null) wtDatagramOption(this._handle, 0, datagrams._incomingMaxAge);
      if (datagrams._outgoingMaxAge !== null) wtDatagramOption(this._handle, 1, datagrams._outgoingMaxAge);
      this._ready.resolve(undefined);
    } else if (kind === REJECTED) {
      this._end(new WebTransportError(`porth: ${this._url} refused the session${payload.length > 0 ? ` (${decoder.decode(payload)})` : ''}`, { source: 'session' }), null);
    } else if (kind === FAILED) {
      this._end(new WebTransportError(`porth: ${this._url}: ${decoder.decode(payload)}`, { source: 'session' }), null);
    } else if (kind === CLOSED) {
      // id carries whether the session ended without a close
      if (id !== 0) this._end(new WebTransportError(`porth: ${this._url} ended without closing the session`, { source: 'session' }), null);
      else this._end(new WebTransportError('The session is closed.', { source: 'session' }), { closeCode: code, reason: decoder.decode(payload) });
    } else if (kind === DRAINING) {
      if (this._state === 'connected') {
        this._state = 'draining';
        this._draining.resolve(undefined);
      }
    } else if (kind === BIDI_STREAM) {
      const readable = new WebTransportReceiveStream(this, id), writable = new WebTransportSendStream(this, id);
      this._receiving.set(id, readable);
      this._sending.set(id, writable);
      this._incomingBidi.enqueue(new WebTransportBidirectionalStream(readable, writable));
    } else if (kind === UNI_STREAM) {
      const readable = new WebTransportReceiveStream(this, id);
      this._receiving.set(id, readable);
      this._incomingUni.enqueue(readable);
    } else if (kind === STREAM_DATA) {
      this._receiving.get(id)?._data(payload, code !== 0);
    } else if (kind === STREAM_RESET) {
      this._receiving.get(id)?._fail(new WebTransportError('The peer reset the stream.', { source: 'stream', streamErrorCode: code }));
    } else if (kind === STOP_SENDING) {
      this._sending.get(id)?._fail(new WebTransportError('The peer stopped reading the stream.', { source: 'stream', streamErrorCode: code }));
    } else if (kind === DATAGRAM) {
      this.datagrams._received(payload);
    }
  }

  // the session is over: cleanly when closeInfo is given, otherwise with error as the reason for everything
  _end(error, closeInfo) {
    if (this._state === 'closed' || this._state === 'failed') return;
    const connecting = this._state === 'connecting';
    // the last counters outlive the connection
    if (!connecting && this._handle >= 0) this._lastStats = this._readStats();
    this._state = closeInfo === null ? 'failed' : 'closed';
    debug(`webtransport ${this._url} ${closeInfo === null ? `failed: ${error.message}` : `closed (${closeInfo.closeCode}${closeInfo.reason ? ` ${closeInfo.reason}` : ''})`}`);
    for (const stream of [ ...this._sending.values() ]) stream._fail(error);
    for (const stream of [ ...this._receiving.values() ]) stream._fail(error);
    for (const writable of this._datagramWritables) if (writable._state === 'writable') writable._controller.error(error);
    if (closeInfo === null) {
      this._incomingBidi.error(error);
      this._incomingUni.error(error);
      this.datagrams.readable._controller.error(error);
      this._closed.reject(error);
      this._ready.reject(error);
    } else {
      for (const controller of [ this._incomingBidi, this._incomingUni, this.datagrams.readable._controller ]) {
        try {
          controller.close();
        } catch {}
      }
      this._closed.resolve(closeInfo);
      if (connecting) this._ready.reject(error);
    }
    if (this._closeDeadline === 0) this._release();
  }
  _release() {
    for (const sent of this._datagramsSent.splice(0)) sent.resolve(undefined);
    if (this._handle < 0) return;
    stopPolling(this);
    wtDestroy(this._handle);
    this._handle = -1;
    this._closeDeadline = 0;
  }

  close(closeInfo) {
    if (this._state === 'closed' || this._state === 'failed') return;
    const closeCode = closeInfo?.closeCode === undefined ? 0 : enforceRange(closeInfo.closeCode, 'closeCode');
    const reason = closeInfo?.reason === undefined ? '' : String(closeInfo.reason);
    if (this._state === 'connecting') return this._end(new WebTransportError('The WebTransport was closed before it was ready.', { source: 'session' }), null);
    // the wire carries at most 1024 bytes of reason, cut at a character
    let bytes = encoder.encode(reason);
    if (bytes.length > 1024) {
      let end = 1024;
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
      bytes = bytes.subarray(0, end);
    }
    wtClose(this._handle, closeCode, bytes);
    // polled a little longer, for the close to leave and the server's to come back
    this._closeDeadline = performance.now() + 1000;
    // the page reads back the reason it gave, whatever fit on the wire
    this._end(new WebTransportError('The session is closed.', { source: 'session' }), { closeCode, reason });
  }

  _readStats() {
    if (!wtStats(this._handle, statsOut)) return null;
    return {
      bytesSent: statsOut[0], bytesReceived: statsOut[1], packetsSent: statsOut[2], packetsReceived: statsOut[3], packetsLost: statsOut[4],
      bytesSentOverhead: 0, bytesAcknowledged: 0, bytesLost: 0, bytesReceivedOverhead: 0,
      smoothedRtt: statsOut[5], rttVariation: statsOut[6], minRtt: statsOut[7], estimatedSendRate: null, atSendCapacity: false,
      datagrams: { droppedIncoming: statsOut[8] + this.datagrams._dropped, expiredIncoming: 0, expiredOutgoing: statsOut[10], lostOutgoing: statsOut[9] },
    };
  }
  getStats() {
    const gone = () => new DOMException('The WebTransport never connected.', 'InvalidStateError');
    if (this._state === 'connecting') return handled(this.ready.then(() => this.getStats(), () => { throw gone(); }));
    const stats = this._state === 'connected' || this._state === 'draining' ? this._readStats() : this._lastStats;
    return stats === null ? handled(Promise.reject(gone())) : Promise.resolve(stats);
  }

  // bytes the server derives too, from the same label and context: a TLS exporter of this session's own
  exportKeyingMaterial(label, context, length) {
    let labelBytes, contextBytes, size;
    try {
      if (context === undefined || length === undefined) throw new TypeError('exportKeyingMaterial takes a label, a context and a length.');
      // copied: the page may write to its buffers before a connecting session gets to them
      labelBytes = bytesOfSource(label).slice();
      contextBytes = bytesOfSource(context).slice();
      size = enforceRange(length, 'The length');
      if (labelBytes.length > 255 || contextBytes.length > 255) throw new RangeError('The label and the context are at most 255 bytes each.');
      if (size === 0 || size > 4096) throw new RangeError('The length is between 1 and 4096 bytes.');
    } catch (e) {
      return handled(Promise.reject(e));
    }
    const gone = () => new DOMException('The WebTransport has no session to export from.', 'InvalidStateError');
    const exported = () => {
      const out = new Uint8Array(size);
      if ((this._state !== 'connected' && this._state !== 'draining') || !wtExport(this._handle, labelBytes, contextBytes, out)) throw gone();
      return out;
    };
    return handled(this._state === 'connecting' ? this.ready.then(exported, () => { throw gone(); }) : new Promise(resolve => resolve(exported())));
  }

  createSendGroup() {
    if (this._state === 'closed' || this._state === 'failed') throw new DOMException('The WebTransport is closed.', 'InvalidStateError');
    return new WebTransportSendGroup(this);
  }

  _open(bidirectional, options) {
    if (this._state === 'closed' || this._state === 'failed') return handled(Promise.reject(new DOMException('The WebTransport is closed.', 'InvalidStateError')));
    const group = options?.sendGroup ?? null;
    try {
      checkGroup(group, this);
    } catch (e) {
      return handled(Promise.reject(e));
    }
    const opened = deferred();
    // the server may not have granted a stream yet: asked again with each poll, while the session lasts
    const attempt = () => {
      if (this._state === 'closed' || this._state === 'failed') return opened.reject(new DOMException('The WebTransport is closed.', 'InvalidStateError'));
      const id = wtOpen(this._handle, bidirectional);
      if (id < 0) return setTimeout(attempt, 5);
      const writable = new WebTransportSendStream(this, id);
      writable._sendGroup = group;
      group?._streams.add(writable);
      writable._sendOrder = Number(options?.sendOrder ?? 0) || 0;
      this._sending.set(id, writable);
      if (!bidirectional) return opened.resolve(writable);
      const readable = new WebTransportReceiveStream(this, id);
      this._receiving.set(id, readable);
      opened.resolve(new WebTransportBidirectionalStream(readable, writable));
    };
    if (this._state === 'connecting') this.ready.then(attempt, () => opened.reject(new DOMException('The WebTransport is closed.', 'InvalidStateError')));
    else attempt();
    return opened.promise;
  }
  createBidirectionalStream(options) { return this._open(true, options); }
  createUnidirectionalStream(options) { return this._open(false, options); }
}
WebTransport.supportsReliableOnly = false;

globalThis.WebTransport = WebTransport;
globalThis.WebTransportError = WebTransportError;
globalThis.WebTransportSendStream = WebTransportSendStream;
globalThis.WebTransportReceiveStream = WebTransportReceiveStream;
globalThis.WebTransportBidirectionalStream = WebTransportBidirectionalStream;
globalThis.WebTransportDatagramDuplexStream = WebTransportDatagramDuplexStream;
globalThis.WebTransportDatagramsWritable = WebTransportDatagramsWritable;
globalThis.WebTransportSendGroup = WebTransportSendGroup;
