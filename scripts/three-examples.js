#!/usr/bin/env node
// Builds three.js's official example pages with porth, runs each to a dumped frame, and records how far it got.
//
//   node scripts/three-examples.js [name-or-prefix ...] [--jobs 3] [--frame 150] [--keep] [--redo] [--report]
//
// A frame only says the page drew something: compare report.html's two columns, and list the wrong ones with
// their reason in dist/three-examples/review.json to have the report count them apart.
//
// The pages come from a three.js checkout of the tag matching examples/node_modules/three:
//   PORTH_THREE_EXAMPLES=<three.js>/examples   (default ~/.cache/porth/three-examples/three.js/examples)
// Results land in dist/three-examples: results.json, frames/<name>.png, logs/<name>.txt, report.html.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'porth');
const pages = process.env.PORTH_THREE_EXAMPLES ?? path.join(cache, 'three-examples/three.js/examples');
const out = path.join(root, 'dist/three-examples');
const resultsFile = path.join(out, 'results.json');

const args = process.argv.slice(2), filters = [];
const options = { jobs: 3, frame: 150, keep: false, redo: false, report: false, timeout: 60 };
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--jobs') options.jobs = Number(args[++i]);
  else if (args[i] === '--frame') options.frame = Number(args[++i]);
  else if (args[i] === '--timeout') options.timeout = Number(args[++i]);
  else if (args[i] === '--keep') options.keep = true;
  else if (args[i] === '--redo') options.redo = true;
  else if (args[i] === '--report') options.report = true;
  else filters.push(args[i]);
}

for (const dir of [ 'src', 'bin', 'frames', 'logs' ]) fs.mkdirSync(path.join(out, dir), { recursive: true });
// the pages' `three` is the one the other examples build against
const modules = path.join(out, 'node_modules');
if (!fs.existsSync(modules)) fs.symlinkSync(path.join(root, 'examples/node_modules'), modules);

const results = fs.existsSync(resultsFile) ? JSON.parse(fs.readFileSync(resultsFile, 'utf8')) : {};
// merged into the file as it is now: two runs may be going at once
const save = name => {
  const current = fs.existsSync(resultsFile) ? JSON.parse(fs.readFileSync(resultsFile, 'utf8')) : {};
  current[name] = results[name];
  Object.assign(results, current);
  fs.writeFileSync(resultsFile, JSON.stringify(results, null, 1));
};

// --- a page's markup, as the script that would rebuild it: porth has no html entry yet

const voidTags = new Set([ 'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr' ]);
const entities = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', deg: '°', middot: '·', bull: '•', hellip: '…',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', times: '×', divide: '÷', minus: '−', plusmn: '±',
  sdot: '⋅', part: '∂', infin: '∞', le: '≤', ge: '≥', ne: '≠', asymp: '≈', radic: '√', sum: '∑', prod: '∏', int: '∫', larr: '←', rarr: '→', uarr: '↑',
  darr: '↓', harr: '↔', micro: 'µ', sup2: '²', sup3: '³', frac12: '½', frac14: '¼', frac34: '¾',
};
// the Greek letters: &alpha; … &omega;, &Alpha; … &Omega;
'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega'.split(' ').forEach((x, i) => {
  entities[x] = String.fromCodePoint(0x3b1 + i);
  if (x !== 'sigmaf') entities[x[0].toUpperCase() + x.slice(1)] = String.fromCodePoint(0x391 + i);
});
const decode = text => text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, x) => x[0] === '#' ? String.fromCodePoint(x[1].toLowerCase() === 'x' ? parseInt(x.slice(2), 16) : Number(x.slice(1))) : entities[x] ?? all);

const parseHtml = html => {
  const top = { tag: 'root', attributes: {}, children: [], text: '' }, stack = [ top ];
  const tagPattern = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/gi;
  let at = 0, match;
  const text = to => {
    const chunk = html.slice(at, to);
    if (chunk.trim()) stack[stack.length - 1].children.push({ text: decode(chunk) });
  };
  while ((match = tagPattern.exec(html)) !== null) {
    text(match.index);
    at = tagPattern.lastIndex;
    const [ , closing, opening, attributeText, selfClosing ] = match;
    if (closing) {
      const i = stack.findLastIndex(x => x.tag === closing.toLowerCase());
      if (i > 0) stack.length = i;
    } else if (opening) {
      const node = { tag: opening.toLowerCase(), attributes: {}, children: [] };
      for (const [ , name, a, b, c ] of attributeText.matchAll(/([^\s=>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) node.attributes[name.toLowerCase()] = decode(a ?? b ?? c ?? '');
      stack[stack.length - 1].children.push(node);
      // raw text: nothing inside is markup
      if (node.tag === 'script' || node.tag === 'style' || node.tag === 'textarea') {
        const end = html.toLowerCase().indexOf(`</${node.tag}`, at);
        node.children.push({ text: html.slice(at, end === -1 ? html.length : end) });
        at = tagPattern.lastIndex = end === -1 ? html.length : html.indexOf('>', end) + 1;
      } else if (!voidTags.has(node.tag) && !selfClosing) stack.push(node);
    }
  }
  text(html.length);
  return top;
};

const find = (node, tag) => {
  if (node.tag === tag) return node;
  for (const child of node.children ?? []) {
    const found = find(child, tag);
    if (found) return found;
  }
  return null;
};
const textOf = node => node.text ?? node.children.map(textOf).join('');

/** The page's module script, and a script that rebuilds what its markup provides. */
const readPage = name => {
  const tree = parseHtml(fs.readFileSync(path.join(pages, `${name}.html`), 'utf8'));
  const body = find(tree, 'body') ?? tree, modules = [], external = [], lines = [], imports = {};
  let nextId = 0;
  const build = (node, parent) => {
    if (node.text !== undefined) {
      lines.push(`${parent}.appendChild(document.createTextNode(${JSON.stringify(node.text)}));`);
      return;
    }
    if (node.tag === 'script') {
      const type = node.attributes.type ?? '';
      if (node.attributes.src) external.push(node.attributes.src);
      if (type === 'importmap') {
        try { Object.assign(imports, JSON.parse(textOf(node)).imports ?? {}); } catch {}
        return;
      }
      if (type === 'module' && !node.attributes.src) {
        modules.push(textOf(node));
        return;
      }
      // a classic inline script runs where it stands, as the parser reaches it: it finds itself as the last of
      // document.scripts. Top level in page.js, so the page's classic scripts share their declarations
      if (type === '' || type === 'text/javascript') {
        if (node.attributes.src || parent === 'document.head') return;
        const id = `e${nextId++}`;
        lines.push(`const ${id} = document.createElement("script");`, `${parent}.appendChild(${id});`, `document.currentScript = ${id};`);
        lines.push(textOf(node), `document.currentScript = null;`);
        return;
      }
    }
    // in the document before its children, as parsed: a script inside sees its ancestors there
    const id = `e${nextId++}`;
    lines.push(`const ${id} = document.createElement(${JSON.stringify(node.tag)});`);
    for (const key in node.attributes) lines.push(`${id}.setAttribute(${JSON.stringify(key)}, ${JSON.stringify(node.attributes[key])});`);
    lines.push(`${parent}.appendChild(${id});`);
    for (const child of node.children) build(child, id);
  };
  // shader and data scripts kept outside <body> (in <head>, or between the two) are read by id all the same
  // and the page's styles: <style> in the head and linked sheets (main.css), which size containers the script measures
  const strays = node => {
    if (node === body) return;
    if (node.tag === 'script' && node.attributes.id) build(node, 'document.head');
    if (node.tag === 'style') build(node, 'document.head');
    if (node.tag === 'link' && /\bstylesheet\b/i.test(node.attributes.rel ?? '') && node.attributes.href && !/^[a-z]+:/i.test(node.attributes.href)) {
      const sheet = path.join(pages, node.attributes.href);
      if (fs.existsSync(sheet)) {
        const id = `e${nextId++}`;
        lines.push(`const ${id} = document.createElement("style");`, `${id}.textContent = ${JSON.stringify(fs.readFileSync(sheet, 'utf8'))};`, `document.head.appendChild(${id});`);
      }
    }
    for (const child of node.children ?? []) strays(child);
  };
  strays(tree);
  for (const child of body.children) build(child, 'document.body');
  const title = find(tree, 'title');
  // the page's import map, for its own script: `three` is three.webgpu.js on most WebGPU pages
  const builds = { 'three.module.js': 'three', 'three.webgpu.js': 'three/webgpu', 'three.tsl.js': 'three/tsl' };
  let script = modules.join('\n');
  for (const [ key, value ] of Object.entries(imports)) {
    const to = builds[path.basename(String(value))];
    if (!key.endsWith('/') && to && to !== key) script = script.replace(new RegExp(`(\\bfrom\\s*|\\bimport\\s*\\(?\\s*)(["'])${key.replace(/[/.]/g, '\\$&')}\\2`, 'g'), `$1$2${to}$2`);
  }
  return {
    script,
    page: `// what ${name}.html provides before its module script runs\ndocument.title = ${JSON.stringify(title ? textOf(title).trim() : name)};\n${lines.join('\n')}\n`,
    external,
  };
};

// --- frames

const crcTable = new Int32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
const chunk = (type, data) => {
  const body = Buffer.concat([ Buffer.from(type), data ]), buffer = Buffer.alloc(body.length + 8);
  let crc = -1;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  buffer.writeUInt32BE(data.length);
  body.copy(buffer, 4);
  buffer.writeInt32BE(~crc, body.length + 4);
  return buffer;
};

/** Reads a binary PPM, writes it as a PNG, and says how much is in it. */
const convertFrame = (ppm, png) => {
  const bytes = fs.readFileSync(ppm), header = /^P6\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(bytes.subarray(0, 40).toString('latin1'));
  if (!header) return null;
  const width = Number(header[1]), height = Number(header[2]), pixels = bytes.subarray(header[0].length);
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([ 8, 2, 0, 0, 0 ], 8);
  fs.writeFileSync(png, Buffer.concat([ Buffer.from([ 137, 80, 78, 71, 13, 10, 26, 10 ]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows, { level: 6 })), chunk('IEND', Buffer.alloc(0)) ]));
  // how much of the frame differs from its most common colour, on a coarse grid
  const counts = new Map();
  let samples = 0;
  for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 4) {
    const i = (y * width + x) * 3, key = (pixels[i] >> 3) << 10 | (pixels[i + 1] >> 3) << 5 | pixels[i + 2] >> 3;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    samples++;
  }
  return { width, height, colours: counts.size, drawn: Number((1 - Math.max(...counts.values()) / samples).toFixed(4)) };
};

// --- zig's cache: no two programs share a unit's object, and each program leaves about 60MB of them

const mark = path.join(out, '.started');
if (!fs.existsSync(mark)) fs.writeFileSync(mark, '');
const pruneCache = () => {
  const since = fs.statSync(mark).mtimeMs, settled = Date.now() - 20 * 60 * 1000;
  for (const kind of [ 'o', 'h' ]) {
    const dir = path.join(cache, 'zig', kind);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      const file = path.join(dir, entry);
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      // made by this harness's builds, and by none still running
      if (stat.mtimeMs > since && stat.mtimeMs < settled) fs.rmSync(file, { recursive: true, force: true });
    }
  }
};

// --- one example: page -> entry -> binary -> frame

const run = (command, argv, settings, seconds) => new Promise(resolve => {
  const child = spawn(command, argv, { ...settings, stdio: [ 'ignore', 'pipe', 'pipe' ] });
  let output = '', timedOut = false;
  const collect = data => { if (output.length < 400000) output += data; };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, seconds * 1000);
  child.on('close', (status, signal) => {
    clearTimeout(timer);
    resolve({ status, signal, timedOut, output: output.replace(/\x1b\[[0-9;]*m/g, '') });
  });
});

const firstLine = (text, pattern) => text.split('\n').find(x => pattern.test(x))?.trim().slice(0, 300) ?? null;

const tryExample = async name => {
  const result = { name, at: new Date().toISOString() };
  const dir = path.join(out, 'src', name), entry = path.join(dir, `${name}.js`), log = path.join(out, 'logs', `${name}.txt`);
  const { script, page, external } = readPage(name);
  if (external.length > 0) result.external = external;
  if (!script.trim()) return { ...result, stage: 'page', error: 'no inline module script' };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'page.js'), page);
  fs.writeFileSync(path.join(dir, 'main.js'), `// the module script of three.js examples/${name}.html, unchanged\n${script}`);
  fs.writeFileSync(entry, `import './page.js';\nimport './main.js';\n`);

  const bin = path.join(out, 'bin'), exe = path.join(bin, name);
  const started = Date.now();
  const built = await run(process.execPath, [ path.join(root, 'bin/porth.js'), 'build', entry, '-o', bin, '--name', name ], { cwd: dir }, 900);
  result.buildSeconds = Math.round((Date.now() - started) / 1000);
  // porth's per-entry work directory: a few hundred MB each
  if (!options.keep) fs.rmSync(path.join(cache, 'build', crypto.createHash('sha1').update(`${fs.realpathSync(entry)}\0${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-macos`).digest('hex').slice(0, 16)), { recursive: true, force: true });
  if (built.status !== 0 || !fs.existsSync(exe)) {
    fs.writeFileSync(log, built.output);
    const stage = /could not resolve/.test(built.output) ? 'resolve' : /porffor could not compile/.test(built.output) ? 'porffor' : built.timedOut ? 'build-timeout' : 'link';
    return { ...result, stage, error: firstLine(built.output, /error|Error|✘/) ?? built.output.trim().split('\n').pop()?.slice(0, 300) };
  }

  const ppm = path.join(out, 'frames', `${name}.ppm`), png = path.join(out, 'frames', `${name}.png`);
  fs.rmSync(ppm, { force: true });
  fs.rmSync(png, { force: true });
  const ran = await run(exe, [], {
    cwd: pages,
    env: { ...process.env, PORTH_DUMP: ppm, PORTH_DUMP_AT: String(options.frame), PORTH_WINDOW_SIZE: '800x500', PORTH_AUDIO: 'off', PORTH_DEBUG: '1', PORTH_HIDDEN: '1' },
  }, options.timeout);
  fs.writeFileSync(log, `${built.output}\n--- run: exit ${ran.status} signal ${ran.signal}${ran.timedOut ? ' (timed out)' : ''}\n${ran.output}`);
  if (!options.keep) fs.rmSync(exe, { force: true });

  const errors = ran.output.split('\n').filter(x => /Uncaught|Error|error|THREE\.\w+:|not supported|is not a function|undefined/.test(x) && !/^porth: (GET|frame|window|opening|heap|new Function|worker from code)/.test(x) && !/WebGPU is not available, running under WebGL2/.test(x));
  if (errors.length > 0) result.errors = [ ...new Set(errors.map(x => x.trim().slice(0, 240))) ].slice(0, 8);
  if (fs.existsSync(ppm)) {
    result.frame = convertFrame(ppm, png);
    fs.rmSync(ppm, { force: true });
  }
  if (ran.signal && !ran.timedOut) return { ...result, stage: 'crash', error: `${ran.signal}: ${ran.output.trim().split('\n').pop()?.slice(0, 240)}` };
  if (!result.frame) return { ...result, stage: ran.timedOut ? 'no-frame' : 'exit', error: result.errors?.[0] ?? (ran.timedOut ? `no frame ${options.frame} within ${options.timeout}s` : `exited ${ran.status} before frame ${options.frame}`) };
  // a frame came out: whether it is the right one is for eyes, beside three's own screenshot
  return { ...result, stage: result.errors ? 'frame-with-errors' : result.frame.drawn < 0.005 ? 'blank' : 'frame' };
};

// --- report: each frame beside three.js's own screenshot

const writeReport = () => {
  // review.json: { name: why its frame is not the page's picture }, filled in by whoever compared the two columns
  const reviewFile = path.join(out, 'review.json'), review = fs.existsSync(reviewFile) ? JSON.parse(fs.readFileSync(reviewFile, 'utf8')) : {};
  for (const x of Object.values(results)) if (x.frame && review[x.name]) Object.assign(x, { stage: 'wrong-picture', error: review[x.name] });
  const order = [ 'frame', 'frame-with-errors', 'blank', 'wrong-picture', 'no-frame', 'exit', 'crash', 'link', 'porffor', 'resolve', 'build-timeout', 'page' ];
  const list = Object.values(results).sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage) || a.name.localeCompare(b.name));
  const counts = {};
  for (const x of list) counts[x.stage] = (counts[x.stage] ?? 0) + 1;
  const escape = text => String(text).replace(/[&<>]/g, x => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[x]);
  const html = `<!doctype html><meta charset="utf-8"><title>three.js examples under porth</title>
<style>body{font:13px system-ui;margin:16px;background:#111;color:#ddd}table{border-collapse:collapse}td{padding:4px 8px;vertical-align:top;border-top:1px solid #333}img{width:320px;height:200px;object-fit:cover;background:#000}code{color:#f99;white-space:pre-wrap}</style>
<h1>three.js r187 examples under porth</h1><p>${order.filter(x => counts[x]).map(x => `${x}: ${counts[x]}`).join(' · ')} · total ${list.length}</p>
<table><tr><th>example</th><th>stage</th><th>porth</th><th>three.js screenshot</th><th>notes</th></tr>
${list.map(x => `<tr><td><a href="https://threejs.org/examples/${x.name}.html">${x.name}</a></td><td>${x.stage}</td><td>${x.frame ? `<img loading="lazy" src="frames/${x.name}.png">` : ''}</td><td><img loading="lazy" src="file://${pages}/screenshots/${x.name}.jpg"></td><td><code>${escape([ x.error, ...(x.errors ?? []) ].filter(Boolean).join('\n'))}</code></td></tr>`).join('\n')}
</table>`;
  fs.writeFileSync(path.join(out, 'report.html'), html);
  console.log(order.filter(x => counts[x]).map(x => `${x} ${counts[x]}`).join(', '));
};

if (options.report) {
  writeReport();
  process.exit(0);
}

const all = fs.readdirSync(pages).filter(x => x.endsWith('.html') && x !== 'index.html').map(x => x.slice(0, -5)).sort();
const wanted = all.filter(x => filters.length === 0 || filters.some(f => x === f || x.startsWith(f))).filter(x => options.redo || !results[x]);
console.log(`${wanted.length} examples, ${options.jobs} at a time`);
let next = 0, done = 0;
await Promise.all(Array.from({ length: options.jobs }, async () => {
  while (next < wanted.length) {
    const name = wanted[next++];
    let result;
    try {
      result = await tryExample(name);
    } catch (err) {
      result = { name, stage: 'page', error: String(err?.stack ?? err).slice(0, 300) };
    }
    results[name] = result;
    save(name);
    if (!options.keep && done % 10 === 9) pruneCache();
    console.log(`[${++done}/${wanted.length}] ${name}: ${result.stage}${result.error ? ` (${result.error})` : ''} ${result.buildSeconds ?? '-'}s`);
  }
}));
writeReport();
