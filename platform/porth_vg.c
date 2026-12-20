// Shortcuts into plutovg's canvas state for the page's painting (porth_html.cpp), compiled against plutovg's private
// header: what plutovg would do through its rasterizer, done without most of it where the answer is the same.
#include "plutovg-private.h"
#include "plutovg-utils.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

static int vg_stats = -1, vg_verify, vg_off;
static unsigned long vg_whole, vg_banded, vg_slow, vg_checked, vg_wrong;

static void vg_report(void) {
  fprintf(stderr, "porth: clip rectangles %lu on whole pixels, %lu in bands, %lu rasterized\n", vg_whole, vg_banded, vg_slow);
  if (vg_verify) fprintf(stderr, "porth: clip rectangles checked against the rasterizer %lu, %lu differed\n", vg_checked, vg_wrong);
}

static int vg_is_whole(float v) { return fabsf(v - roundf(v)) < 1e-3f; }

static void vg_push(plutovg_span_buffer_t *b, const plutovg_span_t *from, int y) {
  plutovg_array_ensure(b->spans, 1);
  plutovg_span_t *s = b->spans.data + b->spans.size++;
  s->x = from->x, s->len = from->len, s->y = y, s->coverage = from->coverage;
}

// the rectangle's spans in rows [r0, r1) of the device, as the rasterizer gives them
static void vg_band(plutovg_span_buffer_t *out, const plutovg_path_t *path, const plutovg_matrix_t *m, const plutovg_rect_t *clip, int r0, int r1) {
  const plutovg_rect_t band = { clip->x, (float)r0, clip->w, (float)(r1 - r0) };
  plutovg_rasterize(out, path, m, &band, NULL, PLUTOVG_FILL_RULE_NON_ZERO);
}

static int vg_same(const plutovg_span_buffer_t *a, const plutovg_span_buffer_t *b) {
  if (a->spans.size != b->spans.size) return 0;
  for (int i = 0; i < a->spans.size; i++) {
    const plutovg_span_t *p = a->spans.data + i, *q = b->spans.data + i;
    if (p->x != q->x || p->len != q->len || p->y != q->y || p->coverage != q->coverage) return 0;
  }
  return 1;
}

/**
 * Clip to the rectangle x, y, w, h in user space, as `plutovg_canvas_rect` and `plutovg_canvas_clip` would, when the
 * matrix keeps it axis-aligned. On whole pixels its spans are built directly: the rasterizer gives such a rectangle
 * full coverage inside and none outside. Otherwise the rasterizer draws its first row, one full row and its last,
 * and the full row is repeated between: every row wholly inside a rectangle comes out the same. Returns 0, having
 * done nothing, for a rotated or skewed matrix. The current path is cleared, as `plutovg_canvas_clip` clears it.
 * PORTH_CLIP_STATS=1 reports at exit how many took each way; PORTH_CLIP_VERIFY=1 also rasterizes each one whole and
 * counts the differences; PORTH_CLIP_RASTER=1 rasterizes them all.
 */
int porth_vg_clip_rect(plutovg_canvas_t *canvas, float x, float y, float w, float h) {
  if (vg_stats < 0) {
    vg_verify = getenv("PORTH_CLIP_VERIFY") != NULL;
    vg_stats = vg_verify || getenv("PORTH_CLIP_STATS") != NULL;
    vg_off = getenv("PORTH_CLIP_RASTER") != NULL;
    if (vg_stats) atexit(vg_report);
  }
  const plutovg_matrix_t *m = &canvas->state->matrix;
  if (vg_off || m->b != 0 || m->c != 0) goto slow;
  float x0 = m->a * x + m->e, x1 = m->a * (x + w) + m->e;
  float y0 = m->d * y + m->f, y1 = m->d * (y + h) + m->f;
  if (x0 > x1) { const float t = x0; x0 = x1; x1 = t; }
  if (y0 > y1) { const float t = y0; y0 = y1; y1 = t; }
  const plutovg_rect_t *r = &canvas->clip_rect;
  if (x0 < r->x) x0 = r->x;
  if (y0 < r->y) y0 = r->y;
  if (x1 > r->x + r->w) x1 = r->x + r->w;
  if (y1 > r->y + r->h) y1 = r->y + r->h;
  plutovg_state_t *s = canvas->state;
  // where the spans go: the clip itself, or a scratch buffer to meet the clip in force
  plutovg_span_buffer_t *out = s->clipping ? &canvas->fill_spans : &s->clip_spans;
  if (!(x0 < x1 && y0 < y1)) {
    plutovg_span_buffer_reset(out);
    vg_whole += vg_stats;
  } else if (vg_is_whole(x0) && vg_is_whole(y0) && vg_is_whole(x1) && vg_is_whole(y1)) {
    const int ix = (int)roundf(x0), iy = (int)roundf(y0);
    plutovg_span_buffer_init_rect(out, ix, iy, (int)roundf(x1) - ix, (int)roundf(y1) - iy);
    vg_whole += vg_stats;
  } else {
    const int r0 = (int)floorf(y0), r1 = (int)ceilf(y1);
    if (r1 - r0 < 4) goto slow;
    static plutovg_path_t *path;
    static plutovg_span_buffer_t part;
    if (!path) path = plutovg_path_create(), plutovg_span_buffer_init(&part);
    plutovg_path_reset(path);
    plutovg_path_add_rect(path, x, y, w, h);
    plutovg_span_buffer_reset(out);
    // the first row, then the full one repeated, then the last
    vg_band(&part, path, m, r, r0, r0 + 1);
    for (int i = 0; i < part.spans.size; i++) vg_push(out, part.spans.data + i, part.spans.data[i].y);
    vg_band(&part, path, m, r, r0 + 1, r0 + 2);
    for (int row = r0 + 1; row < r1 - 1; row++)
      for (int i = 0; i < part.spans.size; i++) vg_push(out, part.spans.data + i, row);
    vg_band(&part, path, m, r, r1 - 1, r1);
    for (int i = 0; i < part.spans.size; i++) vg_push(out, part.spans.data + i, part.spans.data[i].y);
    out->w = out->h = -1;
    vg_banded += vg_stats;
  }
  if (vg_verify) {
    static plutovg_path_t *whole;
    static plutovg_span_buffer_t want;
    if (!whole) whole = plutovg_path_create(), plutovg_span_buffer_init(&want);
    plutovg_path_reset(whole);
    plutovg_path_add_rect(whole, x, y, w, h);
    plutovg_rasterize(&want, whole, m, r, NULL, PLUTOVG_FILL_RULE_NON_ZERO);
    vg_checked++;
    if (!vg_same(&want, out) && vg_wrong++ < 3)
      fprintf(stderr, "porth: clip rectangle %g %g %g %g: %d spans, the rasterizer's %d\n", x, y, w, h, out->spans.size, want.spans.size);
  }
  if (s->clipping) {
    plutovg_span_buffer_intersect(&canvas->clip_spans, &canvas->fill_spans, &s->clip_spans);
    plutovg_span_buffer_copy(&s->clip_spans, &canvas->clip_spans);
  } else s->clipping = true;
  plutovg_canvas_new_path(canvas);
  return 1;
slow:
  vg_slow += vg_stats;
  return 0;
}
