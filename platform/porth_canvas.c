// CanvasRenderingContext2D's drawing, on plutovg. The JS side keeps the DOM's state model (styles, fonts,
// alignment) and calls in here with numbers; pixels come back as straight RGBA for texture uploads.
#include "porth_canvas.h"
#include <plutovg.h>
#include <SDL3/SDL.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <math.h>

#define MAX_CANVASES 1024
static struct {
  plutovg_surface_t *surface;
  plutovg_canvas_t *canvas;
  // how many save()s are open, and how many were when the clip in force was set (-1 with none): plutovg does not
  // say whether there is one. Only the restore of that save takes it away.
  int saves, clip_at;
} canvases[MAX_CANVASES];
static plutovg_font_face_cache_t *fonts;

#define C(id) (canvases[id].canvas)

// the system's fonts, plus any the program ships in a fonts/ directory beside it
static plutovg_font_face_cache_t *font_cache(void) {
  if (fonts) return fonts;
  fonts = plutovg_font_face_cache_create();
  plutovg_font_face_cache_load_sys(fonts);
  const char *base = SDL_GetBasePath();
  if (base) {
    char dir[1024];
    snprintf(dir, sizeof(dir), "%sfonts", base);
    plutovg_font_face_cache_load_dir(fonts, dir);
  }
  return fonts;
}

// for the overlay (porth_html.cpp): the same fonts, and a canvas's pixels as an image in the page
plutovg_font_face_cache_t *porth_canvas_fonts(void) { return font_cache(); }
plutovg_surface_t *porth_canvas_surface(int id) { return id > 0 && id < MAX_CANVASES ? canvases[id].surface : NULL; }

static void attach(int id, int w, int h) {
  canvases[id].surface = plutovg_surface_create(w > 0 ? w : 1, h > 0 ? h : 1);
  canvases[id].canvas = plutovg_canvas_create(canvases[id].surface);
  canvases[id].saves = 0;
  canvases[id].clip_at = -1;
}

int porth_canvas_create(int w, int h) {
  for (int id = 1; id < MAX_CANVASES; id++) {
    if (canvases[id].canvas) continue;
    attach(id, w, h);
    return id;
  }
  return 0;
}

void porth_canvas_destroy(int id) {
  if (!C(id)) return;
  plutovg_canvas_destroy(canvases[id].canvas);
  plutovg_surface_destroy(canvases[id].surface);
  canvases[id].canvas = NULL;
  canvases[id].surface = NULL;
}

// resizing clears the canvas and resets its state, as in the DOM
void porth_canvas_resize(int id, int w, int h) {
  porth_canvas_destroy(id);
  attach(id, w, h);
}

// the surface is never smaller than 1x1, a canvas can be 0x0: only what fits the caller's buffer is written
void porth_canvas_read(int id, uint8_t *rgba, size_t capacity) {
  plutovg_surface_t *s = canvases[id].surface;
  const int w = plutovg_surface_get_width(s), h = plutovg_surface_get_height(s);
  if ((size_t)w * (size_t)h * 4 > capacity) return;
  plutovg_convert_argb_to_rgba(rgba, plutovg_surface_get_data(s), w, h, plutovg_surface_get_stride(s));
}

// putImageData: straight RGBA in, replacing what is there
void porth_canvas_write(int id, const uint8_t *rgba, int x, int y, int w, int h) {
  plutovg_surface_t *s = canvases[id].surface;
  const int sw = plutovg_surface_get_width(s), sh = plutovg_surface_get_height(s), stride = plutovg_surface_get_stride(s);
  uint8_t *data = plutovg_surface_get_data(s);
  for (int row = 0; row < h; row++) {
    const int py = y + row;
    if (py < 0 || py >= sh) continue;
    for (int col = 0; col < w; col++) {
      const int px = x + col;
      if (px < 0 || px >= sw) continue;
      const uint8_t *p = rgba + ((size_t)row * w + col) * 4;
      const uint32_t a = p[3];
      const uint32_t r = (p[0] * a + 127) / 255, g = (p[1] * a + 127) / 255, b = (p[2] * a + 127) / 255;
      *(uint32_t *)(data + (size_t)py * stride + (size_t)px * 4) = a << 24 | r << 16 | g << 8 | b;
    }
  }
}

void porth_canvas_save(int id) {
  plutovg_canvas_save(C(id));
  canvases[id].saves++;
}
void porth_canvas_restore(int id) {
  plutovg_canvas_restore(C(id));
  if (canvases[id].saves > 0 && --canvases[id].saves < canvases[id].clip_at) canvases[id].clip_at = -1;
}

void porth_canvas_set_matrix(int id, float a, float b, float c, float d, float e, float f) {
  const plutovg_matrix_t m = { a, b, c, d, e, f };
  plutovg_canvas_set_matrix(C(id), &m);
}

void porth_canvas_color(int id, float r, float g, float b, float a) { plutovg_canvas_set_rgba(C(id), r, g, b, a); }

// geometry: x1 y1 x2 y2 for linear, x1 y1 r1 x2 y2 r2 for radial; stops are offset r g b a each
void porth_canvas_gradient(int id, int radial, const float *g, const float *stops, int count) {
  plutovg_gradient_stop_t *list = malloc(sizeof(plutovg_gradient_stop_t) * (count > 0 ? count : 1));
  for (int i = 0; i < count; i++) {
    list[i].offset = stops[i * 5];
    list[i].color = (plutovg_color_t){ stops[i * 5 + 1], stops[i * 5 + 2], stops[i * 5 + 3], stops[i * 5 + 4] };
  }
  // plutovg's radial gradient is (end circle, start circle)
  if (radial) plutovg_canvas_set_radial_gradient(C(id), g[3], g[4], g[5], g[0], g[1], g[2], PLUTOVG_SPREAD_METHOD_PAD, list, count, NULL);
    else plutovg_canvas_set_linear_gradient(C(id), g[0], g[1], g[2], g[3], PLUTOVG_SPREAD_METHOD_PAD, list, count, NULL);
  free(list);
}

static plutovg_surface_t *surface_of(const uint8_t *rgba, int w, int h) {
  plutovg_surface_t *s = plutovg_surface_create(w, h);
  plutovg_convert_rgba_to_argb(plutovg_surface_get_data(s), rgba, w, h, plutovg_surface_get_stride(s));
  return s;
}

// an image's pixels converted once: drawImage and patterns of an <img> or ImageBitmap, whose pixels never change,
// converted their whole source on every call (a sprite drawn from a sheet converted the sheet). Kept by the key the
// runtime gives each pixel buffer (never reused, so a freed buffer's address can't match), least recently used out
// past the budget; an image larger than a quarter of it is converted each time, as before
#define KEPT_SLOTS 64
#define KEPT_BUDGET ((size_t)256 << 20)
static struct { double key; int w, h; plutovg_surface_t *s; unsigned long long used; } kept[KEPT_SLOTS];
static unsigned long long kept_clock;
static size_t kept_bytes;
static plutovg_surface_t *kept_surface(const uint8_t *rgba, int w, int h, double key) {
  for (int i = 0; i < KEPT_SLOTS; i++) {
    if (kept[i].s && kept[i].key == key && kept[i].w == w && kept[i].h == h) {
      kept[i].used = ++kept_clock;
      return kept[i].s;
    }
  }
  const size_t bytes = (size_t)w * (size_t)h * 4;
  if (bytes > KEPT_BUDGET / 4) return NULL;
  int slot = -1;
  for (;;) {
    int free_slot = -1, oldest = -1;
    for (int i = 0; i < KEPT_SLOTS; i++) {
      if (!kept[i].s) { if (free_slot < 0) free_slot = i; }
      else if (oldest < 0 || kept[i].used < kept[oldest].used) oldest = i;
    }
    if (free_slot >= 0 && kept_bytes + bytes <= KEPT_BUDGET) { slot = free_slot; break; }
    if (oldest < 0) break;
    kept_bytes -= (size_t)kept[oldest].w * (size_t)kept[oldest].h * 4;
    plutovg_surface_destroy(kept[oldest].s);
    kept[oldest].s = NULL;
  }
  if (slot < 0) return NULL;
  kept[slot].s = surface_of(rgba, w, h);
  kept[slot].key = key;
  kept[slot].w = w;
  kept[slot].h = h;
  kept[slot].used = ++kept_clock;
  kept_bytes += bytes;
  return kept[slot].s;
}

void porth_canvas_pattern(int id, const uint8_t *rgba, int w, int h) {
  plutovg_surface_t *s = surface_of(rgba, w, h);
  plutovg_canvas_set_texture(C(id), s, PLUTOVG_TEXTURE_TYPE_TILED, 1, NULL);
  plutovg_surface_destroy(s);
}
void porth_canvas_pattern_kept(int id, const uint8_t *rgba, int w, int h, double key) {
  plutovg_surface_t *s = kept_surface(rgba, w, h, key);
  if (!s) {
    porth_canvas_pattern(id, rgba, w, h);
    return;
  }
  plutovg_canvas_set_texture(C(id), s, PLUTOVG_TEXTURE_TYPE_TILED, 1, NULL);
}

void porth_canvas_alpha(int id, float alpha) { plutovg_canvas_set_opacity(C(id), alpha); }

static const plutovg_operator_t operators[] = {
  PLUTOVG_OPERATOR_SRC_OVER, PLUTOVG_OPERATOR_SRC, PLUTOVG_OPERATOR_CLEAR, PLUTOVG_OPERATOR_DST_OVER, PLUTOVG_OPERATOR_SRC_IN,
  PLUTOVG_OPERATOR_DST_IN, PLUTOVG_OPERATOR_SRC_OUT, PLUTOVG_OPERATOR_DST_OUT, PLUTOVG_OPERATOR_SRC_ATOP, PLUTOVG_OPERATOR_DST_ATOP,
  PLUTOVG_OPERATOR_XOR,
};
void porth_canvas_operator(int id, int op) { plutovg_canvas_set_operator(C(id), operators[op >= 0 && op < 11 ? op : 0]); }

void porth_canvas_line(int id, float width, int cap, int join, float miter) {
  plutovg_canvas_set_line_width(C(id), width);
  plutovg_canvas_set_line_cap(C(id), cap == 1 ? PLUTOVG_LINE_CAP_ROUND : cap == 2 ? PLUTOVG_LINE_CAP_SQUARE : PLUTOVG_LINE_CAP_BUTT);
  plutovg_canvas_set_line_join(C(id), join == 1 ? PLUTOVG_LINE_JOIN_ROUND : join == 2 ? PLUTOVG_LINE_JOIN_BEVEL : PLUTOVG_LINE_JOIN_MITER);
  plutovg_canvas_set_miter_limit(C(id), miter);
}

void porth_canvas_dash(int id, float offset, const float *dashes, int count) { plutovg_canvas_set_dash(C(id), offset, dashes, count); }

// --- the current path

void porth_canvas_begin(int id) { plutovg_canvas_new_path(C(id)); }
void porth_canvas_move_to(int id, float x, float y) { plutovg_canvas_move_to(C(id), x, y); }
void porth_canvas_line_to(int id, float x, float y) { plutovg_canvas_line_to(C(id), x, y); }
void porth_canvas_quad_to(int id, float x1, float y1, float x, float y) { plutovg_canvas_quad_to(C(id), x1, y1, x, y); }
void porth_canvas_cubic_to(int id, float x1, float y1, float x2, float y2, float x, float y) { plutovg_canvas_cubic_to(C(id), x1, y1, x2, y2, x, y); }
void porth_canvas_arc(int id, float cx, float cy, float r, float a0, float a1, int ccw) { plutovg_canvas_arc(C(id), cx, cy, r, a0, a1, ccw != 0); }
void porth_canvas_rect(int id, float x, float y, float w, float h) { plutovg_canvas_rect(C(id), x, y, w, h); }
void porth_canvas_round_rect(int id, float x, float y, float w, float h, float r) { plutovg_canvas_round_rect(C(id), x, y, w, h, r, r); }
void porth_canvas_close(int id) { plutovg_canvas_close_path(C(id)); }

// fill, stroke and clip leave the path in place, as the DOM's do
void porth_canvas_fill(int id, int even_odd) {
  plutovg_canvas_set_fill_rule(C(id), even_odd ? PLUTOVG_FILL_RULE_EVEN_ODD : PLUTOVG_FILL_RULE_NON_ZERO);
  plutovg_canvas_fill_preserve(C(id));
}
void porth_canvas_stroke(int id) { plutovg_canvas_stroke_preserve(C(id)); }
void porth_canvas_clip(int id, int even_odd) {
  plutovg_canvas_set_fill_rule(C(id), even_odd ? PLUTOVG_FILL_RULE_EVEN_ODD : PLUTOVG_FILL_RULE_NON_ZERO);
  plutovg_canvas_clip_preserve(C(id));
  if (canvases[id].clip_at < 0) canvases[id].clip_at = canvases[id].saves;
}

// --- Path2D: a path of its own, as commands of 7 numbers (an op's code, as porth_canvas_op's, then its 6 numbers)

static plutovg_path_t *build_path(const float *ops, int count) {
  plutovg_path_t *path = plutovg_path_create();
  for (int i = 0; i < count; i++) {
    const float *o = ops + (size_t)i * 7;
    switch ((int)o[0]) {
      case 8: plutovg_path_move_to(path, o[1], o[2]); break;
      case 9: plutovg_path_line_to(path, o[1], o[2]); break;
      case 10: plutovg_path_quad_to(path, o[1], o[2], o[3], o[4]); break;
      case 11: plutovg_path_cubic_to(path, o[1], o[2], o[3], o[4], o[5], o[6]); break;
      case 12: plutovg_path_add_arc(path, o[1], o[2], o[3], o[4], o[5], o[6] != 0); break;
      case 13: plutovg_path_add_rect(path, o[1], o[2], o[3], o[4]); break;
      case 14: plutovg_path_add_round_rect(path, o[1], o[2], o[3], o[4], o[5], o[5]); break;
      case 15: plutovg_path_close(path); break;
    }
  }
  return path;
}

// a Path2D filled (mode 0), stroked (1) or made the clip (2): the current path is left as it was
void porth_canvas_path(int id, int mode, int even_odd, const float *ops, int count) {
  plutovg_path_t *path = build_path(ops, count);
  plutovg_canvas_set_fill_rule(C(id), even_odd ? PLUTOVG_FILL_RULE_EVEN_ODD : PLUTOVG_FILL_RULE_NON_ZERO);
  if (mode == 0) plutovg_canvas_fill_path(C(id), path);
  else if (mode == 1) plutovg_canvas_stroke_path(C(id), path);
  else {
    plutovg_canvas_clip_path(C(id), path);
    if (canvases[id].clip_at < 0) canvases[id].clip_at = canvases[id].saves;
  }
  plutovg_path_destroy(path);
}

// SVG path data (new Path2D("M0 0L10 10Z")) as commands into out, capacity of them at most: how many there are
int porth_canvas_parse_path(const char *data, float *out, int capacity) {
  plutovg_path_t *path = plutovg_path_create();
  plutovg_path_parse(path, data, -1);
  plutovg_path_iterator_t it;
  plutovg_path_iterator_init(&it, path);
  int n = 0;
  plutovg_point_t p[3];
  while (plutovg_path_iterator_has_next(&it)) {
    const plutovg_path_command_t command = plutovg_path_iterator_next(&it, p);
    if (n < capacity) {
      float *o = out + (size_t)n * 7;
      memset(o, 0, 7 * sizeof(float));
      switch (command) {
        case PLUTOVG_PATH_COMMAND_MOVE_TO: o[0] = 8, o[1] = p[0].x, o[2] = p[0].y; break;
        case PLUTOVG_PATH_COMMAND_LINE_TO: o[0] = 9, o[1] = p[0].x, o[2] = p[0].y; break;
        case PLUTOVG_PATH_COMMAND_CUBIC_TO: o[0] = 11, o[1] = p[0].x, o[2] = p[0].y, o[3] = p[1].x, o[4] = p[1].y, o[5] = p[2].x, o[6] = p[2].y; break;
        case PLUTOVG_PATH_COMMAND_CLOSE: o[0] = 15; break;
      }
    }
    n++;
  }
  plutovg_path_destroy(path);
  return n;
}

// the rectangle calls draw outside the current path: set it aside and put it back
static plutovg_path_t *park(int id) {
  plutovg_path_t *kept = plutovg_path_clone(plutovg_canvas_get_path(C(id)));
  plutovg_canvas_new_path(C(id));
  return kept;
}
static void unpark(int id, plutovg_path_t *kept) {
  plutovg_canvas_new_path(C(id));
  plutovg_canvas_add_path(C(id), kept);
  plutovg_path_destroy(kept);
}

void porth_canvas_fill_rect(int id, float x, float y, float w, float h) {
  plutovg_path_t *kept = park(id);
  plutovg_canvas_fill_rect(C(id), x, y, w, h);
  unpark(id, kept);
}
void porth_canvas_stroke_rect(int id, float x, float y, float w, float h) {
  plutovg_path_t *kept = park(id);
  plutovg_canvas_stroke_rect(C(id), x, y, w, h);
  unpark(id, kept);
}
void porth_canvas_clear_rect(int id, float x, float y, float w, float h) {
  plutovg_path_t *kept = park(id);
  plutovg_canvas_save(C(id));
  plutovg_canvas_set_operator(C(id), PLUTOVG_OPERATOR_CLEAR);
  plutovg_canvas_set_opacity(C(id), 1);
  plutovg_canvas_set_rgba(C(id), 0, 0, 0, 1);
  plutovg_canvas_fill_rect(C(id), x, y, w, h);
  plutovg_canvas_restore(C(id));
  unpark(id, kept);
}

// drawImage: the source rectangle of a surface onto the destination rectangle
static void draw_surface(int id, plutovg_surface_t *s, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh) {
  plutovg_path_t *parked = park(id);
  plutovg_canvas_save(C(id));
  plutovg_matrix_t m;
  plutovg_matrix_init_translate(&m, dx - sx * dw / sw, dy - sy * dh / sh);
  plutovg_matrix_scale(&m, dw / sw, dh / sh);
  plutovg_canvas_set_texture(C(id), s, PLUTOVG_TEXTURE_TYPE_PLAIN, 1, &m);
  plutovg_canvas_fill_rect(C(id), dx, dy, dw, dh);
  plutovg_canvas_restore(C(id));
  unpark(id, parked);
}
// of straight RGBA pixels, converted for this call
void porth_canvas_draw_image(int id, const uint8_t *rgba, int w, int h, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh) {
  if (sw == 0 || sh == 0) return;
  plutovg_surface_t *s = surface_of(rgba, w, h);
  draw_surface(id, s, sx, sy, sw, sh, dx, dy, dw, dh);
  plutovg_surface_destroy(s);
}
// of an image's pixels, converted once (kept_surface)
void porth_canvas_draw_image_kept(int id, const uint8_t *rgba, int w, int h, double key, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh) {
  if (sw == 0 || sh == 0) return;
  plutovg_surface_t *s = kept_surface(rgba, w, h, key);
  if (!s) {
    porth_canvas_draw_image(id, rgba, w, h, sx, sy, sw, sh, dx, dy, dw, dh);
    return;
  }
  draw_surface(id, s, sx, sy, sw, sh, dx, dy, dw, dh);
}
// of another 2d canvas: its own surface, nothing read back or converted (a canvas drawn onto itself draws a copy of
// what it was)
void porth_canvas_draw_canvas(int id, int src, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh) {
  if (sw == 0 || sh == 0 || src <= 0 || src >= MAX_CANVASES || !canvases[src].surface) return;
  plutovg_surface_t *s = canvases[src].surface;
  if (src != id) {
    draw_surface(id, s, sx, sy, sw, sh, dx, dy, dw, dh);
    return;
  }
  const int w = plutovg_surface_get_width(s), h = plutovg_surface_get_height(s);
  plutovg_surface_t *copy = plutovg_surface_create(w, h);
  memcpy(plutovg_surface_get_data(copy), plutovg_surface_get_data(s), (size_t)plutovg_surface_get_stride(s) * (size_t)h);
  draw_surface(id, copy, sx, sy, sw, sh, dx, dy, dw, dh);
  plutovg_surface_destroy(copy);
}

// --- text

// the faces that stand in for a family not found, in order: for the canvas's text and the page's (porth_html.cpp)
const char *const porth_canvas_fallbacks[] = { "Helvetica Neue", "Helvetica", "Arial", "Segoe UI", "DejaVu Sans", "Liberation Sans", "Noto Sans", "Verdana" };
const size_t porth_canvas_fallback_count = sizeof(porth_canvas_fallbacks) / sizeof(porth_canvas_fallbacks[0]);

// 1 when the named family was found, 0 when a fallback face stands in, -1 when there is no face at all
int porth_canvas_font(int id, const char *family, float size, int bold, int italic) {
  plutovg_canvas_set_font_face_cache(C(id), font_cache());
  plutovg_canvas_set_font_size(C(id), size);
  if (plutovg_canvas_select_font_face(C(id), family, bold != 0, italic != 0)) return 1;
  for (size_t i = 0; i < porth_canvas_fallback_count; i++) {
    if (plutovg_canvas_select_font_face(C(id), porth_canvas_fallbacks[i], bold != 0, italic != 0)) return 0;
  }
  return -1;
}

// --- glyphs: fillText's usual case (a plain colour drawn over what is there, upright and unclipped) blends each
// glyph's coverage from a cache. plutovg would rasterize the whole string's outline on every call.

typedef struct {
  const plutovg_font_face_t *face;  /* NULL in an empty slot */
  float size;                 /* in device pixels */
  uint32_t codepoint;
  uint8_t sub;                /* the pen's quarter-pixel offset: x in the low two bits, y above them */
  int16_t left, top, w, h;    /* the mask's place from the pen's whole pixel */
  float advance;
  uint8_t *mask;
} glyph;

#define GLYPH_SLOTS 4096
#define GLYPH_BUDGET ((size_t)8 << 20)
#define GLYPH_LARGEST 96.f
static glyph glyphs[GLYPH_SLOTS];
static size_t glyph_count, glyph_bytes;

static void glyph_fill(glyph *g) {
  static plutovg_path_t *path;
  if (!path) path = plutovg_path_create();
  plutovg_path_reset(path);
  plutovg_font_face_t *face = (plutovg_font_face_t *)g->face;
  g->advance = plutovg_font_face_get_glyph_path(face, g->size, (float)(g->sub & 3) / 4, (float)(g->sub >> 2) / 4, g->codepoint, path);
  plutovg_rect_t box = { 0, 0, 0, 0 };
  plutovg_path_extents(path, &box, true);
  if (!(box.w > 0 && box.h > 0)) return;
  const int x0 = (int)floorf(box.x), y0 = (int)floorf(box.y);
  const int w = (int)ceilf(box.x + box.w) - x0, h = (int)ceilf(box.y + box.h) - y0;
  plutovg_surface_t *surface = plutovg_surface_create(w, h);
  plutovg_canvas_t *canvas = plutovg_canvas_create(surface);
  plutovg_canvas_translate(canvas, (float)-x0, (float)-y0);
  plutovg_canvas_set_rgba(canvas, 1, 1, 1, 1);
  plutovg_canvas_fill_path(canvas, path);
  const uint8_t *data = plutovg_surface_get_data(surface);
  const int stride = plutovg_surface_get_stride(surface);
  g->mask = malloc((size_t)w * (size_t)h);
  for (int row = 0; row < h; row++) {
    const uint32_t *from = (const uint32_t *)(data + (size_t)row * stride);
    for (int col = 0; col < w; col++) g->mask[(size_t)row * w + col] = (uint8_t)(from[col] >> 24);
  }
  plutovg_canvas_destroy(canvas);
  plutovg_surface_destroy(surface);
  g->left = (int16_t)x0; g->top = (int16_t)y0; g->w = (int16_t)w; g->h = (int16_t)h;
  glyph_bytes += (size_t)w * (size_t)h;
}

static glyph *glyph_get(const plutovg_font_face_t *face, float size, uint32_t codepoint, uint8_t sub) {
  // full, or holding too much: start over. What is on screen comes back within a frame.
  if (glyph_count >= GLYPH_SLOTS * 3 / 4 || glyph_bytes > GLYPH_BUDGET) {
    for (int i = 0; i < GLYPH_SLOTS; i++) free(glyphs[i].mask);
    memset(glyphs, 0, sizeof glyphs);
    glyph_count = glyph_bytes = 0;
  }
  uint32_t bits;
  memcpy(&bits, &size, sizeof bits);
  uint64_t hash = ((uint64_t)(uintptr_t)face ^ (uint64_t)bits << 32 ^ (uint64_t)codepoint << 4 ^ sub) * 0x9e3779b97f4a7c15ull;
  for (uint32_t at = (uint32_t)(hash >> 40);; at++) {
    glyph *g = &glyphs[at & (GLYPH_SLOTS - 1)];
    if (g->face) {
      if (g->face == face && g->size == size && g->codepoint == codepoint && g->sub == sub) return g;
      continue;
    }
    g->face = face; g->size = size; g->codepoint = codepoint; g->sub = sub;
    glyph_count++;
    glyph_fill(g);
    return g;
  }
}

// each channel of a premultiplied pixel times a / 255, rounded as plutovg's blends round
static inline uint32_t scaled(uint32_t x, uint32_t a) {
  uint32_t t = (x & 0xff00ff) * a;
  t = ((t + ((t >> 8) & 0xff00ff) + 0x800080) >> 8) & 0xff00ff;
  x = ((x >> 8) & 0xff00ff) * a;
  x = (x + ((x >> 8) & 0xff00ff) + 0x800080) & 0xff00ff00;
  return x | t;
}

// 0 when the canvas's state is not the cache's case, and plutovg has to draw the text
static int fill_text_cached(int id, const char *utf8, float x, float y) {
  plutovg_canvas_t *canvas = C(id);
  if (canvases[id].clip_at >= 0) return 0;
  plutovg_color_t color;
  if (plutovg_canvas_get_paint(canvas, &color) || plutovg_canvas_get_operator(canvas) != PLUTOVG_OPERATOR_SRC_OVER) return 0;
  plutovg_matrix_t m;
  plutovg_canvas_get_matrix(canvas, &m);
  if (m.b != 0 || m.c != 0 || m.a != m.d || !(m.a > 0)) return 0;
  const float size = plutovg_canvas_get_font_size(canvas) * m.a;
  float pen = x * m.a + m.e;
  const float line = y * m.d + m.f;
  if (!(size > 0 && size <= GLYPH_LARGEST) || !(fabsf(pen) < 1e6f) || !(fabsf(line) < 1e6f)) return 0;

  const uint32_t alpha = (uint32_t)lroundf(color.a * plutovg_canvas_get_opacity(canvas) * 255);
  if (alpha == 0) return 1;
  const uint32_t solid = alpha << 24 | (uint32_t)lroundf(color.r * (float)alpha) << 16 | (uint32_t)lroundf(color.g * (float)alpha) << 8 | (uint32_t)lroundf(color.b * (float)alpha);
  plutovg_surface_t *surface = canvases[id].surface;
  const int width = plutovg_surface_get_width(surface), height = plutovg_surface_get_height(surface), stride = plutovg_surface_get_stride(surface);
  uint8_t *data = plutovg_surface_get_data(surface);
  const plutovg_font_face_t *face = plutovg_canvas_get_font_face(canvas);
  const int qy = (int)floorf(line * 4 + 0.5f), py = qy >> 2;

  plutovg_text_iterator_t it;
  plutovg_text_iterator_init(&it, utf8, -1, PLUTOVG_TEXT_ENCODING_UTF8);
  while (plutovg_text_iterator_has_next(&it)) {
    const plutovg_codepoint_t codepoint = plutovg_text_iterator_next(&it);
    const int qx = (int)floorf(pen * 4 + 0.5f), px = qx >> 2;
    const glyph *g = glyph_get(face, size, codepoint, (uint8_t)((qx & 3) | (qy & 3) << 2));
    pen += g->advance;
    if (!g->mask) continue;
    const int left = px + g->left, top = py + g->top;
    const int first = left < 0 ? -left : 0, last = left + g->w > width ? width - left : g->w;
    for (int row = top < 0 ? -top : 0; row < g->h && top + row < height; row++) {
      uint32_t *to = (uint32_t *)(data + (size_t)(top + row) * stride) + left;
      const uint8_t *from = g->mask + (size_t)row * g->w;
      for (int col = first; col < last; col++) {
        const uint32_t cover = from[col];
        if (cover == 0) continue;
        const uint32_t source = cover == 255 ? solid : scaled(solid, cover);
        to[col] = source + scaled(to[col], 255 - (source >> 24));
      }
    }
  }
  return 1;
}

void porth_canvas_text(int id, const char *utf8, float x, float y, int stroke) {
  if (!plutovg_canvas_get_font_face(C(id))) return;
  if (!stroke && fill_text_cached(id, utf8, x, y)) return;
  plutovg_path_t *kept = park(id);
  if (stroke) plutovg_canvas_stroke_text(C(id), utf8, -1, PLUTOVG_TEXT_ENCODING_UTF8, x, y);
    else plutovg_canvas_fill_text(C(id), utf8, -1, PLUTOVG_TEXT_ENCODING_UTF8, x, y);
  unpark(id, kept);
}

// out: advance, font ascent, font descent (positive down), ink box x y w h
void porth_canvas_measure(int id, const char *utf8, float *out) {
  memset(out, 0, sizeof(float) * 7);
  if (!plutovg_canvas_get_font_face(C(id))) return;
  plutovg_rect_t box = { 0, 0, 0, 0 };
  out[0] = plutovg_canvas_text_extents(C(id), utf8, -1, PLUTOVG_TEXT_ENCODING_UTF8, &box);
  float ascent = 0, descent = 0, gap = 0;
  plutovg_canvas_font_metrics(C(id), &ascent, &descent, &gap, NULL);
  out[1] = ascent;
  out[2] = -descent;
  out[3] = box.x; out[4] = box.y; out[5] = box.w; out[6] = box.h;
}

// one entry for the calls that take only numbers, so the JS side needs a single binding for them
void porth_canvas_op(int id, int op, float a, float b, float c, float d, float e, float f) {
  switch (op) {
    case 0: porth_canvas_save(id); break;
    case 1: porth_canvas_restore(id); break;
    case 2: porth_canvas_set_matrix(id, a, b, c, d, e, f); break;
    case 3: porth_canvas_color(id, a, b, c, d); break;
    case 4: porth_canvas_alpha(id, a); break;
    case 5: porth_canvas_operator(id, (int)a); break;
    case 6: porth_canvas_line(id, a, (int)b, (int)c, d); break;
    case 7: porth_canvas_begin(id); break;
    case 8: porth_canvas_move_to(id, a, b); break;
    case 9: porth_canvas_line_to(id, a, b); break;
    case 10: porth_canvas_quad_to(id, a, b, c, d); break;
    case 11: porth_canvas_cubic_to(id, a, b, c, d, e, f); break;
    case 12: porth_canvas_arc(id, a, b, c, d, e, (int)f); break;
    case 13: porth_canvas_rect(id, a, b, c, d); break;
    case 14: porth_canvas_round_rect(id, a, b, c, d, e); break;
    case 15: porth_canvas_close(id); break;
    case 16: porth_canvas_fill(id, (int)a); break;
    case 17: porth_canvas_stroke(id); break;
    case 18: porth_canvas_clip(id, (int)a); break;
    case 19: porth_canvas_fill_rect(id, a, b, c, d); break;
    case 20: porth_canvas_stroke_rect(id, a, b, c, d); break;
    case 21: porth_canvas_clear_rect(id, a, b, c, d); break;
    case 22: porth_canvas_resize(id, (int)a, (int)b); break;
    case 23: porth_canvas_destroy(id); break;
  }
}

// the canvas as RGBA for a texture upload, in one pass: premultiplied or straight, rows bottom-up when flipped
void porth_canvas_copy(int id, uint8_t *rgba, size_t capacity, int premultiplied, int flip) {
  plutovg_surface_t *s = canvases[id].surface;
  const int w = plutovg_surface_get_width(s), h = plutovg_surface_get_height(s), stride = plutovg_surface_get_stride(s);
  if ((size_t)w * (size_t)h * 4 > capacity) return;
  const uint8_t *data = plutovg_surface_get_data(s);
  for (int y = 0; y < h; y++) {
    const uint32_t *row = (const uint32_t *)(data + (size_t)(flip ? h - 1 - y : y) * stride);
    uint8_t *out = rgba + (size_t)y * w * 4;
    for (int x = 0; x < w; x++, out += 4) {
      const uint32_t p = row[x], a = p >> 24;
      uint32_t r = (p >> 16) & 255, g = (p >> 8) & 255, b = p & 255;
      if (!premultiplied && a != 0 && a != 255) { r = r * 255 / a; g = g * 255 / a; b = b * 255 / a; }
      out[0] = (uint8_t)r; out[1] = (uint8_t)g; out[2] = (uint8_t)b; out[3] = (uint8_t)a;
    }
  }
}
