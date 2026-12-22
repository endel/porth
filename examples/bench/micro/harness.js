// microbenchmarks that run unchanged in a porth build and in a browser: scripts/bench.js collects both
// a porth build has node's process, a browser page does not
const inPorth = globalThis.process !== undefined;
const results = [];

/**
 * Times fn(n), which does its operation n times and returns a number that depends on the work (so none of it
 * can be thrown away). n grows until a run takes 60 ms; the fastest of five more runs is kept.
 */
// PORTH_BENCH_ONLY=new: only the benchmarks whose name has that in it, in a porth build (to profile one)
const only = inPorth ? process.env.PORTH_BENCH_ONLY ?? '' : '';

export const bench = (name, fn) => {
  if (only !== '' && !name.includes(only)) return;
  try {
    // the first calls pay for what is made on first use (a pipeline, a glyph, a compiled function)
    let n = 1, elapsed = 0, sink = fn(1) + fn(16);
    for (;;) {
      const start = performance.now();
      sink += fn(n);
      elapsed = performance.now() - start;
      if (elapsed >= 60 || n >= 1e9) break;
      n = elapsed < 2 ? n * 8 : Math.ceil(n * 80 / elapsed);
    }
    let best = elapsed;
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      sink += fn(n);
      const took = performance.now() - start;
      if (took < best) best = took;
    }
    results.push({ name, ns: best * 1e6 / n, n, sink: Number.isFinite(sink) ? 1 : 0 });
  } catch (err) {
    results.push({ name, error: String(err && err.message || err) });
  }
};

/**
 * Times a whole algorithm: run() does the same work every call, `ops` steps of it, and returns a checksum. The figure is
 * nanoseconds a step. scripts/bench.js compares the checksums of the two sides, so a wrong answer can't pass for a fast one.
 */
export const kernel = (name, ops, run) => {
  if (only !== '' && !name.includes(only)) return;
  const before = results.length;
  let first;
  bench(name, n => { let s = 0; first ??= run(); for (let i = 0; i < n; i++) s += run(); return s; });
  const result = results[before];
  if (result.error) return;
  result.ns /= ops;
  result.check = String(first);
  if (String(run()) !== result.check) result.error = 'checksum changed between runs';
};

export const report = async suite => {
  const payload = JSON.stringify({ suite, results });
  if (inPorth) {
    console.error(`BENCH ${payload}`);
    process.exit(0);
  }
  await fetch('/__result', { method: 'POST', body: payload });
};
