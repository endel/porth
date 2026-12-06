// WebAssembly compiled ahead of time (runtime/wasm-aot.js): a module the program imports as a URL is compiled to C
// into the executable, its memory an ArrayBuffer the page reads and writes in place. The page writes positions into
// the module's memory, the module steps them (calling the page's imports) and the page reads them back; then a
// recursive benchmark, a trap, the memory grown from inside, and an import that throws through the module.
//
//   porth build examples/checks/wasm.js -o out && ./out/wasm
// prints what came back and how long fib(30) took. PORTH_WASM_AOT=0 at build time interprets the module instead.
import wasmUrl from './wasm/game.wasm';

const log = text => console.log(`wasm: ${text}`);
let logged = 0;
const imports = {
  env: {
    log: count => { logged = count; },
    now: () => performance.now(),
    boom: n => { throw new Error(`boom ${n}`); },
  },
};

const run = async () => {
  const bytes = await (await fetch(wasmUrl)).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, imports);
  const x = instance.exports;
  log(`add(2, 3) = ${x.add(2, 3)}, add(-7, 2) = ${x.add(-7, 2)}`);

  // the page's view of the module's memory: what it writes, the module reads, and back
  const positions = new Float32Array(x.memory.buffer, x.positions(), 4);
  positions.set([ 1, 2, 3, 4 ]);
  x.step(4, 0.5);
  log(`stepped in place: ${Array.from(positions).map(v => v.toFixed(3)).join(', ')} (from 1, 2, 3, 4); the module logged ${logged}`);

  const began = performance.now();
  const f = x.fib(30);
  log(`fib(30) = ${f} in ${(performance.now() - began).toFixed(1)} ms`);

  // a game's way: many calls a frame, each on memory the page also reads
  const stepped = performance.now();
  for (let i = 0; i < 1000; i++) x.step(4096, 0.016);
  log(`1000 steps of 4096 bodies in ${(performance.now() - stepped).toFixed(1)} ms`);

  try {
    x.trap(1);
    log('trap: none');
  } catch (err) {
    log(`trap: ${err.constructor.name}: ${err.message}`);
  }
  log(`after the trap the module still runs: add(1, 1) = ${x.add(1, 1)}`);

  const before = x.memory.buffer;
  const pages = x.grow(2);
  log(`grown from ${pages} pages: the buffer is ${x.memory.buffer.byteLength} bytes, the old one ${before.byteLength} (detached: 0); the positions are still ${new Float32Array(x.memory.buffer, x.positions(), 1)[0].toFixed(3)}`);

  try {
    x.callBoom(7);
    log('boom: none');
  } catch (err) {
    log(`an import's error came out of the export: ${err.message}`);
  }
};

run().catch(err => log(`failed: ${err?.message ?? err}`));
