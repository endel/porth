// The page's HTML and CSS, laid out and painted into an overlay over the canvas: see porth_html.cpp
#ifndef PORTH_HTML_H
#define PORTH_HTML_H

#include <stddef.h>
#include <stdint.h>

/** Lays out and paints a document (its styles in it) at width x height CSS pixels, scale device pixels to one.
 * Laid out again only when the text or the size changed. 1 when anything was painted, 0 when the overlay is empty. */
int porth_html_render(const char *html, double width, double height, double scale);
/** Makes the content of the element numbered id (data-porth) again from markup, as runtime/overlay.js writes it when
 * the DOM marked that element changed: 1 when it did, 0 when it could not (no such element, or one in a table, an SVG
 * or a select, whose content litehtml reads otherwise): then the page is written whole. Laid out at the next
 * porth_html_update. */
int porth_html_patch(int id, const char *inner);
/** Sets the style attribute of the element numbered id, its styles computed again in place (no markup made again): 1
 * when it did, 0 when it could not (no such element, or one in an SVG). Laid out at the next porth_html_update. */
int porth_html_style(int id, const char *text);
/** Lays the document out again when parts of it were made again (porth_html_patch) or the size changed, and paints it
 * (only where it changed, when it can; canvases: the canvases in the page drawn on since they were painted): 1 when
 * anything was painted. */
int porth_html_update(double width, double height, double scale, const int *canvases, int count);
/** Paints the laid-out document again: a :hover changed, or what animates moved. */
// canvases: whether a canvas in the page was drawn on since it was painted (a partial paint paints them too)
int porth_html_repaint(const int *canvases, int count);
/** Keeps a data: URL as porth-data:id, which the page names in its place. */
void porth_html_data(int id, const char *url);
/** Sets this frame's values of what animates or is in a transition (opacity, transforms): 1 when any changed, for a
 * repaint. */
int porth_html_tick(void);
/** Paints again only where canvases in the page are: what to call when only they changed. 1 when it did. */
int porth_html_repaint_canvases(const int *canvases, int count);
/** The part of the overlay changed since this was last asked, in device pixels (the rest uploaded already): 0 when none. */
int porth_html_dirty(int *x, int *y, int *w, int *h);
/** The overlay's pixels, premultiplied ARGB (plutovg's), or NULL when it is empty. */
const unsigned char *porth_html_pixels(int *w, int *h, int *stride);
/** The id (data-porth) of the element under a point in CSS pixels, 0 when the canvas is: nothing there paints or is
 * pressable. *repaint is 1 when a :hover changed. */
int porth_html_hit(double x, double y, int *repaint);
/** The border box of the element numbered id (data-porth) as last laid out, then its borders: out[8] (x, y, width,
 * height, left, top, right, bottom). 0 when it was not laid out. */
int porth_html_box(int id, double *out);
/* An element scrolled to (x, y) CSS pixels: 0 when the page has no such element. */
int porth_html_scroll(int id, double x, double y);
/* 17 numbers: padding, margin and border widths (top, right, bottom, left), font size, line height, width, height,
 * overflow (0 visible, 1 hidden, 2 scroll, 3 auto) */
int porth_html_computed(int id, double *out);
double porth_html_transition(int id, const char *property);
/** An SVG file's pixels at its own size, straight RGBA in a buffer free() releases: 1 when bytes are an SVG it drew. */
int porth_html_decode_svg(const uint8_t *bytes, size_t size, int *w, int *h, unsigned char **rgba);
/** The CSS cursor of the element last under the pointer, "" for none. */
const char *porth_html_cursor(void);

/* A font-family list at a weight and style, for the canvas's text: kept for the program's life. porth_fonts_version
 * moves when faces are registered, after which a list asked for again may have others. */
struct plutovg_font_face;
struct porth_font_list;
extern int porth_fonts_version;
struct porth_font_list *porth_font_list_of(const char *families, int weight, int italic);
/** The face a character is drawn with; for a space the list's first, whose metrics a line has. */
struct plutovg_font_face *porth_font_list_face(struct porth_font_list *list, uint32_t codepoint);
/** Whether the first face draws every ASCII character. */
int porth_font_list_ascii(const struct porth_font_list *list);
/** Registers the @font-face rules in CSS text, each once. */
void porth_font_faces(const char *css);

/** Uploads the overlay's pixels to the texture porth.c composes over the canvas, or hides it when there are none. */
void porth_overlay_update(void);
/** For a part of the overlay whose pixels another thread makes: whether they can go to the texture from there (a GL
 * thread runs and the texture holds x, y, w, h). Then the upload has its place among what was queued for the GL
 * thread, and porth_overlay_part must be called once for it, by one thread, in the order of these calls. */
int porth_overlay_part_expect(int x, int y, int w, int h);
/** The part's pixels, w * h premultiplied ARGB words in a buffer free() releases, or NULL to leave the part as it is. */
void porth_overlay_part(unsigned char *px, int x, int y, int w, int h);

#endif

/** What shows through a window canvas's transparent pixels: the root's background, or white. 0xAARRGGBB */
uint32_t porth_html_backdrop(void);
