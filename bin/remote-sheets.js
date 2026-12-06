// A stylesheet a page links from elsewhere (fonts.googleapis.com's, a CDN's), fetched at build time with the files
// its url()s name, so that a native build has them without a network. bin/porth.js puts what it fetches in the
// build as a page's other stylesheets and files; tests/css/run.mjs does the same for its viewer.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const hash = text => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);

// a remote file, kept in dir once fetched. The request names no browser: Google Fonts answers one with TrueType
// files, which porth reads, where it gives a browser WOFF2
const download = async (url, dir) => {
  const ext = path.extname(new URL(url).pathname).replace(/[^.\w]/g, '').slice(0, 8) || '.bin';
  const file = path.join(dir, hash(url) + ext);
  if (fs.existsSync(file)) return file;
  const response = await fetch(url, { headers: { 'user-agent': 'porth' } });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  return file;
};

/** The stylesheet at url and the files it names, fetched into dir (once): its text, with each url() naming its file
 * beside it, and the file it stands for there (`from`), to resolve those against. */
export const fetchStylesheet = async (url, dir) => {
  if (url.startsWith('//')) url = `https:${url}`;
  const sheet = await download(url, dir);
  const css = fs.readFileSync(sheet, 'utf8');
  let out = '', at = 0;
  for (const m of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) {
    if (/^(data:|#)/i.test(m[2])) continue;
    const file = await download(new URL(m[2], url).href, dir);
    out += `${css.slice(at, m.index)}url("${path.basename(file)}")`;
    at = m.index + m[0].length;
  }
  return { css: out + css.slice(at), from: sheet };
};
