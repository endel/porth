/**
 * The part of web-platform-tests' testharness.js its network tests use, for a program compiled ahead of time:
 * no script loading, no DOM report. Each subtest's result is a `#wpt` line of JSON on stdout, `#wpt-done` ends
 * the file, and scripts/wpt.js reads both.
 */

const tests = [];
let bodyDone = false, explicitDone = false, finished = false, single = null;
let promiseQueue = Promise.resolve(), promisePending = 0;

class AssertionError extends Error {}
const completionCallbacks = [];

const format = value => {
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(format).join(', ')}]`;
  try {
    return String(value);
  } catch {
    return typeof value;
  }
};
const fail = (name, description, message) => {
  throw new AssertionError(`${name}: ${description ? `${description} ` : ''}${message}`);
};
const messageOf = e => e instanceof AssertionError ? e.message : `${e?.name ?? 'thrown'}: ${e?.message ?? format(e)}`;

const report = () => {
  if (finished) return;
  finished = true;
  for (const callback of completionCallbacks) {
    try {
      callback();
    } catch {}
  }
  for (const t of tests) {
    if (t.status === null) t._finish('TIMEOUT', 'the test did not finish');
    console.log('#wpt ' + JSON.stringify({ name: t.name, status: t.status, message: t.message }));
  }
  console.log('#wpt-done');
  process.exit(0);
};
const settle = () => {
  if (finished || !bodyDone || promisePending > 0) return;
  if (explicitDone || single !== null) return;
  if (tests.every(t => t.status !== null)) report();
};

class Test {
  constructor(name) {
    this.name = String(name ?? `test ${tests.length + 1}`);
    this.status = null;
    this.message = '';
    this._cleanups = [];
    tests.push(this);
  }
  _finish(status, message) {
    if (this.status !== null) return;
    this.status = status;
    this.message = message ?? '';
    // a promise test awaits its own
    if (!this._awaitsCleanup) this._cleanup();
    // after the caller's stack: a file may make more tests in the same turn
    setTimeout(settle, 0);
  }
  _cleanup() {
    const cleanups = this._cleanups;
    this._cleanups = [];
    return cleanups.map(fn => {
      try {
        return fn();
      } catch {}
    });
  }
  step(fn, thisArg, ...args) {
    if (this.status !== null) return;
    try {
      return fn.apply(thisArg ?? this, args);
    } catch (e) {
      this._finish('FAIL', messageOf(e));
    }
  }
  step_func(fn, thisArg) {
    const test = this;
    return function (...args) {
      return test.step(fn, thisArg ?? test, ...args);
    };
  }
  step_func_done(fn, thisArg) {
    const test = this;
    return function (...args) {
      if (fn) test.step(fn, thisArg ?? test, ...args);
      test.done();
    };
  }
  unreached_func(description) {
    return this.step_func(() => fail('assert_unreached', description, 'reached unreachable code'));
  }
  step_timeout(fn, ms, ...args) {
    return setTimeout(this.step_func(() => fn.apply(this, args)), ms);
  }
  add_cleanup(fn) {
    this._cleanups.push(fn);
  }
  done() {
    this._finish('PASS');
  }
}

export const test = (fn, name) => {
  const t = new Test(name);
  t.step(fn, t, t);
  t.done();
};

export const async_test = (fn, name) => {
  if (typeof fn !== 'function') [ fn, name ] = [ null, fn ];
  const t = new Test(name);
  if (fn) t.step(fn, t, t);
  return t;
};

// one at a time, in the order made
export const promise_test = (fn, name) => {
  const t = new Test(name);
  t._awaitsCleanup = true;
  promisePending++;
  promiseQueue = promiseQueue.then(async () => {
    try {
      const result = fn.call(t, t);
      if (!result || typeof result.then !== 'function') fail('promise_test', '', 'the test body must return a promise');
      await result;
      t._finish('PASS');
    } catch (e) {
      t._finish('FAIL', messageOf(e));
    }
    try {
      await Promise.all(t._cleanup());
    } catch {}
    promisePending--;
    settle();
  });
};

export const setup = (first, second) => {
  const options = typeof first === 'function' ? second : first;
  if (typeof first === 'function') first();
  if (options?.explicit_done) explicitDone = true;
  if (options?.single_test) single = new Test('single test');
};
export const done = () => {
  if (single !== null) single.done();
  single = null;
  explicitDone = false;
  setTimeout(settle, 0);
};
export const add_completion_callback = callback => { completionCallbacks.push(callback); };
export const step_timeout = (fn, ms, ...args) => setTimeout(() => fn(...args), ms);

// --- assertions

const same = (a, b) => a === b ? a !== 0 || 1 / a === 1 / b : a !== a && b !== b;

export const assert_true = (actual, description) => {
  if (actual !== true) fail('assert_true', description, `expected true got ${format(actual)}`);
};
export const assert_false = (actual, description) => {
  if (actual !== false) fail('assert_false', description, `expected false got ${format(actual)}`);
};
export const assert_equals = (actual, expected, description) => {
  if (typeof actual !== typeof expected) fail('assert_equals', description, `expected (${typeof expected}) ${format(expected)} but got (${typeof actual}) ${format(actual)}`);
  if (!same(actual, expected)) fail('assert_equals', description, `expected ${format(expected)} but got ${format(actual)}`);
};
export const assert_not_equals = (actual, expected, description) => {
  if (same(actual, expected)) fail('assert_not_equals', description, `got disallowed value ${format(actual)}`);
};
export const assert_in_array = (actual, expected, description) => {
  if (!expected.some(x => same(x, actual))) fail('assert_in_array', description, `value ${format(actual)} not in array ${format(expected)}`);
};
export const assert_array_equals = (actual, expected, description) => {
  if (actual === null || typeof actual !== 'object' || !('length' in actual)) fail('assert_array_equals', description, `value is ${format(actual)}, expected array`);
  if (actual.length !== expected.length) fail('assert_array_equals', description, `lengths differ, expected ${expected.length} got ${actual.length}`);
  for (let i = 0; i < actual.length; i++) {
    if (!same(actual[i], expected[i])) fail('assert_array_equals', description, `expected property ${i} to be ${format(expected[i])} but got ${format(actual[i])}`);
  }
};
export const assert_greater_than = (actual, expected, description) => {
  if (typeof actual !== 'number' || !(actual > expected)) fail('assert_greater_than', description, `expected a number greater than ${expected} but got ${format(actual)}`);
};
export const assert_greater_than_equal = (actual, expected, description) => {
  if (typeof actual !== 'number' || !(actual >= expected)) fail('assert_greater_than_equal', description, `expected a number greater than or equal to ${expected} but got ${format(actual)}`);
};
export const assert_less_than = (actual, expected, description) => {
  if (typeof actual !== 'number' || !(actual < expected)) fail('assert_less_than', description, `expected a number less than ${expected} but got ${format(actual)}`);
};
export const assert_less_than_equal = (actual, expected, description) => {
  if (typeof actual !== 'number' || !(actual <= expected)) fail('assert_less_than_equal', description, `expected a number less than or equal to ${expected} but got ${format(actual)}`);
};
export const assert_own_property = (object, name, description) => {
  if (!Object.prototype.hasOwnProperty.call(object, name)) fail('assert_own_property', description, `expected property ${format(name)} missing`);
};
export const assert_unreached = description => fail('assert_unreached', description, 'reached unreachable code');

// --- thrown and rejected values

const legacyNames = {
  INDEX_SIZE_ERR: 'IndexSizeError', NOT_FOUND_ERR: 'NotFoundError', NOT_SUPPORTED_ERR: 'NotSupportedError', INVALID_STATE_ERR: 'InvalidStateError',
  SYNTAX_ERR: 'SyntaxError', INVALID_ACCESS_ERR: 'InvalidAccessError', SECURITY_ERR: 'SecurityError', NETWORK_ERR: 'NetworkError',
  ABORT_ERR: 'AbortError', QUOTA_EXCEEDED_ERR: 'QuotaExceededError', TIMEOUT_ERR: 'TimeoutError', DATA_CLONE_ERR: 'DataCloneError',
};
const legacyCodes = { 1: 'IndexSizeError', 8: 'NotFoundError', 9: 'NotSupportedError', 11: 'InvalidStateError', 12: 'SyntaxError', 15: 'InvalidAccessError', 18: 'SecurityError', 19: 'NetworkError', 20: 'AbortError', 22: 'QuotaExceededError', 23: 'TimeoutError', 25: 'DataCloneError' };

const checkJs = (assertion, constructor, e, description) => {
  if (!(e instanceof constructor)) fail(assertion, description, `threw ${messageOf(e)}, expected a ${constructor.name}`);
};
const checkDom = (assertion, type, e, description) => {
  const name = legacyNames[type] ?? legacyCodes[type] ?? type;
  if (e === null || typeof e !== 'object') fail(assertion, description, `threw ${format(e)}, expected a DOMException ${name}`);
  if (e.name !== name) fail(assertion, description, `threw ${messageOf(e)}, expected a DOMException ${name}`);
  if (!(e instanceof DOMException)) fail(assertion, description, `threw a ${name} that is not a DOMException`);
};
const thrownBy = (assertion, fn, description) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return fail(assertion, description, 'the function did not throw');
};
const rejectionOf = async (assertion, promise, description) => {
  let value;
  try {
    value = await promise;
  } catch (e) {
    return e;
  }
  return fail(assertion, description, `the promise fulfilled with ${format(value)}, expected a rejection`);
};

export const assert_throws_js = (constructor, fn, description) => checkJs('assert_throws_js', constructor, thrownBy('assert_throws_js', fn, description), description);
// (type, fn, description), or with the DOMException constructor of another global second
export const assert_throws_dom = (type, second, third, fourth) => {
  const [ fn, description ] = typeof third === 'function' ? [ third, fourth ] : [ second, third ];
  checkDom('assert_throws_dom', type, thrownBy('assert_throws_dom', fn, description), description);
};
export const assert_throws_exactly = (expected, fn, description) => {
  const e = thrownBy('assert_throws_exactly', fn, description);
  if (!same(e, expected)) fail('assert_throws_exactly', description, `threw ${format(e)}, expected ${format(expected)}`);
};
export const promise_rejects_js = async (t, constructor, promise, description) => checkJs('promise_rejects_js', constructor, await rejectionOf('promise_rejects_js', promise, description), description);
export const promise_rejects_dom = async (t, type, second, third, fourth) => {
  const [ promise, description ] = typeof second === 'function' ? [ third, fourth ] : [ second, third ];
  checkDom('promise_rejects_dom', type, await rejectionOf('promise_rejects_dom', promise, description), description);
};
export const promise_rejects_exactly = async (t, expected, promise, description) => {
  const e = await rejectionOf('promise_rejects_exactly', promise, description);
  if (!same(e, expected)) fail('promise_rejects_exactly', description, `rejected with ${format(e)}, expected ${format(expected)}`);
};

/** Runs one test file's body, then reports once its tests have finished or PORTH_WPT_TIMEOUT ms have passed. */
export const run = body => {
  setTimeout(report, Number(process.env.PORTH_WPT_TIMEOUT ?? 10000));
  if (!body) {
    new Test('(file)')._finish('ERROR', `no test named ${process.env.PORTH_WPT} in this build`);
  } else {
    try {
      body();
    } catch (e) {
      new Test('(file)')._finish('ERROR', messageOf(e));
    }
  }
  bodyDone = true;
  setTimeout(settle, 0);
};
