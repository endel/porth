// CanvasRenderingContext2D's drawing, on plutovg. The JS side keeps the DOM's state model (styles, fonts,
// alignment) and calls in here with numbers; pixels come back as straight RGBA for texture uploads.
#include "porth_canvas.h"
#include <plutovg.h>
#include <SDL3/SDL.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>

#define MAX_CANVASES 1024
static struct { plutovg_surface_t *surface; plutovg_canvas_t *canvas; } canvases[MAX_CANVASES];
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

static void attach(int id, int w, int h) {
  canvases[id].surface = plutovg_surface_create(w > 0 ? w : 1, h > 0 ? h : 1);
  canvases[id].canvas = plutovg_canvas_create(canvases[id].surface);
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

void porth_canvas_save(int id) { plutovg_canvas_save(C(id)); }
void porth_canvas_restore(int id) { plutovg_canvas_restore(C(id)); }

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

void porth_canvas_pattern(int id, const uint8_t *rgba, int w, int h) {
  plutovg_surface_t *s = surface_of(rgba, w, h);
  plutovg_canvas_set_texture(C(id), s, PLUTOVG_TEXTURE_TYPE_TILED, 1, NULL);
  plutovg_surface_destroy(s);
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

// drawImage: the source rectangle of straight RGBA pixels onto the destination rectangle
void porth_canvas_draw_image(int id, const uint8_t *rgba, int w, int h, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh) {
  if (sw == 0 || sh == 0) return;
  plutovg_surface_t *s = surface_of(rgba, w, h);
  plutovg_path_t *kept = park(id);
  plutovg_canvas_save(C(id));
  plutovg_matrix_t m;
  plutovg_matrix_init_translate(&m, dx - sx * dw / sw, dy - sy * dh / sh);
  plutovg_matrix_scale(&m, dw / sw, dh / sh);
  plutovg_canvas_set_texture(C(id), s, PLUTOVG_TEXTURE_TYPE_PLAIN, 1, &m);
  plutovg_canvas_fill_rect(C(id), dx, dy, dw, dh);
  plutovg_canvas_restore(C(id));
  unpark(id, kept);
  plutovg_surface_destroy(s);
}

// --- text

static const char *fallbacks[] = { "Helvetica Neue", "Helvetica", "Arial", "Segoe UI", "DejaVu Sans", "Liberation Sans", "Noto Sans", "Verdana" };

// 1 when the named family was found, 0 when a fallback face stands in, -1 when there is no face at all
int porth_canvas_font(int id, const char *family, float size, int bold, int italic) {
  plutovg_canvas_set_font_face_cache(C(id), font_cache());
  plutovg_canvas_set_font_size(C(id), size);
  if (plutovg_canvas_select_font_face(C(id), family, bold != 0, italic != 0)) return 1;
  for (size_t i = 0; i < sizeof(fallbacks) / sizeof(fallbacks[0]); i++) {
    if (plutovg_canvas_select_font_face(C(id), fallbacks[i], bold != 0, italic != 0)) return 0;
  }
  return -1;
}

void porth_canvas_text(int id, const char *utf8, float x, float y, int stroke) {
  if (!plutovg_canvas_get_font_face(C(id))) return;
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
