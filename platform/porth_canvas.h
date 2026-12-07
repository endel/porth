// 2d canvas drawing for the runtime's CanvasRenderingContext2D: see porth_canvas.c
#ifndef PORTH_CANVAS_H
#define PORTH_CANVAS_H
#include <stddef.h>
#include <stdint.h>

/** A canvas handle (0 when none are left). Pixels are read and written as straight-alpha RGBA, row 0 at the top. */
int porth_canvas_create(int w, int h);
void porth_canvas_destroy(int id);
void porth_canvas_resize(int id, int w, int h);
void porth_canvas_read(int id, uint8_t *rgba, size_t capacity);
/** The pixels as RGBA in one pass for a texture upload: premultiplied or straight, bottom row first when flipped. */
void porth_canvas_copy(int id, uint8_t *rgba, size_t capacity, int premultiplied, int flip);
void porth_canvas_write(int id, const uint8_t *rgba, int x, int y, int w, int h);

void porth_canvas_save(int id);
void porth_canvas_restore(int id);
void porth_canvas_set_matrix(int id, float a, float b, float c, float d, float e, float f);

/** The paint the next fill or stroke uses. */
void porth_canvas_color(int id, float r, float g, float b, float a);
void porth_canvas_gradient(int id, int radial, const float *geometry, const float *stops, int count);
void porth_canvas_pattern(int id, const uint8_t *rgba, int w, int h);
void porth_canvas_alpha(int id, float alpha);
/** 0 source-over, 1 copy, 2 clear, 3 destination-over, 4 source-in, 5 destination-in, 6 source-out, 7 destination-out, 8 source-atop, 9 destination-atop, 10 xor. */
void porth_canvas_operator(int id, int op);
/** cap: 0 butt, 1 round, 2 square. join: 0 miter, 1 round, 2 bevel. */
void porth_canvas_line(int id, float width, int cap, int join, float miter);
void porth_canvas_dash(int id, float offset, const float *dashes, int count);

void porth_canvas_begin(int id);
void porth_canvas_move_to(int id, float x, float y);
void porth_canvas_line_to(int id, float x, float y);
void porth_canvas_quad_to(int id, float x1, float y1, float x, float y);
void porth_canvas_cubic_to(int id, float x1, float y1, float x2, float y2, float x, float y);
void porth_canvas_arc(int id, float cx, float cy, float r, float a0, float a1, int ccw);
void porth_canvas_rect(int id, float x, float y, float w, float h);
void porth_canvas_round_rect(int id, float x, float y, float w, float h, float r);
void porth_canvas_close(int id);
void porth_canvas_fill(int id, int even_odd);
/** A Path2D's commands (7 numbers each: an op's code, then its numbers) filled (mode 0), stroked (1) or clipped (2). */
void porth_canvas_path(int id, int mode, int even_odd, const float *ops, int count);
/** SVG path data as Path2D commands into out (capacity of them at most): how many it has. */
int porth_canvas_parse_path(const char *data, float *out, int capacity);
void porth_canvas_stroke(int id);
void porth_canvas_clip(int id, int even_odd);

void porth_canvas_fill_rect(int id, float x, float y, float w, float h);
void porth_canvas_stroke_rect(int id, float x, float y, float w, float h);
void porth_canvas_clear_rect(int id, float x, float y, float w, float h);
void porth_canvas_draw_image(int id, const uint8_t *rgba, int w, int h, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh);
void porth_canvas_draw_image_kept(int id, const uint8_t *rgba, int w, int h, double key, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh);
void porth_canvas_draw_canvas(int id, int src, float sx, float sy, float sw, float sh, float dx, float dy, float dw, float dh);
void porth_canvas_pattern_kept(int id, const uint8_t *rgba, int w, int h, double key);

/** Selects a face by CSS family name: 1 found, 0 a fallback stands in, -1 no font at all. */
int porth_canvas_font(int id, const char *family, float size, int bold, int italic);
/** Draws at the alphabetic baseline. */
void porth_canvas_text(int id, const char *utf8, float x, float y, int stroke);
/** out[7]: advance, font ascent, font descent, then the ink box x, y, w, h relative to the origin. */
void porth_canvas_measure(int id, const char *utf8, float *out);

/** The number-only calls above by index: see the switch in porth_canvas.c. */
void porth_canvas_op(int id, int op, float a, float b, float c, float d, float e, float f);

/** With the drawing on a thread of its own (porth_canvas.c), calls reach it in batches: this sends what is queued. */
void porth_canvas_flush(void);

#endif
