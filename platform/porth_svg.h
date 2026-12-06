// SVG filters nanosvg does not draw, for the page's SVG images (platform/porth_html.cpp): see porth_svg.cpp
#ifndef PORTH_SVG_H
#define PORTH_SVG_H

#include <cstdint>
#include <string>
#include <vector>

// a noise an SVG paints with a filter (feTurbulence, then feColorMatrix): its region in the SVG's units, and the
// filter's settings
struct svg_noise {
  float x = 0, y = 0, width = 0, height = 0;
  float frequency_x = 0, frequency_y = 0;
  int octaves = 1;
  bool fractal = false, stitch = false;
  long seed = 0;
  bool has_matrix = false;
  float matrix[20] = {};
};

/** An SVG's text with the filters nanosvg cannot draw taken out: an element a noise filter paints is removed and its
 * noise added to noises (to paint over the rest, porth_svg_paint_noise); any other filter is dropped, and its element
 * drawn without it (a roughened edge smooth, a blur sharp). */
std::string porth_svg_prepare(const std::string &svg, std::vector<svg_noise> &noises);

/** A noise painted over w x h premultiplied ARGB pixels (plutovg's), scale pixels to one of the SVG's units. */
void porth_svg_paint_noise(const svg_noise &noise, unsigned char *pixels, int stride, int w, int h, float scale_x, float scale_y);

#endif
