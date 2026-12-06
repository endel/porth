// In a browser, what PORTH_BENCH does natively: times the page's animation frame callbacks, steps its clock
// 1/60 s a frame so runs draw the same frames, and posts the figures to scripts/bench.js.
(() => {
  const params = new URLSearchParams(location.search);
  const frames = Number(params.get('frames') ?? 600), warmup = Number(params.get('warmup') ?? 180);
  // the warm-up counted from the first frame a selector matches (a game's HUD shown once it is in play), not from the
  // page's first frame: a browser and a native build load in different numbers of frames
  const after = params.get('after') ?? '';
  // Date.now() kept at an epoch (PORTH_BENCH_EPOCH natively): a world run from the wall clock plays the same each run
  const epoch = Number(params.get('epoch') ?? 0);
  if (epoch > 0) Date.now = () => epoch;
  // Math.random from a seed (PORF_RANDOM_SEED natively, the same generator: mulberry32): a game that places things at
  // random places them the same each run, and the same as a native build does
  const seed = params.get('seed') ?? '';
  if (seed !== '') {
    let state = Number(seed) >>> 0;
    Math.random = () => {
      let t = state = (state + 0x6D2B79F5) | 0;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  let counting = after === '';
  const wall = performance.now.bind(performance), raf = requestAnimationFrame.bind(window);
  let clock = 0, queue = [], scheduled = false, nextHandle = 1, seen = 0, firstFrame = 0, began = 0, done = false;
  const cancelled = new Set(), script = [], intervals = [];
  let windowAt = 0;
  performance.now = () => clock > 0 ? clock : wall();

  const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  const summary = samples => {
    const sorted = samples.slice().sort((a, b) => a - b);
    let sum = 0;
    for (const x of sorted) sum += x;
    return { mean: sum / sorted.length, median: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), p99: percentile(sorted, 0.99), worst: sorted[sorted.length - 1] };
  };

  const run = () => {
    scheduled = false;
    clock = clock > 0 ? clock + 1000 / 60 : wall();
    const callbacks = queue, start = wall();
    queue = [];
    for (const [ handle, callback ] of callbacks) if (!cancelled.delete(handle)) callback(clock);
    const end = wall();
    if (!counting) {
      if (!document.querySelector(after)) return;
      counting = true;
    }
    seen++;
    window.__porthSeen = seen;
    if (seen === 1) firstFrame = end;
    if (seen === warmup) began = windowAt = end;
    if (seen > warmup && !done) {
      script.push(end - start);
      // the frames as they went, 600 at a time: [ ms a frame, ms of script ]
      if (script.length % 600 === 0) {
        let sum = 0;
        for (let k = script.length - 600; k < script.length; k++) sum += script[k];
        intervals.push([ (end - windowAt) / 600, sum / 600 ]);
        windowAt = end;
      }
      if (script.length === frames) {
        done = true;
        const gl = document.createElement('canvas').getContext('webgl2'), info = gl && gl.getExtension('WEBGL_debug_renderer_info');
        const result = {
          script: summary(script), frameInterval: (end - began) / frames, firstFrame, timeline: intervals,
          width: innerWidth, height: innerHeight, scale: devicePixelRatio, isolated: crossOriginIsolated,
          renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '', agent: navigator.userAgent,
          // the page measured: a page that reloaded itself (a game's recovery after a lost GPU device) says so in its address
          url: location.href,
        };
        // posted to scripts/bench.js's server; on another server (scripts/bench-url.mjs injects this) read from here
        window.__porthBench = result;
        fetch('/__result', { method: 'POST', body: JSON.stringify(result) }).catch(() => {});
      }
    }
  };
  window.requestAnimationFrame = callback => {
    const handle = nextHandle++;
    queue.push([ handle, callback ]);
    if (!scheduled) {
      scheduled = true;
      raf(run);
    }
    return handle;
  };
  window.cancelAnimationFrame = handle => { cancelled.add(handle); };
})();
