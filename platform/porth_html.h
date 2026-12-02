// The page's HTML and CSS, laid out and painted into an overlay over the canvas: see porth_html.cpp
#ifndef PORTH_HTML_H
#define PORTH_HTML_H

/** Lays out and paints a document (its styles in it) at width x height CSS pixels, scale device pixels to one.
 * Laid out again only when the text or the size changed. 1 when anything was painted, 0 when the overlay is empty. */
int porth_html_render(const char *html, double width, double height, double scale);
/** Paints the laid-out document again: a :hover changed, or a canvas in it was drawn on. */
int porth_html_repaint(void);
/** Whether the last paint drew a canvas: the page then paints again each frame, as its pixels change. */
int porth_html_has_canvas(void);
/** Paints again only where canvases in the page are: what to call when only they changed. 1 when it did. */
int porth_html_repaint_canvases(void);
/** The part of the overlay changed since this was last asked, in device pixels (the rest uploaded already): 0 when none. */
int porth_html_dirty(int *x, int *y, int *w, int *h);
/** The overlay's pixels, premultiplied ARGB (plutovg's), or NULL when it is empty. */
const unsigned char *porth_html_pixels(int *w, int *h, int *stride);
/** The id (data-porth) of the element under a point in CSS pixels, 0 when the canvas is: nothing there paints or is
 * pressable. *repaint is 1 when a :hover changed. */
int porth_html_hit(double x, double y, int *repaint);
/** The pointer left the window: 1 when a :hover changed. */
int porth_html_leave(void);
/** The CSS cursor of the element last under the pointer, "" for none. */
const char *porth_html_cursor(void);

/** Uploads the overlay's pixels to the texture porth.c composes over the canvas, or hides it when there are none. */
void porth_overlay_update(void);

#endif
