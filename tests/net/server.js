// A WebSocket server that misbehaves on request: the path names what it does once connected.
// tests/net/websocket-protocol.any.js connects to each and checks how the client takes it.
import net from 'node:net';
import crypto from 'node:crypto';

const frame = (opcode, payload = Buffer.alloc(0), { fin = true, rsv = 0, masked = false, wide = false } = {}) => {
  payload = Buffer.from(payload);
  const length = payload.length;
  let head;
  if (wide || length > 65535) {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeUInt32BE(length, 6);
  } else if (length > 125) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(length, 2);
  } else {
    head = Buffer.alloc(2);
    head[1] = length;
  }
  head[0] = (fin ? 0x80 : 0) | rsv << 4 | opcode;
  if (!masked) return Buffer.concat([ head, payload ]);
  head[1] |= 0x80;
  const key = crypto.randomBytes(4);
  return Buffer.concat([ head, key, payload.map((x, i) => x ^ key[i & 3]) ]);
};
const closeFrame = (code, reason = '') => {
  const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
  payload.writeUInt16BE(code);
  payload.write(reason, 2);
  return frame(8, payload);
};

// what a client did on its last connection to a path, for the /report connection that asks
const reports = new Map();

// path -> what to do with the socket once the handshake is done. `on(frame => ...)` hears the client's frames
const cases = {
  echo: (socket, on) => on(f => {
    if (f.opcode === 8) socket.end(frame(8, f.payload));
    else if (f.opcode < 3) socket.write(frame(f.opcode, f.payload));
  }),
  rsv: socket => socket.write(frame(1, 'x', { rsv: 4 })),
  masked: socket => socket.write(frame(1, 'x', { masked: true })),
  'unknown-opcode': socket => socket.write(frame(3, 'x')),
  'unknown-control': socket => socket.write(frame(11)),
  'fragmented-ping': socket => socket.write(frame(9, 'x', { fin: false })),
  'long-ping': socket => socket.write(frame(9, Buffer.alloc(126))),
  'orphan-continuation': socket => socket.write(frame(0, 'x')),
  'nested-message': socket => socket.write(Buffer.concat([ frame(1, 'a', { fin: false }), frame(1, 'b') ])),
  'bad-utf8': socket => socket.write(frame(1, [ 0xce, 0xba, 0xe1, 0xbd, 0xb9, 0xcf, 0x83, 0xed, 0xa0, 0x80 ])),
  'bad-utf8-fragmented': socket => socket.write(Buffer.concat([ frame(1, [ 0xf4 ], { fin: false }), frame(0, [ 0x90, 0x80, 0x80 ]) ])),
  'overlong-utf8': socket => socket.write(frame(1, [ 0xc0, 0xaf ])),
  'close-1-byte': socket => socket.write(frame(8, [ 3 ])),
  'close-1005': socket => socket.write(closeFrame(1005)),
  'close-999': socket => socket.write(closeFrame(999)),
  'close-2999': socket => socket.write(closeFrame(2999)),
  'close-bad-utf8': socket => socket.write(frame(8, [ 3, 232, 0xff ])),
  'close-empty': socket => socket.write(frame(8)),
  'close-3999': socket => socket.write(closeFrame(3999, 'bye ✓')),
  drop: socket => socket.destroy(),
  // a ping between the fragments of a message: answered at once, and the message still arrives whole
  'fragments-and-ping': (socket, on) => {
    socket.write(Buffer.concat([ frame(1, 'a', { fin: false }), frame(9, 'ping!'), frame(0, 'b', { fin: false }), frame(0, 'c') ]));
    on(f => {
      if (f.opcode === 10) socket.write(closeFrame(f.payload.toString() === 'ping!' ? 4000 : 4001));
    });
  },
  'empty-fragments': socket => socket.write(Buffer.concat([ frame(1, '', { fin: false }), frame(0, '', { fin: false }), frame(0, 'xyz'), closeFrame(1000) ])),
  'length-16': socket => socket.write(Buffer.concat([ frame(2, Buffer.alloc(126, 7)), frame(2, Buffer.alloc(65535, 7)), closeFrame(1000) ])),
  'length-64': socket => socket.write(Buffer.concat([ frame(2, Buffer.alloc(65536, 7)), frame(2, Buffer.alloc(5, 7), { wide: true }), closeFrame(1000) ])),
  // one byte per packet: frames are found however the bytes arrive
  trickle: socket => {
    const bytes = Buffer.concat([ frame(1, 'héllo'), frame(2, Buffer.alloc(200, 1)), closeFrame(1000) ]);
    let i = 0;
    const next = () => {
      if (i === bytes.length || socket.destroyed) return;
      socket.write(bytes.subarray(i, ++i));
      setTimeout(next, 0);
    };
    next();
  },
  // says whether every frame the client sent was masked, then closes
  'client-frames': (socket, on) => {
    let masked = true, count = 0;
    on(f => {
      masked &&= f.masked;
      if (f.opcode === 8) return socket.end(frame(8, f.payload));
      if (++count === 3) socket.write(frame(1, masked ? 'masked' : 'unmasked'));
    });
  },
};

// handshakes that must not open the connection
const handshakes = {
  'handshake-wrong-accept': head => head.replace(/Sec-WebSocket-Accept: .*/, 'Sec-WebSocket-Accept: AAAAAAAAAAAAAAAAAAAAAAAAAAA='),
  'handshake-no-accept': head => head.replace(/Sec-WebSocket-Accept: .*\r\n/, ''),
  'handshake-no-upgrade': head => head.replace('Upgrade: websocket\r\n', ''),
  'handshake-no-connection': head => head.replace('Connection: Upgrade\r\n', ''),
  'handshake-200': head => head.replace('101 Switching Protocols', '200 OK'),
  'handshake-unoffered-protocol': head => head.replace('\r\n\r\n', '\r\nSec-WebSocket-Protocol: surprise\r\n\r\n'),
  'handshake-extension': head => head.replace('\r\n\r\n', '\r\nSec-WebSocket-Extensions: permessage-deflate\r\n\r\n'),
};

export const start = port => new Promise(resolve => {
  const server = net.createServer(socket => {
    let buffer = Buffer.alloc(0), name = null, listener = null;
    socket.on('error', () => {});
    socket.on('data', data => {
      buffer = Buffer.concat([ buffer, data ]);
      if (name === null) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end === -1) return;
        const request = buffer.subarray(0, end).toString();
        buffer = buffer.subarray(end + 4);
        const [ path, query ] = request.split(' ')[1].slice(1).split('?');
        name = path;
        const key = /sec-websocket-key: (.*)\r/i.exec(request)?.[1] ?? '';
        const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        const head = `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`;
        if (name in handshakes) return socket.write(handshakes[name](head));
        socket.write(head);
        if (name === 'report') return socket.end(Buffer.concat([ frame(1, JSON.stringify(reports.get(query) ?? null)), closeFrame(1000) ]));
        reports.set(name, { close: null });
        if (!(name in cases)) return socket.end(closeFrame(4404, 'no such case'));
        cases[name](socket, fn => { listener = fn; });
      }
      // the client's frames
      for (;;) {
        if (buffer.length < 2) return;
        let length = buffer[1] & 0x7f, at = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2);
          at = 4;
        } else if (length === 127) {
          if (buffer.length < 10) return;
          length = buffer.readUInt32BE(6);
          at = 10;
        }
        const masked = (buffer[1] & 0x80) !== 0, key = masked ? buffer.subarray(at, at + 4) : null;
        if (masked) at += 4;
        if (buffer.length < at + length) return;
        const payload = Buffer.from(buffer.subarray(at, at + length)), opcode = buffer[0] & 0x0f;
        if (masked) for (let i = 0; i < length; i++) payload[i] ^= key[i & 3];
        buffer = buffer.subarray(at + length);
        if (opcode === 8) reports.set(name, { close: payload.length >= 2 ? payload.readUInt16BE(0) : 0 });
        listener?.({ opcode, payload, masked });
      }
    });
  });
  server.listen(port, '127.0.0.1', () => resolve(server));
});
