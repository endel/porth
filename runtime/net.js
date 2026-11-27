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
  _poll() {
    if (this.closed) return;
    this._flush();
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

/** One request on its own connection. Resolves to { status, statusText, headers: [[name, value]], body: Uint8Array }. */
export const httpRequest = (url, method, headers, body) => new Promise((resolve, reject) => {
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

export class WebSocket extends DOMEventTarget {
  constructor(url, protocols) {
    super();
    // anything but token names is a SyntaxError, as in a browser: code written for node's (url, options) form relies on it
    const list = protocols == null ? [] : Array.isArray(protocols) ? protocols.map(String) : [ String(protocols) ];
    for (const name of list) {
      if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) throw new DOMException(`The subprotocol '${name}' is invalid.`, 'SyntaxError');
    }
    this.url = String(url);
    this.readyState = 0;
    this.binaryType = 'blob';
    this.bufferedAmount = 0;
    this.extensions = '';
    this.protocol = '';
    this._buffer = new Uint8Array(0);
    this._handshaken = false;
    this._fragments = null;
    this._fragmentOpcode = 0;

    const target = parseUrl(this.url, { ws: 80, http: 80, wss: 443, https: 443 });
    if (target.port === undefined) {
      // after the constructor returns, like a failed connection
      setTimeout(() => this._fail(`porth: ${target.scheme}: sockets are not supported`), 0);
      return;
    }
    const secure = target.scheme === 'wss' || target.scheme === 'https';
    this._connection = new Connection(target.host, target.port, secure, bytes => this._receive(bytes), () => {
      // refused, or the TLS handshake failed: an error first, as a browser reports it
      if (!this._handshaken) return this._fail(`porth: ${this.url}: connection ended during the handshake, ${this._buffer.length} bytes in: ${decoder.decode(this._buffer.subarray(0, 120))}`);
      this._closed(1006, '');
    });
    if (this._connection.closed) {
      setTimeout(() => this._fail(`porth: could not connect to ${target.hostHeader}`), 0);
      return;
    }
    const key = new Uint8Array(16);
    globalThis['crypto'].getRandomValues(key);
    this._connection.send(encoder.encode(
      `GET ${target.path} HTTP/1.1\r\nHost: ${target.hostHeader}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${base64(key)}\r\nSec-WebSocket-Version: 13\r\n` +
      (list.length > 0 ? `Sec-WebSocket-Protocol: ${list.join(', ')}\r\n` : '') + '\r\n'));
  }

  // each event gets a task of its own, as in a browser: handlers (and the promises they settle) for one run
  // before the next arrives, however the bytes were batched on the wire
  // each event in a task of its own, as a browser delivers them: promises a handler settles run before the next.
  // Immediates, not timers: a loop busy with frames still runs them, in order, before its next frame
  _emit(event) {
    queued++;
    setImmediate(() => {
      queued--;
      this.dispatchEvent(event);
    });
  }

  _fail(message) {
    if (this.readyState === 3) return;
    debug(message);
    this._emit(new DOMEvent('error', { message }));
    this._closed(1006, '');
  }
  _closed(code, reason) {
    if (this.readyState === 3) return;
    debug(`websocket ${this.url} closed (${code}${reason ? ` ${reason}` : ''})`);
    this.readyState = 3;
    this._emit(new DOMEvent('close', { code, reason, wasClean: code !== 1006 }));
  }

  _receive(bytes) {
    this._buffer = this._buffer.length === 0 ? bytes : concat(this._buffer, bytes);
    if (!this._handshaken) {
      const end = indexOfHeadEnd(this._buffer);
      if (end === -1) return;
      const head = parseHead(decoder.decode(this._buffer.subarray(0, end)));
      this._buffer = this._buffer.slice(end + 4);
      if (head.status !== 101) {
        this._fail(`porth: ${this.url} refused the upgrade (${head.status})`);
        this._connection.close();
        return;
      }
      this._handshaken = true;
      debug(`websocket ${this.url} open`);
      this.protocol = headerOf(head.headers, 'sec-websocket-protocol') ?? '';
      this.readyState = 1;
      this._emit(new DOMEvent('open'));
    }
    this._frames();
  }

  _frames() {
    for (;;) {
      const b = this._buffer;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0, opcode = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
      let length = b[1] & 0x7f, at = 2;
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
      const maskAt = at;
      if (masked) at += 4;
      if (b.length < at + length) return;
      const payload = b.slice(at, at + length);
      if (masked) for (let i = 0; i < length; i++) payload[i] ^= b[maskAt + (i & 3)];
      this._buffer = b.slice(at + length);
      this._frame(fin, opcode, payload);
      if (this.readyState === 3) return;
    }
  }

  _frame(fin, opcode, payload) {
    if (opcode === 8) {
      const code = payload.length >= 2 ? payload[0] << 8 | payload[1] : 1005, reason = decoder.decode(payload.subarray(2));
      if (this.readyState === 1) this._write(8, payload.subarray(0, 2));
      // before the connection goes: its end would report an unclean 1006
      this._closed(code, reason);
      this._connection.close();
      return;
    }
    if (opcode === 9) return this._write(10, payload);
    if (opcode === 10) return;
    // data frames, possibly split across continuations
    if (opcode !== 0) {
      this._fragmentOpcode = opcode;
      this._fragments = payload;
    } else if (this._fragments !== null) this._fragments = concat(this._fragments, payload);
    if (!fin || this._fragments === null) return;
    const whole = this._fragments, kind = this._fragmentOpcode;
    this._fragments = null;
    let data;
    if (kind === 1) data = decoder.decode(whole);
      else if (this.binaryType === 'arraybuffer') data = whole.buffer.slice(whole.byteOffset, whole.byteOffset + whole.byteLength);
      else data = new Blob([ whole ]);
    this._emit(new DOMEvent('message', { data, origin: this.url }));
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
    if (this.readyState !== 1) {
      if (this.readyState === 0) throw new DOMException('Still in CONNECTING state.', 'InvalidStateError');
      return;
    }
    if (typeof data === 'string') return this._write(1, encoder.encode(data));
    if (data instanceof ArrayBuffer) return this._write(2, new Uint8Array(data));
    if (ArrayBuffer.isView(data)) return this._write(2, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    data.arrayBuffer().then(x => this._write(2, new Uint8Array(x)));
  }

  close(code, reason) {
    if (this.readyState >= 2) return;
    if (this.readyState === 0 || !this._connection) {
      this._connection?.close();
      return this._closed(1006, '');
    }
    this.readyState = 2;
    const text = encoder.encode(reason ?? ''), payload = new Uint8Array(2 + text.length), status = code ?? 1000;
    payload[0] = status >> 8;
    payload[1] = status & 255;
    payload.set(text, 2);
    this._write(8, payload);
    // the server echoes the close, then the connection ends; don't wait on it forever
    setTimeout(() => {
      if (this.readyState === 3) return;
      this._connection.close();
      this._closed(status, reason ?? '');
    }, 1000);
  }
}
for (const [ name, value ] of [ [ 'CONNECTING', 0 ], [ 'OPEN', 1 ], [ 'CLOSING', 2 ], [ 'CLOSED', 3 ] ]) {
  WebSocket[name] = value;
  WebSocket.prototype[name] = value;
}
globalThis.WebSocket = WebSocket;
