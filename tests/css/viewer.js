// Shows one HTML page with porth's overlay (runtime/overlay.js, platform/porth_html.cpp), for tests/css/run.mjs to
// compare with a browser's rendering of it. The page is read at run time, so one build shows every page:
//
//   PORTH_CSS_PAGE=tests/css/out/box.html PORTH_WINDOW_SIZE=800x600 PORTH_HIDDEN=1 PORTH_DUMP=box.ppm PORTH_DUMP_AT=8 \
//     PORTH_PAGE_DUMP=box.page ./viewer
//
// Its head's stylesheets (<style>, and <link rel=stylesheet> to a local file) become style elements, as a build from an
// index.html makes them; its body's attributes and markup are set as they are. A WebGL canvas cleared white fills the
// window under the page, as a browser's white canvas is under a page without a background: kept out of the page, where
// it would be a hole in it (the overlay shows the window's canvas where it is in the page). A
// <meta name="porth-test-toggle" content="selector | class"> toggles the class on what the selector finds two frames
// in, after the page was shown: what its transitions start from. A <meta name="porth-test-scroll" content="selector |
// top"> scrolls what the selector finds to there then, or into view for "selector | into".
const file = process.env.PORTH_CSS_PAGE;
if (!file) throw new Error('PORTH_CSS_PAGE names no page');

const attribute = (attrs, name) => new RegExp(`\\b${name}\\s*=\\s*(["'])([^"']*)\\1`, 'i').exec(attrs)?.[2] ?? null;
const directory = file.replace(/[^/\\]*$/, '');

const show = async () => {
  const html = (await (await fetch(file)).text()).replace(/<!--[\s\S]*?-->/g, '');
  const head = /<head\b[^>]*>([\s\S]*?)<\/head\s*>/i.exec(html)?.[1] ?? '';
  for (const m of head.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>|<link\b([^>]*)>/gi)) {
    let css = m[1];
    if (css === undefined) {
      const href = /\brel\s*=\s*["']?stylesheet/i.test(m[2]) ? attribute(m[2], 'href') : null;
      if (!href || /^[a-z]+:/i.test(href)) continue;
      const got = await fetch(directory + href);
      if (!got.ok) continue;
      css = await got.text();
    }
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
  }
  const toggles = [ ...head.matchAll(/<meta\b[^>]*\bname\s*=\s*["']porth-test-toggle["'][^>]*>/gi) ].map(m => (attribute(m[0], 'content') ?? '').split('|').map(x => x.trim()));
  const scrolls = [ ...head.matchAll(/<meta\b[^>]*\bname\s*=\s*["']porth-test-scroll["'][^>]*>/gi) ].map(m => (attribute(m[0], 'content') ?? '').split('|').map(x => x.trim()));
  const rootAttributes = /<html\b([^>]*)>/i.exec(html)?.[1] ?? '';
  for (const m of rootAttributes.matchAll(/([\w-]+)\s*=\s*(["'])([^"']*)\2/g)) document.documentElement.setAttribute(m[1], m[3]);
  const body = /<body\b([^>]*)>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(html);
  for (const m of (body?.[1] ?? '').matchAll(/([\w-]+)\s*=\s*(["'])([^"']*)\2/g)) document.body.setAttribute(m[1], m[3]);
  document.body.innerHTML = (body?.[2] ?? '').replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');

  const canvas = document.createElement('canvas');
  canvas.width = innerWidth * devicePixelRatio;
  canvas.height = innerHeight * devicePixelRatio;
  const gl = canvas.getContext('webgl2');
  let frames = 0;
  const frame = () => {
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (++frames === 2) {
      for (const [ selector, name ] of toggles) for (const el of document.querySelectorAll(selector)) el.classList.toggle(name);
      for (const [ selector, to ] of scrolls) for (const el of document.querySelectorAll(selector)) to === 'into' ? el.scrollIntoView() : el.scrollTop = Number(to);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};

show().catch(err => {
  console.error(`viewer: ${err?.stack ?? err}`);
  process.exit(1);
});
