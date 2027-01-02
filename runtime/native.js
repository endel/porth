// the platform layer's JS face: platform/porth.c does the work, built per target by zig
Porffor.c`
#include "porth.h"
#include "porth_html.h"

// porffor may type a local as f64 or jsval: read either as a number
static inline f64 pw_f64(f64 x) { return x; }
#define NUM(x) _Generic((x), jsval: porf_jv_val, default: pw_f64)(x)

// typed array data: dataPtr at +4 is buffer + 4 + byteOffset, buffer bytes start 8 in
#define PW_VIEW(v) ((void *)(MEM + *(u32 *)(MEM + porf_jv_ptr(v) + 4) + 4))
#define PW_ARRAYBUFFER(v) ((void *)(MEM + porf_jv_ptr(v) + 8))

// js string -> malloc'd utf-8
static char *pw_cstr(jsval v) {
  const u32 ptr = porf_jv_ptr(v), n = *(u32 *)(MEM + ptr);
  if (porf_jv_type(v) == 195) {
    // a byte string is Latin-1: a byte past ASCII is a character of its own, two bytes of utf-8
    const u8 *b = (const u8 *)(MEM + ptr + 4);
    char *out = malloc((size_t)n * 2 + 1), *o = out;
    for (u32 i = 0; i < n; i++) {
      if (b[i] < 0x80) *o++ = (char)b[i];
        else { *o++ = (char)(0xc0 | b[i] >> 6); *o++ = (char)(0x80 | (b[i] & 63)); }
    }
    *o = 0;
    return out;
  }
  const u16 *w = (const u16 *)(MEM + ptr + 4);
  char *out = malloc((size_t)n * 3 + 1), *o = out;
  for (u32 i = 0; i < n; i++) {
    u32 c = w[i];
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < n && (w[i + 1] & 0xfc00) == 0xdc00) c = 0x10000 + ((c - 0xd800) << 10) + (w[++i] - 0xdc00);
    if (c < 0x80) *o++ = (char)c;
      else if (c < 0x800) { *o++ = (char)(0xc0 | c >> 6); *o++ = (char)(0x80 | (c & 63)); }
      else if (c < 0x10000) { *o++ = (char)(0xe0 | c >> 12); *o++ = (char)(0x80 | (c >> 6 & 63)); *o++ = (char)(0x80 | (c & 63)); }
      else { *o++ = (char)(0xf0 | c >> 18); *o++ = (char)(0x80 | (c >> 12 & 63)); *o++ = (char)(0x80 | (c >> 6 & 63)); *o++ = (char)(0x80 | (c & 63)); }
  }
  *o = 0;
  return out;
}

// utf-8 -> js string: a byte string where every character fits one (Latin-1), utf-16 otherwise
static jsval pw_str(const char *s) {
  if (!s) s = "";
  const u8 *b = (const u8 *)s;
  const u32 n = (u32)strlen(s);
  u32 units = 0;
  int ascii = 1, wide = 0;
  for (u32 i = 0; i < n; i++) {
    if (b[i] >= 0x80) ascii = 0;
    if (b[i] >= 0xc4) wide = 1;
    if ((b[i] & 0xc0) != 0x80) units += b[i] >= 0xf0 ? 2 : 1;
  }
  if (ascii) return porf_bstr_of(s, n);
  const u32 out = wide ? porf_alloc(4 + units * 2, 67) : porf_bstr_new(units);
  *(u32 *)(MEM + out) = units;
  u32 at = 0;
  for (u32 i = 0; i < n;) {
    u32 c = b[i++];
    const int more = c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : c >= 0xc0 ? 1 : 0;
    if (more) c &= 0x3f >> more;
    for (int k = 0; k < more && i < n && (b[i] & 0xc0) == 0x80; k++) c = c << 6 | (b[i++] & 63);
    if (at + (c >= 0x10000 ? 2 : 1) > units) break; // malformed: a continuation byte with nothing to continue
    if (!wide) { MEM[out + 4 + at++] = (u8)c; continue; }
    u16 *w = (u16 *)(MEM + out + 4);
    if (c >= 0x10000) { c -= 0x10000; w[at++] = (u16)(0xd800 | c >> 10); w[at++] = (u16)(0xdc00 | (c & 0x3ff)); }
      else w[at++] = (u16)c;
  }
  return porf_box((f64)out, wide ? 67 : 195);
}
`;

// the page's thread's CPU time in ms (PORTH_BENCH's script cpu)
export const threadTime = () => {
  let out = 0;
  Porffor.c`${out} = porth_thread_time();`;
  return out;
};

export const glBackdrop = on => {
  const flag = on ? 1 : 0;
  Porffor.c`porth_gl_backdrop((int)NUM(${flag}));`;
};

export const screenScale = () => {
  let out = 1;
  Porffor.c`${out} = porth_screen_scale();`;
  return out;
};

export const canvasBox = (x, y, w, h) => {
  Porffor.c`porth_canvas_box(NUM(${x}), NUM(${y}), NUM(${w}), NUM(${h}));`;
};
export const openPageWindow = (title, width, height) => {
  let ok = 0;
  Porffor.c`{ char *t = pw_cstr(${title}); ${ok} = porth_page_open(t, NUM(${width}), NUM(${height})); free(t); }`;
  return ok === 1;
};
export const closePageWindow = () => {
  Porffor.c`porth_page_close();`;
};

export const openWindow = (title, width, height, antialias) => {
  const aa = antialias ? 1 : 0;
  let ok = 0;
  Porffor.c`{ char *t = pw_cstr(${title}); ${ok} = porth_open(t, NUM(${width}), NUM(${height}), (int)NUM(${aa})); free(t); }`;
  return ok === 1;
};

// 0 closed, 1 open, 2 open and resized since the last pump
export const pump = () => {
  let out = 0;
  Porffor.c`${out} = porth_pump();`;
  return out;
};

export const windowSize = () => {
  let w = 0, h = 0, scale = 1;
  Porffor.c`${w} = porth_width(); ${h} = porth_height(); ${scale} = porth_scale();`;
  return { width: w, height: h, scale };
};

export const onScreen = () => {
  let out = 0;
  Porffor.c`${out} = porth_on_screen();`;
  return out === 1;
};

export const hasFocus = () => {
  let out = 0;
  Porffor.c`${out} = porth_has_focus();`;
  return out === 1;
};

export const maxFps = () => {
  let out = 60;
  Porffor.c`${out} = porth_max_fps();`;
  return out;
};

export const setVsync = on => {
  const flag = on ? 1 : 0;
  Porffor.c`porth_vsync((int)NUM(${flag}));`;
};

/** The size of the canvas the window shows: where it isn't the window's, the canvas is scaled to fill it. */
export const canvasSize = (width, height) => {
  Porffor.c`porth_canvas_size(NUM(${width}), NUM(${height}));`;
};

/** Insets clear of notches and system bars, in CSS pixels: top, right, bottom, left. */
export const safeArea = () => {
  const out = new Float64Array(4);
  Porffor.c`porth_safe_area((double *)PW_VIEW(${out}));`;
  return out;
};

/** Fingers the screen follows at once: 0 without a touch screen. */
export const touchPoints = () => {
  let out = 0;
  Porffor.c`${out} = porth_touch_points();`;
  return out;
};

/** Whether this device is pointed at with a finger first. */
export const touchPrimary = () => {
  let out = 0;
  Porffor.c`${out} = porth_touch_primary();`;
  return out === 1;
};

export const present = () => {
  Porffor.c`porth_present();`;
};

/** Draw and clear calls made so far. */
export const drawCount = () => {
  let out = 0;
  Porffor.c`${out} = porth_draws;`;
  return out;
};

export const dumpFrame = path => {
  Porffor.c`{ char *p = pw_cstr(${path}); porth_dump(p); free(p); }`;
};

export const eventCount = () => {
  let out = 0;
  Porffor.c`${out} = porth_event_count();`;
  return out;
};

// event i into out: type, button, x, y, key, repeat, mods, dx, dy
export const readEvent = (at, out) => {
  Porffor.c`memcpy(PW_VIEW(${out}), porth_event_at((int)NUM(${at})), PORTH_EVENT_FIELDS * sizeof(double));`;
};

export const eventChars = at => {
  let out;
  Porffor.c`${out} = pw_str(porth_event_at((int)NUM(${at}))->chars);`;
  return out;
};

// DOM KeyboardEvent.code of key event i
export const eventCode = at => {
  let out;
  Porffor.c`${out} = pw_str(porth_event_at((int)NUM(${at}))->code);`;
  return out;
};

// false when the window cannot
export const setPointerLock = on => {
  const flag = on ? 1 : 0;
  let ok = 0;
  Porffor.c`${ok} = porth_pointer_lock((int)NUM(${flag}));`;
  return ok === 1;
};

// false when the window cannot
/** Has typed text reported (events of type 11) or not: a phone's keyboard shows while it is. */
export const setTextInput = on => {
  const flag = on ? 1 : 0;
  Porffor.c`porth_text_input((int)NUM(${flag}));`;
};

export const setFullscreen = on => {
  const flag = on ? 1 : 0;
  let ok = 0;
  Porffor.c`${ok} = porth_fullscreen((int)NUM(${flag}));`;
  return ok === 1;
};

// a CSS cursor keyword: the system's cursor for it, the arrow when it has none
export const setCursor = keyword => {
  Porffor.c`{ char *k = pw_cstr(${keyword}); porth_cursor(k); free(k); }`;
};

// --- the page's HTML and CSS over the canvas: platform/porth_html.cpp, runtime/overlay.js

/** Lays out and paints the document: whether anything shows. */
export const htmlRender = (html, width, height, scale) => {
  let out = 0;
  Porffor.c`{ char *h = pw_cstr(${html}); ${out} = porth_html_render(h, NUM(${width}), NUM(${height}), NUM(${scale})); free(h); }`;
  return out === 1;
};

/** Registers the @font-face rules in CSS text, each once, for the page's text and the canvases'. */
export const fontFaces = css => {
  Porffor.c`{ char *s = pw_cstr(${css}); porth_font_faces(s); free(s); }`;
};

/** Makes the content of the element numbered id (data-porth) again from its markup: whether it could (the page is
 * written whole when not). Laid out at the next htmlUpdate. */
export const htmlPatch = (id, inner) => {
  let out = 0;
  Porffor.c`{ char *h = pw_cstr(${inner}); ${out} = porth_html_patch((int)NUM(${id}), h); free(h); }`;
  return out === 1;
};

/** Sets the style attribute of the element numbered id, its styles computed again in place: whether it could (the page
 * is written whole when not). Laid out at the next htmlUpdate. */
export const htmlStyle = (id, text) => {
  let out = 0;
  Porffor.c`{ char *s = pw_cstr(${text}); ${out} = porth_html_style((int)NUM(${id}), s); free(s); }`;
  return out === 1;
};

/** Lays out the document again where parts were made again or the size changed, and paints it where it changed, with
 * the canvases in it drawn on since (an Int32Array of their ids): whether anything shows. */
export const htmlUpdate = (width, height, scale, canvases) => {
  let out = 0;
  const count = canvases.length;
  Porffor.c`${out} = porth_html_update(NUM(${width}), NUM(${height}), NUM(${scale}), (const int *)PW_VIEW(${canvases}), (int)NUM(${count}));`;
  return out === 1;
};

/** Paints the laid-out document again, or where its animations moved and the canvases in it, if they were drawn on: whether anything shows. */
export const htmlRepaint = canvases => {
  let out = 0;
  const count = canvases.length;
  Porffor.c`${out} = porth_html_repaint((const int *)PW_VIEW(${canvases}), (int)NUM(${count}));`;
  return out === 1;
};

/** A data: URL kept for the page as porth-data:id, which the overlay writes in its place: not the URL's text in the
 * page each frame. */
export const htmlData = (id, url) => {
  Porffor.c`{ char *u = pw_cstr(${url}); porth_html_data((int)NUM(${id}), u); free(u); }`;
};

/** Sets the frame's values of what animates or is in a transition: whether any changed (paint again then). */
export const htmlTick = () => {
  let out = 0;
  Porffor.c`${out} = porth_html_tick();`;
  return out === 1;
};

/** An element's border box as the page was last laid out, its borders, then what it holds (its scrollWidth and
 * scrollHeight): [x, y, width, height, left, top, right, bottom, holdsWidth, holdsHeight] in CSS pixels, or null when it
 * was not laid out. */
export const htmlBox = id => {
  const out = new Float64Array(10);
  let found = 0;
  Porffor.c`${found} = porth_html_box((int)NUM(${id}), (double *)PW_VIEW(${out}));`;
  return found === 1 ? out : null;
};

/** Scrolls an element of the page to (x, y) CSS pixels: shown by the next htmlUpdate. */
export const htmlScroll = (id, x, y) => {
  Porffor.c`porth_html_scroll((int)NUM(${id}), NUM(${x}), NUM(${y}));`;
};

/** An element's computed sizes as laid out (porth_html_computed), or null. */
export const htmlComputed = id => {
  const out = new Float64Array(17);
  let found = 0;
  Porffor.c`${found} = porth_html_computed((int)NUM(${id}), (double *)PW_VIEW(${out}));`;
  return found === 1 ? out : null;
};

/** How long the element's transition of a CSS property lasts with its delay, in seconds: 0 when none covers it. */
export const htmlTransition = (id, property) => {
  let out = 0;
  Porffor.c`{ char *p = pw_cstr(${property}); ${out} = porth_html_transition((int)NUM(${id}), p); free(p); }`;
  return out;
};

/** Paints again only where the canvases in the page are: whether it did. */
export const htmlRepaintCanvases = canvases => {
  let out = 0;
  const count = canvases.length;
  Porffor.c`${out} = porth_html_repaint_canvases((const int *)PW_VIEW(${canvases}), (int)NUM(${count}));`;
  return out === 1;
};

/** The element under a point: its number times two, plus one when a :hover changed (0 or 1: none). */
export const htmlHit = (x, y) => {
  let out = 0;
  Porffor.c`{ int repaint = 0; const int id = porth_html_hit(NUM(${x}), NUM(${y}), &repaint); ${out} = id * 2 + repaint; }`;
  return out;
};


/** The CSS cursor of the element last under the pointer. */
export const htmlCursor = () => {
  let out;
  Porffor.c`${out} = pw_str(porth_html_cursor());`;
  return out;
};

/** The overlay's pixels to the texture the window shows over the canvas. */
export const overlayUpdate = () => {
  Porffor.c`porth_overlay_update();`;
};

export const isFullscreen = () => {
  let out = 0;
  Porffor.c`${out} = porth_is_fullscreen();`;
  return out === 1;
};

export const startGamepads = () => {
  Porffor.c`porth_gamepads_start();`;
};

// every gamepad slot into out, laid out as platform/porth.h says
export const readGamepads = out => {
  Porffor.c`porth_gamepads_read((double *)PW_VIEW(${out}));`;
};

export const gamepadId = slot => {
  let out;
  Porffor.c`${out} = pw_str(porth_gamepad_id((int)NUM(${slot})));`;
  return out;
};

export const gamepadRumble = (slot, strong, weak, ms) => {
  Porffor.c`porth_gamepad_rumble((int)NUM(${slot}), NUM(${strong}), NUM(${weak}), NUM(${ms}));`;
};

// decoded rgba8 pixels of an image file, or null
export const decodeImage = path => {
  let ok = 0, w = 0, h = 0;
  Porffor.c`{ char *p = pw_cstr(${path}); ${ok} = porth_decode(p); free(p); ${w} = porth_image_width(); ${h} = porth_image_height(); }`;
  if (ok !== 1) return null;
  const pixels = new Uint8Array(w * h * 4);
  Porffor.c`memcpy(PW_VIEW(${pixels}), porth_image_pixels(), (size_t)NUM(${w}) * (size_t)NUM(${h}) * 4);`;
  return { width: w, height: h, pixels };
};

// decoded rgba8 pixels of encoded image bytes (png, jpeg...), or null
export const decodeImageBytes = bytes => {
  const size = bytes.byteLength;
  let ok = 0, w = 0, h = 0;
  Porffor.c`${ok} = porth_decode_memory((const uint8_t *)PW_VIEW(${bytes}), (size_t)NUM(${size})); ${w} = porth_image_width(); ${h} = porth_image_height();`;
  if (ok !== 1) return null;
  const pixels = new Uint8Array(w * h * 4);
  Porffor.c`memcpy(PW_VIEW(${pixels}), porth_image_pixels(), (size_t)NUM(${w}) * (size_t)NUM(${h}) * 4);`;
  return { width: w, height: h, pixels };
};

/** A PNG of w x h straight RGBA pixels as a data: URL, or 'data:,' when it could not be made. */
export const pngUrl = (pixels, w, h) => {
  let size = 0, out = 'data:,';
  Porffor.c`${size} = (f64)porth_encode_png((const uint8_t *)PW_VIEW(${pixels}), (int)NUM(${w}), (int)NUM(${h}));`;
  if (size > 0) Porffor.c`${out} = pw_str(porth_encoded_png_url());`;
  return out;
};

/** A PNG of w x h straight RGBA pixels, or null. */
export const encodePng = (pixels, w, h) => {
  let size = 0;
  Porffor.c`${size} = (f64)porth_encode_png((const uint8_t *)PW_VIEW(${pixels}), (int)NUM(${w}), (int)NUM(${h}));`;
  if (size === 0) return null;
  const out = new Uint8Array(size);
  Porffor.c`memcpy(PW_VIEW(${out}), porth_encoded_png(), (size_t)NUM(${size}));`;
  return out;
};

// directory of the executable, with a trailing separator
export const basePath = () => {
  let out;
  Porffor.c`${out} = pw_str(porth_base_path());`;
  return out;
};

// a file's bytes, or null
export const readFile = path => {
  let size = -1;
  Porffor.c`{ char *p = pw_cstr(${path}); size_t n = 0; if (porth_read_file(p, &n)) ${size} = (f64)n; free(p); }`;
  if (size < 0) return null;
  const bytes = new Uint8Array(size);
  // the platform keeps the last file read until the next one
  Porffor.c`{ char *p = pw_cstr(${path}); size_t n = 0; const uint8_t *data = porth_read_file(p, &n); if (data) memcpy(PW_VIEW(${bytes}), data, n < (size_t)NUM(${size}) ? n : (size_t)NUM(${size})); free(p); }`;
  return bytes;
};

// where saved data goes, with a trailing separator; '' when the system has nowhere
export const dataPath = () => {
  let out;
  Porffor.c`${out} = pw_str(porth_data_path());`;
  return out;
};

// replaces the file in one step; false when it could not be written
export const writeFile = (path, bytes) => {
  const size = bytes.byteLength;
  let ok = 0;
  Porffor.c`{ char *p = pw_cstr(${path}); ${ok} = porth_write_file(p, (const uint8_t *)PW_VIEW(${bytes}), (size_t)NUM(${size})); free(p); }`;
  return ok === 1;
};

export const randomFill = bytes => {
  const size = bytes.byteLength;
  Porffor.c`porth_random(PW_VIEW(${bytes}), (size_t)NUM(${size}));`;
};

// --- tcp: see platform/porth_net.zig

// secure: under TLS, with the host as the name its certificate must carry
export const tcpConnect = (host, port, secure) => {
  const flag = secure ? 1 : 0;
  let out = -1;
  Porffor.c`{ char *h = pw_cstr(${host}); ${out} = porth_tcp_connect(h, (int)NUM(${port}), (int)NUM(${flag})); free(h); }`;
  return out;
};

// bytes accepted from view[offset..], 0 when the socket is full, -1 on error
export const tcpSend = (handle, view, offset) => {
  const size = view.byteLength - offset;
  let out = 0;
  Porffor.c`${out} = (f64)porth_tcp_send((int)NUM(${handle}), (const uint8_t *)PW_VIEW(${view}) + (size_t)NUM(${offset}), (size_t)NUM(${size}));`;
  return out;
};

// bytes read into view, 0 when none wait, -1 once closed
export const tcpRecv = (handle, view) => {
  const capacity = view.byteLength;
  let out = 0;
  Porffor.c`${out} = (f64)porth_tcp_recv((int)NUM(${handle}), (uint8_t *)PW_VIEW(${view}), (size_t)NUM(${capacity}));`;
  return out;
};

export const tcpClose = handle => {
  Porffor.c`porth_tcp_close((int)NUM(${handle}));`;
};

// --- gzip, zlib and raw deflate: see platform/porth_flate.zig

// format: 0 raw deflate, 1 zlib, 2 gzip
export const flateOpen = (format, inflating) => {
  const flag = inflating ? 1 : 0;
  let out = -1;
  Porffor.c`${out} = porth_flate_open((int)NUM(${format}), (int)NUM(${flag}));`;
  return out;
};

// bytes used from view[offset..], -1 when they aren't valid
export const flateWrite = (handle, view, offset) => {
  const size = view.byteLength - offset;
  let out = 0;
  Porffor.c`${out} = (f64)porth_flate_write((int)NUM(${handle}), (const uint8_t *)PW_VIEW(${view}) + (size_t)NUM(${offset}), (size_t)NUM(${size}));`;
  return out;
};

// false when the compressed data isn't whole
export const flateFinish = handle => {
  let out = 0;
  Porffor.c`${out} = porth_flate_finish((int)NUM(${handle}));`;
  return out === 0;
};

// what waits, null when nothing does
export const flateTake = handle => {
  let size = 0;
  Porffor.c`${size} = (f64)porth_flate_waiting((int)NUM(${handle}));`;
  if (size === 0) return null;
  const bytes = new Uint8Array(size);
  Porffor.c`porth_flate_take((int)NUM(${handle}), (uint8_t *)PW_VIEW(${bytes}));`;
  return bytes;
};

export const flateClose = handle => {
  Porffor.c`porth_flate_close((int)NUM(${handle}));`;
};

// --- webtransport: see platform/porth_wt.zig

// headers: name, NUL, value, NUL... as bytes; hashes: 32-byte certificate fingerprints, end to end;
// bidiStreams, uniStreams: how many of each the server is expected to have open at once (0 for the default)
export const wtConnect = (host, port, path, headers, hashes, bidiStreams, uniStreams) => {
  const headersSize = headers.byteLength, hashCount = hashes.byteLength / 32;
  let out = -1;
  Porffor.c`{ char *h = pw_cstr(${host}), *p = pw_cstr(${path}); ${out} = porth_wt_connect(h, (int)NUM(${port}), p, (const uint8_t *)PW_VIEW(${headers}), (size_t)NUM(${headersSize}), (const uint8_t *)PW_VIEW(${hashes}), (size_t)NUM(${hashCount}), (int)NUM(${bidiStreams}), (int)NUM(${uniStreams})); free(h); free(p); }`;
  return out;
};

// the next record's size in view, 0 for none, minus the size it needs when view is too small
export const wtPoll = (handle, view) => {
  const capacity = view.byteLength;
  let out = 0;
  Porffor.c`${out} = (f64)porth_wt_poll((int)NUM(${handle}), (uint8_t *)PW_VIEW(${view}), (size_t)NUM(${capacity}));`;
  return out;
};

export const wtOpen = (handle, bidirectional) => {
  const flag = bidirectional ? 1 : 0;
  let out = -1;
  Porffor.c`${out} = porth_wt_open((int)NUM(${handle}), (int)NUM(${flag}));`;
  return out;
};

// bytes taken from view[offset..], 0 while flow control has no room, -1 once the stream is gone
export const wtSend = (handle, stream, view, offset) => {
  const size = view.byteLength - offset;
  let out = 0;
  Porffor.c`${out} = (f64)porth_wt_send((int)NUM(${handle}), NUM(${stream}), (const uint8_t *)PW_VIEW(${view}) + (size_t)NUM(${offset}), (size_t)NUM(${size}));`;
  return out;
};

// how: 0 finish, 1 reset with code, 2 ask the peer to stop sending
export const wtEnd = (handle, stream, how, code) => {
  Porffor.c`porth_wt_end((int)NUM(${handle}), NUM(${stream}), (int)NUM(${how}), NUM(${code}));`;
};

export const wtDatagram = (handle, view) => {
  const size = view.byteLength;
  let out = -1;
  Porffor.c`${out} = porth_wt_datagram((int)NUM(${handle}), (const uint8_t *)PW_VIEW(${view}), (size_t)NUM(${size}));`;
  return out;
};

export const wtMaxDatagram = handle => {
  let out = 0;
  Porffor.c`${out} = porth_wt_max_datagram((int)NUM(${handle}));`;
  return out;
};

export const wtDatagramOption = (handle, which, value) => {
  Porffor.c`porth_wt_datagram_option((int)NUM(${handle}), (int)NUM(${which}), NUM(${value}));`;
};

export const wtExport = (handle, label, context, out) => {
  const labelSize = label.byteLength, contextSize = context.byteLength, size = out.byteLength;
  let ok = -1;
  Porffor.c`${ok} = porth_wt_export((int)NUM(${handle}), (const uint8_t *)PW_VIEW(${label}), (size_t)NUM(${labelSize}), (const uint8_t *)PW_VIEW(${context}), (size_t)NUM(${contextSize}), (uint8_t *)PW_VIEW(${out}), (size_t)NUM(${size}));`;
  return ok === 0;
};

// out: a Float64Array of 11
export const wtStats = (handle, out) => {
  let ok = -1;
  Porffor.c`${ok} = porth_wt_stats((int)NUM(${handle}), (double *)PW_VIEW(${out}));`;
  return ok === 0;
};

export const wtStreamStats = (handle, stream, sending, out) => {
  const flag = sending ? 1 : 0;
  let ok = -1;
  Porffor.c`${ok} = porth_wt_stream_stats((int)NUM(${handle}), NUM(${stream}), (int)NUM(${flag}), (double *)PW_VIEW(${out}));`;
  return ok === 0;
};

export const wtClose = (handle, code, reason) => {
  const size = reason.byteLength;
  Porffor.c`porth_wt_close((int)NUM(${handle}), NUM(${code}), (const uint8_t *)PW_VIEW(${reason}), (size_t)NUM(${size}));`;
};

export const wtDestroy = handle => {
  Porffor.c`porth_wt_destroy((int)NUM(${handle}));`;
};

// where porffor's heap arena was mapped (its collector's pointer test assumes the address it asked for)
export const arenaBase = () => {
  let out = 0;
  Porffor.c`${out} = (f64)(uintptr_t)MEM;`;
  return out;
};

// --- audio: see platform/porth_audio.c

Porffor.c`#include "porth_audio.h"`;

export const audioOpen = () => {
  let out = 0;
  Porffor.c`${out} = porth_audio_open();`;
  return out === 1;
};

export const audioRate = () => {
  let out = 0;
  Porffor.c`${out} = porth_audio_rate();`;
  return out;
};

export const audioTime = () => {
  let out = 0;
  Porffor.c`${out} = porth_audio_time();`;
  return out;
};

export const audioSuspend = on => {
  const flag = on ? 1 : 0;
  Porffor.c`porth_audio_suspend((int)NUM(${flag}));`;
};

// a buffer id for encoded bytes (ogg vorbis, mp3, wav), 0 when they are none of those
export const audioDecode = bytes => {
  const size = bytes.byteLength;
  let out = 0;
  Porffor.c`${out} = porth_audio_buffer_decode((const uint8_t *)PW_VIEW(${bytes}), (size_t)NUM(${size}));`;
  return out;
};

export const audioBufferCreate = (channels, frames, rate) => {
  let out = 0;
  Porffor.c`${out} = porth_audio_buffer_create((int)NUM(${channels}), (int)NUM(${frames}), NUM(${rate}));`;
  return out;
};

export const audioBufferInfo = buffer => {
  let channels = 0, frames = 0, rate = 0;
  Porffor.c`${channels} = porth_audio_buffer_channels((int)NUM(${buffer})); ${frames} = porth_audio_buffer_frames((int)NUM(${buffer})); ${rate} = porth_audio_buffer_rate((int)NUM(${buffer}));`;
  return { channels, frames, rate };
};

export const audioBufferRead = (buffer, channel, samples) => {
  const frames = samples.length;
  Porffor.c`porth_audio_buffer_read((int)NUM(${buffer}), (int)NUM(${channel}), (float *)PW_VIEW(${samples}), (int)NUM(${frames}));`;
};

export const audioBufferWrite = (buffer, channel, samples) => {
  const frames = samples.length;
  Porffor.c`porth_audio_buffer_write((int)NUM(${buffer}), (int)NUM(${channel}), (const float *)PW_VIEW(${samples}), (int)NUM(${frames}));`;
};

// kind: see PORTH_NODE_* in platform/porth_audio.h
export const audioNode = kind => {
  let out = 0;
  Porffor.c`${out} = porth_audio_node((int)NUM(${kind}));`;
  return out;
};

export const audioConnect = (from, to) => {
  Porffor.c`porth_audio_connect((int)NUM(${from}), (int)NUM(${to}));`;
};

export const audioDisconnect = (from, to) => {
  Porffor.c`porth_audio_disconnect((int)NUM(${from}), (int)NUM(${to}));`;
};

export const audioParam = (node, slot, op, value, when, extra) => {
  Porffor.c`porth_audio_param((int)NUM(${node}), (int)NUM(${slot}), (int)NUM(${op}), NUM(${value}), NUM(${when}), NUM(${extra}));`;
};

export const audioParamValue = (node, slot) => {
  let out = 0;
  Porffor.c`${out} = porth_audio_param_value((int)NUM(${node}), (int)NUM(${slot}));`;
  return out;
};

// what a node is set to apart from its params: see porth_audio_setting
export const audioSetting = (node, slot, value) => {
  Porffor.c`porth_audio_setting((int)NUM(${node}), (int)NUM(${slot}), NUM(${value}));`;
};

// a wave shaper's curve, a Float32Array; null for none
export const audioCurve = (node, curve) => {
  if (curve === null) {
    Porffor.c`porth_audio_curve((int)NUM(${node}), NULL, 0);`;
    return;
  }
  const count = curve.length;
  Porffor.c`porth_audio_curve((int)NUM(${node}), (const float *)PW_VIEW(${curve}), (int)NUM(${count}));`;
};

// a biquad's b0 b1 b2 a1 a2 into out, a Float64Array of 5
export const audioBiquad = (type, frequency, detune, q, gain, out) => {
  Porffor.c`porth_audio_biquad((int)NUM(${type}), NUM(${frequency}), NUM(${detune}), NUM(${q}), NUM(${gain}), (double *)PW_VIEW(${out}));`;
};

// an analyser's newest samples into out, a Float32Array
export const audioAnalyserSamples = (node, out) => {
  const count = out.length;
  Porffor.c`porth_audio_analyser_samples((int)NUM(${node}), (float *)PW_VIEW(${out}), (int)NUM(${count}));`;
};

// the magnitudes of its newest `size` samples' spectrum into out, a Float32Array of size / 2
export const audioAnalyserSpectrum = (node, size, out) => {
  Porffor.c`porth_audio_analyser_spectrum((int)NUM(${node}), (int)NUM(${size}), (float *)PW_VIEW(${out}));`;
};

export const audioSourceBuffer = (node, buffer) => {
  Porffor.c`porth_audio_source_buffer((int)NUM(${node}), (int)NUM(${buffer}));`;
};

export const audioSourceLoop = (node, loop, from, to) => {
  const flag = loop ? 1 : 0;
  Porffor.c`porth_audio_source_loop((int)NUM(${node}), (int)NUM(${flag}), NUM(${from}), NUM(${to}));`;
};

export const audioSourceStart = (node, when, offset, duration) => {
  Porffor.c`porth_audio_source_start((int)NUM(${node}), NUM(${when}), NUM(${offset}), NUM(${duration}));`;
};

export const audioSourceStop = (node, when) => {
  Porffor.c`porth_audio_source_stop((int)NUM(${node}), NUM(${when}));`;
};

export const audioOscillatorType = (node, shape) => {
  Porffor.c`porth_audio_oscillator_type((int)NUM(${node}), (int)NUM(${shape}));`;
};

// the file's duration in seconds (0 unknown), -1 when the bytes aren't audio
export const audioMediaOpen = (node, bytes) => {
  const size = bytes.byteLength;
  let out = -1;
  Porffor.c`${out} = porth_audio_media_open((int)NUM(${node}), (const uint8_t *)PW_VIEW(${bytes}), (size_t)NUM(${size}));`;
  return out;
};

export const audioMediaPlay = (node, on) => {
  const flag = on ? 1 : 0;
  Porffor.c`porth_audio_media_play((int)NUM(${node}), (int)NUM(${flag}));`;
};

export const audioMediaSeek = (node, seconds) => {
  Porffor.c`porth_audio_media_seek((int)NUM(${node}), NUM(${seconds}));`;
};

export const audioMediaTime = node => {
  let out = 0;
  Porffor.c`${out} = porth_audio_media_time((int)NUM(${node}));`;
  return out;
};

export const audioMediaLoop = (node, on) => {
  const flag = on ? 1 : 0;
  Porffor.c`porth_audio_media_loop((int)NUM(${node}), (int)NUM(${flag}));`;
};

export const audioMediaVolume = (node, volume) => {
  Porffor.c`porth_audio_media_volume((int)NUM(${node}), NUM(${volume}));`;
};

export const audioMediaEnded = node => {
  let out = 0;
  Porffor.c`${out} = porth_audio_media_ended((int)NUM(${node}));`;
  return out === 1;
};

// the nodes the mixer freed, PORTH_AUDIO_FREED numbers each, into out; returns how many nodes
export const audioCollect = out => {
  const capacity = out.length;
  let count = 0;
  Porffor.c`${count} = porth_audio_collect((double *)PW_VIEW(${out}), (int)NUM(${capacity}));`;
  return count;
};

// --- workers as processes (platform/porth_workers.c)

export const workerSupported = () => {
  let out = 0;
  Porffor.c`${out} = porth_worker_supported();`;
  return out === 1;
};

export const workerSpawn = name => {
  let out = -1;
  Porffor.c`{ char *n = pw_cstr(${name}); ${out} = porth_worker_spawn(n); free(n); }`;
  return out;
};

export const workerSend = (handle, bytes, length) => {
  let out = 0;
  Porffor.c`${out} = porth_worker_send((int)NUM(${handle}), PW_VIEW(${bytes}), (uint32_t)NUM(${length}));`;
  return out === 1;
};

export const workerNext = handle => {
  let out = -2;
  Porffor.c`${out} = porth_worker_next((int)NUM(${handle}));`;
  return out;
};

export const workerTake = (handle, bytes) => {
  const capacity = bytes.length;
  Porffor.c`porth_worker_take((int)NUM(${handle}), PW_VIEW(${bytes}), (uint32_t)NUM(${capacity}));`;
};

export const workerKill = handle => {
  Porffor.c`porth_worker_kill((int)NUM(${handle}));`;
};

export const workerExit = code => {
  Porffor.c`porth_worker_exit((int)NUM(${code}));`;
};

export const workerStatus = handle => {
  let out = -1;
  Porffor.c`${out} = porth_worker_status((int)NUM(${handle}));`;
  return out;
};

export const workerCores = () => {
  let out = 4;
  Porffor.c`${out} = porth_worker_cores();`;
  return out;
};
