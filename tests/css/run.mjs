// How close porth's drawing of a page's elements (litehtml, platform/porth_html.cpp) is to a browser's: each page in
// tests/css/pages is rendered by headless Edge (or Chrome) and by porth (tests/css/viewer.js) at 800x600, one CSS pixel
// per device pixel, and the two compared: every element's border box, and the pixels.
//
//   node tests/css/run.mjs [--build] [--at=ms] [page names...]
//
// writes tests/css/out/report.html (each page: the browser's, porth's, where they differ, the boxes that moved) and
// prints a line per page. --build builds the viewer first (it is built when missing); a change to porth's C only
// relinks it, in seconds. Animations are compared at --at milliseconds in (500 by default): the browser's paused
// there, porth's shown there (PORTH_ANIMATION_AT).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fetchStylesheet } from '../../bin/remote-sheets.js';
import { readableFonts } from '../../bin/web-font.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const pagesDir = path.join(here, 'pages'), outDir = path.join(here, 'out');
const viewer = path.join(root, 'dist', 'css-viewer', process.platform === 'win32' ? 'viewer.exe' : 'viewer');
const width = 800, height = 600;

const args = process.argv.slice(2);
const build = args.includes('--build');
const wanted = args.filter(x => !x.startsWith('--'));
const animationAt = Number(args.find(x => x.startsWith('--at='))?.slice(5) ?? 500);

// --- PNG and PPM

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = bytes => {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

// an image is { width, height, rgb: Uint8Array of width * height * 3 }
const encodePng = image => {
  const { width: w, height: h, rgb } = image;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rgb.subarray(y * w * 3, (y + 1) * w * 3).forEach((v, i) => { raw[y * (w * 3 + 1) + 1 + i] = v; });
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([ Buffer.from([ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a ]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)) ]);
};

// 8-bit RGB or RGBA, not interlaced: what a browser's screenshot is (alpha over white)
const decodePng = bytes => {
  let at = 8, w = 0, h = 0, type = 0;
  const data = [];
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at), kind = bytes.toString('latin1', at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (kind === 'IHDR') {
      w = body.readUInt32BE(0);
      h = body.readUInt32BE(4);
      type = body[9];
      if (body[8] !== 8 || (type !== 2 && type !== 6) || body[12] !== 0) throw new Error('an unexpected PNG');
    } else if (kind === 'IDAT') data.push(body);
    at += 12 + length;
  }
  const channels = type === 6 ? 4 : 3, stride = w * channels;
  const raw = zlib.inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0, b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[y * stride + x] = v & 0xff;
    }
  }
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const alpha = channels === 4 ? pixels[i * 4 + 3] / 255 : 1;
    for (let k = 0; k < 3; k++) rgb[i * 3 + k] = Math.round(pixels[i * channels + k] * alpha + 255 * (1 - alpha));
  }
  return { width: w, height: h, rgb };
};

const decodePpm = bytes => {
  const header = /^P6\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(bytes.toString('latin1', 0, 64));
  if (!header) throw new Error('not a PPM');
  const w = Number(header[1]), h = Number(header[2]);
  return { width: w, height: h, rgb: new Uint8Array(bytes.subarray(header[0].length, header[0].length + w * h * 3)) };
};

// --- the pages, each element given an id where it has none, so that both sides name the same elements

const instrument = html => {
  let n = 0;
  return html.replace(/(<body\b[^>]*>)([\s\S]*)(<\/body\s*>)/i, (_, open, body, close) => {
    const parts = body.split(/(<(?:style|script)\b[\s\S]*?<\/(?:style|script)\s*>)/i);
    const tagged = parts.map((part, i) => i % 2 ? part : part.replace(/<([a-zA-Z][\w-]*)(\s[^>]*?)?(\/?)>/g, (tag, name, attrs = '', slash) =>
      /\bid\s*=/.test(attrs) ? tag : `<${name} id="t${++n}"${attrs}${slash}>`));
    return open + tagged.join('') + close;
  });
};

// porth's copy of a page: a stylesheet it links from elsewhere (a web font's) fetched with its files and its fonts
// unpacked, as bin/porth.js has them in a build, and linked from beside the page
const forPorth = async html => {
  let out = html;
  for (const [ link ] of html.matchAll(/<link\b[^>]*>/gi)) {
    const href = /\bhref\s*=\s*(["'])([^"']*)\1/i.exec(link)?.[2];
    if (!href || !/\brel\s*=\s*["']?stylesheet/i.test(link) || !/^(https?:)?\/\//i.test(href)) continue;
    const dir = path.join(outDir, 'remote');
    const { css, from } = await fetchStylesheet(href, dir);
    const name = `${path.basename(from, '.css')}.porth.css`;
    const readable = readableFonts(css, url => fs.readFileSync(path.join(dir, url)), (file, bytes) => {
      fs.writeFileSync(path.join(dir, file), bytes);
      return file;
    });
    fs.writeFileSync(path.join(dir, name), readable.replace(/url\("([^"]+)"\)/g, (_, file) => `url("remote/${file}")`));
    out = out.replace(link, `<link rel="stylesheet" href="remote/${name}">`);
  }
  return out;
};

// --- the browser: Edge or Chrome, headless, driven over the DevTools protocol

const browserPath = () => {
  const candidates = process.platform === 'win32'
    ? [ 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe' ]
    : process.platform === 'darwin'
      ? [ '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' ]
      : [ '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge' ];
  const found = [ process.env.CSS_BROWSER, ...candidates ].find(x => x && fs.existsSync(x));
  if (!found) throw new Error('no Chrome or Edge found: name one with CSS_BROWSER');
  return found;
};

const openBrowser = async () => {
  const profile = path.join(outDir, 'browser-profile');
  fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true });
  const child = spawn(browserPath(), [ '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars', '--force-device-scale-factor=1', '--disable-extensions', '--mute-audio', 'about:blank' ], { stdio: 'ignore' });
  let port = null;
  for (let i = 0; i < 200 && !port; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n'); } catch {}
  }
  if (!port) throw new Error('the browser did not start');
  const socket = new WebSocket(`ws://127.0.0.1:${port[0].trim()}${port[1].trim()}`);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let next = 1;
  const pending = new Map(), waiters = [];
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const call = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result);
    } else {
      for (const waiter of waiters.splice(0)) if (!waiter(message)) waiters.push(waiter);
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const event = (method, sessionId) => new Promise(resolve => waiters.push(message => {
    if (message.method !== method || message.sessionId !== sessionId) return false;
    resolve(message.params);
    return true;
  }));
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  await page('Page.enable');
  await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  // the page's boxes as layout made them: transforms (and anything moving) off while they are measured
  const measure = `(() => {
    const still = document.createElement('style');
    still.textContent = '*, *::before, *::after { transform: none !important; translate: none !important; rotate: none !important; scale: none !important; transition: none !important; animation: none !important; }';
    document.head.appendChild(still);
    const boxes = {};
    for (const el of document.querySelectorAll('[id]')) {
      if (el.parentElement?.closest('svg')) continue;
      const r = el.getBoundingClientRect(), style = getComputedStyle(el);
      boxes[el.id] = { tag: el.localName, x: r.x, y: r.y, width: r.width, height: r.height, none: style.display === 'none' };
    }
    still.remove();
    return boxes;
  })()`;

  return {
    render: async file => {
      const load = async () => {
        const loaded = event('Page.loadEventFired', sessionId);
        await page('Page.navigate', { url: pathToFileURL(file).href });
        await loaded;
        await page('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))', awaitPromise: true });
      };
      // the boxes, with transforms and what moves off; then the page loaded again for its pixels, where taking that
      // style away would start transitions
      await load();
      const { result } = await page('Runtime.evaluate', { expression: measure, returnByValue: true });
      await load();
      // the page's toggles (a class added after it is shown, to start its transitions), then everything that moves
      // paused --at in
      await page('Runtime.evaluate', {
        expression: `(async () => {
          for (const meta of document.querySelectorAll('meta[name="porth-test-toggle"]')) {
            const [ selector, name ] = meta.content.split('|').map(x => x.trim());
            for (const el of document.querySelectorAll(selector)) el.classList.toggle(name);
          }
          for (const meta of document.querySelectorAll('meta[name="porth-test-scroll"]')) {
            const [ selector, to ] = meta.content.split('|').map(x => x.trim());
            for (const el of document.querySelectorAll(selector)) to === 'into' ? el.scrollIntoView() : el.scrollTop = Number(to);
          }
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          document.getAnimations().forEach(a => { a.pause(); a.currentTime = ${animationAt}; });
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        })()`,
        awaitPromise: true,
      });
      const shot = await page('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } });
      return { image: decodePng(Buffer.from(shot.data, 'base64')), boxes: result.value };
    },
    close: async () => {
      try { await send('Browser.close'); } catch {}
      socket.close();
      setTimeout(() => {
        if (process.platform === 'win32') spawnSync('taskkill', [ '/PID', String(child.pid), '/T', '/F' ], { stdio: 'ignore' });
        else child.kill();
      }, 2000).unref();
    },
  };
};

// --- porth

const renderPorth = (file, base) => {
  for (const ext of [ '.ppm', '.page', '.page.boxes' ]) fs.rmSync(base + ext, { force: true });
  const run = spawnSync(viewer, [], {
    cwd: outDir,
    env: { ...process.env, PORTH_CSS_PAGE: path.basename(file), PORTH_WINDOW_SIZE: `${width}x${height}`, PORTH_HIDDEN: '1', PORTH_DUMP: base + '.ppm', PORTH_DUMP_AT: '6', PORTH_PAGE_DUMP: base + '.page', PORTH_ANIMATION_AT: String(animationAt) },
    encoding: 'utf8',
    timeout: 60000,
  });
  if (!fs.existsSync(base + '.ppm')) throw new Error(`porth drew nothing for ${path.basename(file)}: ${run.stderr || run.error || `exit ${run.status}`}`);
  const boxes = {};
  if (fs.existsSync(base + '.page.boxes')) {
    for (const line of fs.readFileSync(base + '.page.boxes', 'utf8').split('\n')) {
      const m = /^\s*<([\w-]+)(?:#([^.\s>]+))?[^>]*> ([\d.-]+) ([\d.-]+) ([\d.-]+) x ([\d.-]+)( \(none\))?/.exec(line);
      if (m && m[2]) boxes[m[2]] = { tag: m[1], x: Number(m[3]), y: Number(m[4]), width: Number(m[5]), height: Number(m[6]), none: !!m[7] };
    }
  }
  return { image: decodePpm(fs.readFileSync(base + '.ppm')), boxes, stderr: run.stderr };
};

// --- comparing

// each image blurred over 3x3 first, so that edges a part of a pixel apart, and text drawn with other hinting, count
// less than a box out of place
const blur = ({ width: w, height: h, rgb }) => {
  const out = new Uint8Array(rgb.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) {
    let sum = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
      sum += rgb[(yy * w + xx) * 3 + k];
      n++;
    }
    out[(y * w + x) * 3 + k] = sum / n;
  }
  return out;
};

const comparePixels = (a, b) => {
  const blurredA = blur(a), blurredB = blur(b);
  const diff = { width: a.width, height: a.height, rgb: new Uint8Array(a.rgb.length) };
  let differing = 0;
  for (let i = 0; i < a.width * a.height; i++) {
    let d = 0;
    for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(blurredA[i * 3 + k] - blurredB[i * 3 + k]));
    const gray = (a.rgb[i * 3] + a.rgb[i * 3 + 1] + a.rgb[i * 3 + 2]) / 3;
    if (d > 24) {
      differing++;
      diff.rgb.set([ 230, 30, 60 ], i * 3);
    } else {
      const v = 200 + gray / 255 * 55;
      diff.rgb.set([ v, v, v ], i * 3);
    }
  }
  return { share: differing / (a.width * a.height), diff };
};

const compareBoxes = (browser, porth) => {
  const moved = [];
  for (const [ id, want ] of Object.entries(browser)) {
    const got = porth[id];
    if (want.none) continue;
    if (!got) {
      moved.push({ id, tag: want.tag, want, got: null, by: Infinity });
      continue;
    }
    const by = Math.max(Math.abs(got.x - want.x), Math.abs(got.y - want.y), Math.abs(got.width - want.width), Math.abs(got.height - want.height));
    if (by > 1.5) moved.push({ id, tag: want.tag, want, got, by });
  }
  return moved;
};

// --- the report

const escape = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const box = b => b ? `${b.x.toFixed(1)}, ${b.y.toFixed(1)} &nbsp;${b.width.toFixed(1)} × ${b.height.toFixed(1)}` : 'missing';

const report = results => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>porth CSS: browser vs porth</title>
<style>
  body { margin: 24px; font: 14px/1.4 system-ui, sans-serif; background: #f6f5f2; color: #222; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 32px 0 8px; display: flex; gap: 12px; align-items: baseline; }
  h2 small { font-weight: normal; color: #666; }
  .shots { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .shots figure { margin: 0; }
  .shots figcaption { font-size: 12px; color: #666; margin-bottom: 2px; }
  .shots img { width: 100%; display: block; border: 1px solid #ccc; image-rendering: pixelated; }
  table { border-collapse: collapse; margin-top: 8px; font: 12px ui-monospace, Consolas, monospace; }
  td, th { padding: 2px 10px 2px 0; text-align: left; }
  .bad { color: #b0203c; }
</style></head><body>
<h1>porth CSS: browser vs porth</h1>
<div>${new Date().toISOString()} · ${width}×${height} · red in the third image is where the two differ (after a 3×3 blur)</div>
${results.map(r => `
<h2>${escape(r.name)} <small>${(r.share * 100).toFixed(1)}% of pixels differ · ${r.moved.length} of ${r.count} boxes off by more than 1.5px</small></h2>
<div class="shots">
  <figure><figcaption>browser</figcaption><a href="${r.name}.browser.png"><img src="${r.name}.browser.png"></a></figure>
  <figure><figcaption>porth</figcaption><a href="${r.name}.porth.png"><img src="${r.name}.porth.png"></a></figure>
  <figure><figcaption>difference</figcaption><a href="${r.name}.diff.png"><img src="${r.name}.diff.png"></a></figure>
</div>
${r.moved.length ? `<table><tr><th>element</th><th>browser</th><th>porth</th></tr>${r.moved.map(m => `<tr><td>${escape(m.tag)}#${escape(m.id)}</td><td>${box(m.want)}</td><td class="bad">${box(m.got)}</td></tr>`).join('')}</table>` : ''}
`).join('')}
</body></html>`;

// --- the run

if (build || !fs.existsSync(viewer)) {
  console.log('building the viewer...');
  const made = spawnSync(process.execPath, [ path.join(root, 'bin', 'porth.js'), 'build', path.join(here, 'viewer.js'), '-o', path.dirname(viewer) ], { cwd: root, stdio: 'inherit' });
  if (made.status !== 0) process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
const pages = fs.readdirSync(pagesDir).filter(x => x.endsWith('.html')).map(x => x.slice(0, -5)).filter(x => wanted.length === 0 || wanted.includes(x)).sort();
for (const file of fs.readdirSync(pagesDir)) if (!file.endsWith('.html')) fs.copyFileSync(path.join(pagesDir, file), path.join(outDir, file));

const browser = await openBrowser();
const results = [];
try {
  for (const name of pages) {
    const file = path.join(outDir, `${name}.html`);
    fs.writeFileSync(file, instrument(fs.readFileSync(path.join(pagesDir, `${name}.html`), 'utf8')));
    const want = await browser.render(file);
    const native = path.join(outDir, `${name}.native.html`);
    fs.writeFileSync(native, await forPorth(fs.readFileSync(file, 'utf8')));
    const got = renderPorth(native, path.join(outDir, `${name}.porth`));
    const { share, diff } = comparePixels(want.image, got.image);
    const moved = compareBoxes(want.boxes, got.boxes);
    fs.writeFileSync(path.join(outDir, `${name}.browser.png`), encodePng(want.image));
    fs.writeFileSync(path.join(outDir, `${name}.porth.png`), encodePng(got.image));
    fs.writeFileSync(path.join(outDir, `${name}.diff.png`), encodePng(diff));
    const count = Object.values(want.boxes).filter(b => !b.none).length;
    results.push({ name, share, moved, count });
    console.log(`${name.padEnd(16)} ${(share * 100).toFixed(1).padStart(5)}% pixels differ, ${moved.length}/${count} boxes off${moved.length ? `: ${moved.slice(0, 4).map(m => `${m.tag}#${m.id}`).join(' ')}${moved.length > 4 ? ' ...' : ''}` : ''}`);
  }
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(outDir, 'report.html'), report(results));
console.log(`report: ${path.join(outDir, 'report.html')}`);
