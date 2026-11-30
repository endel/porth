// RFC 6455 as a client must apply it to a server that breaks it, after the cases of the Autobahn test suite.
// The server is tests/net/server.js: the path picks its behaviour.
// META: timeout=long

const server = 'ws://localhost:8670/';

// everything a connection did, once it has closed
const outcome = (path, during) => new Promise(resolve => {
  const ws = new WebSocket(server + path);
  ws.binaryType = 'arraybuffer';
  const seen = { open: false, error: false, messages: [] };
  ws.onopen = () => {
    seen.open = true;
    if (during) during(ws);
  };
  ws.onerror = () => { seen.error = true; };
  ws.onmessage = e => seen.messages.push(e.data);
  ws.onclose = e => resolve({ open: seen.open, error: seen.error, messages: seen.messages, code: e.code, reason: e.reason, wasClean: e.wasClean });
});
// the close code the client sent on its last connection to a path (0 for a close without one, null for none)
const sentClose = async path => JSON.parse((await outcome('report?' + path)).messages[0]).close;

const failed = (got, description) => {
  assert_true(got.error, `${description}: an error event`);
  assert_equals(got.code, 1006, `${description}: close code`);
  assert_false(got.wasClean, `${description}: wasClean`);
};

for (const path of [ 'handshake-wrong-accept', 'handshake-no-accept', 'handshake-no-upgrade', 'handshake-no-connection', 'handshake-200', 'handshake-unoffered-protocol', 'handshake-extension' ]) {
  promise_test(async () => {
    const got = await outcome(path);
    assert_false(got.open, 'the connection must not open');
    failed(got, path);
  }, `handshake refused: ${path}`);
}

// [ path, the close code the client answers with ]
const violations = [
  [ 'rsv', 1002 ], [ 'masked', 1002 ], [ 'unknown-opcode', 1002 ], [ 'unknown-control', 1002 ], [ 'fragmented-ping', 1002 ], [ 'long-ping', 1002 ],
  [ 'orphan-continuation', 1002 ], [ 'nested-message', 1002 ], [ 'close-1-byte', 1002 ], [ 'close-1005', 1002 ], [ 'close-999', 1002 ], [ 'close-2999', 1002 ],
  [ 'bad-utf8', 1007 ], [ 'bad-utf8-fragmented', 1007 ], [ 'overlong-utf8', 1007 ], [ 'close-bad-utf8', 1007 ],
];
for (const [ path, code ] of violations) {
  promise_test(async () => {
    const got = await outcome(path);
    assert_true(got.open, 'the connection opens first');
    assert_equals(got.messages.length, 0, 'no message is delivered');
    failed(got, path);
    assert_equals(await sentClose(path), code, 'the close code sent to the server');
  }, `protocol violation: ${path}`);
}

promise_test(async () => {
  const got = await outcome('close-empty');
  assert_equals(got.code, 1005);
  assert_equals(got.reason, '');
  assert_true(got.wasClean);
  assert_false(got.error);
  assert_equals(await sentClose('close-empty'), 0, 'a close without a code is answered without one');
}, 'a close frame without a code reads as 1005');

promise_test(async () => {
  const got = await outcome('close-3999');
  assert_equals(got.code, 3999);
  assert_equals(got.reason, 'bye ✓');
  assert_true(got.wasClean);
  assert_equals(await sentClose('close-3999'), 3999, 'the server\'s code is echoed');
}, 'a close frame with a code and a reason');

promise_test(async () => {
  const got = await outcome('drop');
  assert_true(got.open);
  assert_equals(got.code, 1006);
  assert_false(got.wasClean);
}, 'a connection dropped without a close frame');

promise_test(async () => {
  const got = await outcome('fragments-and-ping');
  assert_array_equals(got.messages, [ 'abc' ]);
  assert_equals(got.code, 4000, 'the server closes with 4000 when the pong carried the ping\'s payload');
}, 'a ping between fragments is answered, and the message arrives whole');

promise_test(async () => {
  const got = await outcome('empty-fragments');
  assert_array_equals(got.messages, [ 'xyz' ]);
  assert_equals(got.code, 1000);
}, 'empty fragments');

promise_test(async () => {
  const got = await outcome('length-16');
  assert_array_equals(got.messages.map(x => x.byteLength), [ 126, 65535 ]);
  assert_equals(new Uint8Array(got.messages[1])[65534], 7);
}, '16-bit payload lengths');

promise_test(async () => {
  const got = await outcome('length-64');
  assert_array_equals(got.messages.map(x => x.byteLength), [ 65536, 5 ]);
  assert_equals(new Uint8Array(got.messages[0])[65535], 7);
}, '64-bit payload lengths');

promise_test(async () => {
  const got = await outcome('trickle');
  assert_equals(got.messages.length, 2);
  assert_equals(got.messages[0], 'héllo');
  assert_equals(got.messages[1].byteLength, 200);
  assert_equals(got.code, 1000);
}, 'frames arriving a byte at a time');

promise_test(async () => {
  const got = await outcome('client-frames', ws => {
    ws.send('');
    ws.send(new Uint8Array(300));
    ws.send('x'.repeat(70000));
    ws.addEventListener('message', () => ws.close(1000));
  });
  assert_array_equals(got.messages, [ 'masked' ]);
  assert_equals(got.code, 1000);
  assert_true(got.wasClean);
  assert_equals(await sentClose('client-frames'), 1000);
}, 'client frames of every length are masked');

promise_test(async () => {
  const sizes = [ 0, 1, 125, 126, 127, 65535, 65536, 200000 ];
  const got = await outcome('echo', ws => {
    for (const size of sizes) ws.send(new Uint8Array(size).fill(size & 255));
    let count = 0;
    ws.addEventListener('message', () => {
      if (++count === sizes.length) ws.close(3000, 'done');
    });
  });
  assert_array_equals(got.messages.map(x => x.byteLength), sizes);
  for (let i = 0; i < sizes.length; i++) {
    if (sizes[i] > 0) assert_equals(new Uint8Array(got.messages[i])[sizes[i] - 1], sizes[i] & 255, `the last byte of the ${sizes[i]}-byte message`);
  }
  assert_equals(got.code, 3000);
  assert_equals(got.reason, 'done');
}, 'binary messages at the length boundaries echo back intact');
