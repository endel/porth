// The page's HTML and CSS: laid out by litehtml and painted with plutovg into an overlay the window shows over the
// canvas (porth.c composes it). runtime/overlay.js serializes the DOM whenever it changes; this parses it, lays it
// out, paints it, and says which element is under a point. Each element carries data-porth="<id>", the DOM node
// the runtime knows it by.
#include <litehtml.h>
#include <litehtml/render_item.h>
#include <plutovg.h>
#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iterator>
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

extern "C" {
#include "porth_html.h"
plutovg_font_face_cache_t *porth_canvas_fonts(void);
plutovg_surface_t *porth_canvas_surface(int id);
const char *porth_base_path(void);
const unsigned char *porth_read_file(const char *path, size_t *size);
void porth_safe_area(double *out);
}

#define NANOSVG_IMPLEMENTATION
#define NANOSVGRAST_IMPLEMENTATION
#include "nanosvg.h"
#include "nanosvgrast.h"

namespace {

using litehtml::pixel_t;

struct html_font {
  plutovg_font_face_t *face = nullptr;
  float size = 16, ascent = 0, descent = 0, x_height = 0;
  int decoration = 0;
  litehtml::web_color decoration_color;
};

struct html_image {
  plutovg_surface_t *surface = nullptr;  // a decoded image
  NSVGimage *svg = nullptr;              // or an SVG, rasterized at the size it is drawn
  int canvas = 0;                        // or a 2d canvas, read when drawn
  float w = 0, h = 0;
  // the SVG's last raster, kept while it is drawn at that size
  plutovg_surface_t *raster = nullptr;
  int raster_w = 0, raster_h = 0;
};

// a layer opacity draws into: everything between push_opacity and pop_opacity
struct layer {
  plutovg_surface_t *surface;
  plutovg_canvas_t *canvas;
  float opacity;
};

const char *const sans[] = { "Helvetica Neue", "Helvetica", "Arial", "Segoe UI", "DejaVu Sans", "Liberation Sans", "Noto Sans", "Verdana" };
const char *const serif[] = { "Times New Roman", "Times", "Georgia", "DejaVu Serif", "Liberation Serif", "Noto Serif" };
const char *const mono[] = { "Consolas", "Menlo", "Courier New", "DejaVu Sans Mono", "Liberation Mono", "Noto Sans Mono" };

std::string lower(std::string s) {
  for (auto &c : s) c = (char)std::tolower((unsigned char)c);
  return s;
}

std::string trim(const std::string &s) {
  size_t a = 0, b = s.size();
  while (a < b && (std::isspace((unsigned char)s[a]) || s[a] == '"' || s[a] == '\'')) a++;
  while (b > a && (std::isspace((unsigned char)s[b - 1]) || s[b - 1] == '"' || s[b - 1] == '\'')) b--;
  return s.substr(a, b - a);
}

// a URL's bytes: data: URLs decoded, file paths found under the working directory or beside the executable, as the
// runtime's resources.js finds them
std::string percent_decode(const std::string &s) {
  std::string out;
  for (size_t i = 0; i < s.size(); i++) {
    if (s[i] == '%' && i + 2 < s.size() && std::isxdigit((unsigned char)s[i + 1]) && std::isxdigit((unsigned char)s[i + 2])) {
      out += (char)std::strtol(s.substr(i + 1, 2).c_str(), nullptr, 16);
      i += 2;
    } else out += s[i];
  }
  return out;
}

std::string base64_decode(const std::string &s) {
  static int table[256];
  static bool ready = false;
  if (!ready) {
    for (int i = 0; i < 256; i++) table[i] = -1;
    const char *chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (int i = 0; i < 64; i++) table[(unsigned char)chars[i]] = i;
    table['-'] = 62;
    table['_'] = 63;
    ready = true;
  }
  std::string out;
  int bits = 0, value = 0;
  for (unsigned char c : s) {
    if (table[c] < 0) continue;
    value = (value << 6) | table[c];
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += (char)((value >> bits) & 0xff);
    }
  }
  return out;
}

bool read_url(const std::string &url, std::string &out) {
  if (url.rfind("data:", 0) == 0) {
    const size_t comma = url.find(',');
    if (comma == std::string::npos) return false;
    const std::string meta = url.substr(5, comma - 5), body = url.substr(comma + 1);
    out = meta.size() >= 7 && meta.compare(meta.size() - 7, 7, ";base64") == 0 ? base64_decode(body) : percent_decode(body);
    return true;
  }
  std::string path = url.rfind("file://", 0) == 0 ? url.substr(7) : url;
  const size_t cut = path.find_first_of("?#");
  if (cut != std::string::npos) path = path.substr(0, cut);
  path = percent_decode(path);
  std::vector<std::string> tries;
  const char *base = porth_base_path();
  if (path.size() > 3 && path[0] == '/' && path[2] == ':') tries.push_back(path.substr(1));
  else if (!path.empty() && path[0] == '/') {
    if (base) tries.push_back(std::string(base) + path.substr(1));
    tries.push_back("." + path);
    tries.push_back(path);
  } else {
    const std::string relative = path.rfind("./", 0) == 0 ? path.substr(2) : path;
    tries.push_back(relative);
    if (base) tries.push_back(std::string(base) + relative);
  }
  for (const auto &file : tries) {
    size_t size = 0;
    const unsigned char *bytes = porth_read_file(file.c_str(), &size);
    if (bytes) {
      out.assign((const char *)bytes, size);
      return true;
    }
  }
  return false;
}

bool is_svg(const std::string &url, const std::string &bytes) {
  if (url.rfind("data:image/svg", 0) == 0) return true;
  const std::string head = lower(bytes.substr(0, 512));
  return head.find("<svg") != std::string::npos;
}

// straight RGBA (nanosvg's raster) to plutovg's premultiplied ARGB, in place
void premultiply_rgba(unsigned char *p, int w, int h) {
  for (int i = 0; i < w * h; i++, p += 4) {
    const unsigned a = p[3], r = p[0] * a / 255, g = p[1] * a / 255, b = p[2] * a / 255;
    const uint32_t argb = (a << 24) | (r << 16) | (g << 8) | b;
    std::memcpy(p, &argb, 4);
  }
}

class container : public litehtml::document_container {
 public:
  plutovg_surface_t *surface = nullptr;
  plutovg_canvas_t *main = nullptr;
  std::vector<layer> layers;
  float scale = 1, width = 0, height = 0;
  std::string cursor;
  std::unordered_map<std::string, html_image> images;
  bool has_canvas = false;
  // where canvases were drawn in the last whole paint, in CSS pixels: repainted alone when only they changed
  std::vector<litehtml::position> canvas_rects;
  bool recording = true;

  ~container() override { clear_images(); }

  void clear_images() {
    for (auto &entry : images) {
      if (entry.second.surface) plutovg_surface_destroy(entry.second.surface);
      if (entry.second.raster) plutovg_surface_destroy(entry.second.raster);
      if (entry.second.svg) nsvgDelete(entry.second.svg);
    }
    images.clear();
  }

  plutovg_canvas_t *cv() { return layers.empty() ? main : layers.back().canvas; }

  // a new surface the size of the window's, drawn on in CSS pixels
  void begin(int w, int h) {
    if (!surface || plutovg_surface_get_width(surface) != w || plutovg_surface_get_height(surface) != h) {
      if (main) plutovg_canvas_destroy(main);
      if (surface) plutovg_surface_destroy(surface);
      surface = plutovg_surface_create(w, h);
      main = plutovg_canvas_create(surface);
    }
    const plutovg_color_t clear = { 0, 0, 0, 0 };
    plutovg_surface_clear(surface, &clear);
    plutovg_canvas_reset_matrix(main);
    plutovg_canvas_scale(main, scale, scale);
  }

  static void color(plutovg_canvas_t *c, const litehtml::web_color &col, float alpha = 1) {
    plutovg_canvas_set_rgba(c, col.red / 255.f, col.green / 255.f, col.blue / 255.f, col.alpha / 255.f * alpha);
  }

  // a rounded rectangle added to the current path
  static void add_rounded(plutovg_canvas_t *c, float x, float y, float w, float h, const litehtml::border_radiuses &r) {
    if (w <= 0 || h <= 0) return;
    const float k = 0.5522847f;
    const float tlx = r.top_left_x, tly = r.top_left_y, trx = r.top_right_x, try_ = r.top_right_y;
    const float brx = r.bottom_right_x, bry = r.bottom_right_y, blx = r.bottom_left_x, bly = r.bottom_left_y;
    plutovg_canvas_move_to(c, x + tlx, y);
    plutovg_canvas_line_to(c, x + w - trx, y);
    if (trx > 0 && try_ > 0) plutovg_canvas_cubic_to(c, x + w - trx + trx * k, y, x + w, y + try_ - try_ * k, x + w, y + try_);
    plutovg_canvas_line_to(c, x + w, y + h - bry);
    if (brx > 0 && bry > 0) plutovg_canvas_cubic_to(c, x + w, y + h - bry + bry * k, x + w - brx + brx * k, y + h, x + w - brx, y + h);
    plutovg_canvas_line_to(c, x + blx, y + h);
    if (blx > 0 && bly > 0) plutovg_canvas_cubic_to(c, x + blx - blx * k, y + h, x, y + h - bly + bly * k, x, y + h - bly);
    plutovg_canvas_line_to(c, x, y + tly);
    if (tlx > 0 && tly > 0) plutovg_canvas_cubic_to(c, x, y + tly - tly * k, x + tlx - tlx * k, y, x + tlx, y);
    plutovg_canvas_close_path(c);
  }
  // as the whole of a new path
  static void rounded(plutovg_canvas_t *c, float x, float y, float w, float h, const litehtml::border_radiuses &r) {
    plutovg_canvas_new_path(c);
    add_rounded(c, x, y, w, h, r);
  }
  static void rounded(plutovg_canvas_t *c, const litehtml::position &p, const litehtml::border_radiuses &r) {
    rounded(c, p.x, p.y, p.width, p.height, r);
  }

  static void apply_clip(plutovg_canvas_t *c, const litehtml::clipping *clip) {
    litehtml::clipping::apply(clip, [c](const litehtml::position &pos, const litehtml::border_radiuses &radius) {
      rounded(c, pos, radius);
      plutovg_canvas_clip(c);
    });
  }

  static void clip_layer(plutovg_canvas_t *c, const litehtml::background_layer &layer) {
    rounded(c, layer.border_box, layer.border_radius);
    plutovg_canvas_clip(c);
    plutovg_canvas_new_path(c);
    plutovg_canvas_rect(c, layer.clip_box.x, layer.clip_box.y, layer.clip_box.width, layer.clip_box.height);
    plutovg_canvas_clip(c);
  }

  // --- fonts

  plutovg_font_face_t *pick_face(const std::string &families, bool bold, bool italic) {
    plutovg_font_face_cache_t *cache = porth_canvas_fonts();
    auto try_list = [&](const char *const *names, size_t n) -> plutovg_font_face_t * {
      for (size_t i = 0; i < n; i++) if (auto *f = plutovg_font_face_cache_get(cache, names[i], bold, italic)) return f;
      return nullptr;
    };
    size_t start = 0;
    while (start <= families.size()) {
      size_t comma = families.find(',', start);
      if (comma == std::string::npos) comma = families.size();
      const std::string name = trim(families.substr(start, comma - start)), key = lower(name);
      plutovg_font_face_t *face = nullptr;
      if (key == "serif") face = try_list(serif, std::size(serif));
      else if (key == "monospace") face = try_list(mono, std::size(mono));
      else if (key == "sans-serif" || key == "system-ui" || key == "ui-sans-serif" || key == "-apple-system") face = try_list(sans, std::size(sans));
      else if (!name.empty()) face = plutovg_font_face_cache_get(cache, name.c_str(), bold, italic);
      if (face) return face;
      start = comma + 1;
    }
    if (auto *f = try_list(sans, std::size(sans))) return f;
    return bold || italic ? pick_face(families, false, false) : nullptr;
  }

  litehtml::uint_ptr create_font(const litehtml::font_description &d, const litehtml::document *, litehtml::font_metrics *fm) override {
    auto *f = new html_font;
    f->size = d.size;
    f->face = pick_face(d.family, d.weight >= 600, d.style == litehtml::font_style_italic);
    f->decoration = d.decoration_line;
    f->decoration_color = d.decoration_color;
    float ascent = f->size * 0.8f, descent = -f->size * 0.2f, gap = 0;
    if (f->face) plutovg_font_face_get_metrics(f->face, f->size, &ascent, &descent, &gap, nullptr);
    f->ascent = ascent;
    f->descent = -descent;
    float x_height = f->size * 0.5f, zero = f->size * 0.5f;
    if (f->face) {
      plutovg_rect_t box;
      float advance = 0, bearing = 0;
      plutovg_font_face_get_glyph_metrics(f->face, f->size, 'x', &advance, &bearing, &box);
      if (box.h > 0) x_height = box.h;
      plutovg_font_face_get_glyph_metrics(f->face, f->size, '0', &advance, &bearing, &box);
      if (advance > 0) zero = advance;
    }
    f->x_height = x_height;
    if (fm) {
      fm->font_size = f->size;
      fm->ascent = f->ascent;
      fm->descent = f->descent;
      fm->height = f->ascent + f->descent + gap;
      fm->x_height = x_height;
      fm->ch_width = zero;
      fm->draw_spaces = false;
      fm->sub_shift = f->size * 0.2f;
      fm->super_shift = f->size * 0.35f;
    }
    return (litehtml::uint_ptr)f;
  }

  void delete_font(litehtml::uint_ptr font) override { delete (html_font *)font; }

  pixel_t text_width(const char *text, litehtml::uint_ptr font) override {
    auto *f = (html_font *)font;
    if (!f || !f->face) return std::strlen(text) * (f ? f->size * 0.5f : 8);
    return plutovg_font_face_text_extents(f->face, f->size, text, -1, PLUTOVG_TEXT_ENCODING_UTF8, nullptr);
  }

  void draw_text(litehtml::uint_ptr, const char *text, litehtml::uint_ptr font, litehtml::web_color col, const litehtml::position &pos, const litehtml::clipping *clip) override {
    auto *f = (html_font *)font;
    if (!f || !f->face) return;
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    plutovg_canvas_set_font_face(c, f->face);
    plutovg_canvas_set_font_size(c, f->size);
    color(c, col);
    const float baseline = pos.y + f->ascent;
    plutovg_canvas_new_path(c);
    const float advance = plutovg_canvas_fill_text(c, text, -1, PLUTOVG_TEXT_ENCODING_UTF8, pos.x, baseline);
    if (f->decoration) {
      const float thick = std::max(1.f, f->size / 14);
      if (!f->decoration_color.is_current_color) color(c, f->decoration_color);
      if (f->decoration & litehtml::text_decoration_line_underline) plutovg_canvas_fill_rect(c, pos.x, baseline + thick, advance, thick);
      if (f->decoration & litehtml::text_decoration_line_line_through) plutovg_canvas_fill_rect(c, pos.x, baseline - f->x_height / 2, advance, thick);
      if (f->decoration & litehtml::text_decoration_line_overline) plutovg_canvas_fill_rect(c, pos.x, pos.y, advance, thick);
    }
    plutovg_canvas_restore(c);
  }

  pixel_t pt_to_px(float pt) const override { return pt * 96 / 72; }
  pixel_t get_default_font_size() const override { return 16; }
  const char *get_default_font_name() const override { return "sans-serif"; }

  // --- images

  html_image *image(const std::string &url) {
    auto found = images.find(url);
    if (found != images.end()) return &found->second;
    html_image img;
    if (url.rfind("porth-canvas:", 0) == 0) {
      img.canvas = std::atoi(url.c_str() + 13);
      if (auto *s = porth_canvas_surface(img.canvas)) {
        img.w = (float)plutovg_surface_get_width(s);
        img.h = (float)plutovg_surface_get_height(s);
      }
    } else {
      std::string bytes;
      if (read_url(url, bytes)) {
        if (is_svg(url, bytes)) {
          std::string text = bytes;
          img.svg = nsvgParse(text.data(), "px", 96);
          if (img.svg) {
            img.w = img.svg->width;
            img.h = img.svg->height;
          }
        } else {
          img.surface = plutovg_surface_load_from_image_data(bytes.data(), (int)bytes.size());
          if (img.surface) {
            img.w = (float)plutovg_surface_get_width(img.surface);
            img.h = (float)plutovg_surface_get_height(img.surface);
          }
        }
      }
    }
    return &(images[url] = img);
  }

  // the image's pixels for drawing at w x h device pixels: an SVG is rasterized at that size
  plutovg_surface_t *pixels(html_image *img, int w, int h) {
    if (img->canvas) {
      has_canvas = true;
      return porth_canvas_surface(img->canvas);
    }
    if (img->surface) return img->surface;
    if (!img->svg || w <= 0 || h <= 0 || img->w <= 0 || img->h <= 0) return nullptr;
    if (img->raster && img->raster_w == w && img->raster_h == h) return img->raster;
    if (img->raster) plutovg_surface_destroy(img->raster);
    img->raster = plutovg_surface_create(w, h);
    NSVGrasterizer *r = nsvgCreateRasterizer();
    const float sx = w / img->w, sy = h / img->h;
    // nanosvg scales uniformly: the smaller of the two, centred as preserveAspectRatio's default would
    const float s = std::min(sx, sy);
    std::vector<unsigned char> rgba((size_t)w * h * 4);
    nsvgRasterize(r, img->svg, (w - img->w * s) / 2, (h - img->h * s) / 2, s, rgba.data(), w, h, w * 4);
    nsvgDeleteRasterizer(r);
    premultiply_rgba(rgba.data(), w, h);
    unsigned char *dst = plutovg_surface_get_data(img->raster);
    const int stride = plutovg_surface_get_stride(img->raster);
    for (int y = 0; y < h; y++) std::memcpy(dst + (size_t)y * stride, rgba.data() + (size_t)y * w * 4, (size_t)w * 4);
    img->raster_w = w;
    img->raster_h = h;
    return img->raster;
  }

  void load_image(const char *src, const char *, bool) override { if (src && *src) image(src); }

  void get_image_size(const char *src, const char *, litehtml::size &sz) override {
    if (!src || !*src) return;
    html_image *img = image(src);
    sz.width = img->w;
    sz.height = img->h;
  }

  void draw_image(litehtml::uint_ptr, const litehtml::background_layer &layer, const std::string &url, const std::string &, const litehtml::clipping *clip) override {
    if (url.empty() || layer.origin_box.width.value() <= 0 || layer.origin_box.height.value() <= 0) return;
    html_image *img = image(url);
    const int dw = (int)std::ceil(layer.origin_box.width.value() * scale), dh = (int)std::ceil(layer.origin_box.height.value() * scale);
    plutovg_surface_t *px = pixels(img, dw, dh);
    if (img->canvas && recording) canvas_rects.push_back(layer.origin_box);
    if (!px) return;
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    clip_layer(c, layer);
    const float iw = (float)plutovg_surface_get_width(px), ih = (float)plutovg_surface_get_height(px);
    plutovg_matrix_t m;
    plutovg_matrix_init_translate(&m, layer.origin_box.x, layer.origin_box.y);
    plutovg_matrix_scale(&m, layer.origin_box.width / iw, layer.origin_box.height / ih);
    const bool tiled = layer.repeat != litehtml::background_repeat_no_repeat;
    plutovg_canvas_set_texture(c, px, tiled ? PLUTOVG_TEXTURE_TYPE_TILED : PLUTOVG_TEXTURE_TYPE_PLAIN, 1, &m);
    plutovg_canvas_new_path(c);
    if (tiled) plutovg_canvas_rect(c, layer.clip_box.x, layer.clip_box.y, layer.clip_box.width, layer.clip_box.height);
      else plutovg_canvas_rect(c, layer.origin_box.x, layer.origin_box.y, layer.origin_box.width, layer.origin_box.height);
    plutovg_canvas_fill(c);
    plutovg_canvas_restore(c);
  }

  // --- inline SVG

  litehtml::uint_ptr svg_load(const char *code) override {
    std::string text = code;
    NSVGimage *svg = nsvgParse(text.data(), "px", 96);
    if (!svg) return 0;
    auto *img = new html_image;
    img->svg = svg;
    img->w = svg->width;
    img->h = svg->height;
    return (litehtml::uint_ptr)img;
  }

  litehtml::size svg_size(litehtml::uint_ptr id) override {
    auto *img = (html_image *)id;
    return img ? litehtml::size(img->w, img->h) : litehtml::size(0, 0);
  }

  void svg_draw(litehtml::uint_ptr, litehtml::uint_ptr id, const litehtml::position &pos, const litehtml::web_color &, const litehtml::clipping *clip) override {
    auto *img = (html_image *)id;
    if (!img || pos.width.value() <= 0 || pos.height.value() <= 0) return;
    plutovg_surface_t *px = pixels(img, (int)std::ceil(pos.width.value() * scale), (int)std::ceil(pos.height.value() * scale));
    if (!px) return;
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    plutovg_matrix_t m;
    plutovg_matrix_init_translate(&m, pos.x, pos.y);
    plutovg_matrix_scale(&m, pos.width / plutovg_surface_get_width(px), pos.height / plutovg_surface_get_height(px));
    plutovg_canvas_set_texture(c, px, PLUTOVG_TEXTURE_TYPE_PLAIN, 1, &m);
    plutovg_canvas_new_path(c);
    plutovg_canvas_rect(c, pos.x, pos.y, pos.width, pos.height);
    plutovg_canvas_fill(c);
    plutovg_canvas_restore(c);
  }

  // --- backgrounds

  void draw_solid_fill(litehtml::uint_ptr, const litehtml::background_layer &layer, const litehtml::web_color &col, const litehtml::clipping *clip) override {
    if (col.alpha == 0) return;
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    clip_layer(c, layer);
    color(c, col);
    plutovg_canvas_paint(c);
    plutovg_canvas_restore(c);
  }

  static std::vector<plutovg_gradient_stop_t> stops(const litehtml::background_layer::gradient_base &g) {
    std::vector<plutovg_gradient_stop_t> out;
    for (const auto &p : g.color_points) {
      plutovg_gradient_stop_t s;
      s.offset = p.offset;
      s.color = { p.color.red / 255.f, p.color.green / 255.f, p.color.blue / 255.f, p.color.alpha / 255.f };
      out.push_back(s);
    }
    return out;
  }

  void draw_linear_gradient(litehtml::uint_ptr, const litehtml::background_layer &layer, const litehtml::background_layer::linear_gradient &g, const litehtml::clipping *clip) override {
    auto s = stops(g);
    if (s.empty()) return;
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    clip_layer(c, layer);
    // the points are relative to the layer's origin box
    const float ox = layer.origin_box.x, oy = layer.origin_box.y;
    plutovg_canvas_set_linear_gradient(c, ox + g.start.x, oy + g.start.y, ox + g.end.x, oy + g.end.y, PLUTOVG_SPREAD_METHOD_PAD, s.data(), (int)s.size(), nullptr);
    plutovg_canvas_paint(c);
    plutovg_canvas_restore(c);
  }

  void draw_radial_gradient(litehtml::uint_ptr, const litehtml::background_layer &layer, const litehtml::background_layer::radial_gradient &g, const litehtml::clipping *clip) override {
    auto s = stops(g);
    if (s.empty() || g.radius.x <= 0 || g.radius.y <= 0) return;
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    clip_layer(c, layer);
    const float cx = layer.origin_box.x + g.position.x, cy = layer.origin_box.y + g.position.y;
    // an ellipse: a circle of the x radius, its y scaled about the centre
    plutovg_matrix_t m;
    plutovg_matrix_init_translate(&m, cx, cy);
    plutovg_matrix_scale(&m, 1, g.radius.y / g.radius.x);
    plutovg_matrix_translate(&m, -cx, -cy);
    plutovg_canvas_set_radial_gradient(c, cx, cy, g.radius.x, cx, cy, 0, PLUTOVG_SPREAD_METHOD_PAD, s.data(), (int)s.size(), &m);
    plutovg_canvas_paint(c);
    plutovg_canvas_restore(c);
  }

  // plutovg has no conic gradient: the colours' mean stands in
  void draw_conic_gradient(litehtml::uint_ptr, const litehtml::background_layer &layer, const litehtml::background_layer::conic_gradient &g, const litehtml::clipping *clip) override {
    if (g.color_points.empty()) return;
    float r = 0, gr = 0, b = 0, a = 0;
    for (const auto &p : g.color_points) {
      r += p.color.red;
      gr += p.color.green;
      b += p.color.blue;
      a += p.color.alpha;
    }
    const float n = (float)g.color_points.size();
    const litehtml::web_color mean((litehtml::byte)(r / n), (litehtml::byte)(gr / n), (litehtml::byte)(b / n), (litehtml::byte)(a / n));
    draw_solid_fill(0, layer, mean, clip);
  }

  // --- borders

  void draw_borders(litehtml::uint_ptr, const litehtml::borders &bd, const litehtml::position &p, bool, const litehtml::clipping *clip) override {
    auto width = [](const litehtml::border &b) -> float { return b.style > litehtml::border_style_hidden && b.color.alpha > 0 ? (float)b.width : 0.f; };
    const float t = width(bd.top), r = width(bd.right), b = width(bd.bottom), l = width(bd.left);
    if (t <= 0 && r <= 0 && b <= 0 && l <= 0) return;
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    litehtml::border_radiuses inner = bd.radius;
    inner.top_left_x -= l; inner.top_left_y -= t;
    inner.top_right_x -= r; inner.top_right_y -= t;
    inner.bottom_right_x -= r; inner.bottom_right_y -= b;
    inner.bottom_left_x -= l; inner.bottom_left_y -= b;
    inner.fix_values();
    const float ix = p.x + l, iy = p.y + t, iw = p.width - l - r, ih = p.height - t - b;
    const bool same = bd.top.color == bd.right.color && bd.top.color == bd.bottom.color && bd.top.color == bd.left.color;
    const bool dashed = bd.top.style == litehtml::border_style_dashed || bd.top.style == litehtml::border_style_dotted;
    if (same && dashed && t == r && t == b && t == l) {
      // a dashed or dotted line along the middle of the border
      const float w = t, dash = bd.top.style == litehtml::border_style_dotted ? w : w * 3;
      const float dashes[2] = { dash, bd.top.style == litehtml::border_style_dotted ? w : w * 2 };
      litehtml::border_radiuses mid = bd.radius;
      mid.top_left_x -= w / 2; mid.top_left_y -= w / 2; mid.top_right_x -= w / 2; mid.top_right_y -= w / 2;
      mid.bottom_right_x -= w / 2; mid.bottom_right_y -= w / 2; mid.bottom_left_x -= w / 2; mid.bottom_left_y -= w / 2;
      mid.fix_values();
      rounded(c, p.x + w / 2, p.y + w / 2, p.width - w, p.height - w, mid);
      plutovg_canvas_set_line_width(c, w);
      plutovg_canvas_set_dash(c, 0, dashes, 2);
      color(c, bd.top.color);
      plutovg_canvas_stroke(c);
    } else {
      // the ring between the outer and inner edges
      rounded(c, p, bd.radius);
      add_rounded(c, ix, iy, iw, ih, inner);
      plutovg_canvas_set_fill_rule(c, PLUTOVG_FILL_RULE_EVEN_ODD);
      if (same) {
        color(c, bd.top.color);
        plutovg_canvas_fill(c);
      } else {
        // each side its own colour: the ring clipped to the side's trapezoid
        plutovg_canvas_clip(c);
        plutovg_canvas_set_fill_rule(c, PLUTOVG_FILL_RULE_NON_ZERO);
        const float x0 = p.x, y0 = p.y, x1 = p.x + p.width, y1 = p.y + p.height;
        auto side = [&](const litehtml::border &bdr, float ax, float ay, float bx, float by, float cx_, float cy_, float dx, float dy) {
          if (width(bdr) <= 0) return;
          plutovg_canvas_new_path(c);
          plutovg_canvas_move_to(c, ax, ay);
          plutovg_canvas_line_to(c, bx, by);
          plutovg_canvas_line_to(c, cx_, cy_);
          plutovg_canvas_line_to(c, dx, dy);
          plutovg_canvas_close_path(c);
          color(c, bdr.color);
          plutovg_canvas_fill(c);
        };
        side(bd.top, x0, y0, x1, y0, ix + iw, iy, ix, iy);
        side(bd.right, x1, y0, x1, y1, ix + iw, iy + ih, ix + iw, iy);
        side(bd.bottom, x1, y1, x0, y1, ix, iy + ih, ix + iw, iy + ih);
        side(bd.left, x0, y1, x0, y0, ix, iy, ix, iy + ih);
      }
    }
    plutovg_canvas_restore(c);
  }

  // a blurred shadow, as rings of the shape at falling alpha: no blur filter in plutovg
  void draw_box_shadow(litehtml::uint_ptr, const litehtml::position &box, const litehtml::border_radiuses &radius, const litehtml::shadow_paint &s, const litehtml::clipping *clip) override {
    if (s.color.alpha == 0) return;
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    const float blur = std::max(0.f, (float)s.blur), spread = s.spread;
    const int steps = blur > 0 ? std::min(12, std::max(3, (int)(blur / 2))) : 1;
    auto grown = [&](float by) {
      litehtml::border_radiuses r = radius;
      r.top_left_x += by; r.top_left_y += by; r.top_right_x += by; r.top_right_y += by;
      r.bottom_right_x += by; r.bottom_right_y += by; r.bottom_left_x += by; r.bottom_left_y += by;
      r.fix_values();
      return r;
    };
    if (!s.inset) {
      // only outside the box
      plutovg_canvas_new_path(c);
      plutovg_canvas_rect(c, -1e5f, -1e5f, 2e5f, 2e5f);
      add_rounded(c, box.x, box.y, box.width, box.height, radius);
      plutovg_canvas_set_fill_rule(c, PLUTOVG_FILL_RULE_EVEN_ODD);
      plutovg_canvas_clip(c);
      plutovg_canvas_set_fill_rule(c, PLUTOVG_FILL_RULE_NON_ZERO);
      for (int i = 0; i < steps; i++) {
        const float by = spread + blur * (1 - (float)i / steps) - blur / 2;
        rounded(c, box.x + s.x - by, box.y + s.y - by, box.width + 2 * by, box.height + 2 * by, grown(by));
        color(c, s.color, 1.f / steps);
        plutovg_canvas_fill(c);
      }
    } else {
      rounded(c, box, radius);
      plutovg_canvas_clip(c);
      for (int i = 0; i < steps; i++) {
        const float by = spread + blur * (float)i / steps;
        plutovg_canvas_new_path(c);
        plutovg_canvas_rect(c, box.x - 1e4f, box.y - 1e4f, box.width + 2e4f, box.height + 2e4f);
        add_rounded(c, box.x + s.x + by, box.y + s.y + by, box.width - 2 * by, box.height - 2 * by, grown(-by));
        plutovg_canvas_set_fill_rule(c, PLUTOVG_FILL_RULE_EVEN_ODD);
        color(c, s.color, 1.f / steps);
        plutovg_canvas_fill(c);
      }
    }
    plutovg_canvas_restore(c);
  }

  // --- opacity: a layer the size of the window, composed at the opacity when it closes

  void push_opacity(litehtml::uint_ptr, float opacity) override {
    layer l;
    l.surface = plutovg_surface_create(plutovg_surface_get_width(surface), plutovg_surface_get_height(surface));
    l.canvas = plutovg_canvas_create(l.surface);
    plutovg_canvas_scale(l.canvas, scale, scale);
    l.opacity = opacity;
    layers.push_back(l);
  }

  void pop_opacity(litehtml::uint_ptr) override {
    if (layers.empty()) return;
    layer l = layers.back();
    layers.pop_back();
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    plutovg_canvas_reset_matrix(c);
    plutovg_canvas_set_texture(c, l.surface, PLUTOVG_TEXTURE_TYPE_PLAIN, l.opacity, nullptr);
    plutovg_canvas_paint(c);
    plutovg_canvas_restore(c);
    plutovg_canvas_destroy(l.canvas);
    plutovg_surface_destroy(l.surface);
  }

  // --- markers and controls

  void draw_list_marker(litehtml::uint_ptr, const litehtml::list_marker &m, const litehtml::clipping *clip) override {
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    color(c, m.color);
    plutovg_canvas_new_path(c);
    const float x = m.pos.x, y = m.pos.y, w = m.pos.width, h = m.pos.height;
    if (m.marker_type == litehtml::list_style_type_circle) {
      plutovg_canvas_ellipse(c, x + w / 2, y + h / 2, w / 2, h / 2);
      plutovg_canvas_set_line_width(c, std::max(1.f, w / 8));
      plutovg_canvas_stroke(c);
    } else if (m.marker_type == litehtml::list_style_type_disc) {
      plutovg_canvas_ellipse(c, x + w / 2, y + h / 2, w / 2, h / 2);
      plutovg_canvas_fill(c);
    } else if (m.marker_type == litehtml::list_style_type_square) {
      plutovg_canvas_rect(c, x, y, w, h);
      plutovg_canvas_fill(c);
    }
    plutovg_canvas_restore(c);
  }

  void stroke_marker(const litehtml::position &pos, const litehtml::web_color &col, const litehtml::clipping *clip, bool check) {
    plutovg_canvas_t *c = cv();
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    color(c, col);
    plutovg_canvas_set_line_width(c, std::max(1.5f, (float)pos.height / 8));
    plutovg_canvas_set_line_cap(c, PLUTOVG_LINE_CAP_ROUND);
    plutovg_canvas_set_line_join(c, PLUTOVG_LINE_JOIN_ROUND);
    plutovg_canvas_new_path(c);
    const float x = pos.x, y = pos.y, w = pos.width, h = pos.height;
    if (check) {
      plutovg_canvas_move_to(c, x, y + h * 0.55f);
      plutovg_canvas_line_to(c, x + w * 0.35f, y + h);
      plutovg_canvas_line_to(c, x + w, y);
    } else {
      plutovg_canvas_move_to(c, x + w * 0.2f, y + h * 0.35f);
      plutovg_canvas_line_to(c, x + w / 2, y + h * 0.65f);
      plutovg_canvas_line_to(c, x + w * 0.8f, y + h * 0.35f);
    }
    plutovg_canvas_stroke(c);
    plutovg_canvas_restore(c);
  }
  void draw_combobox_marker(litehtml::uint_ptr, const litehtml::position &pos, const litehtml::web_color &col, const litehtml::clipping *clip) override { stroke_marker(pos, col, clip, false); }
  void draw_checkbox_marker(litehtml::uint_ptr, const litehtml::position &pos, const litehtml::web_color &col, const litehtml::clipping *clip) override { stroke_marker(pos, col, clip, true); }

  // --- the rest of the browser around the page

  void set_caption(const char *) override {}
  void set_base_url(const char *) override {}
  void link(const std::shared_ptr<litehtml::document> &, const litehtml::element::ptr &) override {}
  void on_anchor_click(const char *, const litehtml::element::ptr &) override {}
  void on_mouse_event(const litehtml::element::ptr &, litehtml::mouse_event) override {}
  void set_cursor(const char *c) override { cursor = c ? c : ""; }

  void transform_text(std::string &text, litehtml::text_transform tt) override {
    if (tt == litehtml::text_transform_uppercase) for (auto &ch : text) ch = (char)std::toupper((unsigned char)ch);
    else if (tt == litehtml::text_transform_lowercase) for (auto &ch : text) ch = (char)std::tolower((unsigned char)ch);
    else if (tt == litehtml::text_transform_capitalize) {
      bool start = true;
      for (auto &ch : text) {
        if (start && std::isalpha((unsigned char)ch)) ch = (char)std::toupper((unsigned char)ch);
        start = std::isspace((unsigned char)ch) != 0;
      }
    }
  }

  void import_css(std::string &text, const std::string &url, std::string &baseurl) override {
    std::string bytes;
    if (read_url(url, bytes)) text = bytes;
    baseurl = url;
  }

  void get_viewport(litehtml::position &viewport) const override { viewport = litehtml::position(0, 0, width, height); }

  litehtml::element::ptr create_element(const char *, const litehtml::string_map &, const std::shared_ptr<litehtml::document> &) override { return nullptr; }

  void get_media_features(litehtml::media_features &media) const override {
    media.type = litehtml::media_type_screen;
    media.width = width;
    media.height = height;
    media.device_width = width;
    media.device_height = height;
    media.color = 8;
    media.monochrome = 0;
    media.color_index = 256;
    media.resolution = 96 * scale;
    media.hover = litehtml::media_hover_hover;
    media.any_hover = litehtml::media_hover_hover;
    media.pointer = litehtml::media_pointer_fine;
    media.any_pointer = litehtml::media_pointer_fine;
  }

  void get_language(std::string &language, std::string &culture) const override {
    language = "en";
    culture = "US";
  }
};

container *page = nullptr;
litehtml::document::ptr doc;
std::string last_html;

// env() is CSS litehtml does not know, and a value using it is dropped whole: `max(20px, env(safe-area-inset-left,
// 0px))` would leave a property unset. The safe area's insets are the window's, any other name its fallback
std::string resolve_env(const std::string &text) {
  if (text.find("env(") == std::string::npos) return text;
  double safe[4] = { 0, 0, 0, 0 };
  porth_safe_area(safe);
  std::string out;
  size_t at = 0;
  for (;;) {
    const size_t start = text.find("env(", at);
    if (start == std::string::npos) break;
    // only the function, not a name ending in env
    if (start > 0 && (std::isalnum((unsigned char)text[start - 1]) || text[start - 1] == '-' || text[start - 1] == '_')) {
      out.append(text, at, start + 4 - at);
      at = start + 4;
      continue;
    }
    size_t end = start + 4, comma = std::string::npos;
    int depth = 1;
    for (; end < text.size() && depth > 0; end++) {
      if (text[end] == '(') depth++;
      else if (text[end] == ')') depth--;
      else if (text[end] == ',' && depth == 1 && comma == std::string::npos) comma = end;
    }
    if (depth != 0) break;
    const std::string name = trim(text.substr(start + 4, (comma == std::string::npos ? end - 1 : comma) - start - 4));
    std::string value = comma == std::string::npos ? "0px" : trim(text.substr(comma + 1, end - 1 - comma - 1));
    const char *sides[] = { "safe-area-inset-top", "safe-area-inset-right", "safe-area-inset-bottom", "safe-area-inset-left" };
    for (int i = 0; i < 4; i++) if (name == sides[i]) value = std::to_string(safe[i]) + "px";
    out.append(text, at, start - at);
    out += value;
    at = end;
  }
  out.append(text, at, std::string::npos);
  return out;
}

// whether anything was painted: a page of only a canvas leaves the overlay empty and the window shows the canvas
bool painted(plutovg_surface_t *s) {
  const unsigned char *data = plutovg_surface_get_data(s);
  const int w = plutovg_surface_get_width(s), h = plutovg_surface_get_height(s), stride = plutovg_surface_get_stride(s);
  for (int y = 0; y < h; y++) {
    const uint32_t *row = (const uint32_t *)(data + (size_t)y * stride);
    for (int x = 0; x < w; x++) if (row[x] >> 24) return true;
  }
  return false;
}

// the part of the overlay changed since it was last uploaded, in device pixels
int dirty_x = 0, dirty_y = 0, dirty_w = 0, dirty_h = 0;

void mark_dirty(int x0, int y0, int x1, int y1) {
  if (dirty_w > 0 && dirty_h > 0) {
    x0 = std::min(x0, dirty_x);
    y0 = std::min(y0, dirty_y);
    x1 = std::max(x1, dirty_x + dirty_w);
    y1 = std::max(y1, dirty_y + dirty_h);
  }
  dirty_x = x0;
  dirty_y = y0;
  dirty_w = x1 - x0;
  dirty_h = y1 - y0;
}

bool paint() {
  const int w = (int)std::ceil(page->width * page->scale), h = (int)std::ceil(page->height * page->scale);
  page->begin(w > 0 ? w : 1, h > 0 ? h : 1);
  page->has_canvas = false;
  page->canvas_rects.clear();
  litehtml::position clip(0, 0, page->width, page->height);
  doc->draw((litehtml::uint_ptr)page->main, 0, 0, &clip);
  while (!page->layers.empty()) page->pop_opacity(0);
  mark_dirty(0, 0, w > 0 ? w : 1, h > 0 ? h : 1);
  return painted(page->surface);
}

bool visible = false;

}  // namespace

extern "C" {

int porth_html_render(const char *html, double width, double height, double scale) {
  if (!page) page = new container;
  const bool resized = page->width != (float)width || page->height != (float)height || page->scale != (float)scale;
  page->width = (float)width;
  page->height = (float)height;
  page->scale = (float)scale;
  const bool fresh = !doc || last_html != html;
  if (fresh) {
    last_html = html;
    doc = litehtml::document::createFromString(resolve_env(html), page);
  }
  if (fresh || resized) doc->render(page->width);
  visible = paint();
  return visible ? 1 : 0;
}

int porth_html_repaint(void) {
  if (!doc) return 0;
  visible = paint();
  return visible ? 1 : 0;
}

int porth_html_has_canvas(void) { return page && page->has_canvas ? 1 : 0; }

int porth_html_repaint_canvases(void) {
  if (!doc || !visible || page->canvas_rects.empty()) return 0;
  page->recording = false;
  const int sw = plutovg_surface_get_width(page->surface), sh = plutovg_surface_get_height(page->surface);
  const int stride = plutovg_surface_get_stride(page->surface);
  unsigned char *data = plutovg_surface_get_data(page->surface);
  for (const auto &r : page->canvas_rects) {
    // the rectangle cleared and drawn again, everything in it: what is over a canvas, and what it shows through
    const float rx = r.x, ry = r.y, rw = r.width, rh = r.height;
    const int x0 = std::max(0, (int)std::floor(rx * page->scale)), y0 = std::max(0, (int)std::floor(ry * page->scale));
    const int x1 = std::min(sw, (int)std::ceil((rx + rw) * page->scale)), y1 = std::min(sh, (int)std::ceil((ry + rh) * page->scale));
    if (x1 <= x0 || y1 <= y0) continue;
    for (int y = y0; y < y1; y++) std::memset(data + (size_t)y * stride + (size_t)x0 * 4, 0, (size_t)(x1 - x0) * 4);
    const float s = page->scale;
    litehtml::position clip(x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s);
    plutovg_canvas_save(page->main);
    plutovg_canvas_new_path(page->main);
    plutovg_canvas_rect(page->main, clip.x, clip.y, clip.width, clip.height);
    plutovg_canvas_clip(page->main);
    doc->draw((litehtml::uint_ptr)page->main, 0, 0, &clip);
    while (!page->layers.empty()) page->pop_opacity(0);
    plutovg_canvas_restore(page->main);
    mark_dirty(x0, y0, x1, y1);
  }
  page->recording = true;
  return 1;
}

int porth_html_dirty(int *x, int *y, int *w, int *h) {
  *x = dirty_x;
  *y = dirty_y;
  *w = dirty_w;
  *h = dirty_h;
  dirty_w = dirty_h = 0;
  return *w > 0 && *h > 0;
}

const unsigned char *porth_html_pixels(int *w, int *h, int *stride) {
  if (!page || !page->surface || !visible) return nullptr;
  *w = plutovg_surface_get_width(page->surface);
  *h = plutovg_surface_get_height(page->surface);
  *stride = plutovg_surface_get_stride(page->surface);
  return plutovg_surface_get_data(page->surface);
}

// whether an element paints at a point, or is one a page puts there to be pressed: a page's full-window container,
// transparent, would otherwise take every click from the canvas under it. litehtml knows no pointer-events
static bool solid(const litehtml::element::ptr &el) {
  const auto &css = el->css();
  if (!css.get_bg().is_empty() || !css.get_box_shadows().empty()) return true;
  const std::string tag = lower(el->get_tagName() ? el->get_tagName() : "");
  if (tag == "button" || tag == "a" || tag == "input" || tag == "select" || tag == "textarea" || tag == "label" || tag == "img" || tag == "svg") return true;
  const std::string &cur = css.get_cursor();
  return !cur.empty() && cur != "auto" && cur != "default";
}

// whether an element takes the pointer: not inside an inert element or one at opacity 0 (pages hide things with
// opacity: 0 and pointer-events: none, which litehtml does not read), and painting there or there to be pressed
static bool takes_pointer(const litehtml::element::ptr &el) {
  for (auto e = el; e; e = e->parent()) {
    if (e->get_attr("inert") || e->css().get_opacity() <= 0.001f) return false;
  }
  if (el->get_attr("disabled")) return false;
  return solid(el);
}

int porth_html_hit(double x, double y, int *repaint) {
  *repaint = 0;
  if (!doc || !visible) return 0;
  const pixel_t px((float)x), py((float)y);
  if (doc->on_mouse_over(px, py, px, py, [](const litehtml::position &) {})) *repaint = 1;
  // the topmost element that takes the pointer, looking past those over it that do not (a transparent layer, a
  // hidden step of a menu), not merely the topmost box
  auto root = doc->root_render();
  litehtml::element::ptr hit = root ? root->get_element_by_point(px, py, px, py, px, py, [](const std::shared_ptr<litehtml::render_item> &ri) {
    return ri->src_el() && takes_pointer(ri->src_el());
  }) : nullptr;
  int id = 0;
  for (auto e = hit; e && !id; e = e->parent()) {
    const char *attr = e->get_attr("data-porth");
    if (attr) id = std::atoi(attr);
  }
  page->cursor = hit ? hit->css().get_cursor() : "";
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  if (debug && hit) {
    const char *cls = hit->get_attr("class");
    fprintf(stderr, "porth: page element at %.0f,%.0f: <%s%s%s>\n", x, y, hit->get_tagName() ? hit->get_tagName() : "?", cls ? "." : "", cls ? cls : "");
  }
  return id;
}

int porth_html_leave(void) {
  if (!doc) return 0;
  return doc->on_mouse_leave([](const litehtml::position &) {}) ? 1 : 0;
}

const char *porth_html_cursor(void) { return page ? page->cursor.c_str() : ""; }

}
