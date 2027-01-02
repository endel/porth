#!/usr/bin/env node
// porth build game.ts [--target macos|linux|windows|ios] [--release] [-o dir]
// porth run game.ts [--release] [-- ...args]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { buildSync, transformSync } from 'esbuild';
import { fetchStylesheet } from './remote-sheets.js';
import { atWeight, readableFonts, unpackFont, weightsOf } from './web-font.js';
import { classicScript } from './classic.js';
import { embedSources } from './function-text.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'porth');

// prebuilt ANGLE per target: [ cache name, url, archive kind, directory holding the libraries ]
const angleBuilds = {
  macos: [ 'kivy-chromium-7151_rev1-macos-universal', 'https://github.com/kivy/angle-builder/releases/download/chromium-7151_rev1/angle-macos-universal.tar.gz', 'tar', '.' ],
  'windows-x86_64': [ 'mmozeiko-2026-11-22-x64', 'https://github.com/mmozeiko/build-angle/releases/download/2026-11-22/angle-x64-2026-11-22.zip', 'zip', null ],
  'windows-aarch64': [ 'mmozeiko-2026-11-22-arm64', 'https://github.com/mmozeiko/build-angle/releases/download/2026-11-22/angle-arm64-2026-11-22.zip', 'zip', null ],
};
// prebuilt Dawn (WebGPU) per target, from its nightly releases: [ cache name, url ]
const dawnRelease = 'v20261127.173033', dawnCommit = 'e4775a0d00343d02d32daecd45e1eb683224214b';
const dawnBuild = runner => [ `${dawnRelease}-${runner}`, `https://github.com/google/dawn/releases/download/${dawnRelease}/Dawn-${dawnCommit}-${runner}-Release.tar.gz` ];
const dawnBuilds = { 'macos-aarch64': dawnBuild('macos-latest'), 'macos-x86_64': dawnBuild('macos-15-intel') };
// Khronos's OpenXR headers and loader, built with the program: [ cache name, url ]
const openxrRelease = 'release-1.1.65';
const openxrSdk = [ openxrRelease, `https://github.com/KhronosGroup/OpenXR-SDK/archive/refs/tags/${openxrRelease}.tar.gz` ];
const hostArch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
const hostOs = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform];
// the zig that builds every program, per host: sha256 of ziglang.org's archive
const zigVersion = '0.17.1';
const zigBuilds = {
  'aarch64-macos': '75f1bc7a1e9852f17ec9a0c1895f767c4ec56d46bc8a834920eece1d0359dd8d',
  'x86_64-macos': '9af07b20319fbd0c92ee46ad23e81d6a782b1aaea2cfb8dcbff35f1d2c7ddbb7',
  'aarch64-linux': 'a1546d5646eb184437918d6635ca6b762a0e889eac09cef720ee7a1ed3fe7795',
  'x86_64-linux': '3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a',
  'aarch64-windows': '4789895bdb1e312a2ea73b2a7c0a0cc8d2ab62ba6976e834a7c54cf443377c15',
  'x86_64-windows': 'b03f477a1943673e02aca0f570e8030dffd536ce1f45cbc4d3326ec31159562e',
};

const die = message => {
  console.error(`porth: ${message}`);
  process.exit(1);
};

const usage = () => {
  console.log(`Usage: porth <build|run> <entry.ts|js> [options] [-- args]

  --target <t>   macos, linux, windows, ios, or a zig triple (default: this machine)
  --release      optimize for speed (slower build)
  --debug        name the function in runtime error messages, keep symbols
  --symbols      keep symbols only: the code a profile samples is a plain build's (--debug changes it)
  --porffor=<flag>  pass a flag to the porffor compiler (repeatable), like --porffor=--no-names
  --no-gc        never collect garbage (memory only grows): to tell a collector fault from a program's
  --full-gc      only full collections, no minor ones
  --keep-pages   never return freed heap pages to the system
  --wasm, --no-wasm  link the WebAssembly interpreter or leave it out (default: linked when the program names WebAssembly)
  --webgpu, --no-webgpu  link Dawn for WebGPU or leave it out (default: linked when the program names navigator.gpu)
  --eval, --no-eval  interpret code generated at run time (new Function), slowly, or refuse it (default: refused, unless
                 the page is a bundle carrying pixi.js, which cannot run without)
  --xr, --no-xr  link OpenXR for WebXR or leave it out (default: linked when the program names navigator.xr)
  -o <dir>       output directory (default: dist/<target>)
  --name <name>  executable name (default: the entry's file name)
  --assets <dir> files the program loads, copied beside the executable (into the bundle for --app and iOS)
  --app          macOS: build <name>.app, with the libraries and assets inside
  --icon <png>   a square PNG, 1024px for a sharp one: the icon of a macOS app or a Windows executable
  --bundle-id <id>  bundle identifier of an app (default: dev.porth.<name>)
  --sign <identity> code signing identity of an app (default: ad-hoc, which this Mac and iOS simulators accept)
  --profile <file>  iOS provisioning profile (default: an installed one covering the identity and bundle id)
  --device <name>   install the iOS app on a connected device and start it, its output in this terminal`);
  process.exit(0);
};

const argv = process.argv.slice(2);
const command = argv.shift();
if (!command || command === 'help' || command === '--help' || command === '-h') usage();
if (command !== 'build' && command !== 'run') die(`unknown command '${command}'`);

const options = { porffor: [], target: hostOs, release: false, out: null, name: null, assets: null, bundleId: null, sign: '-' };
let entry = null, programArgs = [];
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === '--') { programArgs = argv.slice(i + 1); break; }
  if (arg === '--release') options.release = true;
  else if (arg === '--debug') options.debug = options.symbols = true;
  else if (arg === '--symbols') options.symbols = true;
  else if (arg === '--no-gc') options.noGc = true;
  else if (arg.startsWith('--porffor=')) options.porffor.push(arg.slice(10));
  else if (arg === '--full-gc') options.fullGc = true;
  else if (arg === '--keep-pages') options.keepPages = true;
  else if (arg === '--wasm') options.wasm = true;
  else if (arg === '--no-wasm') options.wasm = false;
  else if (arg === '--webgpu') options.webgpu = true;
  else if (arg === '--no-webgpu') options.webgpu = false;
  else if (arg === '--xr') options.xr = true;
  else if (arg === '--no-xr') options.xr = false;
  else if (arg === '--eval') options.eval = true;
  else if (arg === '--no-eval') options.eval = false;
  else if (arg === '--target') options.target = argv[++i];
  else if (arg === '-o') options.out = argv[++i];
  else if (arg === '--name') options.name = argv[++i];
  else if (arg === '--url') options.url = argv[++i];
  else if (arg === '--assets') options.assets = argv[++i];
  else if (arg === '--app') options.app = true;
  else if (arg === '--icon') options.icon = argv[++i];
  else if (arg === '--bundle-id') options.bundleId = argv[++i];
  else if (arg === '--sign') options.sign = argv[++i];
  else if (arg === '--profile') options.profile = argv[++i];
  else if (arg === '--device') options.device = argv[++i];
  else if (arg[0] === '-') die(`unknown option '${arg}'`);
  else if (entry === null) entry = arg;
  else die(`unexpected argument '${arg}'`);
}
if (!entry) die('no entry file given');
if (!fs.existsSync(entry)) die(`cannot find ${entry}`);
entry = fs.realpathSync(entry);

// an index.html entry: its scripts are the program, in order, and what its markup gives a page (a title, the head's
// stylesheets, the body's elements) is set by a module that runs before them. The scripts' own imports resolve from
// where they are, as a bundler resolves them
const readPage = file => {
  const html = fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, ''), dir = path.dirname(file);
  const attribute = (attrs, name) => new RegExp(`\\b${name}\\s*=\\s*(["'])([^"']*)\\1`, 'i').exec(attrs)?.[2] ?? null;
  const local = ref => path.resolve(dir, ref.replace(/^\//, '').replace(/[?#].*$/, ''));
  const scripts = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const src = attribute(m[1], 'src'), type = attribute(m[1], 'type');
    if (type && !/module|javascript|text\/babel/i.test(type)) continue;
    // a classic script runs as the parser reaches it, a module (or a deferred script) once the page is parsed
    const classic = !type || /javascript|ecmascript/i.test(type), deferred = !classic || /\b(defer|async)\b/i.test(m[1]);
    if (src) {
      if (!/^[a-z]+:/i.test(src) && fs.existsSync(local(src))) scripts.push({ file: local(src), classic, deferred });
    } else if (m[2].trim() !== '') scripts.push({ inline: m[2], classic, deferred: !classic });
  }
  const head = /<head\b[^>]*>([\s\S]*?)<\/head\s*>/i.exec(html)?.[1] ?? '';
  const sheets = [];
  for (const m of head.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>|<link\b([^>]*)>/gi)) {
    if (m[1] !== undefined) sheets.push({ css: m[1], from: file });
    else if (/\brel\s*=\s*["']?stylesheet/i.test(m[2])) {
      const href = attribute(m[2], 'href');
      if (href && /^(https?:)?\/\//i.test(href)) sheets.push({ remote: href });
      else if (href && !/^[a-z]+:/i.test(href) && fs.existsSync(local(href))) sheets.push({ file: local(href), from: local(href) });
    }
  }
  const body = /<body\b([^>]*)>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(html);
  const bodyAttributes = {};
  for (const m of (body?.[1] ?? '').matchAll(/([\w-]+)\s*=\s*(["'])([^"']*)\2/g)) bodyAttributes[m[1]] = m[3];
  return {
    file,
    title: /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1].trim() ?? null,
    sheets,
    body: (body?.[2] ?? '').replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ''),
    bodyAttributes,
    scripts,
  };
};
const page = /\.html?$/i.test(entry) ? readPage(entry) : null;
// the stylesheets it links from elsewhere (a web font's, as fonts.googleapis.com's), fetched with their files into the
// cache: the build has them as its own. Without a network the page's text falls back to the fonts installed
for (const sheet of page?.sheets ?? []) {
  if (!sheet.remote) continue;
  try {
    Object.assign(sheet, await fetchStylesheet(sheet.remote, path.join(cache, 'remote')));
  } catch (err) {
    console.warn(`porth: ${sheet.remote} not fetched (${err.message}): its fonts fall back to the ones installed`);
    Object.assign(sheet, { css: '', from: entry });
  }
}
const pageFile = entry;
if (page) {
  if (page.scripts.length === 0) die(`${entry} names no script to run`);
  // the first script's file stands for the entry where one is needed (where packages resolve from, where it runs)
  entry = page.scripts.find(x => x.file)?.file ?? entry;
}

const triples = { macos: `${hostArch}-macos`, linux: 'x86_64-linux-gnu', windows: 'x86_64-windows-gnu', ios: 'aarch64-ios.15.0' };
const triple = triples[options.target] ?? options.target;
const targetOs = [ 'macos', 'linux', 'windows', 'ios' ].find(x => triple.includes(x)) ?? die(`unsupported target '${options.target}'`);
if (options.app && targetOs !== 'macos') die('--app is for macOS builds (an iOS build is always an app)');
if (options.icon && !options.app && targetOs !== 'windows') die('--icon is for macOS apps (--app) and Windows executables');
if (options.icon && !fs.existsSync(options.icon)) die(`cannot find ${options.icon}`);
if (command === 'run' && targetOs !== hostOs) die(`cannot run a ${targetOs} build on ${hostOs}`);

// WebGPU needs a Dawn build for the target: where there is none, a page finds no navigator.gpu and takes its WebGL path
const dawnTarget = `${targetOs}-${triple.split('-')[0]}`, dawnAvailable = dawnTarget in dawnBuilds;
if (options.webgpu && !dawnAvailable) die(`no WebGPU for ${dawnTarget} yet`);

// WebXR has a host for these targets so far: a page elsewhere finds no navigator.xr
const xrAvailable = targetOs === 'macos' || targetOs === 'windows';
if (options.xr && !xrAvailable) die(`no WebXR for ${targetOs} yet`);

// a page is named after its directory: index.html says nothing
const name = options.name ?? (page ? path.basename(path.dirname(pageFile)) : path.basename(entry).replace(/\.[^.]+$/, ''));
const outDir = path.resolve(options.out ?? path.join('dist', options.target));
const work = path.join(cache, 'build', crypto.createHash('sha1').update(`${pageFile}\0${triple}`).digest('hex').slice(0, 16));

const step = (label, fn) => {
  const start = performance.now();
  const result = fn();
  console.error(`\x1b[2m${String(Math.round(performance.now() - start)).padStart(7)}ms\x1b[0m  ${label}`);
  return result;
};

// --- the page's module graph, readied for porffor by esbuild: jsx and types compiled away, asset and css
// imports made modules, import.meta.env filled in. One output module per source module, so porffor emits one
// C unit each: units compile in parallel, and only changed ones again.

const assetExtensions = [ 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'glb', 'gltf', 'bin', 'ktx2', 'mp3', 'ogg', 'wav', 'woff', 'woff2', 'ttf', 'wasm' ];
const scriptLoaders = { '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx', '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.json': 'json' };
const importedAssets = path.join(work, 'assets'), looseFonts = path.join(work, 'fonts');
// esbuild names the graph's files relative to this: '/', or the entry's drive on Windows
const fsRoot = path.parse(entry).root;

// a graph file's path on disk
const onDisk = file => path.resolve(fsRoot, file.replace(/[?#].*$/, ''));

// a file served from the page's root, as a bundler's asset url: written there under its name and a hash of its bytes
const emitBytes = (file, bytes) => {
  const ext = path.extname(file), name = `${path.basename(file, ext)}-${crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 8)}${ext}`;
  fs.mkdirSync(importedAssets, { recursive: true });
  fs.writeFileSync(path.join(importedAssets, name), bytes);
  return `/assets/${name}`;
};
const emitAsset = file => emitBytes(file, fs.readFileSync(file));

// a stylesheet's url()s of files beside it, served from the page's root like imported assets
const rootUrls = (css, from) => css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (whole, quote, ref) => {
  if (/^(data:|[a-z]+:|#|\/)/i.test(ref)) return whole;
  const asset = path.resolve(path.dirname(from), ref.replace(/[?#].*$/, ''));
  return fs.existsSync(asset) ? `url("${emitAsset(asset)}")` : whole;
});

// what a stylesheet's url() of a font names: a file beside it, one served from the page's root, or its own bytes
const fontBytes = (ref, from) => {
  const data = /^data:[^,]*?(;base64)?,/i.exec(ref);
  if (data) return Buffer.from(data[1] ? ref.slice(data[0].length) : decodeURIComponent(ref.slice(data[0].length)), data[1] ? 'base64' : 'latin1');
  if (/^([a-z]+:|#|\/\/)/i.test(ref)) return null;
  const file = decodeURIComponent(ref.replace(/[?#].*$/, '')), beside = path.dirname(pageFile);
  const places = file[0] === '/' ? [ options.assets, beside, path.join(beside, 'public') ].filter(Boolean).map(x => path.join(x, file)) : [ path.resolve(path.dirname(from), file) ];
  const found = places.find(x => fs.existsSync(x) && fs.statSync(x).isFile());
  if (found) sheetFonts.add(path.resolve(found));
  return found ? fs.readFileSync(found) : null;
};
const sheetFonts = new Set();
// the fonts none of the build's stylesheets named, for a script that does (new FontFace('x', 'url(/fonts/x.woff2)')) or
// a stylesheet loaded later: porth reads beside a WOFF or WOFF2 file x.woff2.ttf, made here, and beside a variable
// font one for each weight, x.woff2.500.ttf
const unpackLooseFonts = () => {
  const made = (file, to) => {
    if (!/\.(woff2?|ttf|otf)$/i.test(file) || sheetFonts.has(file)) return;
    try {
      const bytes = fs.readFileSync(file), unpacked = unpackFont(bytes), font = unpacked ?? bytes, covered = weightsOf(font);
      if (!unpacked && !covered) return;
      const beside = path.join(looseFonts, to);
      fs.mkdirSync(path.dirname(beside), { recursive: true });
      if (unpacked) fs.writeFileSync(`${beside}.ttf`, font);
      for (let w = covered ? Math.ceil(covered[0] / 100) * 100 : Infinity; w <= covered?.[1]; w += 100) fs.writeFileSync(`${beside}.${w}.ttf`, atWeight(font, w));
    } catch (err) {
      console.warn(`porth: ${file} not read: ${err.message}`);
    }
  };
  const walk = (dir, to) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), `${to}${entry.name}/`);
        else made(path.join(dir, entry.name), to + entry.name);
    }
  };
  if (options.assets) walk(path.resolve(options.assets), '');
  if (fs.existsSync(importedAssets)) walk(importedAssets, 'assets/');
};
// a stylesheet as the build has it: its fonts in files porth reads, those beside it served from the page's root
const builtSheet = (css, from) => rootUrls(readableFonts(css, ref => fontBytes(ref, from), emitBytes), from);

// a stylesheet as the project's Tailwind compiles it (bin/tailwind.js), or as it is where the project has none:
// utilities are made for the class names found under the package the sheet is in, as a bundler's plugin does
const sheetText = file => {
  const css = fs.readFileSync(file, 'utf8');
  if (!/@(import|tailwind|theme|apply|utility|plugin|source|reference|variant|custom-variant)\b/.test(css)) return css;
  let project = path.dirname(file);
  while (!fs.existsSync(path.join(project, 'package.json')) && project !== path.dirname(project)) project = path.dirname(project);
  const made = spawnSync(process.execPath, [ path.join(root, 'bin/tailwind.js'), file, project ], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (made.status === 0) return made.stdout;
  if (made.status !== 2) die(`could not compile ${file} with Tailwind:\n${made.stderr}`);
  return css;
};

// a stylesheet as a <style> in the page's head, as a bundler's dev server makes it, which the overlay
// (runtime/overlay.js) lays the page out with
// (data-href: the file it was, so a <link> to it added later is known to be in already)
const styleCode = (css, href = null) => `{ const style = document.createElement('style');${href === null ? '' : ` style.setAttribute('data-href', ${JSON.stringify(href)});`} style.textContent = ${JSON.stringify(css)}; document.head.appendChild(style); }\n`;

// the markup's event handler attributes (<img onload="this.classList.add('in')">), compiled here as functions, since
// a program cannot compile code at run time: each set on its element, as a browser sets it from the attribute
const handlerCode = markup => {
  const decode = text => text.replace(/&(quot|apos|amp|lt|gt|#39|#34);/g, (_, name) => ({ quot: '"', apos: "'", amp: '&', lt: '<', gt: '>', '#39': "'", '#34': '"' })[name]);
  const byName = new Map();
  for (const [ tag ] of markup.matchAll(/<[a-zA-Z][\w-]*\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)) {
    for (const m of tag.matchAll(/\s(on[a-z]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const name = m[1].toLowerCase();
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(decode(m[2] ?? m[3]));
    }
  }
  let code = '';
  for (const [ name, bodies ] of byName) {
    code += `{ const found = document.body.querySelectorAll('[${name}]');\n`;
    bodies.forEach((body, i) => { code += `  if (found[${i}]) found[${i}].${name} = function (event) {\n${body}\n};\n`; });
    code += '}\n';
  }
  return code;
};

// names porffor would bind to its node runtime, which runtime/web.js provides the browser's version of
const browserGlobals = [ 'fetch', 'Headers', 'Request', 'Response', 'FormData', 'crypto', 'MessageChannel', 'Function', 'ReadableStream', 'ReadableStreamDefaultReader', 'WritableStream', 'WritableStreamDefaultWriter', 'TransformStream', 'CompressionStream', 'DecompressionStream', 'WebAssembly', 'navigator' ];
// "fetch" in window: esbuild renames no names in quotes
const askedFor = new RegExp(`"(${browserGlobals.join('|')})" in (globalThis|window|self)\\b`, 'g');

const prepare = () => {
  const out = path.join(work, 'src');
  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(importedAssets, { recursive: true, force: true });
  fs.rmSync(looseFonts, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  // vite's env: VITE_* from the environment, production mode
  const env = { MODE: 'production', DEV: false, PROD: true, SSR: false, BASE_URL: '/' };
  for (const key in process.env) if (key.startsWith('VITE_')) env[key] = process.env[key];
  const define = {
    'import.meta.env': JSON.stringify(env), 'process.env.NODE_ENV': '"production"',
    // runtime/web.js has the browser's versions: porffor would bind these names to node's, network stack and all
    // (and its stand-in for Function, which refuses to compile code at run time)
    ...Object.fromEntries(browserGlobals.flatMap(x => [ [ x, `__porth_${x}` ], [ `globalThis.${x}`, `globalThis.__porth_${x}` ], [ `window.${x}`, `globalThis.__porth_${x}` ] ])),
  };

  const workersMark = '/* porth: workers */';
  // library settings a native build needs, in a module of their own: imports run before any statement beside them
  let start = `import ${JSON.stringify(entry)};\n`;
  if (page) {
    // what the markup gave the page, then its scripts in order: an inline one is a module beside the build
    const prelude = path.join(work, 'page.js');
    let code = page.title !== null ? `document.title = ${JSON.stringify(page.title)};\n` : '';
    for (const sheet of page.sheets) code += styleCode(builtSheet(sheet.file ? sheetText(sheet.file) : sheet.css, sheet.from), sheet.file ? `/${path.relative(path.dirname(page.file), sheet.file).replaceAll('\\', '/')}` : null);
    for (const [ key, value ] of Object.entries(page.bodyAttributes)) code += `document.body.setAttribute(${JSON.stringify(key)}, ${JSON.stringify(value)});\n`;
    if (page.body.trim() !== '') code += `document.body.innerHTML = ${JSON.stringify(page.body)};\n`;
    code += handlerCode(page.body);
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(prelude, code);
    start = `import ${JSON.stringify(prelude)};\n`;
    // the parser's scripts in order, then the deferred ones and the modules
    const ordered = [ ...page.scripts.filter(x => !x.deferred), ...page.scripts.filter(x => x.deferred) ];
    ordered.forEach((script, i) => {
      let file = script.file;
      // a classic script as a module that keeps its globals the window's
      const classic = script.classic ? classicScript(script.inline ?? fs.readFileSync(file, 'utf8')) : undefined;
      if (classic !== undefined) {
        file = path.join(work, `classic-script-${i}.js`);
        fs.writeFileSync(file, classic);
      } else if (!file) {
        file = path.join(work, `page-script-${i}.js`);
        fs.writeFileSync(file, script.inline);
      }
      start += `import ${JSON.stringify(file)};\n`;
    });
  }
  // where the workers' module goes (see below), after the libraries' settings and before the page's first import
  start = `${workersMark}\n${start}`;
  const nodePaths = [];
  try {
    // pixi: its no-eval build, main-thread image decoding, and functions for uniform parsers given as code
    const unsafeEval = path.dirname(createRequire(entry).resolve('pixi.js/unsafe-eval'));
    const prelude = path.join(work, 'prelude-pixi.js');
    // pasted into string literals, where a Windows path's backslashes would read as escapes
    fs.writeFileSync(prelude, fs.readFileSync(path.join(root, 'runtime/preludes/pixi.js'), 'utf8').replaceAll('PIXI_UNSAFE_EVAL', unsafeEval.replaceAll('\\', '/')));
    start = `import ${JSON.stringify(prelude)};\n${start}`;
    options.pixiPrelude = true;
    // the prelude sits outside the project: its imports resolve from the entry's packages
    for (let dir = path.dirname(entry); dir !== path.dirname(dir); dir = path.dirname(dir)) nodePaths.push(path.join(dir, 'node_modules'));
  } catch {}

  // a bundle that is never written: esbuild's resolution of every import in the graph is what's wanted
  const resolveGraph = from => buildSync({
    ...from,
    absWorkingDir: fsRoot,
    nodePaths,
    bundle: true,
    write: false,
    metafile: true,
    outdir: path.join(fsRoot, 'out'),
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    external: [ 'node:*' ],
    loader: { ...Object.fromEntries(assetExtensions.map(x => [ `.${x}`, 'file' ])), '.css': 'empty' },
    define,
    logLevel: 'warning',
  }).metafile.inputs;
  let graph;
  try {
    // resolved as if it sat beside the entry
    graph = resolveGraph({ stdin: { contents: start, resolveDir: path.dirname(entry), loader: 'js' } });
    // the interpreter of generated code (runtime/function.js) goes in with the page's modules, so that the globals
    // it names are the page's too. Asked for with --eval, and needed by a bundle that carries pixi.js: its no-eval
    // build (the prelude's) cannot be put in a bundle's place, and it refuses to start where `new Function` does
    // So is a worker made from a function's text in a blob (three's Draco and KTX2 decoders)
    if (options.eval === undefined) options.eval = Object.keys(graph).some(file => {
      const source = onDisk(file);
      if (!/\.[cm]?[jt]s$/.test(source) || !fs.existsSync(source)) return false;
      const text = fs.readFileSync(source, 'utf8');
      return !options.pixiPrelude && text.includes('pixi.js/unsafe-eval module')
        || text.includes('createObjectURL') && /new Blob\b/.test(text) && /\.toString\(\s*\)/.test(text);
    });
    if (options.eval) {
      start = `import ${JSON.stringify(path.join(root, 'runtime/function.js'))};\n${start}`;
      graph = resolveGraph({ stdin: { contents: start, resolveDir: path.dirname(entry), loader: 'js' } });
    }
  } catch {
    die('could not resolve the program\'s imports');
  }

  // CommonJS by what the file says, not by its package: a file that only imports, in a package whose "type" is
  // "commonjs" (what `npm init` writes), is called cjs by esbuild, and is a module all the same. A define's value
  // shows as an import of `<define:...>` in every file, CommonJS or not, and a file naming require as a value (a
  // UMD wrapper's `typeof require`) imports esbuild's `<runtime>`: those are no import the file makes
  const commonJs = file => graph[file]?.format === 'cjs' && !graph[file].imports.some(x => x.kind === 'import-statement' && !x.path.startsWith('<define:') && x.path !== '<runtime>');
  // a file on another drive than the entry's keeps its drive's name, as a directory
  // PORTH_KEEP_TYPES=1: the project's own TypeScript modules reach porffor as written, named .mts, and it believes
  // their annotations as it does a .ts file's: a parameter, a variable or a return said to be a number, a string,
  // an array or a typed array is not tested for one (birds: 4.5% fewer instructions a frame, 2.8% fewer cycles,
  // docs/handoff-speed.md), and neither is a member read through a class, an interface or a type that says what it
  // is, in this module or one it imports (a further 4% of instructions and 5% of cycles). Off unless asked for, because TypeScript checks none of it at run time: a value that
  // is not what its annotation says (data cast with `as`, an index past the end) then computes with whatever its
  // bits are, and one taken for an array can end the program with an access violation. It needs porffor's
  // perf/math-storage of 2026-12-07 or later (the one pinned before loses the annotations at the first helper it
  // compiles and takes a type's name for a use of node's global of that name).
  // Not kept, and so compiled as before: a module esbuild has to fill in (import.meta.env, process.env, a browser
  // global it renames: any that has the word, in a comment too), a worker's script (pasted into a function as
  // text), CommonJS, anything under node_modules
  const defined = new RegExp(`import[.]meta[.]env|process[.]env|(?<![A-Za-z0-9_$])(?:${browserGlobals.join('|')})(?![A-Za-z0-9_$])`);
  const typesKept = new Map();
  const keepsTypes = file => {
    if (!process.env.PORTH_KEEP_TYPES || file === '<stdin>') return false;
    if (!typesKept.has(file)) {
      const source = onDisk(file);
      typesKept.set(file, /\.[cm]?ts$/i.test(source) && !/[\\/]node_modules[\\/]/.test(source) && !workers.has(source) && !commonJs(file)
        && fs.existsSync(source) && !defined.test(texts.get(source) ?? fs.readFileSync(source, 'utf8')));
    }
    return typesKept.get(file);
  };
  const mirror = file => file === '<stdin>' ? path.join(out, 'entry.mjs') : path.join(out, file.replace(/[?#].*$/, '').replace(/^([A-Za-z]):/, '$1') + (commonJs(file) ? '.cjs' : keepsTypes(file) ? '.mts' : '.mjs'));
  // a string literal's text, its escapes read
  const unescape = text => text.replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]+)\}|([^]))/g, (_, x, u, point, other) =>
    other === undefined ? String.fromCodePoint(parseInt(x ?? u ?? point, 16)) : { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' }[other] ?? other);

  // workers, named the way bundlers find them: new Worker(new URL('./x.js', import.meta.url)). esbuild follows no
  // such URL, so each script is resolved here and its own imports joined to the graph, until no new one turns up.
  // runtime/web.js runs each on the main thread
  const workerUrl = /new\s+Worker\s*\(\s*new\s+URL\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\\n])*)\1\s*,\s*import\.meta\.url\s*\)/g;
  const metaUrl = /new\s+URL\s*\(\s*(["'`])((?:\\.|(?!\1)[^\\\n$])*)\1\s*,\s*import\.meta\.url\s*\)/g;
  const workerScript = (from, text) => {
    const script = path.resolve(path.dirname(from), unescape(text));
    if (!fs.existsSync(script)) die(`cannot find the worker ${script}, started in ${from}`);
    return script;
  };
  // the scripts' text, read once for the scan and the transform after it
  const workers = new Set(), scanned = new Set(), texts = new Map();
  for (let found = [ null ]; found.length > 0;) {
    found = [];
    for (const file in graph) {
      if (scanned.has(file) || file[0] === '<' || !(path.extname(file.replace(/[?#].*$/, '')).toLowerCase() in scriptLoaders)) continue;
      scanned.add(file);
      const source = onDisk(file), text = fs.readFileSync(source, 'utf8');
      texts.set(source, text);
      if (!text.includes('import.meta.url')) continue;
      for (const match of text.matchAll(workerUrl)) {
        const script = workerScript(source, match[2]);
        if (!workers.has(script)) found.push(script);
        workers.add(script);
      }
    }
    if (found.length === 0) break;
    let more;
    try {
      more = resolveGraph({ entryPoints: found });
    } catch {
      die('could not resolve the imports of the program\'s workers');
    }
    for (const file in more) graph[file] ??= more[file];
  }
  // a worker's script, compiled as a function of its global scope: its imports stay at the top, the rest runs
  // each time a Worker starts it, with its own `self` and what a worker calls by bare name
  const workerModule = script => path.join(out, path.relative(fsRoot, script) + '.worker.mjs');
  // each one's function named after its file, for what PORTH_DEBUG says of it, and unique: a worker's process finds its
  // script by that name (two worker.ts in different folders)
  const workerNames = new Map(), takenNames = new Set();
  for (const script of workers) {
    const base = `porth_worker_${path.basename(script).replace(/\.[^.]+$/, '').replace(/\W/g, '_')}`;
    let name = base;
    for (let n = 2; takenNames.has(name); n++) name = `${base}_${n}`;
    takenNames.add(name);
    workerNames.set(script, name);
  }
  const asWorker = (code, script) => {
    const imports = [];
    const body = code
      .replace(/^import\b(?![.(])[^]*?;[ \t]*$/gm, statement => {
        imports.push(statement);
        return '';
      })
      .replace(/^export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, '')
      .replace(/^export\s*\{[^}]*\}\s*;?[ \t]*$/gm, '');
    const left = body.match(/^(?:import\b(?![.(])|export\b).*$/m);
    if (left) die(`the worker ${script} has an import or export porth cannot move out of its body: ${left[0].slice(0, 80)}`);
    const name = workerNames.get(script);
    return `${imports.join('\n')}\nexport default function ${name}(self, postMessage, addEventListener, removeEventListener, close) {\n${body}\n}\n`;
  };

  // every specifier `to` has a path for becomes that path. Matched by what it says, not how it is spelt: esbuild
  // writes backslashes and non-ASCII characters as escapes
  const respecify = (code, to) => code.replace(/(\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(["'])((?:\\.|(?!\2)[^\\\n])*)\2/g, (whole, before, quote, text) => {
    const target = to(unescape(text), before);
    return target === undefined ? whole : before + target;
  });
  // PORTH_KEEP_TYPES: a kept module's imports of types alone are not in esbuild's graph, which has them compiled
  // away, and porffor follows them for what a type says of its members (`pose.yaw` is a number where the
  // interface says so). Each is pointed at the mirror of the module it names, where that is a kept module too; a
  // module nothing imports a value from is mirrored for its types alone and never compiled
  // (Windows finds a file whatever the case it is asked for in)
  const fold = file => process.platform === 'win32' ? file.toLowerCase() : file;
  const byDisk = new Map(Object.keys(graph).map(file => [ fold(onDisk(file)), file ]));
  const bare = new Map();
  for (const file in graph) for (const record of graph[file].imports) {
    if (!record.external && record.original && record.original[0] !== '.' && !bare.has(record.original)) bare.set(record.original, record.path);
  }
  // A module of the project's TypeScript that is not kept (it names a browser global, say) is compiled as before,
  // and what it says of its types is written beside its mirror as <mirror>.types.mts: the source as written,
  // which porffor reads for its types alone, there or through the compiled module it sits beside
  const twinned = file => !!process.env.PORTH_KEEP_TYPES && file[0] !== '<' && !keepsTypes(file) && /\.[cm]?ts$/i.test(onDisk(file))
    && !/\.d\.[cm]?ts$/i.test(onDisk(file)) && !/[\\/]node_modules[\\/]/.test(onDisk(file)) && fs.existsSync(onDisk(file));
  const typesPath = file => keepsTypes(file) ? mirror(file) : mirror(file) + '.types.mts';
  const typeOnly = [], listed = new Set();
  const typeTarget = (text, source) => {
    let file = bare.get(text);
    if (text[0] === '.') {
      const base = path.resolve(path.dirname(source), text);
      const found = [ '', '.ts', '.tsx', '.mts', '/index.ts', '/index.tsx' ].map(x => base + x).find(x => fs.existsSync(x) && fs.statSync(x).isFile());
      if (!found) return undefined;
      file = byDisk.get(fold(found));
      if (file === undefined) {
        file = path.relative(fsRoot, found).split(path.sep).join('/');
        if (!keepsTypes(file) && !twinned(file)) return undefined;
        byDisk.set(fold(found), file);
        listed.add(file);
        typeOnly.push(file);
      }
    }
    if (file === undefined || !(keepsTypes(file) || twinned(file))) return undefined;
    // (a module in the graph that is not kept: its twin is written with the others, below)
    if (!keepsTypes(file) && !listed.has(file)) {
      listed.add(file);
      typeOnly.push(file);
    }
    return JSON.stringify(typesPath(file));
  };

  for (const file in graph) {
    // esbuild's own helper modules (<define:...>) have nothing on disk
    if (file !== '<stdin>' && (file[0] === '<' || /^[a-z-]{2,}:/.test(file))) continue;
    const source = onDisk(file), extension = path.extname(source).toLowerCase();
    let code;
    if (file === '<stdin>') {
      code = start;
      // every worker's script, in a module the page's imports come after: in a worker's process (runtime/workers.js)
      // it runs that worker and ends the process before the page's modules would run
      if (workers.size > 0) {
        const boot = path.join(out, 'porth-workers.mjs');
        const scripts = [ ...workers ];
        fs.mkdirSync(out, { recursive: true });
        const imports = scripts.map((script, i) => `import __porth_worker_${i} from ${JSON.stringify(workerModule(script))};\n`).join('');
        const run = `import { workerChild } from ${JSON.stringify(path.join(root, 'runtime/workers.js'))};\n`;
        fs.writeFileSync(boot, `${imports}${run}workerChild([ ${scripts.map((_, i) => `__porth_worker_${i}`).join(', ')} ]);\n`);
        code = code.replace(workersMark, `import ${JSON.stringify(boot)};`);
      }
    } else if (assetExtensions.includes(extension.slice(1))) {
      code = `export default ${JSON.stringify(emitAsset(source))};\n`;
    } else if (extension === '.css') {
      if (file.includes('?raw')) code = `export default ${JSON.stringify(fs.readFileSync(source, 'utf8'))};\n`;
      else code = styleCode(builtSheet(sheetText(source), source));
    } else {
      const loader = scriptLoaders[extension] ?? 'js';
      if (keepsTypes(file)) code = texts.get(source) ?? fs.readFileSync(source, 'utf8');
      else try {
        code = transformSync(texts.get(source) ?? fs.readFileSync(source, 'utf8'), {
          loader, sourcefile: source, target: 'es2022', jsx: 'automatic', define, logLevel: 'warning',
          ...(loader === 'json' ? { format: 'esm' } : {}),
        }).code;
      } catch {
        die(`could not transform ${source}`);
      }
      code = embedSources(code.replace(askedFor, '"__porth_$1" in $2'));
    }
    // every specifier becomes the path esbuild resolved it to. Matched by what it says, not how it is spelt:
    // esbuild writes backslashes and non-ASCII characters as escapes
    // (a kept module's imports of types alone are not in the graph: typeTarget)
    if ((graph[file].imports.length > 0 || keepsTypes(file)) && code) {
      const targets = new Map();
      for (const record of graph[file].imports) {
        if (!record.external && record.original && !targets.has(record.original)) targets.set(record.original, JSON.stringify(mirror(record.path)));
      }
      const kept = keepsTypes(file);
      code = respecify(code, (text, before) => targets.get(text) ?? (kept && before.startsWith('from') ? typeTarget(text, source) : undefined));
    }
    // a worker is started from its compiled-in script, not a URL
    if (code && code.includes('import.meta.url')) {
      const scripts = [];
      code = code.replace(workerUrl, (whole, quote, text) => {
        scripts.push(`import __porth_worker_${scripts.length} from ${JSON.stringify(workerModule(workerScript(source, text)))};`);
        return `new Worker(__porth_worker_${scripts.length - 1}`;
      });
      if (scripts.length > 0) code = `${scripts.join('\n')}\n${code}`;
      // any other file named that way (a decoder's .wasm and its loader script): copied in as an asset, served from the root
      code = code.replace(metaUrl, (whole, quote, text) => {
        const file = path.resolve(path.dirname(source), unescape(text).replace(/[?#].*$/, ''));
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return whole;
        return `new URL(${JSON.stringify(emitAsset(file))}, globalThis.location?.href ?? 'file:///')`;
      });
    }
    if (workers.has(source)) {
      const to = workerModule(source);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, asWorker(code, source));
    }
    // the interpreter is linked only into programs that name WebAssembly
    if (options.wasm === undefined && code && code.includes('__porth_WebAssembly')) options.wasm = true;
    // and the QUIC client, into programs that name WebTransport
    if (code && /\bWebTransport\b/.test(code)) options.webtransport = true;
    // Dawn likewise, into programs that ask for a WebGPU adapter or context
    if (options.webgpu === undefined && code && /navigator\??\.gpu\b|["']webgpu["']/.test(code)) options.webgpu = dawnAvailable;
    // OpenXR, into programs that ask for a headset
    if (options.xr === undefined && code && /navigator\??\.xr\b/.test(code)) options.xr = xrAvailable;
    const to = mirror(file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, code);
  }
  unpackLooseFonts();
  // (the list grows while it is gone through: a module of types alone imports others)
  for (const file in graph) {
    if (twinned(file) && !listed.has(file)) {
      listed.add(file);
      typeOnly.push(file);
    }
  }
  for (let i = 0; i < typeOnly.length; i++) {
    const source = onDisk(typeOnly[i]), to = typesPath(typeOnly[i]);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, respecify(fs.readFileSync(source, 'utf8'), (text, before) => before.startsWith('from') ? typeTarget(text, source) : undefined));
  }
  return mirror('<stdin>');
};

// --- js -> C units, by porffor

const emitUnits = script => {
  // PORTH_PORFFOR=<checkout> compiles with another porffor than the pinned one, to try a newer compiler
  const porffor = path.join(process.env.PORTH_PORFFOR ?? path.join(root, 'vendor/porffor'), 'runtime/index.js');
  if (!fs.existsSync(porffor)) die(process.env.PORTH_PORFFOR ? `no porffor at ${process.env.PORTH_PORFFOR}` : 'vendor/porffor is missing: in a git checkout, run `git submodule update --init`');

  // browser globals first, then the page's script untouched
  const stub = path.join(work, 'entry.js');
  fs.mkdirSync(work, { recursive: true });
  const wasm = options.wasm ? `import ${JSON.stringify(path.join(root, 'runtime/wasm.js'))};\n` : '';
  const webgpu = options.webgpu ? `import ${JSON.stringify(path.join(root, 'runtime/webgpu.js'))};\n` : '';
  const webtransport = options.webtransport ? `import ${JSON.stringify(path.join(root, 'runtime/webtransport.js'))};\n` : '';
  const xr = options.xr ? `import ${JSON.stringify(path.join(root, 'runtime/xr.js'))};\n` : '';
  const compiledWasm = aot ? `import ${JSON.stringify(aot.glue)};\n` : '';
  // --url: the page's address where PORTH_URL names none (an app opened from its icon has no environment)
  let address = '';
  if (options.url) {
    fs.writeFileSync(path.join(work, 'url.js'), `if (!process.env.PORTH_URL) process.env.PORTH_URL = ${JSON.stringify(options.url)};\n`);
    address = `import ${JSON.stringify(path.join(work, 'url.js'))};\n`;
  }
  fs.writeFileSync(stub, `${address}import ${JSON.stringify(path.join(root, 'runtime/index.js'))};\n${wasm}${compiledWasm}${webgpu}${webtransport}${xr}import ${JSON.stringify(script)};\n`);

  // emitted aside: only what changed replaces the last build's units, so zig compiles only what an edit touched
  const units = path.join(work, 'units'), fresh = path.join(work, 'units.new');
  fs.rmSync(fresh, { recursive: true, force: true });
  const porf = spawnSync(process.execPath, [
    '--experimental-import-text', '--disable-warning=ExperimentalWarning', porffor, 'c', stub, '-o', fresh + '/', '--quiet',
    ...(options.debug ? [ '-d' ] : []), ...(options.noGc ? [ '--no-gc' ] : []), ...options.porffor,
  ], { stdio: 'inherit', cwd: path.dirname(entry) });
  if (porf.status === 9) die(`node ${process.version} lacks --experimental-import-text, which porffor needs: use a newer node`);
  if (porf.status !== 0) die('porffor could not compile the program');
  // these two change the text of porffor's collector: one written another way stops the build
  const inCollector = (option, changes) => {
    const file = path.join(fresh, 'porf_runtime_gc.c');
    let source = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    for (const [ from, to ] of changes) {
      if (!source.includes(from)) die(`${option}: the collector in this porffor is not the one this option knows`);
      source = source.replace(from, to);
    }
    fs.writeFileSync(file, source);
  };
  // freed heap pages stay mapped: the collector never hands memory back to the system
  if (options.keepPages) inCollector('--keep-pages', [ 'porf_gc_madv_dontneed(u8* lo, u8* hi) {', 'porf_gc_maybe_trim_memory(void) {' ].map(x => [ x, `${x}\n  return;` ]));
  // every collection a full one: porffor's runtime chooses minor ones while little of what is new survives
  if (options.fullGc) inCollector('--full-gc', [ [ 'int full = porf_gc_survival > 50;', 'int full = 1;' ] ]);
  // a unit that came out the same stays the file it was: zig compiles again whatever has a new timestamp,
  // the same bytes or not
  fs.mkdirSync(units, { recursive: true });
  const emitted = fs.readdirSync(fresh);
  for (const file of fs.readdirSync(units)) if (!emitted.includes(file)) fs.rmSync(path.join(units, file));
  for (const file of emitted) {
    const to = path.join(units, file), bytes = fs.readFileSync(path.join(fresh, file));
    if (!fs.existsSync(to) || !bytes.equals(fs.readFileSync(to))) fs.writeFileSync(to, bytes);
  }
  fs.rmSync(fresh, { recursive: true, force: true });
  return units;
};

// named in full on Windows, where a GNU tar (Git's) may come first on the path and takes C: for a host
const tar = hostOs === 'windows' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';

// --- ANGLE: prebuilt, shipped beside the executable

// linux uses the system's GLES
const fetchAngle = () => {
  const build = angleBuilds[targetOs] ?? angleBuilds[`${targetOs}-${triple.split('-')[0]}`];
  if (!build) return null;
  const [ id, url, kind ] = build;
  const dir = path.join(cache, 'angle', id);
  if (!fs.existsSync(dir)) {
    const temp = `${dir}.${process.pid}`;
    fs.mkdirSync(temp, { recursive: true });
    // no shell: Windows has none. Its tar and macOS's are bsdtar, which reads zip archives too; elsewhere unzip does
    const archive = path.join(temp, 'archive');
    const ran = (tool, ...args) => spawnSync(tool, args, { stdio: 'inherit' }).status === 0;
    const got = ran('curl', '-fsSL', url, '-o', archive) &&
      (kind === 'zip' && hostOs === 'linux' ? ran('unzip', '-q', archive, '-d', temp) : ran(tar, '-xf', archive, '-C', temp));
    fs.rmSync(archive, { force: true });
    if (!got) {
      fs.rmSync(temp, { recursive: true, force: true });
      die(`could not download ANGLE from ${url}`);
    }
    fs.renameSync(temp, dir);
  }
  // archives nest the libraries differently: find them
  const wanted = targetOs === 'windows' ? 'libEGL.dll' : 'libEGL.dylib';
  const found = fs.readdirSync(dir, { recursive: true }).find(x => path.basename(x) === wanted);
  if (!found) die(`${wanted} is missing from ${dir}`);
  return path.dirname(path.join(dir, found));
};

// --- Dawn: prebuilt, linked into the executable

const fetchDawn = () => {
  const [ id, url ] = dawnBuilds[dawnTarget];
  const dir = path.join(cache, 'dawn', id);
  if (!fs.existsSync(dir)) {
    const temp = `${dir}.${process.pid}`;
    fs.mkdirSync(temp, { recursive: true });
    const archive = path.join(temp, 'archive');
    const ran = (tool, ...args) => spawnSync(tool, args, { stdio: 'inherit' }).status === 0;
    // the archive holds one directory, named after the commit
    const got = ran('curl', '-fsSL', url, '-o', archive) && ran('tar', '-xf', archive, '-C', temp, '--strip-components', '1');
    fs.rmSync(archive, { force: true });
    if (!got || !fs.existsSync(path.join(temp, 'lib/libwebgpu_dawn.a'))) {
      fs.rmSync(temp, { recursive: true, force: true });
      die(`could not download Dawn from ${url}`);
    }
    fs.renameSync(temp, dir);
  }
  return dir;
};

// --- OpenXR: its headers and its loader's source, compiled into the executable

const fetchOpenxr = () => {
  const [ id, url ] = openxrSdk;
  const dir = path.join(cache, 'openxr', id);
  if (!fs.existsSync(dir)) {
    const temp = `${dir}.${process.pid}`;
    fs.mkdirSync(temp, { recursive: true });
    const archive = path.join(temp, 'archive');
    const ran = (tool, ...args) => spawnSync(tool, args, { stdio: 'inherit' }).status === 0;
    const got = ran('curl', '-fsSL', url, '-o', archive) && ran(tar, '-xf', archive, '-C', temp, '--strip-components', '1');
    fs.rmSync(archive, { force: true });
    if (!got || !fs.existsSync(path.join(temp, 'include/openxr/openxr.h'))) {
      fs.rmSync(temp, { recursive: true, force: true });
      die(`could not download the OpenXR SDK from ${url}`);
    }
    fs.renameSync(temp, dir);
  }
  return dir;
};

// --- WebAssembly ahead of time: wasm2c (wabt) turns each module the program can load (the assets', and what it
// imports as a URL) into C built into the executable, and runtime/wasm-aot.js runs that when the page instantiates
// those bytes: compiled code, its memory an ArrayBuffer the page reads in place. Any other module stays interpreted
// (wasmz, runtime/wasm.js). PORTH_WASM_AOT=0 compiles none

const wabtRelease = '1.0.42';
const wabtHosts = new Set([ 'windows-x64', 'linux-x64', 'linux-arm64', 'macos-arm64' ]);
const wasm2cIn = wabt => path.join(wabt, 'bin', hostOs === 'windows' ? 'wasm2c.exe' : 'wasm2c');

const fetchWabt = () => {
  const asset = `${hostOs}-${process.arch}`;
  if (!wabtHosts.has(asset)) return null;
  const dir = path.join(cache, `wabt-${wabtRelease}-${asset}`);
  if (fs.existsSync(wasm2cIn(dir))) return dir;
  const url = `https://github.com/WebAssembly/wabt/releases/download/${wabtRelease}/wabt-${wabtRelease}-${asset}.tar.gz`;
  const temp = `${dir}.part`;
  fs.rmSync(temp, { recursive: true, force: true });
  fs.mkdirSync(temp, { recursive: true });
  const archive = path.join(temp, 'wabt.tar.gz');
  const ran = (tool, ...args) => spawnSync(tool, args, { stdio: 'inherit' }).status === 0;
  const got = ran('curl', '-fsSL', url, '-o', archive) && ran(tar, '-xf', archive, '-C', temp, '--strip-components', '1');
  fs.rmSync(archive, { force: true });
  if (!got) {
    fs.rmSync(temp, { recursive: true, force: true });
    console.error(`porth: could not download wabt from ${url}: WebAssembly stays interpreted`);
    return null;
  }
  fs.renameSync(temp, dir);
  return dir;
};

// the key a module is found by at run time, from its bytes (runtime/wasm-aot.js computes the same in C)
const wasmKey = bytes => {
  let a = 0x811c9dc5, b = (0x01000193 ^ bytes.length) >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    a = Math.imul(a ^ bytes[i], 0x01000193);
    b = (Math.imul(b ^ bytes[i], 0x5bd1e995) ^ (b >>> 15)) >>> 0;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
};

// the .wasm files the program can load: its assets' and what it imports as a URL
const wasmFiles = () => {
  const found = new Set();
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) walk(file);
      } else if (entry.name.toLowerCase().endsWith('.wasm')) found.add(file);
    }
  };
  if (options.assets && fs.existsSync(options.assets)) walk(path.resolve(options.assets));
  if (fs.existsSync(importedAssets)) walk(importedAssets);
  return [ ...found ];
};

// what wasm2c's header says a module imports and exports: each declaration follows a comment naming it
const kindOf = type => type === 'wasm_rt_memory_t' ? 'memory' : type.endsWith('table_t') ? 'table' : 'global';
const readWasmHeader = (text, module) => {
  const lines = text.split('\n').map(line => line.trim());
  const imports = [], exports = [];
  let instantiate = null;
  const types = /^(void|u32|u64|f32|f64)$/;
  // an imported memory or global is declared once with the context it is asked of, before the instance's struct
  const contexts = new Map();
  for (const line of lines) {
    const declared = line.match(/^extern \w+\* (w2c_\w+)\(struct (w2c_\w+)\*\);$/);
    if (declared) contexts.set(declared[1], declared[2]);
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const given = line.match(/^void (wasm2c_\w+_instantiate)\((\w+)\*((?:, struct w2c_\w+\*)*)\);$/);
    if (given) instantiate = { name: given[1], modules: [ ...given[3].matchAll(/struct (w2c_\w+)\*/g) ].map(x => x[1]) };
    const imported = line.match(/^\/\* import: '((?:[^'\\]|\\.)*)' '((?:[^'\\]|\\.)*)' \*\/$/);
    const exported = line.match(/^\/\* export: '((?:[^'\\]|\\.)*)' \*\/$/);
    if (!imported && !exported) continue;
    const next = lines[i + 1] ?? '';
    if (imported) {
      const [ , moduleName, fieldName ] = imported;
      const fn = next.match(/^(\w+) (w2c_\w+)\(struct (w2c_\w+)\*((?:, \w+)*)\);$/);
      const field = next.match(/^(wasm_rt_memory_t|wasm_rt_funcref_table_t|wasm_rt_externref_table_t|u32|u64|f32|f64) \*(w2c_\w+);$/);
      if (fn) {
        const params = fn[4] ? fn[4].slice(2).split(', ') : [];
        if (!types.test(fn[1]) || params.some(x => !types.test(x) || x === 'void')) return { unsupported: `the import ${moduleName}.${fieldName} takes or gives a ${[ fn[1], ...params ].find(x => !types.test(x))}` };
        imports.push({ module: moduleName, name: fieldName, kind: 'function', c: fn[2], context: fn[3], result: fn[1], params });
      } else if (field) {
        const kind = kindOf(field[1]);
        if (kind === 'table') return { unsupported: `the import ${moduleName}.${fieldName} is a table` };
        imports.push({ module: moduleName, name: fieldName, kind, c: field[2], type: field[1], context: contexts.get(field[2]) ?? 'w2c_env' });
      } else return { unsupported: `wasm2c declared the import ${moduleName}.${fieldName} in a way porth does not read` };
      continue;
    }
    const name = exported[1];
    const fn = next.match(/^(\w+) (w2c_\w+)\(w2c_\w+\*((?:, \w+)*)\);$/);
    const ref = next.match(/^(wasm_rt_memory_t|wasm_rt_funcref_table_t|wasm_rt_externref_table_t|u32|u64|f32|f64)\* (w2c_\w+)\(w2c_\w+\* instance\);$/);
    if (ref) {
      exports.push({ name, kind: kindOf(ref[1]), c: ref[2], type: ref[1] });
    } else if (fn) {
      const params = fn[3] ? fn[3].slice(2).split(', ') : [];
      // a function with another type (v128, a reference) is not exported to the page
      if (types.test(fn[1]) && params.every(x => types.test(x) && x !== 'void')) exports.push({ name, kind: 'function', c: fn[2], result: fn[1], params });
    }
  }
  if (!instantiate) return { unsupported: 'wasm2c named no instantiate function' };
  return { module, imports, exports, instantiate };
};

// what a value of a C type is as a double, and back
const toDouble = (type, value) => type === 'u32' ? `(f64)(int32_t)${value}` : type === 'u64' ? `(f64)(int64_t)${value}` : `(f64)${value}`;
const fromDouble = (type, value) => type === 'u32' ? `(u32)(int32_t)(int64_t)${value}` : type === 'u64' ? `(u64)(int64_t)${value}` : `(${type})${value}`;

// a module's function types, as its get_func_type lists them: what a table entry can be called as from the page.
// Those with a reference or vector type, or more than one result, are left out
const funcTypes = source => {
  const c = { I32: 'u32', I64: 'u64', F32: 'f32', F64: 'f64' }, out = [];
  const pattern = /if \(param_count == (\d+) && result_count == (\d+)\) \{\s*va_start\(args, result_count\);\s*if \(true((?: && va_arg\(args, int\) == WASM_RT_\w+)*)\)/g;
  for (const m of source.matchAll(pattern)) {
    const all = [ ...m[3].matchAll(/WASM_RT_(\w+)/g) ].map(x => x[1]), params = Number(m[1]), results = Number(m[2]);
    if (results > 1 || all.some(x => !c[x])) continue;
    out.push({ kinds: all, params: all.slice(0, params).map(x => c[x]), result: results === 1 ? c[all[params]] : 'void' });
  }
  return out;
};

const compileWasm = () => {
  if (process.env.PORTH_WASM_AOT === '0') return null;
  const files = wasmFiles();
  if (files.length === 0) return null;
  const wabt = fetchWabt();
  if (!wabt) return null;
  const dir = path.join(work, 'aot');
  fs.mkdirSync(dir, { recursive: true });
  const wasm2c = wasm2cIn(wabt);
  const modules = [], seen = new Set(), keep = new Set([ 'porth_aot.c', 'files.txt' ]);
  for (const file of files) {
    const bytes = fs.readFileSync(file);
    const key = wasmKey(bytes);
    if (seen.has(key)) continue;
    seen.add(key);
    const name = `m${key}`;
    // big modules in several C files, which zig compiles side by side
    const outputs = Math.max(1, Math.min(16, Math.ceil(bytes.length / (256 * 1024))));
    const header = path.join(dir, `${name}.h`);
    const sources = outputs === 1 ? [ `${name}.c` ] : Array.from({ length: outputs }, (_, i) => `${name}_${i}.c`);
    const written = outputs === 1 ? [ ...sources ] : [ ...sources, `${name}-impl.h` ]; // split output shares an -impl.h
    if (!fs.existsSync(header) || written.some(x => !fs.existsSync(path.join(dir, x)))) {
      const made = spawnSync(wasm2c, [ file, '-n', name, '-o', path.join(dir, `${name}.c`), ...(outputs > 1 ? [ `--num-outputs=${outputs}` ] : []) ], { encoding: 'utf8' });
      if (made.status !== 0) {
        console.error(`porth: wasm2c could not compile ${path.relative(process.cwd(), file)}, which stays interpreted: ${(made.stderr || made.error?.message || '').trim().split('\n')[0]}`);
        continue;
      }
    }
    const read = readWasmHeader(fs.readFileSync(header, 'utf8'), name);
    if (read.unsupported) {
      console.error(`porth: ${path.relative(process.cwd(), file)} stays interpreted: ${read.unsupported}`);
      continue;
    }
    for (const x of written) keep.add(x);
    keep.add(`${name}.h`);
    modules.push({ ...read, key, file, sources, types: funcTypes(sources.map(x => fs.readFileSync(path.join(dir, x), 'utf8')).join('\n')) });
  }
  // what a module that is gone left behind
  for (const entry of fs.readdirSync(dir)) if (!keep.has(entry)) fs.rmSync(path.join(dir, entry), { force: true });
  if (modules.length === 0) return null;

  // an import function is named for its module and field alone, so modules importing the same one share it: one
  // definition, the instance it is called for telling them apart. Two that want it with different types cannot share
  const importFns = new Map();
  for (const module of [ ...modules ]) {
    const clash = module.imports.find(x => x.kind === 'function' && importFns.has(x.c) && importFns.get(x.c).signature !== [ x.result, ...x.params ].join());
    if (clash) {
      console.error(`porth: ${path.relative(process.cwd(), module.file)} stays interpreted: its import ${clash.module}.${clash.name} has another type than another module's`);
      modules.splice(modules.indexOf(module), 1);
      continue;
    }
    for (const x of module.imports) if (x.kind !== 'function' || !importFns.has(x.c)) importFns.set(x.c, { ...x, signature: x.kind === 'function' ? [ x.result, ...x.params ].join() : x.kind, id: importFns.size });
  }
  const contexts = new Set();
  for (const x of importFns.values()) if (x.context) contexts.add(x.context);
  for (const module of modules) for (const context of module.instantiate.modules) contexts.add(context);

  const c = [];
  c.push('// generated by bin/porth.js: the WebAssembly modules compiled in (wasm2c), and what runtime/wasm-aot.js calls them by');
  c.push('#include <stdlib.h>', '#include <string.h>', '#include "wasm-rt.h"', '#include "wasm-rt-exceptions.h"', '#include "wasm-rt-impl.h"');
  for (const module of modules) c.push(`#include "${module.module}.h"`);
  c.push('');
  c.push('// the page\'s side, set by runtime/wasm-aot.js: an import called, a memory\'s bytes (an ArrayBuffer of its own) made or grown');
  c.push('f64 (*porth_aot_import_hook)(void *instance, int import, int argc);');
  c.push('void *(*porth_aot_import_ref_hook)(void *instance, int import);');
  c.push('uint8_t *(*porth_aot_memory_hook)(wasm_rt_memory_t *memory, uint64_t bytes);');
  c.push('void (*porth_aot_memory_free_hook)(wasm_rt_memory_t *memory);');
  c.push('f64 porth_aot_args[64];');
  c.push('// set by the page when an import threw: the module is left by a trap, and the page throws what was thrown');
  c.push('int porth_aot_threw;');
  c.push('');
  c.push('// each import module\'s context is the instance: what an import is called for');
  for (const context of contexts) c.push(`struct ${context} { int unused; };`);
  c.push('');
  c.push('void wasm_rt_allocate_memory(wasm_rt_memory_t *memory, uint64_t initial_pages, uint64_t max_pages, bool is64, uint32_t page_size) {');
  c.push('  memory->page_size = page_size;');
  c.push('  memory->pages = initial_pages;');
  c.push('  memory->max_pages = max_pages;');
  c.push('  memory->is64 = is64;');
  c.push('  memory->size = initial_pages * page_size;');
  c.push('  memory->data = porth_aot_memory_hook(memory, memory->size);');
  c.push('  memory->data_end = memory->data + memory->size;');
  c.push('}');
  c.push('uint64_t wasm_rt_grow_memory(wasm_rt_memory_t *memory, uint64_t delta) {');
  c.push('  const uint64_t old = memory->pages, pages = old + delta;');
  c.push('  if (delta == 0) return old;');
  c.push('  if (pages < old || pages > memory->max_pages || pages > (memory->is64 ? (1ull << 48) : 65536ull)) return (uint64_t)-1;');
  c.push('  uint8_t *data = porth_aot_memory_hook(memory, pages * memory->page_size);');
  c.push('  if (!data) return (uint64_t)-1;');
  c.push('  memory->pages = pages;');
  c.push('  memory->size = pages * memory->page_size;');
  c.push('  memory->data = data;');
  c.push('  memory->data_end = data + memory->size;');
  c.push('  return old;');
  c.push('}');
  c.push('void wasm_rt_free_memory(wasm_rt_memory_t *memory) { porth_aot_memory_free_hook(memory); }');
  c.push('bool wasm_rt_memory_is_default32(const wasm_rt_memory_t *memory) { return !memory->is64 && memory->page_size == WASM_DEFAULT_PAGE_SIZE; }');
  c.push('');
  c.push('// the imports');
  for (const x of importFns.values()) {
    if (x.kind === 'function') {
      const params = x.params.map((type, i) => `${type} a${i}`);
      c.push(`${x.result} ${x.c}(struct ${x.context} *instance${params.map(p => `, ${p}`).join('')}) {`);
      x.params.forEach((type, i) => c.push(`  porth_aot_args[${i}] = ${toDouble(type, `a${i}`)};`));
      c.push(`  const f64 result = porth_aot_import_hook(instance, ${x.id}, ${x.params.length});`);
      c.push('  if (porth_aot_threw) wasm_rt_trap(WASM_RT_TRAP_UNREACHABLE);');
      if (x.result !== 'void') c.push(`  return ${fromDouble(x.result, 'result')};`);
      c.push('}');
    } else {
      c.push(`${x.type} *${x.c}(struct ${x.context} *instance) { return (${x.type} *)porth_aot_import_ref_hook(instance, ${x.id}); }`);
    }
  }
  c.push('');
  c.push('// a trap jumps back here: the page throws it');
  c.push('#if defined(_WIN32)');
  c.push('#define PORTH_AOT_TRY() (WASM_RT_SAVE_STACK_DEPTH(), wasm_rt_set_unwind_target(&g_wasm_rt_jmp_buf), g_wasm_rt_jmp_buf.initialized = true, _setjmp(g_wasm_rt_jmp_buf.buffer, NULL))');
  c.push('#else');
  c.push('#define PORTH_AOT_TRY() wasm_rt_impl_try()');
  c.push('#endif');
  c.push('');
  c.push('static uint32_t porth_aot_key(const uint8_t *bytes, size_t n, uint32_t *second) {');
  c.push('  uint32_t a = 0x811c9dc5u, b = 0x01000193u ^ (uint32_t)n;');
  c.push('  for (size_t i = 0; i < n; i++) {');
  c.push('    a = (a ^ bytes[i]) * 0x01000193u;');
  c.push('    const uint32_t next = ((b ^ bytes[i]) * 0x5bd1e995u) ^ (b >> 15);');
  c.push('    b = next;');
  c.push('  }');
  c.push('  *second = b;');
  c.push('  return a;');
  c.push('}');
  c.push('');
  c.push('// which compiled module these bytes are, or -1');
  c.push('int porth_aot_find(const uint8_t *bytes, size_t n) {');
  c.push('  uint32_t b, a = porth_aot_key(bytes, n, &b);');
  modules.forEach((module, i) => c.push(`  if (a == 0x${module.key.slice(0, 8)}u && b == 0x${module.key.slice(8)}u) return ${i};`));
  c.push('  return -1;');
  c.push('}');
  c.push('');
  c.push('static int porth_aot_initialized;');
  c.push('');
  c.push('// an instance of a module: made, then started once the page knows it (its imports\' context is the instance)');
  c.push('void *porth_aot_alloc(int module) {');
  c.push('  if (!porth_aot_initialized) {');
  c.push('    wasm_rt_init();');
  c.push('    porth_aot_initialized = 1;');
  c.push('  }');
  c.push('  switch (module) {');
  modules.forEach((module, i) => c.push(`  case ${i}: return calloc(1, sizeof(w2c_${module.module}));`));
  c.push('  }');
  c.push('  return NULL;');
  c.push('}');
  c.push('// 0, or the trap that stopped its start');
  c.push('int porth_aot_start(int module, void *instance) {');
  c.push('  wasm_rt_jmp_buf saved = g_wasm_rt_jmp_buf;');
  c.push('  int trap = PORTH_AOT_TRY();');
  c.push('  if (trap == 0) {');
  c.push('    switch (module) {');
  modules.forEach((module, i) => c.push(`    case ${i}: ${module.instantiate.name}((w2c_${module.module} *)instance${module.instantiate.modules.map(x => `, (struct ${x} *)instance`).join('')}); break;`));
  c.push('    }');
  c.push('  }');
  c.push('  g_wasm_rt_jmp_buf = saved;');
  c.push('  return trap;');
  c.push('}');
  c.push('');
  c.push('// an exported function called, its arguments and result in porth_aot_args. 0, or the trap that stopped it');
  c.push('int porth_aot_call(int module, int index, void *instance) {');
  c.push('  wasm_rt_jmp_buf saved = g_wasm_rt_jmp_buf;');
  c.push('  int trap = PORTH_AOT_TRY();');
  c.push('  if (trap == 0) {');
  c.push('    f64 *args = porth_aot_args;');
  c.push('    switch (module) {');
  modules.forEach((module, i) => {
    c.push(`    case ${i}:`);
    c.push('      switch (index) {');
    module.exports.forEach((x, j) => {
      if (x.kind !== 'function') return;
      const call = `${x.c}((w2c_${module.module} *)instance${x.params.map((type, k) => `, ${fromDouble(type, `args[${k}]`)}`).join('')})`;
      c.push(`      case ${j}: ${x.result === 'void' ? `${call}; break;` : `args[0] = ${toDouble(x.result, call)}; break;`}`);
    });
    c.push('      }');
    c.push('      break;');
  });
  c.push('    }');
  c.push('  }');
  c.push('  g_wasm_rt_jmp_buf = saved;');
  c.push('  return trap;');
  c.push('}');
  c.push('');
  c.push('// an exported memory, table or global: where it is');
  c.push('void *porth_aot_export(int module, int index, void *instance) {');
  c.push('  switch (module) {');
  modules.forEach((module, i) => {
    c.push(`  case ${i}:`);
    c.push('    switch (index) {');
    module.exports.forEach((x, j) => {
      if (x.kind !== 'function') c.push(`    case ${j}: return ${x.c}((w2c_${module.module} *)instance);`);
    });
    c.push('    }');
    c.push('    break;');
  });
  c.push('  }');
  c.push('  return NULL;');
  c.push('}');
  c.push('');
  c.push('// a table entry called by the page, by its type: arguments and result in porth_aot_args. The result is whether');
  c.push('// one came back (porth_aot_table_result: 1, 0 for none, -1 for an entry of a type the page cannot call)');
  c.push('int porth_aot_table_result;');
  c.push('static int porth_aot_type_eq(wasm_rt_func_type_t a, wasm_rt_func_type_t b) { return a == b || (a && b && memcmp(a, b, 32) == 0); }');
  modules.forEach((module, i) => c.push(`static wasm_rt_func_type_t porth_aot_types_${i}[${Math.max(1, module.types.length)}]; static int porth_aot_types_${i}_ready;`));
  c.push('uint32_t porth_aot_table_size(void *table) { return ((wasm_rt_funcref_table_t *)table)->size; }');
  c.push('int porth_aot_table_call(int module, void *table, uint32_t index) {');
  c.push('  wasm_rt_jmp_buf saved = g_wasm_rt_jmp_buf;');
  c.push('  int trap = PORTH_AOT_TRY();');
  c.push('  if (trap == 0) {');
  c.push('    wasm_rt_funcref_table_t *t = (wasm_rt_funcref_table_t *)table;');
  c.push('    if (index >= t->size || !t->data[index].func) wasm_rt_trap(WASM_RT_TRAP_CALL_INDIRECT);');
  c.push('    const wasm_rt_funcref_t *f = &t->data[index];');
  c.push('    f64 *args = porth_aot_args;');
  c.push('    porth_aot_table_result = -1;');
  c.push('    switch (module) {');
  modules.forEach((module, i) => {
    c.push(`    case ${i}:`);
    c.push(`      if (!porth_aot_types_${i}_ready) {`);
    module.types.forEach((type, k) => c.push(`        porth_aot_types_${i}[${k}] = wasm2c_${module.module}_get_func_type(${type.params.length}, ${type.result === 'void' ? 0 : 1}${type.kinds.map(x => `, WASM_RT_${x}`).join('')});`));
    c.push(`        porth_aot_types_${i}_ready = 1;`);
    c.push('      }');
    module.types.forEach((type, k) => {
      const cast = `((${type.result} (*)(void *${type.params.map(x => `, ${x}`).join('')}))f->func)`;
      const call = `${cast}(f->module_instance${type.params.map((x, j) => `, ${fromDouble(x, `args[${j}]`)}`).join('')})`;
      c.push(`      ${k === 0 ? 'if' : 'else if'} (porth_aot_type_eq(f->func_type, porth_aot_types_${i}[${k}])) { ${type.result === 'void' ? `${call}; porth_aot_table_result = 0;` : `args[0] = ${toDouble(type.result, call)}; porth_aot_table_result = 1;`} }`);
    });
    c.push('      break;');
  });
  c.push('    }');
  c.push('  }');
  c.push('  g_wasm_rt_jmp_buf = saved;');
  c.push('  return trap;');
  c.push('}');
  c.push('');
  c.push('const char *porth_aot_trap_message(int trap) { return wasm_rt_strerror((wasm_rt_trap_t)trap); }');
  c.push('');
  c.push('// a memory as the page knows one: made by new WebAssembly.Memory, read and grown');
  c.push('void *porth_aot_memory_new(uint64_t initial, uint64_t maximum) {');
  c.push('  wasm_rt_memory_t *memory = calloc(1, sizeof(wasm_rt_memory_t));');
  c.push('  wasm_rt_allocate_memory(memory, initial, maximum, false, WASM_DEFAULT_PAGE_SIZE);');
  c.push('  return memory;');
  c.push('}');
  c.push('uint64_t porth_aot_memory_grow(void *memory, uint64_t delta) { return wasm_rt_grow_memory((wasm_rt_memory_t *)memory, delta); }');
  fs.writeFileSync(path.join(dir, 'porth_aot.c'), c.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'files.txt'), [ 'porth_aot.c', ...modules.flatMap(x => x.sources) ].join('\n') + '\n');

  // what the page needs to link an instance and wrap its exports: names, kinds and types, in import id order
  const typeOf = x => x.kind === 'function' ? { result: x.result, params: x.params } : { type: x.type };
  const imports = [ ...importFns.values() ].map(x => ({ module: x.module, name: x.name, kind: x.kind, ...typeOf(x) }));
  const table = modules.map(module => ({
    key: module.key,
    imports: module.imports.map(x => importFns.get(x.c).id),
    exports: module.exports.map(x => ({ name: x.name, kind: x.kind, ...typeOf(x) })),
  }));
  const glue = path.join(dir, 'porth-wasm-aot.mjs');
  fs.writeFileSync(glue, `// generated by bin/porth.js: the WebAssembly modules compiled in\nimport { registerAot } from ${JSON.stringify(path.join(root, 'runtime/wasm-aot.js'))};\nregisterAot(${JSON.stringify(imports)}, ${JSON.stringify(table)});\n`);
  return { dir, glue, wabt };
};

// --- zig: PORTH_ZIG, or the one on the path when it is the pinned minor version, or a download

const zigPkgs = path.join(cache, 'zig-pkg');

const findZig = () => {
  const minor = zigVersion.replace(/\.\d+$/, '');
  const version = exe => spawnSync(exe, [ 'version' ], { encoding: 'utf8' }).stdout?.trim();
  if (process.env.PORTH_ZIG) return version(process.env.PORTH_ZIG) ? process.env.PORTH_ZIG : die(`no zig at ${process.env.PORTH_ZIG}`);
  // build scripts break between minor versions: any other zig is passed over
  if (version('zig')?.startsWith(`${minor}.`)) return 'zig';

  const host = `${hostArch}-${hostOs}`, sha256 = zigBuilds[host] ?? die(`no zig download for ${host}: install zig ${minor} or set PORTH_ZIG`);
  const dir = path.join(cache, 'zig-toolchain', `${zigVersion}-${host}`), exe = path.join(dir, hostOs === 'windows' ? 'zig.exe' : 'zig');
  if (!fs.existsSync(dir)) {
    const url = `https://ziglang.org/download/${zigVersion}/zig-${host}-${zigVersion}.${hostOs === 'windows' ? 'zip' : 'tar.xz'}`;
    console.error(`downloading zig ${zigVersion} (once, into ${dir})`);
    const temp = `${dir}.${process.pid}`;
    fs.mkdirSync(temp, { recursive: true });
    const archive = path.join(temp, 'archive');
    const tar = hostOs === 'windows' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const ran = (tool, ...args) => spawnSync(tool, args, { stdio: 'inherit' }).status === 0;
    const fail = why => {
      fs.rmSync(temp, { recursive: true, force: true });
      die(`${why}: install zig ${minor} or set PORTH_ZIG`);
    };
    if (!ran('curl', '-fSL', '--progress-bar', url, '-o', archive)) fail(`could not download zig from ${url}`);
    if (crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex') !== sha256) fail(`the zig archive from ${url} does not match its checksum`);
    // the archive holds one directory, named after the build
    const unpacked = ran(tar, '-xf', archive, '-C', temp, '--strip-components', '1');
    fs.rmSync(archive, { force: true });
    if (!unpacked || !fs.existsSync(path.join(temp, path.basename(exe)))) fail('could not unpack zig');
    fs.renameSync(temp, dir);
  }
  return exe;
};

// --- C units + platform layer -> executable, by zig

// libraries the node runtime declares but a browser-style program never reaches: their code is stripped as
// unused, except by COFF linkers, which resolve every symbol first
const unlinked = /^_?(uv_|SSL_|EVP_|OSSL_|ERR_|BIO_|PEM_|X509|EC_|BN_|RAND_|RSA_|DH_|HMAC|OPENSSL_|CRYPTO_|ASN1_|OBJ_|PKCS|TLS_|d2i_|i2d_|BROTLI|Brotli|ZSTD_|deflate|inflate|crc32|adler32|zlib)/;

const xcrun = (...args) => {
  const got = spawnSync('xcrun', args, { encoding: 'utf8', stdio: [ 'ignore', 'pipe', 'inherit' ] });
  if (got.error?.code === 'ENOENT') die('iOS builds need Xcode (xcrun was not found)');
  if (got.status !== 0) die(`xcrun ${args[0]} ${args[1] ?? ''} failed`);
  return got.stdout.trim();
};
const iosSdk = targetOs === 'ios' ? xcrun('--sdk', 'iphoneos', '--show-sdk-path') : null;

const link = (units, angle, dawn, openxr) => {
  const files = fs.readdirSync(units).filter(x => x.endsWith('.c'));
  const mainUnit = files.find(x => /^int main\(/m.test(fs.readFileSync(path.join(units, x), 'utf8')));
  const prefix = path.join(work, 'out');
  const stubs = path.join(work, 'stubs.c');
  const unitList = path.join(work, 'units.txt');
  fs.writeFileSync(unitList, files.join('\n'));
  const zigExe = findZig();
  // zig says nothing while it fetches and compiles SDL and the rest, minutes the first time for a target
  const built = path.join(cache, 'built', `${triple}${options.release ? '-release' : ''}`);
  if (!fs.existsSync(built)) console.error(`first build for ${triple}: fetching and compiling SDL and the platform's libraries, once (a few minutes)`);
  const cpu = process.env.PORTH_CPU || (triple.startsWith('x86_64') ? 'x86_64_v2' : '');
  const build = () => {
    fs.rmSync(prefix, { recursive: true, force: true });
    const zig = spawnSync(zigExe, [
      'build', '--build-file', path.join(root, 'build.zig'),
      '--prefix', prefix,
      // shared across programs, so SDL builds once per target
      '--cache-dir', path.join(cache, 'zig'),
      // fetched packages too: an installed porth may be read-only
      '--pkg-dir', zigPkgs,
      // the host's own target stays implicit, so zig finds the system SDK. Not on Windows: zig's idea of this machine
      // is its exact CPU (a program that won't start on an older one) and Visual Studio's ABI wherever that is installed
      ...(triple === triples[hostOs] && hostOs !== 'windows' ? [] : [ `-Dtarget=${triple}` ]),
      `-Droot=${root}`, `-Dname=${name}`, `-Dunits=${units}`, `-Dunit-list=${unitList}`,
      ...(options.release ? [ '-Drelease' ] : []),
      // The processor the program may assume (zig's -Dcpu). On x86-64 that is x86-64-v2 unless PORTH_CPU says
      // otherwise: SSE4.2, every processor of 2009 or later and what Windows 11 itself asks for. Math.floor, ceil and
      // trunc are one instruction from SSE4.1 on and a call before it: birds runs 3% fewer cycles than built for the
      // first 64-bit processors (PORTH_CPU=baseline), and 4 to 6% fewer built for AVX2, 2013 or later
      // (PORTH_CPU=x86_64_v3). A profile (PORTH_PGO_USE) fits only the level it was made at.
      ...(cpu ? [ `-Dcpu=${cpu}` ] : []),
      // PORTH_LTO=thin (or full): link-time optimization, porffor's builtins inlined across units
      ...(process.env.PORTH_LTO ? [ `-Dlto=${process.env.PORTH_LTO}` ] : []),
      // PORTH_PGO=<file>: a sample profile written by a --symbols build's PORTH_PROFILE_SAMPLES, compiled into the units
      ...(process.env.PORTH_PGO ? [ `-Dpgo=${path.resolve(process.env.PORTH_PGO)}` ] : []),
      // PORTH_PGO_GEN=1 (or a libclang_rt.profile archive of zig's LLVM version, in place of the runtime porth builds):
      // the units count their branches and calls, and a run writes them to LLVM_PROFILE_FILE (%p: one file a process).
      // PORTH_PGO_USE=<what bin/profdata.mjs makes of that file, or llvm-profdata merge>: the units compiled with the counts
      ...(process.env.PORTH_PGO_GEN ? [ `-Dpgo-gen=${process.env.PORTH_PGO_GEN === '1' ? 'zig' : path.resolve(process.env.PORTH_PGO_GEN)}` ] : []),
      ...(process.env.PORTH_PGO_USE ? [ `-Dpgo-use=${path.resolve(process.env.PORTH_PGO_USE)}` ] : []),
      // PORTH_UNWIND=0: a --symbols build without unwind tables, its code the plain build's (to name where that faults)
      ...(process.env.PORTH_UNWIND ? [ `-Dunwind=${process.env.PORTH_UNWIND === '0' ? 'false' : 'true'}` ] : []),
      // PORTH_CFLAGS="-fno-omit-frame-pointer -mllvm -inline-threshold=500": further compiler flags for the program's units, after
      // the build's own (so they can take one back), to try a compiler switch
      ...(process.env.PORTH_CFLAGS ? [ `-Dcflags=${process.env.PORTH_CFLAGS}` ] : []),
      ...(options.symbols ? [ '-Dsymbols' ] : []),
      ...(angle ? [ `-Dangle=${angle}` ] : []),
      ...(options.wasm ? [ '-Dwasm' ] : []),
      ...(aot ? [ `-Daot=${aot.dir}`, `-Dwabt=${aot.wabt}` ] : []),
      ...(dawn ? [ `-Ddawn=${dawn}` ] : []),
      ...(openxr ? [ `-Dopenxr=${openxr}` ] : []),
      // PORTH_UNIT_OBJECTS=<dir>: link units compiled by another C compiler, to compare
      ...(process.env.PORTH_UNIT_OBJECTS ? [ `-Dunit-objects=${process.env.PORTH_UNIT_OBJECTS}` ] : []),
      ...(fs.existsSync(stubs) ? [ `-Dstubs=${stubs}` ] : []),
      ...(options.icon && targetOs === 'windows' ? [ `-Dresources=${writeIconResource()}` ] : []),
      ...(iosSdk ? [ `-Dsdk=${iosSdk}`, `-Dmain-unit=${mainUnit}` ] : []),
    ], { stdio: [ 'inherit', 'inherit', 'pipe' ], encoding: 'utf8', maxBuffer: 1 << 28 });
    if (zig.error) die(`could not run ${zigExe}: ${zig.error.message}`);
    return zig;
  };

  let zig = build();
  if (zig.status !== 0) {
    // every undefined symbol belongs to an unlinked library: trap them and link again
    const missing = [ ...new Set([ ...zig.stderr.matchAll(/undefined symbol: (\S+)/g) ].map(x => x[1])) ];
    if (missing.length > 0 && missing.every(x => unlinked.test(x))) {
      const known = fs.existsSync(stubs) ? [ ...fs.readFileSync(stubs, 'utf8').matchAll(/^void (\w+)\(/gm) ].map(x => x[1]) : [];
      const all = [ ...new Set([ ...known, ...missing ]) ].sort();
      fs.writeFileSync(stubs, `// symbols of libraries porth does not link for this target: reaching one ends the program
#include <stdio.h>
#include <stdlib.h>
static void missing(const char *name) {
  fprintf(stderr, "porth: %s was called, but its library is not linked on this target\\n", name);
  abort();
}
${all.map(x => `void ${x}(void) { missing("${x}"); }`).join('\n')}
`);
      zig = build();
    }
  }
  if (zig.status !== 0) {
    process.stderr.write(zig.stderr);
    die('the native build failed');
  }
  fs.mkdirSync(path.dirname(built), { recursive: true });
  fs.writeFileSync(built, '');
  return path.join(prefix, targetOs === 'ios' ? 'lib' : 'bin');
};

// --- icons: one square PNG, in each system's container

const iconSizes = sizes => {
  const png = fs.readFileSync(options.icon);
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) die(`${options.icon} is not a PNG`);
  const side = png.readUInt32BE(16);
  if (side !== png.readUInt32BE(20)) die(`${options.icon} is not square`);
  const dir = path.join(work, 'icon');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // never scaled up: a small source fills the sizes it reaches
  return sizes.filter(size => size <= side || size === sizes[0]).map(size => {
    const file = path.join(dir, `${size}.png`);
    if (spawnSync('sips', [ '-z', String(size), String(size), options.icon, '--out', file ], { stdio: 'ignore' }).status !== 0) die(`could not resize ${options.icon}`);
    return [ size, file ];
  });
};

const writeIcns = to => {
  const set = path.join(work, 'icon.iconset');
  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set, { recursive: true });
  for (const [ size, file ] of iconSizes([ 16, 32, 64, 128, 256, 512, 1024 ])) {
    if (size <= 512 && size !== 64) fs.copyFileSync(file, path.join(set, `icon_${size}x${size}.png`));
    if (size >= 32 && size !== 128) fs.copyFileSync(file, path.join(set, `icon_${size / 2}x${size / 2}@2x.png`));
  }
  if (spawnSync('iconutil', [ '-c', 'icns', set, '-o', to ], { stdio: 'inherit' }).status !== 0) die('could not make the app icon');
};

// an .ico of PNG images, and the resource script that puts it in the executable (its first icon is Explorer's and the window's)
const writeIconResource = () => {
  const side = fs.readFileSync(options.icon).readUInt32BE(16);
  // only macOS has a resizer at hand: elsewhere the image goes in as it is
  if (hostOs !== 'macos' && side > 256) die('an icon over 256px can only be resized on macOS: pass a 256px PNG');
  const images = hostOs === 'macos' ? iconSizes([ 16, 24, 32, 48, 64, 128, 256 ]).map(x => [ x[0], fs.readFileSync(x[1]) ]) : [ [ side, fs.readFileSync(options.icon) ] ];
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(([ size, bytes ], i) => {
    const at = 6 + 16 * i;
    // 0 stands for 256
    head[at] = head[at + 1] = size & 255;
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(bytes.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += bytes.length;
  });
  fs.writeFileSync(path.join(work, 'icon.ico'), Buffer.concat([ head, ...images.map(x => x[1]) ]));
  const rc = path.join(work, 'icon.rc');
  fs.writeFileSync(rc, '1 ICON "icon.ico"\n');
  return rc;
};

// --- app bundles

const bundleId = () => options.bundleId ?? `dev.porth.${name.replace(/[^A-Za-z0-9-]/g, '-')}`;
const infoPlist = keys => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>${name}</string>
  <key>CFBundleIdentifier</key><string>${bundleId()}</string>
  <key>CFBundleName</key><string>${name}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
${keys.trim().split('\n').map(x => `  ${x.trim()}`).join('\n')}
</dict>
</plist>
`;

// what the copy step put in the bundle, described and sealed
const finishMacApp = app => {
  const exe = path.join(app, 'Contents/MacOS', name), frameworks = path.join(app, 'Contents/Frameworks');
  const minimum = spawnSync('otool', [ '-l', exe ], { encoding: 'utf8' }).stdout?.match(/LC_BUILD_VERSION[^]*?minos (\S+)/)?.[1] ?? '11.0';
  if (options.icon) writeIcns(path.join(app, 'Contents/Resources', `${name}.icns`));
  fs.writeFileSync(path.join(app, 'Contents/Info.plist'), infoPlist(`
    ${options.icon ? `<key>CFBundleIconFile</key><string>${name}</string>` : ''}
    <key>CFBundleSupportedPlatforms</key><array><string>MacOSX</string></array>
    <key>LSMinimumSystemVersion</key><string>${minimum}</string>
    <key>LSApplicationCategoryType</key><string>public.app-category.games</string>
    <key>NSHighResolutionCapable</key><true/>
    <key>NSSupportsAutomaticGraphicsSwitching</key><true/>`));
  // inside out: the app's seal covers the libraries' signatures
  const libraries = fs.existsSync(frameworks) ? fs.readdirSync(frameworks).map(x => path.join(frameworks, x)) : [];
  for (const file of [ ...libraries, app ]) {
    const signed = spawnSync('codesign', [ '--force', '--sign', options.sign, file ], { encoding: 'utf8' });
    if (signed.status !== 0) die(`code signing failed: ${signed.stderr.trim()}`);
  }
};

// --- iOS: Apple's linker and bundle layout around the library zig compiled

const MIN_IOS = '15.0';

// SDL publishes its Apple frameworks in a disk image
const fetchSdlFramework = () => {
  const dir = path.join(cache, 'sdl', 'SDL3.xcframework');
  if (!fs.existsSync(dir)) {
    const version = '3.4.20', dmg = path.join(cache, 'sdl', `SDL3-${version}.dmg`), mount = path.join(cache, 'sdl', 'mnt');
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const got = spawnSync('sh', [ '-c', 'curl -fsSL "$0" -o "$1" && hdiutil attach -nobrowse -readonly -mountpoint "$2" "$1" >/dev/null && cp -R "$2/SDL3.xcframework" "$3.tmp" && mv "$3.tmp" "$3"; hdiutil detach "$2" >/dev/null',
      `https://github.com/libsdl-org/SDL/releases/download/release-${version}/SDL3-${version}.dmg`, dmg, mount, dir ], { stdio: 'inherit' });
    if (got.status !== 0 || !fs.existsSync(dir)) die('could not fetch the SDL3 frameworks for iOS');
  }
  return path.join(dir, 'ios-arm64');
};

// a device runs only what a provisioning profile vouches for: one naming the signing certificate and the bundle id
// is embedded, and its entitlements signed in
const provision = (app, id) => {
  const plist = (file, ...args) => spawnSync('plutil', [ ...args, file ], { encoding: 'utf8' }).stdout;
  const identities = spawnSync('security', [ 'find-identity', '-v', '-p', 'codesigning' ], { encoding: 'utf8' }).stdout;
  const certificate = identities.split('\n').find(x => x.includes(options.sign))?.match(/[0-9A-F]{40}/)?.[0] ?? die(`no signing identity matches '${options.sign}'`);
  const decoded = path.join(work, 'profile.plist');
  const read = file => {
    if (spawnSync('security', [ 'cms', '-D', '-i', file, '-o', decoded ]).status !== 0) return null;
    const profile = JSON.parse(plist(decoded, '-extract', 'Entitlements', 'json', '-o', '-') || 'null');
    if (!profile) return null;
    const certificates = (plist(decoded, '-extract', 'DeveloperCertificates', 'xml1', '-o', '-').match(/<data>[^<]+<\/data>/g) ?? [])
      .map(x => crypto.createHash('sha1').update(Buffer.from(x.slice(6, -7), 'base64')).digest('hex').toUpperCase());
    const expires = new Date(plist(decoded, '-extract', 'ExpirationDate', 'raw', '-o', '-').trim());
    const team = profile['com.apple.developer.team-identifier'], pattern = profile['application-identifier'].slice(team.length + 1);
    const fits = pattern.endsWith('*') ? id.startsWith(pattern.slice(0, -1)) : id === pattern;
    return fits && expires > new Date() && certificates.includes(certificate) ? { file, profile, team, exact: !pattern.endsWith('*') } : null;
  };
  const dirs = [ 'Library/Developer/Xcode/UserData/Provisioning Profiles', 'Library/MobileDevice/Provisioning Profiles' ].map(x => path.join(os.homedir(), x));
  const files = options.profile ? [ options.profile ] : dirs.flatMap(dir => fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => x.endsWith('.mobileprovision')).map(x => path.join(dir, x)) : []);
  // a development profile (one a debugger may attach under) installs from here; a store one does not
  const rank = x => (x.profile['get-task-allow'] ? 2 : 0) + (x.exact ? 1 : 0);
  const found = files.map(read).filter(Boolean).sort((a, b) => rank(b) - rank(a))[0]
    ?? die(`no provisioning profile covers ${id} with the identity '${options.sign}': make one in Xcode, or pass --profile`);
  fs.copyFileSync(found.file, path.join(app, 'embedded.mobileprovision'));
  const entitlements = path.join(work, 'entitlements.plist');
  fs.writeFileSync(entitlements, JSON.stringify({ ...found.profile, 'application-identifier': `${found.team}.${id}`, 'keychain-access-groups': [ `${found.team}.${id}` ] }));
  spawnSync('plutil', [ '-convert', 'xml1', entitlements ]);
  return [ '--entitlements', entitlements ];
};

const bundleIos = lib => {
  const frameworks = fetchSdlFramework();
  const arch = [ '-arch', 'arm64', `-miphoneos-version-min=${MIN_IOS}` ];

  // ada links against Apple's libc++, so Apple's compiler builds it
  const adaObject = path.join(work, 'ada.o');
  if (!fs.existsSync(adaObject)) {
    const adaDir = fs.readdirSync(zigPkgs).map(x => path.join(zigPkgs, x)).find(x => fs.existsSync(path.join(x, 'ada.cpp')));
    xcrun('--sdk', 'iphoneos', 'clang++', ...arch, '-std=c++20', '-O2', '-fno-exceptions', '-fno-rtti', '-c', path.join(adaDir, 'ada.cpp'), '-o', adaObject);
  }

  // so are the page's elements: litehtml and porth's painter of it (build.zig has the same files for the rest)
  const pinned = pkg => path.join(zigPkgs, fs.readFileSync(path.join(root, 'build.zig.zon'), 'utf8').match(new RegExp(`\\.${pkg} = \\.\\{[^}]*?\\.hash = "([^"]+)"`))[1]);
  const litehtml = pinned('litehtml');
  const htmlSources = [
    ...fs.readdirSync(path.join(litehtml, 'src')).filter(x => x.endsWith('.cpp') && x !== 'render_grid.cpp').map(x => path.join(litehtml, 'src', x)),
    ...[ 'litehtml/render_grid.cpp', 'porth_html.cpp', 'porth_svg.cpp' ].map(x => path.join(root, 'platform', x)),
  ];
  const htmlFlags = [
    ...arch, '-std=c++17', '-O2', '-Wno-everything', '-ffunction-sections', '-fdata-sections', '-DPLUTOVG_BUILD_STATIC=1', '-F', frameworks,
    ...[ 'include', 'include/litehtml', 'src/gumbo/src', 'src', 'containers/cairo/nanosvg' ].flatMap(x => [ '-I', path.join(litehtml, x) ]),
    '-I', path.join(pinned('plutovg'), 'include'), '-I', path.join(root, 'platform'),
  ];
  // an object per source, named after what it was made from: only a changed file is compiled again
  const htmlDir = path.join(cache, 'ios-html');
  fs.mkdirSync(htmlDir, { recursive: true });
  const headers = crypto.createHash('sha1').update(litehtml).update(htmlFlags.join(' '));
  for (const header of [ 'porth_html.h', 'porth_svg.h', 'porth_canvas.h' ]) if (fs.existsSync(path.join(root, 'platform', header))) headers.update(fs.readFileSync(path.join(root, 'platform', header)));
  const headersKey = headers.digest('hex');
  const htmlObjects = htmlSources.map(source => path.join(htmlDir, `${path.basename(source, '.cpp')}-${crypto.createHash('sha1').update(headersKey).update(fs.readFileSync(source)).digest('hex').slice(0, 12)}.o`));
  const stale = htmlSources.map((source, i) => [ source, htmlObjects[i] ]).filter(x => !fs.existsSync(x[1]));
  if (stale.length > 0) {
    const made = spawnSync('xargs', [ '-P', String(os.cpus().length), '-n', '3', 'xcrun', '--sdk', 'iphoneos', 'clang++', ...htmlFlags, '-c' ],
      { input: stale.map(x => `${JSON.stringify(x[0])} -o ${JSON.stringify(x[1])}`).join('\n'), stdio: [ 'pipe', 'inherit', 'inherit' ] });
    if (made.status !== 0) die('could not compile litehtml for iOS');
  }

  const app = path.join(outDir, `${name}.app`);
  fs.rmSync(app, { recursive: true, force: true });
  fs.mkdirSync(path.join(app, 'Frameworks'), { recursive: true });
  xcrun('--sdk', 'iphoneos', 'clang++', ...arch, path.join(lib, `lib${name}.a`), adaObject, ...htmlObjects,
    '-F', frameworks, '-framework', 'SDL3', '-framework', 'OpenGLES', '-framework', 'UIKit', '-framework', 'Foundation', '-framework', 'QuartzCore', '-framework', 'ImageIO', '-framework', 'CoreGraphics',
    '-Wl,-dead_strip', '-Wl,-rpath,@executable_path/Frameworks', '-Wl,-stack_size,0x1000000', '-o', path.join(app, name));
  fs.cpSync(path.join(frameworks, 'SDL3.framework'), path.join(app, 'Frameworks/SDL3.framework'), { recursive: true });
  for (const extra of [ 'Headers', 'CMake', 'INSTALL.md', 'README.md' ]) fs.rmSync(path.join(app, 'Frameworks/SDL3.framework', extra), { recursive: true, force: true });

  const id = bundleId();
  fs.writeFileSync(path.join(app, 'Info.plist'), infoPlist(`
    <key>CFBundleSupportedPlatforms</key><array><string>iPhoneOS</string></array>
    <key>MinimumOSVersion</key><string>${MIN_IOS}</string>
    <key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
    <key>UIRequiredDeviceCapabilities</key><array><string>arm64</string></array>
    <key>UILaunchScreen</key><dict/>
    <key>UIApplicationSupportsIndirectInputEvents</key><true/>
    <key>UIRequiresFullScreen</key><true/>
    <key>NSLocalNetworkUsageDescription</key><string>Connects to servers on your local network.</string>
    <key>UISupportedInterfaceOrientations</key><array><string>UIInterfaceOrientationLandscapeLeft</string><string>UIInterfaceOrientationLandscapeRight</string><string>UIInterfaceOrientationPortrait</string></array>`));
  if (options.assets) fs.cpSync(options.assets, app, { recursive: true });
  if (fs.existsSync(looseFonts)) fs.cpSync(looseFonts, app, { recursive: true });
  if (fs.existsSync(importedAssets)) fs.cpSync(importedAssets, path.join(app, 'assets'), { recursive: true });
  const entitlements = options.sign === '-' ? [] : provision(app, id);
  const sign = spawnSync('codesign', [ '--force', '--sign', options.sign, path.join(app, 'Frameworks/SDL3.framework') ], { stdio: 'inherit' });
  const signApp = spawnSync('codesign', [ '--force', '--sign', options.sign, ...entitlements, app ], { stdio: 'inherit' });
  if (sign.status !== 0 || signApp.status !== 0) die('code signing failed');
  return app;
};

const script = step('prepared modules', prepare);
// the header runtime/webgpu.js compiles against comes with the library
const dawn = options.webgpu ? fetchDawn() : null;
const openxr = options.xr ? fetchOpenxr() : null;
// the WebAssembly modules it can load, compiled to C
const aot = options.wasm ? step('compiled WebAssembly to C', compileWasm) : null;
const units = step('compiled to C', () => emitUnits(script));
const angle = fetchAngle();
const bin = step(`built for ${triple}`, () => link(units, angle, dawn, openxr));

fs.mkdirSync(outDir, { recursive: true });
if (targetOs === 'ios') {
  const app = step('bundled', () => bundleIos(bin));
  console.error(path.relative(process.cwd(), app));
  if (!options.device) process.exit(0);
  // the program on the device sees this shell's PORTH_ variables
  const env = { ...process.env, ...Object.fromEntries(Object.entries(process.env).filter(x => x[0].startsWith('PORTH_')).map(x => [ `DEVICECTL_CHILD_${x[0]}`, x[1] ])) };
  const devicectl = (...args) => spawnSync('xcrun', [ 'devicectl', 'device', ...args ], { stdio: 'inherit', env }).status;
  if (devicectl('install', 'app', '--device', options.device, app) !== 0) die('could not install on the device (it must be unlocked)');
  const id = spawnSync('plutil', [ '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(app, 'Info.plist') ], { encoding: 'utf8' }).stdout.trim();
  process.exit(devicectl('process', 'launch', '--console', '--terminate-existing', '--device', options.device, id, ...programArgs) ?? 1);
}
// a macOS app keeps the executable, the libraries and the page's files apart; elsewhere they share a directory
const app = options.app ? path.join(outDir, `${name}.app`) : null;
const inApp = dir => app ? path.join(app, 'Contents', dir) : outDir;
if (app) {
  fs.rmSync(app, { recursive: true, force: true });
  for (const dir of [ 'MacOS', 'Frameworks', 'Resources' ]) fs.mkdirSync(inApp(dir), { recursive: true });
}
if (options.assets) fs.cpSync(options.assets, inApp('Resources'), { recursive: true });
if (fs.existsSync(looseFonts)) fs.cpSync(looseFonts, inApp('Resources'), { recursive: true });
// files the script imported: it refers to them as /assets/<name>
if (fs.existsSync(importedAssets)) fs.cpSync(importedAssets, path.join(inApp('Resources'), 'assets'), { recursive: true });
for (const file of fs.readdirSync(bin)) {
  // a --debug or --symbols build's symbols go with it: PORTH_PROFILE and debuggers look for them beside the executable
  if (file.endsWith('.pdb') && !options.symbols) continue;
  const to = path.join(inApp(file.endsWith('.dylib') ? 'Frameworks' : 'MacOS'), file);
  // a new file, not new bytes in the old one: macOS kills a program whose executable changed under its cached signature
  fs.rmSync(to, { force: true });
  fs.copyFileSync(path.join(bin, file), to);
}
const exe = path.join(inApp('MacOS'), targetOs === 'windows' ? `${name}.exe` : name);
if (app) step('bundled', () => finishMacApp(app));
console.error(`${path.relative(process.cwd(), app ?? exe)} (${(fs.statSync(exe).size / 1e6).toFixed(1)}MB)`);

if (command === 'run') {
  const run = spawnSync(exe, programArgs, { stdio: 'inherit', cwd: path.dirname(entry) });
  process.exit(run.status ?? 1);
}
