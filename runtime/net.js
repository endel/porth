// the network, over the platform's TCP sockets: an HTTP/1.1 client for fetch, and WebSocket.
// https: and wss: run the same code over TLS, which the platform's sockets do (platform/porth_net.zig)
import { tcpConnect, tcpSend, tcpRecv, tcpClose } from './native.js';
import { DOMEvent, DOMEventTarget } from './dom.js';

const encoder = new TextEncoder(), decoder = new TextDecoder();

// PORTH_DEBUG=1 traces requests and sockets to stderr
const debug = process.env.PORTH_DEBUG ? message => console.error(`porth: ${message}`) : () => {};

const concat = (a, b) => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
};

// --- connections, polled together while any is open

const open = new Set();
let poller = null;
const chunk = new Uint8Array(65536);

const poll = () => {
  for (const c of [ ...open ]) c._poll();
  if (open.size === 0 && poller !== null) {
    clearInterval(poller);
    poller = null;
  }
};
// socket events waiting for their task
let queued = 0;

// for what else rides the poll loop: anything with a _poll()
export const startPolling = pollable => {
  open.add(pollable);
  if (poller === null) poller = setInterval(poll, 1);
};
export const stopPolling = pollable => {
  open.delete(pollable);
};

/**
 * Reads every open connection now. Returns how many events wait to be delivered: the frame loop lets them run
 * before the frame's callbacks, so a frame sees what arrived up to its start.
 */
export const pollNetwork = () => {
  if (open.size > 0) poll();
  return queued;
};

class Connection {
  // onData(bytes) for what arrives, onClose() once, after the last data
  constructor(host, port, secure, onData, onClose) {
    this._onData = onData;
    this._onClose = onClose;
    this._pending = [];
    this._handle = tcpConnect(host, port, secure);
    this.closed = this._handle < 0;
    if (this.closed) return;
    open.add(this);
    if (poller === null) poller = setInterval(poll, 1);
  }
  send(bytes) {
    if (this.closed) return;
    this._pending.push([ bytes, 0 ]);
    this._flush();
  }
  _flush() {
    while (this._pending.length > 0) {
      const item = this._pending[0], sent = tcpSend(this._handle, item[0], item[1]);
      if (sent < 0) return this.close();
      item[1] += sent;
      if (item[1] < item[0].byteLength) return;
      this._pending.shift();
    }
  }
  pendingBytes() {
    let total = 0;
    for (const item of this._pending) total += item[0].byteLength - item[1];
    return total;
  }
  _poll() {
    if (this.closed) return;
    this._flush();
    this.onPolled?.();
    for (let rounds = 0; rounds < 64 && !this.closed; rounds++) {
      const got = tcpRecv(this._handle, chunk);
      if (got === 0) return;
      if (got < 0) return this.close();
      this._onData(chunk.slice(0, got));
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    open.delete(this);
    tcpClose(this._handle);
    this._onClose();
  }
}

const parseUrl = (url, defaults) => {
  const m = /^([a-z]+):\/\/(\[[^\]]+\]|[^/:?#]*)(?::(\d+))?([^#]*)/i.exec(url);
  if (!m) throw new TypeError(`Invalid URL: ${url}`);
  const scheme = m[1].toLowerCase(), host = m[2].replace(/^\[|\]$/g, '');
  const port = m[3] ? Number(m[3]) : defaults[scheme];
  let path = m[4] || '/';
  if (path[0] !== '/') path = '/' + path;
  return { scheme, host, port, path, hostHeader: m[3] ? `${m[2]}:${m[3]}` : m[2] };
};

const parseHead = text => {
  const lines = text.split('\r\n'), headers = [];
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon > 0) headers.push([ line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim() ]);
  }
  const status = /^HTTP\/1\.[01] (\d+) ?(.*)$/.exec(lines[0]);
  return { status: status ? Number(status[1]) : 0, statusText: status ? status[2] : '', headers };
};
const headerOf = (headers, name) => headers.find(x => x[0] === name)?.[1] ?? null;
const indexOfHeadEnd = bytes => {
  for (let i = 0; i + 3 < bytes.length; i++) if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) return i;
  return -1;
};

// --- http

const unchunk = bytes => {
  let out = new Uint8Array(0), at = 0;
  for (;;) {
    let end = at;
    while (end + 1 < bytes.length && !(bytes[end] === 13 && bytes[end + 1] === 10)) end++;
    const size = parseInt(decoder.decode(bytes.subarray(at, end)), 16);
    if (!(size > 0)) return out;
    out = concat(out, bytes.subarray(end + 2, end + 2 + size));
    at = end + 2 + size + 2;
  }
};

// requests per host at once, as browsers do over HTTP/1.1; the rest wait their turn (the socket table holds 64)
const perHost = 6;
const hosts = new Map();

/** One request on its own connection. Resolves to { status, statusText, headers: [[name, value]], body: Uint8Array }. */
export const httpRequest = (url, method, headers, body) => {
  const m = /^[a-z]+:\/\/[^/?#]*/i.exec(url), key = m ? m[0].toLowerCase() : '';
  let slot = hosts.get(key);
  if (slot === undefined) hosts.set(key, slot = { active: 0, waiting: [] });
  const release = () => {
    const next = slot.waiting.shift();
    if (next !== undefined) return next();
    slot.active--;
    if (slot.active === 0) hosts.delete(key);
  };
  const run = () => requestNow(url, method, headers, body).finally(release);
  if (slot.active < perHost) {
    slot.active++;
    return run();
  }
  return new Promise((resolve, reject) => slot.waiting.push(() => run().then(resolve, reject)));
};

const requestNow = (url, method, headers, body) => new Promise((resolve, reject) => {
  const target = parseUrl(url, { http: 80, https: 443 });
  if (target.port === undefined) return reject(new TypeError(`porth: ${target.scheme}: requests are not supported`));
  let received = new Uint8Array(0), head = null, bodyStart = 0, done = false;
  const finish = () => {
    if (done) return;
    done = true;
    if (head === null) return reject(new TypeError(`porth: ${url} closed the connection before answering`));
    let payload = received.subarray(bodyStart);
    if ((headerOf(head.headers, 'transfer-encoding') ?? '').toLowerCase().includes('chunked')) payload = unchunk(payload);
    debug(`${method} ${url} ${head.status} (${payload.length} bytes)`);
    resolve({ status: head.status, statusText: head.statusText, headers: head.headers, body: payload });
  };
  const connection = new Connection(target.host, target.port, target.scheme === 'https', bytes => {
    received = concat(received, bytes);
    if (head === null) {
      const end = indexOfHeadEnd(received);
      if (end === -1) return;
      head = parseHead(decoder.decode(received.subarray(0, end)));
      bodyStart = end + 4;
    }
    // the length says when the body is whole; without one the close does
    const length = headerOf(head.headers, 'content-length');
    if (length !== null && received.length - bodyStart >= Number(length)) {
      finish();
      connection.close();
    }
  }, finish);
  if (connection.closed) return reject(new TypeError(`porth: could not connect to ${target.hostHeader}`));

  const payload = body == null ? null : typeof body === 'string' ? encoder.encode(body) : new Uint8Array(body.buffer ?? body);
  let request = `${method} ${target.path} HTTP/1.1\r\nHost: ${target.hostHeader}\r\nConnection: close\r\nAccept: */*\r\n`;
  for (const [ name, value ] of headers) request += `${name}: ${value}\r\n`;
  if (payload !== null) request += `Content-Length: ${payload.length}\r\n`;
  connection.send(encoder.encode(request + '\r\n'));
  if (payload !== null) connection.send(payload);
});

// --- websocket (RFC 6455, client side)

const base64 = bytes => {
  let text = '';
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  return btoa(text);
};

// for Sec-WebSocket-Accept: the one hash the handshake needs
const sha1 = bytes => {
  const length = bytes.length, padded = new Uint8Array((length + 9 + 63) & ~63);
  padded.set(bytes);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
  view.setUint32(padded.length - 4, (length << 3) >>> 0);
  const h = [ 0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0 ], w = new Array(80);
  for (let at = 0; at < padded.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1 | x >>> 31) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? (b & c | ~b & d) + 0x5a827999 : i < 40 ? (b ^ c ^ d) + 0x6ed9eba1 : i < 60 ? (b & c | b & d | c & d) + 0x8f1bbcdc : (b ^ c ^ d) + 0xca62c1d6;
      const t = ((a << 5 | a >>> 27) + f + e + w[i]) >>> 0;
      e = d; d = c; c = (b << 30 | b >>> 2) >>> 0; b = a; a = t;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0; h[4] = (h[4] + e) >>> 0;
  }
  const out = new Uint8Array(20), outView = new DataView(out.buffer);
  for (let i = 0; i < 5; i++) outView.setUint32(i * 4, h[i]);
  return out;
};

// well-formed UTF-8: no overlong forms, surrogates, or code points past U+10FFFF
const validUtf8 = bytes => {
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    if (b < 0x80) { i++; continue; }
    const more = b >= 0xc2 && b <= 0xdf ? 1 : b >= 0xe0 && b <= 0xef ? 2 : b >= 0xf0 && b <= 0xf4 ? 3 : 0;
    if (more === 0 || i + more > bytes.length - 1) return false;
    const second = bytes[i + 1];
    const low = b === 0xe0 ? 0xa0 : b === 0xf0 ? 0x90 : 0x80, high = b === 0xed ? 0x9f : b === 0xf4 ? 0x8f : 0xbf;
    if (second < low || second > high) return false;
    for (let k = 2; k <= more; k++) if ((bytes[i + k] & 0xc0) !== 0x80) return false;
    i += more + 1;
  }
  return true;
};

const tokenPattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// close codes a peer may put on the wire (RFC 6455 §7.4)
const validWireCode = code => code >= 1000 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006 || code >= 3000 && code <= 4999;
// how long a close we sent waits for the server's
const closeTimeout = 10000;

export class WebSocket extends DOMEventTarget {
  constructor(url, protocols) {
    super();
    // (url, { protocols }) too
    let list = protocols !== null && typeof protocols === 'object' && !Array.isArray(protocols) ? protocols.protocols : protocols;
    list = list == null ? [] : Array.isArray(list) ? list.map(String) : [ String(list) ];
    let parsed;
    try {
      // a relative address is the page's server
      parsed = /^https?:$/.test(location.protocol) ? new URL(String(url), location.href) : new URL(String(url));
    } catch {
      throw new DOMException(`The URL '${url}' is invalid.`, 'SyntaxError');
    }
    const scheme = { 'ws:': 'ws', 'http:': 'ws', 'wss:': 'wss', 'https:': 'wss' }[parsed.protocol];
    if (scheme === undefined) throw new DOMException(`The URL's scheme must be 'ws', 'wss', 'http' or 'https': '${parsed.protocol.slice(0, -1)}' is not allowed.`, 'SyntaxError');
    if (parsed.href.includes('#')) throw new DOMException('The URL contains a fragment identifier, which WebSocket URLs do not allow.', 'SyntaxError');
    const seen = [];
    for (const name of list) {
      if (!tokenPattern.test(name)) throw new DOMException(`The subprotocol '${name}' is invalid.`, 'SyntaxError');
      if (seen.includes(name.toLowerCase())) throw new DOMException(`The subprotocol '${name}' is duplicated.`, 'SyntaxError');
      seen.push(name.toLowerCase());
    }
    // from the serialization: an empty query keeps its '?'
    const href = parsed.href, query = href.indexOf('?'), path = parsed.pathname + (query === -1 ? '' : href.slice(query));
    this.url = scheme + href.slice(parsed.protocol.length - 1);
    this.readyState = 0;
    this.bufferedAmount = 0;
    this.extensions = '';
    this.protocol = '';
    this._binaryType = 'blob';
    this._handlers = { open: null, message: null, error: null, close: null };
    this._buffer = new Uint8Array(0);
    this._handshaken = false;
    this._offered = list;
    this._fragments = null;
    this._fragmentOpcode = 0;
    this._closeTimer = null;

    const host = parsed.hostname.replace(/^\[|\]$/g, ''), port = parsed.port ? Number(parsed.port) : scheme === 'wss' ? 443 : 80;
    this._connection = new Connection(host, port, scheme === 'wss', bytes => this._receive(bytes), () => {
      if (this.readyState === 2 && !this._handshaken) return; // close() while connecting reports for itself
      // refused, or the TLS handshake failed: an error first, as a browser reports it
      if (!this._handshaken) return this._fail(`porth: ${this.url}: connection ended during the handshake, ${this._buffer.length} bytes in: ${decoder.decode(this._buffer.subarray(0, 120))}`);
      this._closed(1006, '', false);
    });
    if (this._connection.closed) {
      // after the constructor returns, like a failed connection
      setTimeout(() => this._fail(`porth: could not connect to ${parsed.host}`), 0);
      return;
    }
    // in a task after send(): the page reads what it queued before any of it counts as sent
    this._connection.onPolled = () => {
      if (this.bufferedAmount > 0) this.bufferedAmount = Math.min(this.bufferedAmount, this._connection.pendingBytes());
    };
    const key = new Uint8Array(16);
    globalThis['crypto'].getRandomValues(key);
    this._accept = base64(sha1(encoder.encode(base64(key) + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')));
    const credentials = parsed.username || parsed.password ? `Authorization: Basic ${btoa(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`)}\r\n` : '';
    this._connection.send(encoder.encode(
      `GET ${path} HTTP/1.1\r\nHost: ${parsed.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${base64(key)}\r\nSec-WebSocket-Version: 13\r\n${credentials}` +
      (list.length > 0 ? `Sec-WebSocket-Protocol: ${list.join(', ')}\r\n` : '') + '\r\n'));
  }

  get binaryType() { return this._binaryType; }
  set binaryType(value) { if (value === 'blob' || value === 'arraybuffer') this._binaryType = value; }
  // anything but a function reads back as null
  get onopen() { return this._handlers.open; }
  set onopen(value) { this._handlers.open = typeof value === 'function' ? value : null; }
  get onmessage() { return this._handlers.message; }
  set onmessage(value) { this._handlers.message = typeof value === 'function' ? value : null; }
  get onerror() { return this._handlers.error; }
  set onerror(value) { this._handlers.error = typeof value === 'function' ? value : null; }
  get onclose() { return this._handlers.close; }
  set onclose(value) { this._handlers.close = typeof value === 'function' ? value : null; }

  // each event in a task of its own, as a browser delivers them: promises a handler settles run before the next.
  // Immediates, not timers: a loop busy with frames still runs them, in order, before its next frame
  _emit(event) {
    queued++;
    setImmediate(() => {
      queued--;
      this.dispatchEvent(event);
    });
  }

  // the connection is over, not cleanly: a close frame saying why when the server can still read one
  _fail(message, code) {
    if (this.readyState === 3) return;
    debug(message);
    if (code !== undefined && this._handshaken && !this._connection.closed) this._write(8, new Uint8Array([ code >> 8, code & 255 ]));
    this.readyState = 3;
    if (this._closeTimer !== null) clearTimeout(this._closeTimer);
    this._connection?.close();
    this._emit(new DOMEvent('error', { message }));
    this._emit(new DOMEvent('close', { code: 1006, reason: '', wasClean: false }));
  }
  _closed(code, reason, wasClean) {
    if (this.readyState === 3) return;
    debug(`websocket ${this.url} closed (${code}${reason ? ` ${reason}` : ''})`);
    this.readyState = 3;
    if (this._closeTimer !== null) clearTimeout(this._closeTimer);
    this._emit(new DOMEvent('close', { code, reason, wasClean }));
  }

  _receive(bytes) {
    this._buffer = this._buffer.length === 0 ? bytes : concat(this._buffer, bytes);
    if (!this._handshaken) {
      const end = indexOfHeadEnd(this._buffer);
      if (end === -1) return;
      const head = parseHead(decoder.decode(this._buffer.subarray(0, end)));
      this._buffer = this._buffer.slice(end + 4);
      const refusal = this._checkUpgrade(head);
      if (refusal !== null) return this._fail(`porth: ${this.url} ${refusal}`);
      this._handshaken = true;
      debug(`websocket ${this.url} open`);
      this.protocol = headerOf(head.headers, 'sec-websocket-protocol') ?? '';
      this.readyState = 1;
      this._emit(new DOMEvent('open'));
    }
    this._frames();
  }

  // RFC 6455 §4.1: why the server's answer does not open the connection, or null
  _checkUpgrade(head) {
    if (head.status !== 101) return `refused the upgrade (${head.status})`;
    if ((headerOf(head.headers, 'upgrade') ?? '').toLowerCase() !== 'websocket') return 'answered without Upgrade: websocket';
    if (!(headerOf(head.headers, 'connection') ?? '').toLowerCase().split(',').some(x => x.trim() === 'upgrade')) return 'answered without Connection: Upgrade';
    if (headerOf(head.headers, 'sec-websocket-accept') !== this._accept) return 'answered with the wrong Sec-WebSocket-Accept';
    if (head.headers.filter(x => x[0] === 'sec-websocket-protocol').length > 1) return 'chose more than one subprotocol';
    const protocol = headerOf(head.headers, 'sec-websocket-protocol');
    if (protocol !== null && !this._offered.includes(protocol)) return `chose the subprotocol '${protocol}', which was not offered`;
    if (headerOf(head.headers, 'sec-websocket-extensions')) return 'chose an extension, and none was offered';
    return null;
  }

  _frames() {
    for (;;) {
      const b = this._buffer;
      if (b.length < 2 || this.readyState === 3) return;
      const fin = (b[0] & 0x80) !== 0, opcode = b[0] & 0x0f;
      let length = b[1] & 0x7f, at = 2;
      if ((b[0] & 0x70) !== 0) return this._fail(`porth: ${this.url} sent a frame with reserved bits set`, 1002);
      if ((b[1] & 0x80) !== 0) return this._fail(`porth: ${this.url} sent a masked frame`, 1002);
      if (opcode > 10 || opcode > 2 && opcode < 8) return this._fail(`porth: ${this.url} sent a frame of unknown type ${opcode}`, 1002);
      if (opcode >= 8 && (!fin || length > 125)) return this._fail(`porth: ${this.url} sent a control frame that is fragmented or too long`, 1002);
      if (length === 126) {
        if (b.length < 4) return;
        length = b[2] << 8 | b[3];
        at = 4;
      } else if (length === 127) {
        if (b.length < 10) return;
        length = 0;
        for (let i = 2; i < 10; i++) length = length * 256 + b[i];
        at = 10;
      }
      if (b.length < at + length) return;
      const payload = b.slice(at, at + length);
      this._buffer = b.slice(at + length);
      this._frame(fin, opcode, payload);
    }
  }

  _frame(fin, opcode, payload) {
    if (opcode === 8) {
      const code = payload.length >= 2 ? payload[0] << 8 | payload[1] : 1005;
      if (payload.length === 1 || payload.length >= 2 && !validWireCode(code)) return this._fail(`porth: ${this.url} closed with an invalid code`, 1002);
      if (!validUtf8(payload.subarray(2))) return this._fail(`porth: ${this.url} closed with a reason that is not UTF-8`, 1007);
      // answered, unless this end closed first
      if (this.readyState === 1) this._write(8, payload.subarray(0, 2));
      // before the connection goes: its end would report an unclean 1006
      this._closed(code, decoder.decode(payload.subarray(2)), true);
      this._connection.close();
      return;
    }
    if (opcode === 9) return this._write(10, payload);
    if (opcode === 10) return;
    // data frames, possibly split across continuations
    if (opcode !== 0) {
      if (this._fragments !== null) return this._fail(`porth: ${this.url} started a message inside another`, 1002);
      this._fragmentOpcode = opcode;
      this._fragments = payload;
    } else {
      if (this._fragments === null) return this._fail(`porth: ${this.url} continued a message it never started`, 1002);
      this._fragments = concat(this._fragments, payload);
    }
    if (!fin) return;
    const whole = this._fragments, kind = this._fragmentOpcode;
    this._fragments = null;
    // what arrives after this end's close is dropped
    if (this.readyState !== 1) return;
    let data;
    if (kind === 1) {
      if (!validUtf8(whole)) return this._fail(`porth: ${this.url} sent text that is not UTF-8`, 1007);
      data = decoder.decode(whole);
    } else if (this._binaryType === 'arraybuffer') data = whole.buffer.slice(whole.byteOffset, whole.byteOffset + whole.byteLength);
      else data = new Blob([ whole ]);
    this._emit(new DOMEvent('message', { data, origin: this.url.replace(/^(wss?:\/\/[^/]*).*$/, '$1') }));
  }

  // client frames are masked
  _write(opcode, payload) {
    const length = payload.length, header = length < 126 ? 2 : length < 65536 ? 4 : 10;
    const frame = new Uint8Array(header + 4 + length);
    frame[0] = 0x80 | opcode;
    if (length < 126) frame[1] = 0x80 | length;
    else if (length < 65536) {
      frame[1] = 0x80 | 126; frame[2] = length >> 8; frame[3] = length & 255;
    } else {
      frame[1] = 0x80 | 127;
      let rest = length;
      for (let i = 9; i >= 2; i--) { frame[i] = rest % 256; rest = Math.floor(rest / 256); }
    }
    const mask = new Uint8Array(4);
    globalThis['crypto'].getRandomValues(mask);
    frame.set(mask, header);
    for (let i = 0; i < length; i++) frame[header + 4 + i] = payload[i] ^ mask[i & 3];
    this._connection.send(frame);
  }

  send(data) {
    if (this.readyState === 0) throw new DOMException('Still in CONNECTING state.', 'InvalidStateError');
    let opcode = 2, bytes;
    if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    else if (data instanceof Blob) {
      this.bufferedAmount += data.size;
      data.arrayBuffer().then(x => { if (this.readyState === 1) this._write(2, new Uint8Array(x)); });
      return;
    } else {
      opcode = 1;
      bytes = encoder.encode(String(data));
    }
    // counted even when closing: it is what the page handed over, sent or not
    this.bufferedAmount += bytes.length;
    if (this.readyState === 1) this._write(opcode, bytes);
  }

  close(code, reason) {
    // WebIDL's [Clamp] unsigned short: whatever isn't a number in range is 0 or 65535, and so refused
    if (code !== undefined) {
      code = Math.min(Math.max(Math.round(Number(code)) || 0, 0), 65535);
      if (code !== 1000 && !(code >= 3000 && code <= 4999)) throw new DOMException(`The close code must be 1000 or between 3000 and 4999: ${code} is neither.`, 'InvalidAccessError');
    }
    const text = encoder.encode(reason === undefined ? '' : String(reason));
    if (text.length > 123) throw new DOMException('The close reason must not be longer than 123 UTF-8 bytes.', 'SyntaxError');
    if (this.readyState >= 2) return;
    if (this.readyState === 0) {
      // CLOSING until the events are delivered
      this.readyState = 2;
      this._connection?.close();
      const message = `porth: ${this.url} was closed before the connection was established`;
      debug(message);
      this._emit(new DOMEvent('error', { message }));
      queued++;
      setImmediate(() => {
        queued--;
        this.readyState = 3;
        this.dispatchEvent(new DOMEvent('close', { code: 1006, reason: '', wasClean: false }));
      });
      return;
    }
    this.readyState = 2;
    // no code, no payload: the server then echoes none, which reads as 1005
    let payload = new Uint8Array(0);
    if (code !== undefined || text.length > 0) {
      payload = new Uint8Array(2 + text.length);
      const status = code ?? 1000;
      payload[0] = status >> 8;
      payload[1] = status & 255;
      payload.set(text, 2);
    }
    this._write(8, payload);
    // the server echoes the close; one that never does is cut off
    this._closeTimer = setTimeout(() => {
      this._closeTimer = null;
      if (this.readyState === 3) return;
      this._connection.close();
      this._closed(1006, '', false);
    }, closeTimeout);
  }
}
for (const [ name, value ] of [ [ 'CONNECTING', 0 ], [ 'OPEN', 1 ], [ 'CLOSING', 2 ], [ 'CLOSED', 3 ] ]) {
  WebSocket[name] = value;
  WebSocket.prototype[name] = value;
}
globalThis.WebSocket = WebSocket;
