// porth_html.h where litehtml is not built (iOS, for now): the overlay is always empty, and the canvas takes every
// pointer event
#include "porth_html.h"
#include <stddef.h>

int porth_html_render(const char *html, double width, double height, double scale) { (void)html; (void)width; (void)height; (void)scale; return 0; }
int porth_html_patch(int id, const char *inner) { (void)id; (void)inner; return 0; }
int porth_html_style(int id, const char *text) { (void)id; (void)text; return 0; }
int porth_html_update(double width, double height, double scale, const int *canvases, int count) { (void)width; (void)height; (void)scale; (void)canvases; (void)count; return 0; }
int porth_html_repaint(const int *canvases, int count) { (void)canvases; (void)count; return 0; }
int porth_html_tick(void) { return 0; }
void porth_html_data(int id, const char *url) { (void)id; (void)url; }
int porth_html_box(int id, double *out) { (void)id; (void)out; return 0; }
int porth_html_decode_svg(const uint8_t *bytes, size_t size, int *w, int *h, unsigned char **rgba) { (void)bytes; (void)size; (void)w; (void)h; (void)rgba; return 0; }
int porth_html_repaint_canvases(const int *canvases, int count) { (void)canvases; (void)count; return 0; }
int porth_html_dirty(int *x, int *y, int *w, int *h) { *x = *y = *w = *h = 0; return 0; }
const unsigned char *porth_html_pixels(int *w, int *h, int *stride) { (void)w; (void)h; (void)stride; return NULL; }
int porth_html_hit(double x, double y, int *repaint) { (void)x; (void)y; *repaint = 0; return 0; }
const char *porth_html_cursor(void) { return ""; }
