// Times any page in the browser as scripts/bench.js times its examples: examples/bench/probe.js, injected over the
// DevTools protocol ahead of the page's own scripts, times its animation frame callbacks and steps its clock 1/60 s a
// frame. For pages served elsewhere, a game on its dev server:
//   node scripts/bench-url.mjs 'http://127.0.0.1:5290/?autostart=1' --frames 600 --warmup 2500
// Prints the script time per frame (mean, median, p95, p99, worst) and the frame interval, as PORTH_BENCH does
// natively. --browser <path> picks the browser (default: Chrome, else Edge); --seconds <n> gives up after n;
// --after <selector> counts the warm-up from the first frame the selector matches (PORTH_BENCH_AFTER natively);
// --cpuprofile 600-1800,7200-8400 profiles the page's main thread over those frames (counted as the warm-up is) and
// prints each window's functions by their own time;
// --epoch <ms> keeps Date.now() there (PORTH_BENCH_EPOCH natively);
// --screenshot <file.png> saves the page once measured; --seed <n> draws Math.random from mulberry32 seeded with n (PORF_RANDOM_SEED=<n> natively, the same numbers);
// --flag <switch> passes the browser a switch of its own (repeatable): --flag --force_high_performance_gpu draws on a
// laptop's discrete GPU, as a native build that honours the page's powerPreference does.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i === -1 ? fallback : args[i + 1]; };
const url = args.find(x => /^https?:/.test(x));
if (!url) {
  console.error('usage: node scripts/bench-url.mjs <url> [--frames 600] [--warmup 180] [--browser path] [--seconds 600]');
  process.exit(1);
}
const frames = Number(option('frames', 600)), warmup = Number(option('warmup', 180)), seconds = Number(option('seconds', 600));

const browser = (() => {
  const given = option('browser');
  if (given) return given;
  const candidates = process.platform === 'win32'
    ? [ path.join(process.env.PROGRAMFILES ?? 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] ?? 'C:/Program Files (x86)', 'Google/Chrome/Application/chrome.exe'),
      path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'), path.join(process.env['PROGRAMFILES(X86)'] ?? 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
      path.join(process.env.PROGRAMFILES ?? 'C:/Program Files', 'Microsoft/Edge/Application/msedge.exe') ]
    : process.platform === 'darwin' ? [ '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' ]
    : [ '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/microsoft-edge' ];
  return candidates.find(x => fs.existsSync(x)) ?? candidates[0];
})();

// the probe reads frames and warmup from the page's query: set them as globals it falls back to
const probe = fs.readFileSync(path.join(root, 'examples/bench/probe.js'), 'utf8')
  .replace(`params.get('frames') ?? 600`, `params.get('frames') ?? ${frames}`)
  .replace(`params.get('warmup') ?? 180`, `params.get('warmup') ?? ${warmup}`)
  .replace(`params.get('after') ?? ''`, `params.get('after') ?? ${JSON.stringify(option('after', ''))}`)
  .replace(`params.get('epoch') ?? 0`, `params.get('epoch') ?? ${Number(option('epoch', 0))}`)
  .replace(`params.get('seed') ?? ''`, `params.get('seed') ?? ${JSON.stringify(option('seed', ''))}`);

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'porth-bench-'));
const child = spawn(browser, [
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  '--window-size=1280,880', '--window-position=40,40', ...args.flatMap((x, i) => args[i - 1] === '--flag' ? [ x ] : []), 'about:blank',
], { stdio: 'ignore' });
// its helper processes too: on Windows they outlive the one started, and each names its profile
const stop = () => {
  child.kill('SIGKILL');
  if (process.platform === 'win32') spawnSync('powershell', [ '-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${path.basename(profile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }` ], { stdio: 'ignore' });
  setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {} }, 500);
};

let port = null;
for (let i = 0; i < 200 && !port; i++) {
  await new Promise(resolve => setTimeout(resolve, 50));
  try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n'); } catch {}
}
if (!port) { stop(); throw new Error(`the browser did not start: ${browser}`); }
const socket = new WebSocket(`ws://127.0.0.1:${port[0].trim()}${port[1].trim()}`);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let next = 1;
const pending = new Map();
socket.onmessage = event => {
  const message = JSON.parse(event.data);
  if (!message.id) return;
  const call = pending.get(message.id);
  pending.delete(message.id);
  if (message.error) call.reject(new Error(message.error.message));
  else call.resolve(message.result);
};
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = next++;
  pending.set(id, { resolve, reject });
  socket.send(JSON.stringify({ id, method, params, sessionId }));
});

const { targetInfos } = await send('Target.getTargets');
const blank = targetInfos.find(x => x.type === 'page');
const { sessionId } = await send('Target.attachToTarget', { targetId: blank.targetId, flatten: true });
const page = (method, params) => send(method, params, sessionId);
await page('Page.enable');
await page('Page.addScriptToEvaluateOnNewDocument', { source: probe });
await page('Page.navigate', { url });

// the profiled windows: [ from, to ] in the probe's frames, taken in turn
const windows = (option('cpuprofile', '') || '').split(',').filter(Boolean).map(w => w.split('-').map(Number));
const summarize = (profile, label) => {
  const self = new Map(), byId = new Map(profile.nodes.map(n => [ n.id, n ]));
  const counts = new Map();
  for (const id of profile.samples) counts.set(id, (counts.get(id) ?? 0) + 1);
  let total = 0;
  for (const [ id, n ] of counts) {
    const f = byId.get(id).callFrame, name = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`;
    self.set(name, (self.get(name) ?? 0) + n);
    total += n;
  }
  console.log(`browser: profile of frames ${label}, ${total} samples, by own time:`);
  for (const [ name, n ] of [ ...self ].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`  ${(100 * n / total).toFixed(1).padStart(5)}%  ${name}`);
  // and anywhere on the stack, each function once a sample
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const inclusive = new Map();
  for (const [ id, n ] of counts) {
    const seen = new Set();
    for (let x = id; x !== undefined; x = parent.get(x)) {
      const fr = byId.get(x).callFrame, name = `${fr.functionName || '(anonymous)'} ${fr.url.split('/').pop().split('?')[0]}`;
      if (seen.has(name)) continue;
      seen.add(name);
      inclusive.set(name, (inclusive.get(name) ?? 0) + n);
    }
  }
  console.log(`browser: profile of frames ${label}, anywhere on the stack:`);
  for (const [ name, n ] of [ ...inclusive ].sort((a, b) => b[1] - a[1]).slice(0, 70)) console.log(`  ${(100 * n / total).toFixed(1).padStart(5)}%  ${name}`);
};
let profiling = null;
const profileStep = async () => {
  if (windows.length === 0) return;
  const { result: r } = await page('Runtime.evaluate', { expression: 'window.__porthSeen ?? 0', returnByValue: true });
  const seen = r.value;
  if (!profiling && seen >= windows[0][0]) {
    await page('Profiler.enable');
    await page('Profiler.setSamplingInterval', { interval: 250 });
    await page('Profiler.start');
    profiling = windows[0];
  } else if (profiling && seen >= profiling[1]) {
    const { profile } = await page('Profiler.stop');
    summarize(profile, profiling.join('-'));
    windows.shift();
    profiling = null;
  }
};

const started = Date.now();
let result = null;
while (!result && Date.now() - started < seconds * 1000) {
  await new Promise(resolve => setTimeout(resolve, windows.length > 0 ? 200 : 1000));
  try { await profileStep(); } catch {}
  try {
    const { result: r } = await page('Runtime.evaluate', { expression: 'window.__porthBench ?? null', returnByValue: true });
    result = r.value;
  } catch {}
}
// --screenshot <file.png>: the page as the measured frames left it, to see the scene the two sides drew
if (result && option('screenshot')) {
  try {
    const { data } = await page('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(option('screenshot'), Buffer.from(data, 'base64'));
  } catch (e) { console.error(`no screenshot: ${e.message}`); }
}
socket.close();
stop();
if (!result) {
  console.error(`no result in ${seconds} s`);
  process.exit(1);
}
const s = result.script, f = x => x.toFixed(2);
console.log(`browser: ${path.basename(browser)}, ${result.renderer}, ${result.width}x${result.height}`);
if (result.url && result.url !== url) console.log(`browser: the page measured was ${result.url}, not the one asked for`);
console.log(`browser: bench ${frames} frames after ${warmup}: script mean ${f(s.mean)} ms, median ${f(s.median)}, p95 ${f(s.p95)}, p99 ${f(s.p99)}, worst ${f(s.worst)}`);
console.log(`browser: frame interval ${f(result.frameInterval)} ms (${(1000 / result.frameInterval).toFixed(1)} fps)`);
if (result.firstFrame) console.log(`browser: bench counting from ${(result.firstFrame / 1000).toFixed(1)} s (since the page's navigation)`);
if (result.timeline) console.log(`browser: bench every 600 frames, ms a frame (script): ${result.timeline.map(([ frame, script ]) => `${frame.toFixed(1)}(${script.toFixed(1)})`).join(' ')}`);
