// `new Function` for a page whose libraries have no other way (bin/porth.js imports this for --eval, and for a
// bundle that carries pixi.js without its no-eval build): the code is interpreted, by sval, where a browser would
// compile it. What it makes is a function like any other to its callers, and many times slower inside.
import Sval from 'sval';

let interpreter = null;

// builtins porffor compiles in without making them globalThis's: interpreted code looks names up there
Object.assign(globalThis, { console, Math, JSON, WeakSet, Reflect, Atomics, isNaN, isFinite, encodeURIComponent, escape, unescape, structuredClone });
const debug = !!process.env.PORTH_DEBUG;
const brief = text => String(text).replace(/\s+/g, ' ').trim().slice(0, 90);

// sval gives an untagged template its raw text (`\n` as a backslash and an n): the cooked text put in its place.
// A tagged one keeps both, as its tag reads them
const cooked = tree => {
  const stack = [ tree ];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.type === 'TemplateLiteral') {
      for (const quasi of node.quasis) if (quasi.value.cooked != null) quasi.value.raw = quasi.value.cooked;
    }
    for (const key in node) {
      if (key === 'quasi' && node.type === 'TaggedTemplateExpression') {
        for (const x of node.quasi.expressions) stack.push(x);
        continue;
      }
      const value = node[key];
      if (Array.isArray(value)) {
        for (const x of value) if (x && typeof x.type === 'string') stack.push(x);
      } else if (value && typeof value.type === 'string') stack.push(value);
    }
  }
  return tree;
};

const Interpreted = function (...parts) {
  const body = parts.length > 0 ? String(parts.pop()) : '';
  // a probe with nothing in it (zod's) is refused, as without this module: the library's own path without
  // generated code is the faster one here
  if (body.trim() === '') throw new EvalError('porth: code cannot be generated at run time (new Function)');
  if (debug) console.error(`porth: new Function(${parts.join(', ')}): ${brief(body)}`);
  if (interpreter === null) {
    interpreter = new Sval({ ecmaVer: 'latest', sourceType: 'script', sandBox: false });
    // code made by interpreted code is interpreted too (embind's invokers)
    interpreter.import({ Function: Interpreted });
    // spelt so the wasm interpreter is linked only when the page itself names WebAssembly
    const wasm = globalThis['__porth_' + 'WebAssembly'];
    if (wasm) globalThis['Web' + 'Assembly'] ??= wasm;
  }
  interpreter.run(cooked(interpreter.parse(`exports.made = function anonymous(${parts.join(',')}\n) {\n${body}\n};`)));
  const made = interpreter.exports.made;
  interpreter.exports.made = undefined;
  return made;
};
Interpreted.prototype = Function.prototype;
globalThis.__porth_Function = Interpreted;

// --- a worker given as code (a blob: or data: URL of a script, as libraries make theirs): interpreted too, in turns
// on the page's thread. What the page posts before the code is read waits for it.
// (this module is one of the page's, beside the runtime: what it needs of the runtime is handed over, not imported)
const Compiled = globalThis.Worker, PageWorker = globalThis.__porth_PageWorker, readUrl = globalThis.__porth_readUrl;
const workerGlobals = [
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array',
  'Float64Array', 'BigInt64Array', 'BigUint64Array', 'ArrayBuffer', 'DataView', 'Array', 'Object', 'Promise', 'Map', 'Set',
  'Math', 'JSON', 'TextDecoder', 'TextEncoder', 'console', 'setTimeout', 'clearTimeout', 'fetch',
];
class CodeWorker {
  constructor(url, options) {
    this._inner = null;
    this._waiting = [];
    this._listeners = [];
    this._terminated = false;
    this.onmessage = null;
    this.onmessageerror = null;
    this.onerror = null;
    Promise.resolve(readUrl(url)).then(bytes => {
      if (this._terminated) return;
      if (bytes === null) throw new Error(`porth: no script at ${url.slice(0, 60)}`);
      // `process` hidden, as in a browser: Emscripten glue otherwise takes its Node path and calls require
      const code = new Interpreted('self', 'postMessage', 'addEventListener', 'removeEventListener', 'close', 'process', new TextDecoder().decode(bytes));
      // a bare `onmessage = ...` lands on the page's global, not the worker's: moved to the worker's
      const script = (self, ...rest) => {
        // a worker's self is its global: code reads constructors off it (`self[ 'Float32Array' ]`, Draco's)
        for (const name of workerGlobals) if (self[name] === undefined) self[name] = globalThis[name];
        const before = globalThis.onmessage;
        try {
          code(self, ...rest.slice(0, 4), undefined);
        } finally {
          if (globalThis.onmessage !== before) {
            self.onmessage = globalThis.onmessage;
            globalThis.onmessage = before;
          }
        }
      };
      if (debug) console.error(`porth: worker from code started: ${brief(new TextDecoder().decode(bytes))}`);
      const inner = this._inner = new PageWorker(script, options);
      for (const type of [ 'message', 'messageerror', 'error' ]) inner.addEventListener(type, event => { if (this[`on${type}`]) this[`on${type}`](event); });
      for (const args of this._listeners) inner.addEventListener(...args);
      for (const args of this._waiting) inner.postMessage(...args);
    }).catch(err => {
      console.error('Uncaught (in a worker)', err);
      if (this.onerror) this.onerror({ type: 'error', message: String(err?.message ?? err), error: err });
    });
  }
  addEventListener(...args) {
    if (this._inner) this._inner.addEventListener(...args);
      else this._listeners.push(args);
  }
  removeEventListener(...args) {
    if (this._inner) this._inner.removeEventListener(...args);
      else this._listeners = this._listeners.filter(x => x[0] !== args[0] || x[1] !== args[1]);
  }
  postMessage(...args) {
    if (this._inner) this._inner.postMessage(...args);
      else this._waiting.push(args);
  }
  terminate() {
    this._terminated = true;
    if (this._inner) this._inner.terminate();
  }
}
globalThis.Worker = function (script, options) {
  const url = typeof script === 'function' ? '' : String(script);
  return url.startsWith('blob:') || url.startsWith('data:') ? new CodeWorker(url, options) : new Compiled(script, options);
};
