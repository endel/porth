#!/usr/bin/env node
// node scripts/wpt.js [filter...] [--update] [--no-build] [--verbose]
// Runs web-platform-tests' network and compression tests, and porth's own in tests/net (listed as porth/...), as one
// native porth program against wpt's server and tests/net/server.js. Every subtest is compared with
// tests/wpt/expectations.json. A filter is a part of a test's path.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'porth');
const wpt = path.join(cache, 'wpt'), work = path.join(cache, 'wpt-build');
const wptCommit = '1bd54868edabf86ae201cdfb34eb65b1007f9e4b';
const own = path.join(root, 'tests/net'), ownPort = 8670;
const harness = path.join(root, 'tests/wpt/testharness.js'), expectationsFile = path.join(root, 'tests/wpt/expectations.json');

const host = 'localhost';
const ports = { http: [ 8000, 8001 ], https: [ 8443, 8444 ], ws: [ 8666 ], wss: [ 8667 ], 'webtransport-h3': [ 8668 ], h2: [], 'websocket-h3': [] };
const suites = [ 'compression', 'websockets', 'webtransport' ];

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const filters = args.filter(x => !x.startsWith('--'));

const die = message => {
  console.error(`wpt: ${message}`);
  process.exit(1);
};
const git = (...a) => spawnSync('git', a, { cwd: wpt, stdio: [ 'ignore', 'pipe', 'inherit' ], encoding: 'utf8' });

// --- the tests, at a pinned commit: only the directories used are checked out

const checkout = () => {
  if (!fs.existsSync(wpt)) {
    console.error('wpt: fetching web-platform-tests');
    fs.mkdirSync(cache, { recursive: true });
    if (spawnSync('git', [ 'clone', '--depth', '1', '--filter=blob:none', '--sparse', 'https://github.com/web-platform-tests/wpt.git', wpt ], { stdio: 'inherit' }).status !== 0) die('could not clone web-platform-tests');
  }
  if (!suites.every(x => fs.existsSync(path.join(wpt, x)))) git('sparse-checkout', 'set', '--cone', 'tools', 'resources', 'common', 'docs/_static', ...suites);
  if (git('rev-parse', 'HEAD').stdout.trim() === wptCommit) return;
  if (git('fetch', '--depth', '1', 'origin', wptCommit).status !== 0 || git('checkout', '--quiet', wptCommit).status !== 0) die(`could not check out ${wptCommit}`);
};

// --- wpt's server: started unless one already listens, and stopped with this script

const listening = port => new Promise(resolve => {
  const socket = net.connect(port, '127.0.0.1');
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('error', () => resolve(false));
});

// porth speaks TLS 1.3 only, which the python Apple ships (built on LibreSSL) does not
const python = () => {
  const candidates = process.env.PORTH_PYTHON ? [ process.env.PORTH_PYTHON ] : [ 'python3', 'python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10', 'python' ];
  return candidates.find(x => spawnSync(x, [ '-c', 'import ssl, sys; sys.exit(0 if ssl.HAS_TLSv1_3 else 1)' ], { stdio: 'ignore' }).status === 0)
    ?? die(`no python with TLS 1.3 found (tried ${candidates.join(', ')}): PORTH_PYTHON names one`);
};

// wpt's HTTP/3 server is built on aioquic: installed once, into an environment of its own
const pythonWithQuic = () => {
  const venv = path.join(cache, 'wpt-venv'), bin = path.join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!fs.existsSync(bin)) {
    console.error('wpt: installing aioquic for the WebTransport server');
    const made = spawnSync(python(), [ '-m', 'venv', venv ], { stdio: 'inherit' }).status === 0 &&
      spawnSync(bin, [ '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '-r', path.join(wpt, 'tools/webtransport/requirements.txt') ], { stdio: 'inherit' }).status === 0;
    if (!made) {
      fs.rmSync(venv, { recursive: true, force: true });
      die('could not install aioquic');
    }
  }
  return bin;
};

let server = null;
// the HTTP/3 server needs aioquic: started only when a test will use it
const serve = async webtransport => {
  if (await listening(ports.ws[0])) return;
  const config = path.join(work, 'config.json'), log = path.join(work, 'serve.log');
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ browser_host: host, alternate_hosts: { alt: '127.0.0.1' }, check_subdomains: false, ports }));
  const out = fs.openSync(log, 'w');
  server = spawn(webtransport ? pythonWithQuic() : python(), [ 'wpt', 'serve', '--config', config, '--no-h2', '--no-websocket-h3', ...(webtransport ? [ '--webtransport-h3' ] : []) ], { cwd: wpt, stdio: [ 'ignore', out, out ], detached: true });
  let exited = false;
  server.on('exit', () => { exited = true; });
  for (let i = 0; i < 120 && !exited; i++) {
    // the HTTP/3 server is on UDP: its log line is the sign
    const up = !webtransport || fs.readFileSync(log, 'utf8').includes('Starting WebTransport over HTTP/3 server');
    if (up && await listening(ports.ws[0]) && await listening(ports.wss[0]) && await listening(ports.http[0])) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  die(`wpt's server did not start: see ${log} (PORTH_PYTHON names the python to run it with)`);
};
// its whole process group: the server forks one process per port
const stopServer = () => {
  if (server === null) return;
  try {
    // Windows has no process groups to signal: taskkill ends the tree
    if (process.platform === 'win32') spawnSync('taskkill', [ '/pid', String(server.pid), '/t', '/f' ], { stdio: 'ignore' });
    else process.kill(-server.pid, 'SIGTERM');
  } catch {}
  server = null;
};
process.on('exit', stopServer);
process.on('SIGINT', () => process.exit(130));

// --- one module per test file: its META scripts, then its source, as the body of a function

const substitute = source => source.replace(/\{\{([^}]+)\}\}/g, (whole, expression) => {
  const port = /^ports\[([\w-]+)\]\[(\d+)\]$/.exec(expression);
  if (port) return String(ports[port[1]]?.[Number(port[2])] ?? 0);
  if (expression === 'domains[nonexistent]') return 'nonexistent.invalid';
  if (expression === 'location[host]') return `${host}:${ports.https[0]}`;
  if (expression === 'host' || expression.startsWith('domains[')) return host;
  if (expression.startsWith('hosts[alt]')) return '127.0.0.1';
  return whole;
});

const find = dir => fs.readdirSync(path.join(wpt, dir), { recursive: true }).filter(x => x.endsWith('.any.js')).map(x => `${dir}/${x.split(path.sep).join('/')}`).sort();

const read = file => {
  const source = fs.readFileSync(file.startsWith('porth/') ? path.join(own, file.slice(6)) : path.join(wpt, file), 'utf8');
  return file.includes('.sub.') ? substitute(source) : source;
};

const describe = file => {
  const source = read(file), scripts = [], variants = [];
  let long = false;
  for (const [ , key, value ] of source.matchAll(/^\/\/ META:\s*(\w+)=(.*)$/gm)) {
    if (key === 'script') scripts.push(value.trim()[0] === '/' ? value.trim().slice(1) : path.posix.join(path.posix.dirname(file), value.trim()));
    else if (key === 'variant') variants.push(value.trim());
    else if (key === 'timeout') long = value.trim() === 'long';
  }
  return { file, source, scripts, long, variants: variants.length > 0 ? variants : [ '' ] };
};

// names these scripts assign without declaring, as a sloppy script may and a module may not
const implicitGlobals = { 'websockets/constants.sub.js': [ 'wsocket' ], 'webtransport/streams-echo.https.any.js': [ 'chunk' ], 'webtransport/datagrams.https.any.js': [ 'chunk', 'resolved' ] };

const harnessNames = [ ...fs.readFileSync(harness, 'utf8').matchAll(/^export const (\w+)/gm) ].map(x => x[1]).filter(x => x !== 'run');

const generate = tests => {
  const src = path.join(work, 'src');
  fs.rmSync(src, { recursive: true, force: true });
  fs.mkdirSync(src, { recursive: true });
  let entry = `import { run } from ${JSON.stringify(harness)};\n`;
  tests.forEach((t, i) => {
    const body = [ ...t.scripts.map(read), t.source ].join('\n;\n');
    const implicit = [ ...t.scripts, t.file ].flatMap(x => implicitGlobals[x] ?? []).map(x => `var ${x};\n`).join('');
    fs.writeFileSync(path.join(src, `t${i}.js`), `// ${t.file}\nimport { ${harnessNames.join(', ')} } from ${JSON.stringify(harness)};\n${implicit}export default function () {\n${body}\n}\n`);
    entry += `import t${i} from './t${i}.js';\n`;
  });
  entry += `const tests = {\n${tests.map((t, i) => `  ${JSON.stringify(t.file)}: t${i},`).join('\n')}\n};\nrun(tests[process.env.PORTH_WPT]);\n`;
  fs.writeFileSync(path.join(src, 'wpt.js'), entry);
  return path.join(src, 'wpt.js');
};

const build = entry => {
  const built = spawnSync(process.execPath, [ path.join(root, 'bin/porth.js'), 'build', entry, '-o', path.join(work, 'out'), ...(flag('--debug') ? [ '--debug' ] : []) ], { stdio: 'inherit' });
  if (built.status !== 0) die('the tests did not build');
};

// --- one process per test file and variant

const runOne = (exe, t, variant) => new Promise(resolve => {
  const page = `${t.file.includes('.https.') ? `https://${host}:${ports.https[0]}` : `http://${host}:${ports.http[0]}`}/${t.file.replace(/\.js$/, '.html')}${variant}`;
  const timeout = t.long ? 60000 : 10000;
  const child = spawn(exe, [], {
    cwd: work, stdio: [ 'ignore', 'pipe', 'pipe' ],
    // wpt's certificates are signed by its own authority
    env: { ...process.env, PORTH_WPT: t.file, PORTH_URL: page, PORTH_WPT_TIMEOUT: String(timeout), PORTH_TLS_INSECURE: '1' },
  });
  let out = '', err = '';
  child.stdout.on('data', x => { out += x; });
  child.stderr.on('data', x => { err += x; });
  const killer = setTimeout(() => child.kill('SIGKILL'), timeout + 5000);
  child.on('close', (code, signal) => {
    clearTimeout(killer);
    const results = {};
    for (const line of out.split('\n')) {
      if (!line.startsWith('#wpt ')) continue;
      const { name, status, message } = JSON.parse(line.slice(5));
      let unique = name;
      for (let n = 2; unique in results; n++) unique = `${name} (${n})`;
      results[unique] = { status, message };
    }
    // ended without reporting: nothing the harness printed counts
    if (!out.includes('#wpt-done')) {
      for (const name in results) delete results[name];
      results['(file)'] = { status: 'CRASH', message: `${signal ?? `exit ${code}`}: ${err.trim().split('\n').slice(-3).join(' | ')}` };
    }
    resolve({ id: `${t.file}${variant}`, results, err });
  });
});

const pool = async (jobs, size) => {
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await jobs[i]();
    }
  }));
  return results;
};

// --- expectations: files left out (with the reason), and every subtest that doesn't pass

const expectations = fs.existsSync(expectationsFile) ? JSON.parse(fs.readFileSync(expectationsFile, 'utf8')) : { skip: {}, expected: {} };

checkout();
const ownTests = fs.readdirSync(own).filter(x => x.endsWith('.any.js')).map(x => `porth/${x}`);
const all = [ ...ownTests, ...suites.flatMap(find) ].filter(file => !Object.keys(expectations.skip).some(x => file.startsWith(x)));
const tests = all.map(describe);
const exe = path.join(work, 'out', process.platform === 'win32' ? 'wpt.exe' : 'wpt');
if (!flag('--no-build') || !fs.existsSync(exe)) build(generate(tests));
const selected = tests.filter(t => filters.length === 0 || filters.some(x => t.file.includes(x)));
await serve(selected.some(t => t.file.startsWith('webtransport/')));
const ownServer = await (await import('../tests/net/server.js')).start(ownPort);
// no HTTP/2 here: those variants would only repeat the default one's failures
const jobs = selected.flatMap(t => t.variants.filter(v => !v.includes('wpt_flags=h2')).map(variant => () => runOne(exe, t, variant)));
const ran = await pool(jobs, Number(process.env.PORTH_WPT_JOBS ?? 8));
stopServer();
ownServer.close();

const counts = {}, unexpected = [], actual = {};
for (const { id, results, err } of ran) {
  const expected = expectations.expected[id] ?? {}, failing = {};
  for (const name in results) {
    const { status, message } = results[name];
    counts[status] = (counts[status] ?? 0) + 1;
    if (status !== 'PASS') failing[name] = status;
    if (flag('--verbose')) console.log(`${status.padEnd(7)} ${id} | ${name}${message ? `\n          ${message}` : ''}`);
    if ((expected[name] ?? 'PASS') !== status) unexpected.push(`${status.padEnd(7)} ${id} | ${name} (expected ${expected[name] ?? 'PASS'})${message ? `\n          ${message}` : ''}`);
  }
  for (const name in expected) if (!(name in results)) unexpected.push(`MISSING ${id} | ${name} (expected ${expected[name]})`);
  if (Object.keys(failing).length > 0) actual[id] = failing;
  if (flag('--verbose') && err.trim()) console.log(err.trim().split('\n').map(x => `          ${x}`).join('\n'));
}

console.log(`${ran.length} files: ${Object.entries(counts).map(x => `${x[1]} ${x[0]}`).join(', ')}`);
if (flag('--update')) {
  // a filtered run rewrites only what it ran
  const kept = Object.fromEntries(Object.entries(expectations.expected).filter(x => !ran.some(r => r.id === x[0])));
  const expected = Object.fromEntries(Object.entries({ ...kept, ...actual }).sort((a, b) => a[0] < b[0] ? -1 : 1));
  fs.writeFileSync(expectationsFile, JSON.stringify({ skip: expectations.skip, expected }, null, 2) + '\n');
  console.log(`wrote ${path.relative(process.cwd(), expectationsFile)}`);
} else if (unexpected.length > 0) {
  console.log(`\n${unexpected.length} unexpected:\n${unexpected.join('\n')}`);
  process.exit(1);
}
process.exit(0);
