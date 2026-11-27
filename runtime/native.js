// the platform layer's JS face: platform/porth.c does the work, built per target by zig
Porffor.c`
#include "porth.h"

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
    char *out = malloc(n + 1);
    memcpy(out, MEM + ptr + 4, n);
    out[n] = 0;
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

static jsval pw_str(const char *s) { return porf_bstr_of(s ? s : "", s ? (u32)strlen(s) : 0); }
`;

export const screenScale = () => {
  let out = 1;
  Porffor.c`out = porth_screen_scale();`;
  return out;
};

export const openWindow = (title, width, height, antialias) => {
  const aa = antialias ? 1 : 0;
  let ok = 0;
  Porffor.c`{ char *t = pw_cstr(title); ok = porth_open(t, NUM(width), NUM(height), (int)NUM(aa)); free(t); }`;
  return ok === 1;
};

// 0 closed, 1 open, 2 open and resized since the last pump
export const pump = () => {
  let out = 0;
  Porffor.c`out = porth_pump();`;
  return out;
};

export const windowSize = () => {
  let w = 0, h = 0, scale = 1;
  Porffor.c`w = porth_width(); h = porth_height(); scale = porth_scale();`;
  return { width: w, height: h, scale };
};

export const onScreen = () => {
  let out = 0;
  Porffor.c`out = porth_on_screen();`;
  return out === 1;
};

export const maxFps = () => {
  let out = 60;
  Porffor.c`out = porth_max_fps();`;
  return out;
};

export const present = () => {
  Porffor.c`porth_present();`;
};

export const dumpFrame = path => {
  Porffor.c`{ char *p = pw_cstr(path); porth_dump(p); free(p); }`;
};

export const eventCount = () => {
  let out = 0;
  Porffor.c`out = porth_event_count();`;
  return out;
};

// event i into out: type, button, x, y, key, repeat, mods, dx, dy
export const readEvent = (at, out) => {
  Porffor.c`memcpy(PW_VIEW(out), porth_event_at((int)NUM(at)), PORTH_EVENT_FIELDS * sizeof(double));`;
};

export const eventChars = at => {
  let out;
  Porffor.c`out = pw_str(porth_event_at((int)NUM(at))->chars);`;
  return out;
};

// DOM KeyboardEvent.code of key event i
export const eventCode = at => {
  let out;
  Porffor.c`out = pw_str(porth_event_at((int)NUM(at))->code);`;
  return out;
};

// decoded rgba8 pixels of an image file, or null
export const decodeImage = path => {
  let ok = 0, w = 0, h = 0;
  Porffor.c`{ char *p = pw_cstr(path); ok = porth_decode(p); free(p); w = porth_image_width(); h = porth_image_height(); }`;
  if (ok !== 1) return null;
  const pixels = new Uint8Array(w * h * 4);
  Porffor.c`memcpy(PW_VIEW(pixels), porth_image_pixels(), (size_t)NUM(w) * (size_t)NUM(h) * 4);`;
  return { width: w, height: h, pixels };
};

// decoded rgba8 pixels of encoded image bytes (png, jpeg...), or null
export const decodeImageBytes = bytes => {
  const size = bytes.byteLength;
  let ok = 0, w = 0, h = 0;
  Porffor.c`ok = porth_decode_memory((const uint8_t *)PW_VIEW(bytes), (size_t)NUM(size)); w = porth_image_width(); h = porth_image_height();`;
  if (ok !== 1) return null;
  const pixels = new Uint8Array(w * h * 4);
  Porffor.c`memcpy(PW_VIEW(pixels), porth_image_pixels(), (size_t)NUM(w) * (size_t)NUM(h) * 4);`;
  return { width: w, height: h, pixels };
};

// directory of the executable, with a trailing separator
export const basePath = () => {
  let out;
  Porffor.c`out = pw_str(porth_base_path());`;
  return out;
};

// a file's bytes, or null
export const readFile = path => {
  let size = -1;
  Porffor.c`{ char *p = pw_cstr(path); size_t n = 0; if (porth_read_file(p, &n)) size = (f64)n; free(p); }`;
  if (size < 0) return null;
  const bytes = new Uint8Array(size);
  // the platform keeps the last file read until the next one
  Porffor.c`{ char *p = pw_cstr(path); size_t n = 0; const uint8_t *data = porth_read_file(p, &n); if (data) memcpy(PW_VIEW(bytes), data, n < (size_t)NUM(size) ? n : (size_t)NUM(size)); free(p); }`;
  return bytes;
};

export const randomFill = bytes => {
  const size = bytes.byteLength;
  Porffor.c`porth_random(PW_VIEW(bytes), (size_t)NUM(size));`;
};

// --- tcp: see platform/porth_net.c

export const tcpConnect = (host, port) => {
  let out = -1;
  Porffor.c`{ char *h = pw_cstr(host); out = porth_tcp_connect(h, (int)NUM(port)); free(h); }`;
  return out;
};

// bytes accepted from view[offset..], 0 when the socket is full, -1 on error
export const tcpSend = (handle, view, offset) => {
  const size = view.byteLength - offset;
  let out = 0;
  Porffor.c`out = (f64)porth_tcp_send((int)NUM(handle), (const uint8_t *)PW_VIEW(view) + (size_t)NUM(offset), (size_t)NUM(size));`;
  return out;
};

// bytes read into view, 0 when none wait, -1 once closed
export const tcpRecv = (handle, view) => {
  const capacity = view.byteLength;
  let out = 0;
  Porffor.c`out = (f64)porth_tcp_recv((int)NUM(handle), (uint8_t *)PW_VIEW(view), (size_t)NUM(capacity));`;
  return out;
};

export const tcpClose = handle => {
  Porffor.c`porth_tcp_close((int)NUM(handle));`;
};

// where porffor's heap arena was mapped (its collector's pointer test assumes the address it asked for)
export const arenaBase = () => {
  let out = 0;
  Porffor.c`out = (f64)(uintptr_t)MEM;`;
  return out;
};
