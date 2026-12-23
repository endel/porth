#!/usr/bin/env node
// Runs the same pages and the same microbenchmarks in a porth build and in a browser, and prints them side by side.
//
//   node scripts/bench.js pages [name ...]   whole pages: script time per frame, uncapped frame time, first frame
//   node scripts/bench.js micro [suite ...]  examples/bench/micro/<suite>.js: nanoseconds per operation
//
//   --browser "Google Chrome"   the app to compare with (a Chromium: it is given Chromium's flags), or its executable;
//                               on Windows and Linux Chrome, else Edge (whose V8 is Chrome's)
//   --frames 600                frames measured per page, after --warmup 180
//   --bare                      micro: the suite compiled without porth's runtime, in seconds instead of minutes: for
//                               compiler work on suites that use the language only (kernels-math, kernels-data, js)
//   --only native|browser       run one side; the other comes from the last run's results
//
// Results are kept in dist/bench/results.json. The browser gets its own profile, and for the uncapped figure
// is started without vsync or a frame rate limit; porth's PORTH_BENCH does the same natively.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const examples = path.join(root, 'examples'), out = path.join(root, 'dist/bench');
const resultsFile = path.join(out, 'results.json');

// name: [ native entry, the page's directory under examples/, query ]. A seed in the query is the browser probe's
// (Math.random from mulberry32) and is given to the native build as PORF_RANDOM_SEED: the same numbers on both sides
const pages = {
  minecraft: [ 'minecraft/game.js', 'minecraft', '' ],
  crashcat: [ 'crashcat/index.html', 'crashcat', 'count=1000&seed=7&fixed=1' ],
  triangle: [ 'triangle/main.js', 'triangle', '' ],
  'webgl-cubes': [ 'bench/webgl-cubes/main.js', 'bench/webgl-cubes', 'count=4000' ],
  'webgpu-triangle': [ 'webgpu-triangle/main.js', 'webgpu-triangle', '' ],
  'webgpu-cubes': [ 'webgpu-cubes/main.js', 'webgpu-cubes', 'count=4000' ],
  'webgpu-draws': [ 'bench/webgpu-draws/main.js', 'bench/webgpu-draws', 'count=20000' ],
};
const suites = [ 'kernels-math', 'kernels-data', 'js', 'three', 'physics', 'webgl', 'canvas2d', 'webgpu' ];

const args = process.argv.slice(2), mode = args.shift(), names = [];
const options = { browser: 'Google Chrome', frames: 600, warmup: 180, only: null };
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--browser') options.browser = args[++i];
  else if (args[i] === '--frames') options.frames = Number(args[++i]);
  else if (args[i] === '--warmup') options.warmup = Number(args[++i]);
  else if (args[i] === '--only') options.only = args[++i];
  else if (args[i] === '--bare') options.bare = true;
  else names.push(args[i]);
}
if (mode !== 'pages' && mode !== 'micro') {
  console.error('usage: node scripts/bench.js <pages|micro> [name ...] [--browser app] [--frames n] [--only native|browser]');
  process.exit(1);
}
fs.mkdirSync(out, { recursive: true });
const results = fs.existsSync(resultsFile) ? JSON.parse(fs.readFileSync(resultsFile, 'utf8')) : {};
const save = () => fs.writeFileSync(resultsFile, JSON.stringify(results, null, 1));

// --- the browser's side: the examples served as pages, and where they post their figures

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm' };
const importMap = JSON.stringify({ imports: {
  three: '/node_modules/three/build/three.module.js', 'three/webgpu': '/node_modules/three/build/three.webgpu.js',
  'three/tsl': '/node_modules/three/build/three.tsl.js', 'three/addons/': '/node_modules/three/examples/jsm/',
  mathcat: '/node_modules/mathcat/dist/index.js',
} });
let posted = null;

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://localhost');
  // cross-origin isolation: the browser then gives performance.now() its finer steps
  const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' };
  if (url.pathname === '/__result') {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      response.writeHead(204, headers).end();
      if (posted) posted(JSON.parse(body));
    });
    return;
  }
  if (url.pathname.endsWith('/__bench.html')) {
    // the example's own page with the frame probe ahead of its scripts, or a bare page around its main.js
    const dir = path.join(examples, path.dirname(url.pathname)), own = path.join(dir, 'index.html');
    const probe = url.searchParams.has('micro') ? '' : '<script src="/bench/probe.js"></script>';
    const entry = url.searchParams.get('entry') ?? 'main.js';
    const html = fs.existsSync(own) && !url.searchParams.has('entry')
      ? fs.readFileSync(own, 'utf8').replace(/<script/, `${probe}<script`)
      : `<!doctype html><meta charset="utf-8"><style>body { margin: 0; overflow: hidden; }</style><body>${probe}<script type="importmap">${importMap}</script><script type="module" src="${entry}"></script>`;
    response.writeHead(200, { ...headers, 'Content-Type': 'text/html' }).end(html);
    return;
  }
  const file = path.join(examples, decodeURIComponent(url.pathname));
  if (!file.startsWith(examples) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return response.writeHead(404, headers).end();
  response.writeHead(200, { ...headers, 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

// the browser's executable: a path given, a macOS app by its name, or Chrome (else Edge) where it is installed
const browserBinary = (() => {
  if (fs.existsSync(options.browser)) return options.browser;
  if (process.platform === 'darwin') return path.join('/Applications', `${options.browser}.app`, 'Contents/MacOS', options.browser);
  const candidates = process.platform === 'win32'
    ? [ path.join(process.env.PROGRAMFILES ?? 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] ?? 'C:/Program Files (x86)', 'Google/Chrome/Application/chrome.exe'),
      path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] ?? 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
      path.join(process.env.PROGRAMFILES ?? 'C:/Program Files', 'Microsoft/Edge/Application/msedge.exe') ]
    : [ '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge' ];
  return candidates.find(x => fs.existsSync(x)) ?? candidates[0];
})();
if (process.platform !== 'darwin' && fs.existsSync(browserBinary)) options.browser = path.basename(browserBinary, '.exe');
const inBrowser = (pathAndQuery, uncapped, seconds = 180) => new Promise(resolve => {
  if (!fs.existsSync(browserBinary)) throw new Error(`no browser at ${browserBinary}`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'porth-bench-'));
  const child = spawn(browserBinary, [
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--enable-unsafe-webgpu', '--window-size=1280,880', '--window-position=40,40',
    ...(uncapped ? [ '--disable-frame-rate-limit', '--disable-gpu-vsync' ] : []),
    `${origin}${pathAndQuery}`,
  ], { stdio: 'ignore' });
  const finish = value => {
    clearTimeout(timer);
    posted = null;
    // its helper processes too: on Windows they outlive the one started (which hands off to them, so its tree is
    // empty), and an uncapped page left drawing in one takes the CPU from every run after it. Each names its profile
    if (process.platform === 'win32') {
      child.kill('SIGKILL');
      spawnSync('powershell', [ '-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }` ], { stdio: 'ignore' });
    } else child.kill('SIGKILL');
    // on Windows the browser's helper processes hold its profile a little after it is killed
    setTimeout(() => {
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
      resolve(value);
    }, 500);
  };
  const timer = setTimeout(() => finish(null), seconds * 1000);
  posted = finish;
});

// --- porth's side

// PORTH_BENCH_FLAGS='--porffor=--no-ic': extra build flags, to try a compiler setting
const flags = (process.env.PORTH_BENCH_FLAGS ?? '').split(' ').filter(Boolean);
const run = (command, args, options) => new Promise(resolve => {
  const child = spawn(command, args, options), result = { status: null, stdout: '', stderr: '' };
  child.stdout.on('data', chunk => { result.stdout += chunk; });
  child.stderr.on('data', chunk => { result.stderr += chunk; });
  child.on('error', err => { result.stderr += `porth: ${err.message}`; resolve(result); });
  child.on('close', status => resolve({ ...result, status }));
});
const build = async (entry, name) => {
  const built = await run(process.execPath, [ path.join(root, 'bin/porth.js'), 'build', path.join(examples, entry), '--release', '-o', path.join(out, 'bin'), '--name', name, ...flags ], { cwd: path.dirname(path.join(examples, entry)) });
  if (built.status !== 0) {
    console.error((built.stdout + built.stderr).replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter(x => /error|porth:/.test(x)).slice(0, 12).join('\n'));
    return null;
  }
  return path.join(out, 'bin', process.platform === 'win32' ? `${name}.exe` : name);
};

// the suite alone: porffor's C for it, compiled with build.zig's release flags for a program's units
const buildBare = async suite => {
  const dir = path.join(out, 'bare', suite), units = path.join(dir, 'units'), exe = path.join(out, 'bin', `bare-${suite}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(units, { recursive: true });
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  const micro = path.join(examples, 'bench/micro');
  fs.copyFileSync(path.join(micro, `${suite}.js`), path.join(dir, `${suite}.js`));
  // process and fetch would bring porffor's whole node runtime in
  fs.writeFileSync(path.join(dir, 'harness.js'), fs.readFileSync(path.join(micro, 'harness.js'), 'utf8')
    .replace(/^const inPorth = .*$/m, '').replace(/^const only = .*$/m, "const only = '';")
    .replace(/^export const report = [^]*/m, "export const report = suite => { console.log('BENCH ' + JSON.stringify({ suite, results })); };\n"));
  const porffor = path.join(process.env.PORTH_PORFFOR ?? path.join(root, 'vendor/porffor'), 'runtime/index.js'), zig = process.env.PORTH_ZIG ?? 'zig';
  const step = async (command, args) => {
    const ran = await run(command, args, { cwd: units });
    if (ran.status !== 0) console.error((ran.stdout + ran.stderr).split('\n').slice(0, 12).join('\n'));
    return ran.status === 0;
  };
  if (!await step(process.execPath, [ '--experimental-import-text', '--disable-warning=ExperimentalWarning', porffor, 'c', path.join(dir, `${suite}.js`), '-o', `${units}/`, '--module', '--quiet', ...flags.map(x => x.replace(/^--porffor=/, '')) ])) return null;
  const files = fs.readdirSync(units).filter(x => x.endsWith('.c')), waiting = [ ...files ];
  let ok = true;
  const worker = async () => {
    for (let file; ok && (file = waiting.shift());) ok = await step(zig, [ 'cc', '-c', file, '-o', `${file}.o`, '-O3', '-w', '-ffunction-sections', '-fdata-sections', '-ffp-contract=off', '-fno-math-errno', '-fomit-frame-pointer', '-fvisibility=hidden', '-fno-unwind-tables', '-fno-asynchronous-unwind-tables', '-fno-sanitize=all', ...(process.env.PORTH_CFLAGS ?? '').split(' ').filter(Boolean) ]) && ok;
  };
  await Promise.all([ worker(), worker(), worker(), worker() ]);
  const linked = ok && await step(zig, [ 'cc', ...files.map(x => `${x}.o`), '-o', exe, ...(process.platform === 'darwin' ? [ '-Wl,-dead_strip', '-Wl,-stack_size,0x4000000' ] : [ '-lm' ]) ]);
  return linked ? exe : null;
};

const native = (exe, cwd, env, seconds = 300) => {
  const ran = spawnSync(exe, [], { cwd, encoding: 'utf8', timeout: seconds * 1000, env: { ...process.env, PORTH_AUDIO: 'off', ...env }, maxBuffer: 1 << 26 });
  return (ran.stdout ?? '') + (ran.stderr ?? '');
};

const figure = (text, pattern) => { const m = text.match(pattern); return m ? Number(m[1]) : null; };
const ms = x => x === null || x === undefined ? '-' : x < 10 ? x.toFixed(2) : x.toFixed(1);
const table = rows => {
  const widths = rows[0].map((_, i) => Math.max(...rows.map(row => String(row[i]).length)));
  for (const row of rows) console.log(row.map((cell, i) => i === 0 ? String(cell).padEnd(widths[i]) : String(cell).padStart(widths[i])).join('  '));
};

// --- whole pages

if (mode === 'pages') {
  results.pages ??= {};
  for (const name of names.length > 0 ? names : Object.keys(pages)) {
    if (!pages[name]) { console.error(`no page '${name}'`); continue; }
    const [ entry, dir, query ] = pages[name], result = results.pages[name] ??= {};
    const search = `?frames=${options.frames}&warmup=${options.warmup}${query ? `&${query}` : ''}`;
    if (options.only !== 'native') {
      console.error(`${name}: ${options.browser}`);
      const paced = await inBrowser(`/${dir}/__bench.html${search}`, false), free = await inBrowser(`/${dir}/__bench.html${search}`, true);
      result.browser = paced ? { script: paced.script, firstFrame: paced.firstFrame, frame: free ? free.frameInterval : null, scriptUncapped: free ? free.script : null, width: paced.width, height: paced.height, scale: paced.scale, isolated: paced.isolated, renderer: paced.renderer, agent: paced.agent } : { error: 'no result' };
      save();
    }
    if (options.only !== 'browser') {
      console.error(`${name}: porth`);
      const exe = await build(entry, name);
      if (!exe) { result.native = { error: 'build failed' }; save(); continue; }
      // the browser's window, so both draw the same number of pixels
      const size = result.browser?.width ? `${result.browser.width}x${result.browser.height}` : '1280x793';
      const seed = new URLSearchParams(query).get('seed'), seeded = seed === null ? {} : { PORF_RANDOM_SEED: seed };
      // a new executable's first launch is the system checking it, not the page starting
      native(exe, path.join(examples, dir), { PORTH_DUMP: os.devNull, PORTH_DUMP_AT: '2', PORTH_HIDDEN: '1', PORTH_URL: `http://localhost/?${query}`, ...seeded }, 60);
      // as the browser is measured: script at the display's rate, the frame uncapped
      const measure = more => native(exe, path.join(examples, dir), { PORTH_BENCH: String(options.frames), PORTH_BENCH_WARMUP: String(options.warmup), PORTH_DEBUG: '1', PORTH_WINDOW_SIZE: size, PORTH_URL: `http://localhost/?${query}`, ...seeded, ...more });
      const scriptOf = text => text.match(/bench \d+ frames after \d+: script mean ([\d.]+) ms, median ([\d.]+), p95 ([\d.]+), p99 ([\d.]+), worst ([\d.]+)/);
      const pacedOutput = measure({ PORTH_BENCH_PACED: '1' }), output = measure({}), script = scriptOf(pacedOutput), free = scriptOf(output);
      result.native = script ? {
        script: { mean: Number(script[1]), median: Number(script[2]), p95: Number(script[3]), p99: Number(script[4]), worst: Number(script[5]) },
        scriptUncapped: free ? { mean: Number(free[1]), median: Number(free[2]) } : null,
        frame: figure(output, /bench script and present mean ([\d.]+)/), firstFrame: figure(output, /first frame after (\d+)ms/),
        renderer: (output.match(/porth: (?:renderer|WebGPU adapter:) (.*)/) ?? [])[1] ?? '',
      } : { error: output.split('\n').filter(x => /rror/.test(x)).slice(0, 3).join(' | ') || 'no result' };
      save();
    }
  }
  const rows = [ [ 'page', 'script ms', '', '', 'frame ms, uncapped', '', '', 'first frame ms', '' ], [ '', 'porth', 'browser', 'ratio', 'porth', 'browser', 'ratio', 'porth', 'browser' ] ];
  for (const name in results.pages) {
    const n = results.pages[name].native ?? {}, b = results.pages[name].browser ?? {};
    const ratio = (x, y) => x && y ? `${(x / y).toFixed(2)}x` : '-';
    rows.push([ name, ms(n.script?.median), ms(b.script?.median), ratio(n.script?.median, b.script?.median), ms(n.frame), ms(b.frame), ratio(n.frame, b.frame), ms(n.firstFrame), ms(b.firstFrame) ]);
  }
  table(rows);
}

// --- microbenchmarks

if (mode === 'micro') {
  results.micro ??= {};
  const chosen = names.length > 0 ? names : suites, built = {};
  // every build before the first timing, two at a time: each already uses several cores
  if (options.only !== 'browser') {
    const waiting = [ ...chosen ];
    const worker = async () => { for (let suite; (suite = waiting.shift());) { console.error(`${suite}: building`); built[suite] = options.bare ? await buildBare(suite) : await build(`bench/micro/${suite}.js`, `micro-${suite}`); } };
    await Promise.all([ worker(), worker() ]);
  }
  for (const suite of chosen) {
    const result = results.micro[suite] ??= {};
    if (options.only !== 'native') {
      console.error(`${suite}: ${options.browser}`);
      const got = await inBrowser(`/bench/micro/__bench.html?micro&entry=${suite}.js`, false, 600);
      result.browser = got ? got.results : [];
      save();
    }
    if (options.only !== 'browser') {
      console.error(`${suite}: porth`);
      const exe = built[suite];
      const output = exe ? native(exe, path.join(examples, 'bench/micro'), { PORTH_WINDOW_SIZE: '640x480' }, 900) : '';
      const line = output.split('\n').find(x => x.startsWith('BENCH '));
      result.native = line ? JSON.parse(line.slice(6)).results : [];
      if (!line) console.error(output.split('\n').filter(x => x.trim()).slice(-6).join('\n'));
      save();
    }
  }
  for (const suite in results.micro) {
    const { native: n = [], browser: b = [] } = results.micro[suite];
    const rows = [ [ suite, 'porth ns', 'browser ns', 'porth / browser' ] ];
    const names = [ ...new Set([ ...n.map(x => x.name), ...b.map(x => x.name) ]) ];
    const ns = x => x === undefined ? '-' : x.error ? 'error' : x.ns < 100 ? x.ns.toFixed(2) : x.ns.toFixed(0);
    const lines = names.map(name => {
      const x = n.find(r => r.name === name), y = b.find(r => r.name === name);
      return { name, x, y, ratio: x?.ns && y?.ns ? x.ns / y.ns : -1, wrong: x?.check !== undefined && y?.check !== undefined && x.check !== y.check };
    }).sort((p, q) => q.ratio - p.ratio);
    for (const { name, x, y, ratio, wrong } of lines) rows.push([ name, ns(x), ns(y), wrong ? `answers differ: ${x.check}, ${y.check}` : ratio > 0 ? `${ratio.toFixed(2)}x` : x?.error ?? y?.error ?? '-' ]);
    console.log('');
    table(rows);
  }
}

server.close();
process.exit(0);
