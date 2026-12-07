// `new Function` for a page whose libraries have no other way (bin/porth.js imports this for --eval, and for a
// bundle that carries pixi.js without its no-eval build): the code is interpreted, by sval, where a browser would
// compile it. What it makes is a function like any other to its callers, and many times slower inside.
import Sval from 'sval';

let interpreter = null;
const debug = !!process.env.PORTH_DEBUG;
const brief = text => String(text).replace(/\s+/g, ' ').trim().slice(0, 90);

const Interpreted = function (...parts) {
  const body = parts.length > 0 ? String(parts.pop()) : '';
  // a probe with nothing in it (zod's) is refused, as without this module: the library's own path without
  // generated code is the faster one here
  if (body.trim() === '') throw new EvalError('porth: code cannot be generated at run time (new Function)');
  if (debug) console.error(`porth: new Function(${parts.join(', ')}): ${brief(body)}`);
  if (interpreter === null) interpreter = new Sval({ ecmaVer: 'latest', sourceType: 'script', sandBox: false });
  interpreter.run(`exports.made = function anonymous(${parts.join(',')}\n) {\n${body}\n};`);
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
      const script = new Interpreted('self', 'postMessage', 'addEventListener', 'removeEventListener', 'close', new TextDecoder().decode(bytes));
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
