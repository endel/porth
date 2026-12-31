// The page's HTML and CSS: laid out by litehtml and painted with plutovg into an overlay the window shows over the
// canvas (porth.c composes it). runtime/overlay.js serializes the DOM whenever it changes; this parses it, lays it
// out, paints it, and says which element is under a point. Each element carries data-porth="<id>", the DOM node
// the runtime knows it by.
#include "porth_ab.h"
#include <litehtml.h>
#include <litehtml/css_parser.h>
#include <litehtml/render_item.h>
#include <litehtml/el_image.h>
#include <litehtml/el_text.h>
#include <litehtml/el_input.h>
#include <litehtml/el_svg.h>
#include <litehtml/el_div.h>
#include <litehtml/el_anchor.h>
#include <litehtml/el_button.h>
#include <litehtml/el_form.h>
#include <litehtml/el_para.h>
#include <litehtml/el_table.h>
#include <plutovg.h>
#include <SDL3/SDL_filesystem.h>
#include <SDL3/SDL_iostream.h>
#include <SDL3/SDL_timer.h>
#ifndef _WIN32
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#endif
#include <algorithm>
#include <cctype>
#include <climits>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iterator>
#include <map>
#include <tuple>
#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <optional>
#include <vector>

#include "porth_svg.h"

extern "C" {
#include "porth_html.h"
unsigned char *stbi_load_from_memory(const unsigned char *bytes, int size, int *w, int *h, int *channels, int wanted);
void stbi_image_free(void *pixels);
plutovg_surface_t *porth_canvas_surface(int id);
int porth_canvas_queued_size(int id, int *w, int *h);
int porth_canvas_post(void (*fn)(void *), const void *arg, size_t bytes);
plutovg_surface_t *porth_canvas_surface_queued(int id);
int porth_vg_clip_rect(plutovg_canvas_t *canvas, float x, float y, float w, float h);
const char *porth_base_path(void);
const unsigned char *porth_read_file(const char *path, size_t *size);
void porth_safe_area(double *out);
}

// clipped to a square-cornered box: on whole pixels without the rasterizer (porth_vg.c), as most are
static void clip_rect(plutovg_canvas_t *c, float x, float y, float w, float h) {
  if (porth_vg_clip_rect(c, x, y, w, h)) return;
  plutovg_canvas_new_path(c);
  plutovg_canvas_rect(c, x, y, w, h);
  plutovg_canvas_clip(c);
}

#define NANOSVG_IMPLEMENTATION
#define NANOSVGRAST_IMPLEMENTATION
#include "nanosvg.h"
#include "nanosvgrast.h"

// a font-family list at a weight and style: its first face, and the face of each character asked for since that the
// first may not have
struct porth_font_list {
  std::string families;
  int weight = 400;
  bool italic = false;
  plutovg_font_face_t *first = nullptr;
  bool ascii = true;  // the first face draws every ASCII character
  std::unordered_map<uint32_t, plutovg_font_face_t *> faces;
};
int porth_fonts_version = 0;

namespace {

using litehtml::pixel_t;

// one of text-shadow's shadows: currentColor is the text's
struct text_shadow {
  float x = 0, y = 0, blur = 0;
  litehtml::web_color color;
  bool current = true;
};

struct html_font {
  plutovg_font_face_t *face = nullptr;
  porth_font_list *list = nullptr;  // the faces its text is drawn with, face the first
  float size = 16, ascent = 0, descent = 0, x_height = 0;
  int decoration = 0;
  litehtml::web_color decoration_color;
  // letter-spacing and text-shadow, which litehtml does not know: an element with either has a copy of the font
  // litehtml made it with these set (apply_text_styles), and base is that font
  float spacing = 0;
  std::vector<text_shadow> shadows;
  // -webkit-text-stroke likewise: the outline's width and colour, drawn under the letters for paint-order: stroke
  float stroke = 0;
  litehtml::web_color stroke_color;
  bool stroke_current = false, stroke_under = false;
  // background-clip: text likewise: the element's background, which its letters are filled with
  std::shared_ptr<litehtml::background> fill;
  std::weak_ptr<litehtml::element> fill_owner;
  const html_font *base = nullptr;
};

// an element's border box in the page into box, when it is laid out
void fill_box(const litehtml::element::ptr &el, litehtml::position &box);

// object-fit and object-position, which litehtml does not know: for each image element that has them, by its url and
// where its content box is (draw_image is told no more; litehtml rounds it there, so whole pixels), the fit and where
// it sits (0 to 1 across, and down)
struct object_fit {
  std::string fit;
  float x = 0.5f, y = 0.5f;
  // or a length from the left or the top
  bool x_length = false, y_length = false;
};
std::unordered_map<std::string, object_fit> object_fits;
std::string fit_key(const std::string &url, const litehtml::position &box) {
  char text[64];
  std::snprintf(text, sizeof text, "|%ld,%ld", std::lround((float)box.x), std::lround((float)box.y));
  return url + text;
}

struct html_image;
// the transforms being painted, outermost first: the canvas, where on the stack litehtml was when each began, and the
// canvas's matrix before it
struct clip_space {
  plutovg_canvas_t *canvas;
  const void *frame;
  plutovg_matrix_t before;
};
std::vector<clip_space> clip_spaces;

// an <svg> whose width and height attributes are lengths in any unit (width="1.25em", as icon components write
// them): litehtml reads them as an HTML dimension, a number of pixels
struct svg_element : litehtml::el_svg {
  using litehtml::el_svg::el_svg;
  void parse_attributes() override {
    litehtml::html_tag::parse_attributes();
    const litehtml::string_id names[] = { litehtml::_width_, litehtml::_height_ };
    const char *attrs[] = { "width", "height" };
    for (int i = 0; i < 2; i++) {
      const char *text = get_attr(attrs[i]);
      if (!text) continue;
      char *end;
      const float n = std::strtof(text, &end);
      if (end == text) continue;
      std::string unit = end;
      while (!unit.empty() && std::isspace((unsigned char)unit.back())) unit.pop_back();
      if (unit == "%") add_attr_property(names[i], { litehtml::css_token(litehtml::PERCENTAGE, n, litehtml::css_number_number) });
        else add_attr_property(names[i], { litehtml::css_token(litehtml::DIMENSION, n, litehtml::css_number_number, unit.empty() ? "px" : unit) });
    }
  }
};

// --- filter: the functions that change each colour alone (grayscale, brightness, saturate, contrast, invert, sepia,
// hue-rotate), as a matrix over red, green and blue applied to every colour, gradient and picture the element paints.
// Not composed as a group: what overlaps inside is toned before it blends, which is the same for opaque paint
struct tone {
  float m[3][4] = { { 1, 0, 0, 0 }, { 0, 1, 0, 0 }, { 0, 0, 1, 0 } };
  bool plain = true;
  void apply(float &r, float &g, float &b) const {
    if (plain) return;
    const float in[3] = { r, g, b };
    float out[3];
    for (int i = 0; i < 3; i++) out[i] = std::min(1.f, std::max(0.f, m[i][0] * in[0] + m[i][1] * in[1] + m[i][2] * in[2] + m[i][3]));
    r = out[0], g = out[1], b = out[2];
  }
  // this, then the other
  tone then(const tone &o) const {
    tone t;
    for (int i = 0; i < 3; i++) {
      for (int j = 0; j < 4; j++) t.m[i][j] = o.m[i][0] * m[0][j] + o.m[i][1] * m[1][j] + o.m[i][2] * m[2][j] + (j == 3 ? o.m[i][3] : 0);
    }
    t.plain = plain && o.plain;
    return t;
  }
};

// --- container queries, which litehtml does not know. A rule in `@container (width >= 24rem)` is rewritten to hold
// under an element whose data-porth-cq names the condition's number; each container (an element of a class a rule
// gives a container-type) names the conditions its laid out width meets, and is styled again when they change

struct container_condition {
  std::string text;
  bool negate = false, valid = true;
  // each a comparison of the width: -2 <, -1 <=, 0 =, 1 >=, 2 >
  std::vector<std::pair<int, float>> all;
  bool holds(float width) const {
    if (!valid) return false;
    bool yes = true;
    for (const auto &[op, px] : all) {
      yes = yes && (op == -2 ? width < px : op == -1 ? width <= px : op == 0 ? width == px : op == 1 ? width >= px : width > px);
    }
    return yes != negate;
  }
};
std::vector<container_condition> container_conditions;
std::unordered_set<std::string> container_classes;
std::vector<std::weak_ptr<litehtml::element>> containers;
const char *const container_attr = "data-porth-cq";

// the conditions a container of this width meets (all of them for a negative one: before its first layout, so that
// litehtml keeps every rule that may come to hold)
std::string conditions_met(float width) {
  std::string out;
  for (size_t i = 0; i < container_conditions.size(); i++) {
    if (width >= 0 && !container_conditions[i].holds(width)) continue;
    if (!out.empty()) out += ' ';
    out += std::to_string(i);
  }
  return out;
}

// an element written as porth-alias-<tag> (runtime/overlay.js: where HTML's parser would close or drop it), named
// <tag> again as litehtml names it after making it
const char alias_prefix[] = "porth-alias-";
template <typename Base>
struct aliased : Base {
  using Base::Base;
  void set_tagName(const char *tag) override {
    Base::set_tagName(strncmp(tag, alias_prefix, sizeof alias_prefix - 1) == 0 ? tag + sizeof alias_prefix - 1 : tag);
  }
};

template <typename Base>
struct query_tag;

// the class litehtml (or porth) makes for the tag, keeping its name
litehtml::element::ptr aliased_element(const char *tag, const std::shared_ptr<litehtml::document> &doc);

template <typename Base>
struct query_tag : Base {
  using Base::Base;
  bool container = false;
  void apply_stylesheet(const litehtml::css &sheet) override {
    const char *classes = container || container_classes.empty() ? nullptr : this->get_attr("class");
    for (const char *p = classes; p && *p && !container;) {
      while (*p == ' ') p++;
      const char *end = p;
      while (*end && *end != ' ') end++;
      container = end > p && container_classes.count(std::string(p, end)) > 0;
      p = end;
    }
    if (container && !this->get_attr(container_attr)) {
      this->set_attr(container_attr, conditions_met(-1).c_str());
      containers.push_back(this->shared_from_this());
    }
    Base::apply_stylesheet(sheet);
  }
};

// <input type=range>, which litehtml would draw as a text field: a box holding its track, and in the track its thumb
// between two spacers that share the room left as the value divides the range (data-porth-at, 0 to 1, from overlay.js)
struct range_element : litehtml::html_tag {
  using litehtml::html_tag::html_tag;
  // (not in a constructor: a child is given its parent, which is not yet owned there)
  void fill(const std::shared_ptr<litehtml::document> &doc, float at) {
    const auto part = [&](const char *tag, const std::string &style) {
      auto el = std::make_shared<litehtml::html_tag>(doc);
      el->set_tagName(tag);
      if (!style.empty()) el->set_attr("style", style.c_str());
      return el;
    };
    at = std::min(1.f, std::max(0.f, at));
    auto track = part("porth-track", "");
    track->appendChild(part("porth-space", "flex: " + std::to_string(at) + " 1 0px"));
    track->appendChild(part("porth-thumb", ""));
    track->appendChild(part("porth-space", "flex: " + std::to_string(1 - at) + " 1 0px"));
    appendChild(track);
  }
};

// the page's inline SVGs by their number (data-porth): the image svg_load made of each, which restyle_svgs draws again
// with the page's CSS (litehtml never frees one)
std::unordered_map<int, html_image *> svg_images;

struct html_image {
  plutovg_surface_t *surface = nullptr;  // a decoded image
  NSVGimage *svg = nullptr;              // or an SVG, rasterized at the size it is drawn
  int canvas = 0;                        // or a 2d canvas, read when drawn
  bool window = false;                   // or the window's canvas, under the overlay: a hole in it (porth-window)
  std::vector<svg_noise> noises;         // what the SVG's noise filters paint (nanosvg draws no filter)
  std::string styled;                    // an inline SVG's markup as last written with the page's CSS (restyle_svgs)
  float w = 0, h = 0;
  // the SVG's last raster, kept while it is drawn at that size
  plutovg_surface_t *raster = nullptr;
  int raster_w = 0, raster_h = 0;
  // an inline SVG using currentColor: its text, parsed again with the colour of the element it is drawn for
  std::string source;
  uint32_t color = 0;
};

#ifdef __APPLE__
const char *const serif[] = { "Times", "Times New Roman", "Georgia" };
const char *const sans[] = { "Helvetica", "Helvetica Neue", "Arial", "Verdana" };
const char *const mono[] = { "Menlo", "Courier New", "Courier" };
const char *const system_ui[] = { "Helvetica Neue", "Helvetica", "Arial" };
const char *const cursive[] = { "Apple Chancery", "Comic Sans MS", "Chalkboard", "Snell Roundhand" };
const char *const fantasy[] = { "Papyrus", "Impact", "Luminari" };
#else
const char *const serif[] = { "Times New Roman", "Times", "Georgia", "DejaVu Serif", "Liberation Serif", "Noto Serif" };
const char *const sans[] = { "Helvetica Neue", "Helvetica", "Arial", "Segoe UI", "DejaVu Sans", "Liberation Sans", "Noto Sans", "Verdana" };
const char *const mono[] = { "Consolas", "Menlo", "Courier New", "DejaVu Sans Mono", "Liberation Mono", "Noto Sans Mono" };
const char *const system_ui[] = { "Segoe UI", "Helvetica Neue", "Roboto", "Ubuntu", "Cantarell", "Noto Sans", "Arial" };
const char *const cursive[] = { "Comic Sans MS", "Comic Neue", "Chalkboard", "URW Chancery L" };
const char *const fantasy[] = { "Impact", "Papyrus", "Luminari" };
#endif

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

// the data: URLs the page names as porth-data:id (runtime/overlay.js gives them once)
std::unordered_map<int, std::string> data_urls;

bool read_url(const std::string &url, std::string &out) {
  if (url.rfind("porth-data:", 0) == 0) {
    const auto found = data_urls.find(std::atoi(url.c_str() + 11));
    return found != data_urls.end() && read_url(found->second, out);
  }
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

// --- @font-face: the page's own fonts, by family, weight and style, each read when text first asks for it

struct font_source {
  std::string family;  // lower case
  int weight_low = 400, weight_high = 400;
  bool italic = false;
  std::vector<std::string> urls;
  std::vector<std::pair<uint32_t, uint32_t>> ranges;  // unicode-range: the characters it is for, all when empty
  plutovg_font_face_t *face = nullptr;
  bool tried = false;
  bool covers(uint32_t cp) const {
    return ranges.empty() || std::any_of(ranges.begin(), ranges.end(), [&](const auto &r) { return cp >= r.first && cp <= r.second; });
  }
};
std::vector<font_source> font_sources;

// a unicode-range: U+26, U+0-7F, U+4??
std::vector<std::pair<uint32_t, uint32_t>> unicode_ranges(const std::string &value) {
  std::vector<std::pair<uint32_t, uint32_t>> out;
  for (size_t at = 0; (at = value.find_first_of("uU", at)) != std::string::npos && at + 1 < value.size();) {
    if (value[++at] != '+') continue;
    std::string low, high;
    for (at++; at < value.size() && (std::isxdigit((unsigned char)value[at]) || value[at] == '?'); at++) {
      low += value[at] == '?' ? '0' : value[at];
      high += value[at] == '?' ? 'f' : value[at];
    }
    if (at < value.size() && value[at] == '-') {
      high.clear();
      for (at++; at < value.size() && std::isxdigit((unsigned char)value[at]); at++) high += value[at];
    }
    if (!low.empty() && !high.empty()) out.emplace_back((uint32_t)std::strtoul(low.c_str(), nullptr, 16), (uint32_t)std::strtoul(high.c_str(), nullptr, 16));
  }
  return out;
}

// a font-weight: a number, normal or bold
int weight_value(const std::string &value) {
  const std::string v = lower(trim(value));
  if (v == "bold" || v == "bolder") return 700;
  if (v == "normal" || v.empty() || v == "lighter") return 400;
  const int n = std::atoi(v.c_str());
  return n > 0 ? n : 400;
}

// CSS text's declarations, name and value, split where no parentheses or quotes hold the ; (a data: url has one)
std::vector<std::pair<std::string, std::string>> declarations(const std::string &body) {
  std::vector<std::pair<std::string, std::string>> out;
  size_t at = 0;
  while (at < body.size()) {
    size_t end = at;
    int nesting = 0;
    char quote = 0;
    for (; end < body.size(); end++) {
      const char ch = body[end];
      if (quote) {
        if (ch == quote) quote = 0;
      } else if (ch == '"' || ch == '\'') quote = ch;
      else if (ch == '(') nesting++;
      else if (ch == ')') nesting--;
      else if (ch == ';' && nesting <= 0) break;
    }
    const std::string part = body.substr(at, end - at);
    const size_t colon = part.find(':');
    if (colon != std::string::npos) out.emplace_back(lower(trim(part.substr(0, colon))), trim(part.substr(colon + 1)));
    at = end + 1;
  }
  return out;
}

std::string unquote(std::string s) {
  s = trim(s);
  if (s.size() >= 2 && (s[0] == '"' || s[0] == '\'') && s.back() == s[0]) s = s.substr(1, s.size() - 2);
  return s;
}

// the font lists made so far (below) know none of the faces registered after them
void forget_font_lists();

// the @font-face rules in CSS text, each one registered once. Their urls are read as the page's other files are
// (a remote one, as fonts.googleapis.com's, is fetched into the build by bin/porth.js, which also unpacks WOFF and
// WOFF2: one met here is passed over for the rule's next source)
void register_font_faces(const std::string &css) {
  const std::string text = lower(css);
  bool added = false;
  for (size_t at = 0; (at = text.find("@font-face", at)) != std::string::npos;) {
    const size_t open = css.find('{', at), close = open == std::string::npos ? open : css.find('}', open);
    if (close == std::string::npos) break;
    at = close + 1;
    font_source f;
    for (const auto &[name, value] : declarations(css.substr(open + 1, close - open - 1))) {
      if (name == "font-family") f.family = lower(unquote(value));
      else if (name == "font-style") f.italic = lower(value).find("italic") != std::string::npos || lower(value).find("oblique") != std::string::npos;
      else if (name == "font-weight") {
        const std::string v = trim(value);
        const size_t space = v.find_first_of(" \t");
        f.weight_low = weight_value(v.substr(0, space));
        f.weight_high = space == std::string::npos ? f.weight_low : weight_value(v.substr(space));
      } else if (name == "src") {
        const std::string low = lower(value);
        for (size_t u = 0; (u = low.find("url(", u)) != std::string::npos;) {
          const size_t end = value.find(')', u);
          if (end == std::string::npos) break;
          std::string url = unquote(value.substr(u + 4, end - u - 4));
          if (!url.empty()) f.urls.push_back(url);
          u = end;
        }
      } else if (name == "unicode-range") f.ranges = unicode_ranges(value);
    }
    if (f.family.empty() || f.urls.empty()) continue;
    const bool known = std::any_of(font_sources.begin(), font_sources.end(), [&](const font_source &o) {
      return o.family == f.family && o.weight_low == f.weight_low && o.weight_high == f.weight_high && o.italic == f.italic && o.urls == f.urls && o.ranges == f.ranges;
    });
    if (known) continue;
    font_sources.push_back(f);
    added = true;
  }
  if (added) forget_font_lists();
}

plutovg_font_face_t *load_font_source(font_source &f) {
  if (f.tried) return f.face;
  f.tried = true;
  for (const auto &url : f.urls) {
    std::string bytes;
    // a font the build did not see named: made readable beside it, at each weight it has (unpackLooseFonts in bin/porth.js)
    const std::string file = url.rfind("data:", 0) == 0 ? std::string() : url.substr(0, url.find_first_of("?#"));
    if (file.empty() || !read_url(file + "." + std::to_string(f.weight_low) + ".ttf", bytes)) {
      if (!read_url(url, bytes) || bytes.size() < 12) continue;
      if ((bytes.compare(0, 4, "wOFF") == 0 || bytes.compare(0, 4, "wOF2") == 0) && (file.empty() || !read_url(file + ".ttf", bytes))) continue;
    }
    void *copy = std::malloc(bytes.size());
    if (!copy) continue;
    std::memcpy(copy, bytes.data(), bytes.size());
    // plutovg frees the copy with the face, or at once when it cannot read it
    f.face = plutovg_font_face_load_from_data(copy, (unsigned)bytes.size(), 0, std::free, copy);
    if (f.face) break;
  }
  if (!f.face && getenv("PORTH_DEBUG")) fprintf(stderr, "porth: no font read for @font-face %s\n", f.family.c_str());
  return f.face;
}

// how far a face of weights low to high is from the weight asked for, the way CSS chooses: heavier first above 500,
// lighter first below 400, and from 400 to 500 up to 500, then lighter, then heavier
int weight_distance(int want, int low, int high) {
  if (want >= low && want <= high) return 0;
  const int near = want < low ? low : high;
  if (want > 500) return near > want ? near - want : 1000 + want - near;
  if (want < 400) return near < want ? want - near : 1000 + near - want;
  if (near > want && near <= 500) return near - want;
  return near < want ? 500 + want - near : 1000 + near - want;
}

// whether a face draws a character: its glyph is not the one it draws for none (.notdef)
bool has_glyph(plutovg_font_face_t *face, uint32_t cp) {
  static std::unordered_map<uint64_t, bool> known;
  const uint64_t key = ((uint64_t)(uintptr_t)face << 21) ^ cp;
  const auto found = known.find(key);
  if (found != known.end()) return found->second;
  float advance = 0, bearing = 0, none_advance = 0, none_bearing = 0;
  plutovg_rect_t box{}, none{};
  plutovg_font_face_get_glyph_metrics(face, 64, cp, &advance, &bearing, &box);
  plutovg_font_face_get_glyph_metrics(face, 64, 0xffff, &none_advance, &none_bearing, &none);
  const bool has = advance != none_advance || bearing != none_bearing || box.x != none.x || box.y != none.y || box.w != none.w || box.h != none.h;
  if (known.size() > 65536) known.clear();
  return known[key] = has;
}

// the page's face for a character in a family (lower case), at the weight and style nearest to those asked for: null
// when none there reads, or none is for it. A space asks for no glyph: the face for it is the family's first, which
// gives a line its height. Of several faces for one character the last declared has it
plutovg_font_face_t *page_font(const std::string &family, int weight, bool italic, uint32_t cp) {
  const auto distance = [&](const font_source &f) { return (f.italic != italic ? 10000 : 0) + weight_distance(weight, f.weight_low, f.weight_high); };
  for (;;) {
    int best = -1;
    for (const auto &f : font_sources) {
      if (f.family == family && !(f.tried && !f.face)) best = best < 0 ? distance(f) : std::min(best, distance(f));
    }
    if (best < 0) return nullptr;
    bool failed = false;
    for (auto f = font_sources.rbegin(); f != font_sources.rend(); ++f) {
      if (f->family != family || (f->tried && !f->face) || distance(*f) != best || !f->covers(cp)) continue;
      auto *face = load_font_source(*f);
      if (face && (cp == ' ' || has_glyph(face, cp))) return face;
      failed = failed || !face;
    }
    if (!failed) return nullptr;
  }
}

// --- the fonts installed, and those in the program's fonts/ folder: each face's file, its place in it, and the weight,
// width and style the file gives it. A family's faces are found by any name the file has for them. (plutovg's own cache
// tells bold faces from others and no more: regular Helvetica Neue would be its Thin)

struct installed_face {
  std::string file;
  int index = 0, weight = 400, width = 5;
  bool italic = false, tried = false, tall = false;
  plutovg_font_face_t *face = nullptr;
};
// macOS's Times, Helvetica and Courier, whose lines browsers there make as tall as their Windows counterparts'
std::unordered_set<const plutovg_font_face_t *> tall_faces;
struct installed_fonts {
  std::vector<installed_face> faces;
  std::unordered_map<std::string, std::vector<int>> names;  // lower case
};

// reads the names and the style of each font in a file
void index_fonts(installed_fonts &out, const std::string &file) {
  SDL_IOStream *io = SDL_IOFromFile(file.c_str(), "rb");
  if (!io) return;
  const auto read = [&](uint64_t at, size_t size) {
    std::string bytes(size, 0);
    if (SDL_SeekIO(io, (Sint64)at, SDL_IO_SEEK_SET) < 0) return std::string();
    bytes.resize(SDL_ReadIO(io, bytes.data(), size));
    return bytes;
  };
  const auto u16 = [](const std::string &b, size_t at) { return at + 2 <= b.size() ? (uint32_t)(uint8_t)b[at] << 8 | (uint8_t)b[at + 1] : 0u; };
  const auto u32 = [&](const std::string &b, size_t at) { return u16(b, at) << 16 | u16(b, at + 2); };
  std::string head = read(0, 12);
  std::vector<uint32_t> fonts{ 0 };
  if (head.compare(0, 4, "ttcf") == 0) {
    const uint32_t count = std::min(u32(head, 8), 256u);
    const std::string offsets = read(12, count * 4);
    fonts.clear();
    for (uint32_t i = 0; i < count; i++) fonts.push_back(u32(offsets, i * 4));
  }
  for (size_t index = 0; index < fonts.size(); index++) {
    const std::string start = read(fonts[index], 12), tables = read(fonts[index] + 12, u16(start, 4) * 16);
    std::string name, os2, style;
    for (size_t i = 0; i + 16 <= tables.size(); i += 16) {
      const uint32_t at = u32(tables, i + 8), size = u32(tables, i + 12);
      if (tables.compare(i, 4, "name") == 0) name = read(at, std::min(size, 1u << 20));
      else if (tables.compare(i, 4, "OS/2") == 0) os2 = read(at, std::min(size, 96u));
      else if (tables.compare(i, 4, "head") == 0) style = read(at, std::min(size, 54u));
    }
    installed_face f;
    f.file = file;
    f.index = (int)index;
    const uint32_t mac = u16(style, 44), selection = u16(os2, 62);
    f.weight = u16(os2, 4) ? (int)u16(os2, 4) : mac & 1 ? 700 : 400;
    f.width = u16(os2, 6) ? (int)u16(os2, 6) : 5;
    f.italic = (mac & 2) || (selection & 0x201);
    std::vector<std::string> names;
    for (uint32_t i = 0, count = u16(name, 2), strings = u16(name, 4); i < count; i++) {
      const size_t at = 6 + (size_t)i * 12;
      const uint32_t platform = u16(name, at), id = u16(name, at + 6), size = u16(name, at + 8), from = strings + u16(name, at + 10);
      // family, style, full name, PostScript name, then the family and style where the first two are of one weight
      if ((id != 1 && id != 2 && id != 4 && id != 6 && id != 16 && id != 17) || from + size > name.size()) continue;
      std::string text;
      if (platform == 1) text = name.substr(from, size);
      else for (uint32_t k = 0; k + 1 < size; k += 2) {
        const uint32_t c = u16(name, from + k);
        if (c < 0x80) text += (char)c;
        else if (c < 0x800) text += (char)(0xc0 | c >> 6), text += (char)(0x80 | (c & 63));
        else text += (char)(0xe0 | c >> 12), text += (char)(0x80 | (c >> 6 & 63)), text += (char)(0x80 | (c & 63));
      }
      text = lower(text);
      if (id == 2 || id == 17) f.italic = f.italic || text.find("italic") != std::string::npos || text.find("oblique") != std::string::npos;
      else if (!text.empty() && std::find(names.begin(), names.end(), text) == names.end()) names.push_back(text);
    }
    for (const auto &key : names) {
      out.names[key].push_back((int)out.faces.size());
#ifdef __APPLE__
      f.tall = f.tall || key == "times" || key == "helvetica" || key == "courier";
#endif
    }
    out.faces.push_back(f);
  }
  SDL_CloseIO(io);
}

installed_fonts &installed() {
  static installed_fonts fonts;
  static bool read = false;
  if (read) return fonts;
  read = true;
  std::vector<std::string> folders;
#if defined(_WIN32)
  folders = { "C:/Windows/Fonts" };
#elif defined(__APPLE__)
  folders = { "/Library/Fonts", "/System/Library/Fonts" };
#else
  folders = { "/usr/share/fonts", "/usr/local/share/fonts" };
#endif
  if (const char *base = porth_base_path()) folders.push_back(std::string(base) + "fonts");
  for (const auto &folder : folders) {
    int count = 0;
    char **files = SDL_GlobDirectory(folder.c_str(), nullptr, 0, &count);
    for (int i = 0; files && i < count; i++) {
      const std::string file = files[i], type = lower(file.substr(std::min(file.size(), file.rfind('.') + 1)));
      if (type == "ttf" || type == "otf" || type == "ttc" || type == "otc") index_fonts(fonts, folder + "/" + file);
    }
    SDL_free(files);
  }
  return fonts;
}

plutovg_font_face_t *load_installed(installed_face &f) {
  if (f.tried) return f.face;
  f.tried = true;
#ifdef _WIN32
  f.face = plutovg_font_face_load_from_file(f.file.c_str(), f.index);
#else
  // mapped for the program's life, not read: a collection may be a hundred MB, of which a few glyphs are drawn
  const int fd = open(f.file.c_str(), O_RDONLY);
  struct stat st;
  void *at = fd >= 0 && fstat(fd, &st) == 0 && st.st_size > 0 ? mmap(nullptr, (size_t)st.st_size, PROT_READ, MAP_PRIVATE, fd, 0) : MAP_FAILED;
  if (fd >= 0) close(fd);
  if (at != MAP_FAILED) f.face = plutovg_font_face_load_from_data(at, (unsigned)st.st_size, f.index, nullptr, nullptr);
#endif
  if (f.face && f.tall) tall_faces.insert(f.face);
  return f.face;
}

// the installed face of a family nearest a weight and style, as CSS picks one: of a normal width first. Faces named
// after the family and a weight are of it too, as "Segoe UI Semibold" is on Windows, elsewhere when they share its file
plutovg_font_face_t *system_face(const std::string &name, int weight, bool italic) {
  static std::unordered_map<std::string, std::vector<int>> families;
  installed_fonts &fonts = installed();
  const std::string key = lower(name);
  auto known = families.find(key);
  if (known == families.end()) {
    std::vector<int> faces;
    const auto own = fonts.names.find(key);
    if (own != fonts.names.end()) {
      faces = own->second;
      static const char *const suffixes[] = { "black", "heavy", "extrabold", "extra bold", "semibold", "demibold", "demi bold", "medium", "semilight", "book",
        "light", "extralight", "extra light", "ultralight", "ultra light", "thin" };
      for (const char *suffix : suffixes) {
        const auto more = fonts.names.find(key + " " + suffix);
        if (more == fonts.names.end()) continue;
        for (const int i : more->second) {
#ifndef _WIN32
          if (fonts.faces[i].file != fonts.faces[own->second[0]].file) continue;
#endif
          if (std::find(faces.begin(), faces.end(), i) == faces.end()) faces.push_back(i);
        }
      }
    }
    known = families.emplace(key, faces).first;
  }
  for (;;) {
    installed_face *best = nullptr;
    int best_score = 0;
    for (const int i : known->second) {
      installed_face &f = fonts.faces[i];
      if (f.tried && !f.face) continue;
      const int score = std::abs(f.width - 5) * 100000 + (f.italic != italic ? 10000 : 0) + weight_distance(weight, f.weight, f.weight);
      if (!best || score < best_score) best = &f, best_score = score;
    }
    if (!best) return nullptr;
    if (auto *face = load_installed(*best)) return face;
  }
}

// the face for a character (as page_font's) in a font-family list at a weight and style: the page's own (@font-face)
// before an installed font of the name, and the generic families as Chrome has them on Windows and macOS
plutovg_font_face_t *pick_face(const std::string &families, int weight, bool italic, uint32_t cp) {
  const auto installed = [&](const std::string &name) {
    auto *f = system_face(name, weight, italic);
    return f && (cp == ' ' || has_glyph(f, cp)) ? f : nullptr;
  };
  auto try_list = [&](const char *const *names, size_t n) -> plutovg_font_face_t * {
    for (size_t i = 0; i < n; i++) if (auto *f = installed(names[i])) return f;
    return nullptr;
  };
  size_t start = 0;
  while (start <= families.size()) {
    size_t comma = families.find(',', start);
    if (comma == std::string::npos) comma = families.size();
    const std::string name = unquote(families.substr(start, comma - start)), key = lower(name);
    plutovg_font_face_t *face = nullptr;
    if (key == "serif") face = try_list(serif, std::size(serif));
    else if (key == "monospace" || key == "ui-monospace") face = try_list(mono, std::size(mono));
    else if (key == "sans-serif" || key == "ui-sans-serif") face = try_list(sans, std::size(sans));
    else if (key == "system-ui" || key == "-apple-system" || key == "blinkmacsystemfont") face = try_list(system_ui, std::size(system_ui));
    else if (key == "cursive") face = try_list(cursive, std::size(cursive));
    else if (key == "fantasy") face = try_list(fantasy, std::size(fantasy));
    else if (!name.empty()) {
      face = page_font(key, weight, italic, cp);
      if (!face) face = installed(name);
    }
    if (face) return face;
    start = comma + 1;
  }
  if (auto *f = try_list(sans, std::size(sans))) return f;
  return weight != 400 || italic ? pick_face(families, 400, false, cp) : nullptr;
}

std::map<std::tuple<std::string, int, bool>, std::unique_ptr<porth_font_list>> font_lists;
// those fonts were made with before a face was added, which they keep
std::vector<std::unique_ptr<porth_font_list>> former_font_lists;
void forget_font_lists() {
  porth_fonts_version++;
  for (auto &entry : font_lists) former_font_lists.push_back(std::move(entry.second));
  font_lists.clear();
}

porth_font_list *list_of(const std::string &families, int weight, bool italic) {
  auto &list = font_lists[{ families, weight, italic }];
  if (list) return list.get();
  list = std::make_unique<porth_font_list>();
  list->families = families;
  list->weight = weight;
  list->italic = italic;
  list->first = pick_face(families, weight, italic, ' ');
  // with fonts of the page's in it, a character may have another: one of a unicode-range, or none in an icon font
  bool own = false;
  const std::string names = lower(families);
  for (const auto &f : font_sources) own = own || names.find(f.family) != std::string::npos;
  for (uint32_t cp = '!'; own && list->ascii && cp <= '~'; cp++) list->ascii = pick_face(families, weight, italic, cp) == list->first;
  return list.get();
}

// a character's face: the first in the list that has it, as a browser falls back, then the system's symbol and script
// faces (the list's first when none has it)
plutovg_font_face_t *face_for(porth_font_list &list, uint32_t cp) {
  if (cp < 0x80 && list.ascii) return list.first;
  const auto known = list.faces.find(cp);
  if (known != list.faces.end()) return known->second;
  static const char *const names[] = { "Segoe UI Symbol", "Segoe UI", "Segoe UI Emoji", "Arial", "Segoe UI Historic", "Microsoft YaHei", "Yu Gothic", "Malgun Gothic",
    "Nirmala UI", "Ebrima", "Gadugi", "Leelawadee UI", "Microsoft Himalaya", "Mongolian Baiti", "Microsoft Yi Baiti", "Javanese Text", "Apple Symbols",
    "Helvetica Neue", "Hiragino Sans", "PingFang SC", "DejaVu Sans", "Noto Sans Symbols", "Noto Sans Symbols2", "Noto Sans", "Noto Sans CJK SC" };
  plutovg_font_face_t *out = pick_face(list.families, list.weight, list.italic, cp);
  for (size_t i = 0; !out && i < std::size(names); i++) {
    plutovg_font_face_t *f = system_face(names[i], 400, false);
    if (f && has_glyph(f, cp)) out = f;
  }
  return list.faces[cp] = out ? out : list.first;
}

// CSS litehtml does not know, rewritten before it reads a page or a stylesheet (below)
std::string prepare_css(const std::string &text);
// @keyframes in CSS text, kept for the animations that name them (below)
void register_keyframes(const std::string &css);

class container : public litehtml::document_container {
 public:
  plutovg_surface_t *surface = nullptr;
  plutovg_canvas_t *main = nullptr;
  // opacity: the groups open, their product applied to every colour, image and gradient drawn, and how many open
  // groups are at 0 (nothing in them is drawn). Not composed as isolated groups: translucent children overlapping
  // inside a translucent group blend with each other, where a browser would not. Window-sized layers cost a game's
  // HUD, with its many faded elements, most of a frame
  std::vector<float> opacities;
  float alpha = 1;
  int hidden = 0;
  // filter: the tone of the elements being painted, and those it is inside
  tone toning;
  std::vector<tone> tones;
  litehtml::web_color toned(litehtml::web_color col) const {
    if (toning.plain) return col;
    float r = col.red / 255.f, g = col.green / 255.f, b = col.blue / 255.f;
    toning.apply(r, g, b);
    col.red = (litehtml::byte)std::lround(r * 255), col.green = (litehtml::byte)std::lround(g * 255), col.blue = (litehtml::byte)std::lround(b * 255);
    return col;
  }
  // a picture in the tone: a copy, kept by the picture's pixels (sampled) and the tone
  plutovg_surface_t *toned(plutovg_surface_t *px) const {
    if (toning.plain || !px) return px;
    const int w = plutovg_surface_get_width(px), h = plutovg_surface_get_height(px), stride = plutovg_surface_get_stride(px);
    const unsigned char *data = plutovg_surface_get_data(px);
    uint64_t key = 0xcbf29ce484222325ull;
    const auto mix = [&](uint64_t v) { key = (key ^ v) * 0x100000001b3ull; key ^= key >> 29; };
    mix((uint64_t)(uintptr_t)px);
    mix((uint64_t)w << 32 | (uint32_t)h);
    for (int i = 0; i < 3; i++) for (int j = 0; j < 4; j++) { uint32_t bits; std::memcpy(&bits, &toning.m[i][j], 4); mix(bits); }
    for (int i = 0; i < 97 && w > 0 && h > 0; i++) mix(*(const uint32_t *)(data + (size_t)(i * 7919 % h) * stride + (size_t)(i * 104729 % w) * 4));
    static std::unordered_map<uint64_t, plutovg_surface_t *> kept;
    const auto found = kept.find(key);
    if (found != kept.end()) return found->second;
    if (kept.size() >= 256) {
      for (auto &[k, surface] : kept) plutovg_surface_destroy(surface);
      kept.clear();
    }
    plutovg_surface_t *out = plutovg_surface_create(w, h);
    if (!out) return px;
    unsigned char *to = plutovg_surface_get_data(out);
    const int to_stride = plutovg_surface_get_stride(out);
    for (int y = 0; y < h; y++) {
      const uint32_t *from = (const uint32_t *)(data + (size_t)y * stride);
      uint32_t *row = (uint32_t *)(to + (size_t)y * to_stride);
      for (int x = 0; x < w; x++) {
        // premultiplied: toned as the colour it is, then by its alpha again
        const uint32_t a = from[x] >> 24;
        if (a == 0) {
          row[x] = 0;
          continue;
        }
        float r = (from[x] >> 16 & 255) / (float)a, g = (from[x] >> 8 & 255) / (float)a, b = (from[x] & 255) / (float)a;
        toning.apply(r, g, b);
        row[x] = a << 24 | (uint32_t)std::lround(r * a) << 16 | (uint32_t)std::lround(g * a) << 8 | (uint32_t)std::lround(b * a);
      }
    }
    return kept[key] = out;
  }
  float scale = 1, width = 0, height = 0;
  std::string cursor;
  std::unordered_map<std::string, html_image> images;
  // where canvases were drawn in the last whole paint, in CSS pixels: repainted alone when only they changed
  // each 2d canvas in the page where it was last painted, by its id (porth_html_repaint_canvases paints those drawn on)
  std::vector<std::pair<int, litehtml::position>> canvas_rects;
  bool recording = true;
  // CSS transforms, which litehtml does not know: each transformed element masks itself with a marker image
  // ("porth-transform:N", see collect_boxes), and push_mask and pop_mask, around everything it paints, apply its
  // matrix. xf is the transforms open, in CSS pixels, to place canvases and hit the pointer through them
  plutovg_matrix_t xf = { 1, 0, 0, 1, 0, 0 };
  std::vector<plutovg_matrix_t> xf_stack;
  std::vector<bool> mask_pushed;
  // whether each open transform shows its element's back
  std::vector<bool> away_stack;
  // a masked element's layer, or one with drop-shadows: what it paints, kept apart until pop_mask composes it through
  // its mask and over its shadows. The size of its box on the canvas under it, not of the window
  struct mask_group {
    plutovg_canvas_t *under = nullptr;
    plutovg_surface_t *surface = nullptr;
    int x = 0, y = 0;
    plutovg_matrix_t matrix;
    std::vector<litehtml::mask_layer> layers;
    // (a filter's drop-shadows, drawn under it from what it painted: the layer is that much larger than its box)
    std::vector<text_shadow> shadows;
    size_t spaces = 0;
  };
  std::vector<mask_group> mask_groups;
  void open_group(mask_group &g, const litehtml::position &box);
  void close_group(mask_group &g);
  void push_mask(litehtml::uint_ptr hdc, const std::vector<litehtml::mask_layer> &layers) override;
  void pop_mask(litehtml::uint_ptr hdc) override;
  void reset_transforms() {
    plutovg_matrix_init_identity(&xf);
    xf_stack.clear();
    mask_pushed.clear();
    for (auto &g : mask_groups) {
      if (!g.surface) continue;
      plutovg_canvas_destroy(main);
      plutovg_surface_destroy(g.surface);
      main = g.under;
    }
    mask_groups.clear();
    away_stack.clear();
    clip_spaces.clear();
  }
  // a box in CSS pixels where the open transforms put it: the bounds of its corners
  litehtml::position transformed(const litehtml::position &p) const {
    if (xf_stack.empty()) return p;
    const plutovg_rect_t src = { (float)p.x, (float)p.y, (float)p.width, (float)p.height };
    plutovg_rect_t dst;
    plutovg_matrix_map_rect(&xf, &src, &dst);
    return litehtml::position(dst.x, dst.y, dst.w, dst.h);
  }
  // the part of the page a partial paint paints, in CSS pixels (all of it when whole): litehtml culls what it draws by
  // its clip, but not positioned elements, which a game's HUD is made of, so a canvas's 188 pixels square in birds drew
  // all of the HUD's text and shadows, clipped away (1.2 ms a frame). What lies wholly outside it is not drawn
  bool area_all = true;
  litehtml::position area;
  // whether a box, grown by margin (its shadows, its glyphs' overhang), is drawn where the transforms put it wholly
  // outside the area painted
  // a canvas's square painted in parts (repaint_canvases keeps what is under a canvas and what is over it, to draw only
  // the canvas each time it changes): the canvas, the part painted (1 under, 2 over), whether its draw was reached,
  // whether another canvas is drawn there (then nothing is kept), and its draw as it was made, to make it again alone
  int split_canvas = 0, split_part = 0;
  bool split_passed = false, split_other = false;
  struct canvas_draw {
    plutovg_matrix_t matrix;
    std::vector<std::pair<litehtml::position, litehtml::border_radiuses>> clips;
    litehtml::background_layer layer;
    float bx = 0, by = 0, bw = 0, bh = 0, alpha = 1;
    int iw = 0, ih = 0;
    bool tiled = false, drawn = false;
  } split_draw;
  // whether a draw is left out of the part being painted: under, what comes after the canvas; over, what comes before
  bool split_skip() const { return split_part == 1 ? split_passed : split_part == 2 && !split_passed; }
  // the canvas's draw made again, its pixels as they are now
  void replay_canvas(plutovg_surface_t *px) {
    const canvas_draw &d = split_draw;
    plutovg_canvas_t *c = main;
    plutovg_canvas_save(c);
    plutovg_canvas_set_matrix(c, &d.matrix);
    for (const auto &[pos, radius] : d.clips) {
      clip_to(c, pos, radius);
    }
    clip_layer(c, d.layer);
    plutovg_matrix_t m;
    plutovg_matrix_init_translate(&m, d.bx, d.by);
    plutovg_matrix_scale(&m, d.bw / d.iw, d.bh / d.ih);
    plutovg_canvas_set_texture(c, px, d.tiled ? PLUTOVG_TEXTURE_TYPE_TILED : PLUTOVG_TEXTURE_TYPE_PLAIN, d.alpha, &m);
    plutovg_canvas_new_path(c);
    const litehtml::background_layer &layer = d.layer;
    if (d.tiled) plutovg_canvas_rect(c, layer.clip_box.x, layer.clip_box.y, layer.clip_box.width, layer.clip_box.height);
      else plutovg_canvas_rect(c, std::max<float>(d.bx, layer.origin_box.x), std::max<float>(d.by, layer.origin_box.y),
        std::min<float>(d.bx + d.bw, layer.origin_box.x + layer.origin_box.width) - std::max<float>(d.bx, layer.origin_box.x),
        std::min<float>(d.by + d.bh, layer.origin_box.y + layer.origin_box.height) - std::max<float>(d.by, layer.origin_box.y));
    plutovg_canvas_fill(c);
    plutovg_canvas_restore(c);
  }
  bool outside(const litehtml::position &p, float margin) const {
    if (area_all) return false;
    const litehtml::position b = transformed(litehtml::position(p.x - margin, p.y - margin, p.width + 2 * margin, p.height + 2 * margin));
    return (float)b.x > (float)(area.x + area.width) || (float)b.y > (float)(area.y + area.height) || (float)(b.x + b.width) < (float)area.x ||
      (float)(b.y + b.height) < (float)area.y;
  }

  ~container() override { clear_images(); }

  void clear_images() {
    for (auto &entry : images) {
      if (entry.second.surface) plutovg_surface_destroy(entry.second.surface);
      if (entry.second.raster) plutovg_surface_destroy(entry.second.raster);
      if (entry.second.svg) nsvgDelete(entry.second.svg);
    }
    images.clear();
  }

  plutovg_canvas_t *cv() { return hidden > 0 ? nullptr : main; }
  void reset_opacity() {
    opacities.clear();
    alpha = 1;
    hidden = 0;
    tones.clear();
    toning = tone();
  }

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

  void color(plutovg_canvas_t *c, const litehtml::web_color &col, float a = 1) {
    float r = col.red / 255.f, g = col.green / 255.f, b = col.blue / 255.f;
    toning.apply(r, g, b);
    plutovg_canvas_set_rgba(c, r, g, b, col.alpha / 255.f * a * alpha);
  }

  // three box blurs of a w x h coverage map in place, as near a Gaussian of deviation sigma as box blurs come (the
  // widths of "boxes for Gauss")
  static void blur_coverage(std::vector<uint8_t> &map, int w, int h, float sigma) {
    const int n = 3;
    const float ideal = std::sqrt(12 * sigma * sigma / n + 1);
    int low = (int)ideal;
    if (low % 2 == 0) low--;
    const int high = low + 2;
    const int lows = (int)std::round((12 * sigma * sigma - n * low * low - 4 * n * low - 3 * n) / (-4.f * low - 4));
    std::vector<uint8_t> line(std::max(w, h));
    for (int pass = 0; pass < n; pass++) {
      const int r = ((pass < lows ? low : high) - 1) / 2, width = 2 * r + 1;
      if (r <= 0) continue;
      // across each row, then down each column: a running sum, nothing outside
      for (int dir = 0; dir < 2; dir++) {
        const int lines = dir == 0 ? h : w, length = dir == 0 ? w : h, step = dir == 0 ? 1 : w;
        for (int l = 0; l < lines; l++) {
          uint8_t *p = map.data() + (dir == 0 ? (size_t)l * w : (size_t)l);
          for (int i = 0; i < length; i++) line[i] = p[(size_t)i * step];
          int sum = 0;
          for (int i = 0; i < r && i < length; i++) sum += line[i];
          for (int i = 0; i < length; i++) {
            if (i + r < length) sum += line[i + r];
            if (i - r - 1 >= 0) sum -= line[i - r - 1];
            p[(size_t)i * step] = (uint8_t)((sum + width / 2) / width);
          }
        }
      }
    }
  }

  // shadows made before, by what they are made of (their shape's coverage, the blur, the colour): a page painted again
  // (a canvas in it drawn on, something animating) blurred the same text and boxes again each time. Least recently
  // used out past the budget
  struct kept_shadow { plutovg_surface_t *surface; size_t bytes; uint64_t used; };
  static std::unordered_map<uint64_t, kept_shadow> &kept_shadows() { static std::unordered_map<uint64_t, kept_shadow> kept; return kept; }
  static inline size_t kept_shadow_bytes = 0;
  static inline uint64_t kept_shadow_clock = 0;
  static uint64_t shadow_key(const std::vector<uint8_t> &map, int w, int h, float sigma, const litehtml::web_color &col, float a) {
    uint64_t hash = 0xcbf29ce484222325ull;
    const auto mix = [&](uint64_t v) { hash = (hash ^ v) * 0x100000001b3ull; hash ^= hash >> 29; };
    mix((uint64_t)w << 32 | (uint32_t)h);
    uint32_t bits;
    std::memcpy(&bits, &sigma, 4);
    mix(bits);
    std::memcpy(&bits, &a, 4);
    mix((uint64_t)bits << 32 | (uint32_t)col.red << 16 | (uint32_t)col.green << 8 | col.blue);
    size_t i = 0;
    for (; i + 8 <= map.size(); i += 8) {
      uint64_t v;
      std::memcpy(&v, map.data() + i, 8);
      mix(v);
    }
    for (; i < map.size(); i++) mix(map[i]);
    return hash;
  }
  // a shadow named by its caller (text: its string and font), with what the blur makes of it
  static uint64_t named_shadow_key(uint64_t named, int w, int h, float k, float sigma, const litehtml::web_color &col, float a) {
    uint64_t hash = named ^ 0x9e3779b97f4a7c15ull;
    const auto mix = [&](uint64_t v) { hash = (hash ^ v) * 0x100000001b3ull; hash ^= hash >> 29; };
    uint32_t kb, sb, ab;
    std::memcpy(&kb, &k, 4);
    std::memcpy(&sb, &sigma, 4);
    std::memcpy(&ab, &a, 4);
    mix((uint64_t)w << 32 | (uint32_t)h);
    mix((uint64_t)kb << 32 | sb);
    mix((uint64_t)ab << 32 | (uint32_t)col.red << 16 | (uint32_t)col.green << 8 | col.blue);
    return hash;
  }
  static void keep_shadow(uint64_t key, plutovg_surface_t *s, size_t bytes) {
    static const size_t budget = (size_t)32 << 20;
    auto &kept = kept_shadows();
    while (!kept.empty() && kept_shadow_bytes + bytes > budget) {
      auto oldest = kept.begin();
      for (auto it = kept.begin(); it != kept.end(); ++it) if (it->second.used < oldest->second.used) oldest = it;
      kept_shadow_bytes -= oldest->second.bytes;
      plutovg_surface_destroy(oldest->second.surface);
      kept.erase(oldest);
    }
    if (bytes > budget) return;
    kept[key] = { plutovg_surface_reference(s), bytes, ++kept_shadow_clock };
    kept_shadow_bytes += bytes;
  }

  // a shape blurred as a browser blurs a shadow (blur is the CSS blur radius: a Gaussian of half that), painted in col.
  // add_shape adds the shape, in page coordinates, to a canvas's path; bounds is around it. The blur is made at the
  // canvas's own scale, in a surface of its own, and drawn as an image
  template <typename Shape>
  // named: a caller that can name its shape by what it is drawn from (0 if not) has it found without drawing it
  void paint_blurred(plutovg_canvas_t *c, const litehtml::position &bounds, float blur, const litehtml::web_color &plain, plutovg_fill_rule_t rule, Shape add_shape, uint64_t named = 0) {
    const litehtml::web_color col = toned(plain);
    plutovg_matrix_t m;
    plutovg_canvas_get_matrix(c, &m);
    const float k = std::max(0.01f, std::sqrt(std::fabs(m.a * m.d - m.b * m.c))), sigma = blur / 2 * k;
    if (sigma < 0.5f) {
      plutovg_canvas_new_path(c);
      add_shape(c);
      plutovg_canvas_set_fill_rule(c, rule);
      color(c, col);
      plutovg_canvas_fill(c);
      plutovg_canvas_set_fill_rule(c, PLUTOVG_FILL_RULE_NON_ZERO);
      return;
    }
    const int pad = (int)std::ceil(sigma * 3) + 1;
    const int w = (int)std::ceil((float)bounds.width * k) + 2 * pad, h = (int)std::ceil((float)bounds.height * k) + 2 * pad;
    if (w <= 0 || h <= 0 || (int64_t)w * h > 16 * 1024 * 1024) return;
    const float a = col.alpha / 255.f * alpha;
    if (named) {
      const uint64_t key = named_shadow_key(named, w, h, k, sigma, col, a);
      const auto found = kept_shadows().find(key);
      if (found != kept_shadows().end()) {
        found->second.used = ++kept_shadow_clock;
        draw_shadow(c, found->second.surface, bounds, k, pad, w, h);
        return;
      }
      named = key;
    }
    plutovg_surface_t *s = plutovg_surface_create(w, h);
    if (!s) return;
    plutovg_canvas_t *t = plutovg_canvas_create(s);
    plutovg_canvas_translate(t, (float)pad, (float)pad);
    plutovg_canvas_scale(t, k, k);
    plutovg_canvas_translate(t, -(float)bounds.x, -(float)bounds.y);
    plutovg_canvas_set_rgba(t, 0, 0, 0, 1);
    plutovg_canvas_new_path(t);
    add_shape(t);
    plutovg_canvas_set_fill_rule(t, rule);
    plutovg_canvas_fill(t);
    plutovg_canvas_destroy(t);
    // the coverage (alpha, the top byte of each premultiplied ARGB pixel), blurred, then tinted
    unsigned char *data = plutovg_surface_get_data(s);
    const int stride = plutovg_surface_get_stride(s);
    std::vector<uint8_t> map((size_t)w * h);
    for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) map[(size_t)y * w + x] = (uint8_t)(*(uint32_t *)(data + (size_t)y * stride + x * 4) >> 24);
    const uint64_t key = named ? named : shadow_key(map, w, h, sigma, col, a);
    const auto found = kept_shadows().find(key);
    if (found != kept_shadows().end()) {
      // made before: drawn as it was
      plutovg_surface_destroy(s);
      s = plutovg_surface_reference(found->second.surface);
      found->second.used = ++kept_shadow_clock;
    } else {
      blur_coverage(map, w, h, sigma);
      for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
          const float cover = map[(size_t)y * w + x] * a;
          const uint32_t pa = (uint32_t)(cover + 0.5f), pr = (uint32_t)(col.red * cover / 255 + 0.5f), pg = (uint32_t)(col.green * cover / 255 + 0.5f), pb = (uint32_t)(col.blue * cover / 255 + 0.5f);
          *(uint32_t *)(data + (size_t)y * stride + x * 4) = (pa << 24) | (pr << 16) | (pg << 8) | pb;
        }
      }
      keep_shadow(key, s, (size_t)stride * h);
    }
    draw_shadow(c, s, bounds, k, pad, w, h);
    plutovg_surface_destroy(s);
  }
  // a shadow's surface (made at the canvas's scale k, padded) drawn around bounds
  static void draw_shadow(plutovg_canvas_t *c, plutovg_surface_t *s, const litehtml::position &bounds, float k, int pad, int w, int h) {
    plutovg_matrix_t tm;
    plutovg_matrix_init_translate(&tm, (float)bounds.x, (float)bounds.y);
    plutovg_matrix_scale(&tm, 1 / k, 1 / k);
    plutovg_matrix_translate(&tm, -(float)pad, -(float)pad);
    plutovg_canvas_set_texture(c, s, PLUTOVG_TEXTURE_TYPE_PLAIN, 1, &tm);
    plutovg_canvas_new_path(c);
    plutovg_canvas_rect(c, (float)bounds.x - pad / k, (float)bounds.y - pad / k, w / k, h / k);
    plutovg_canvas_fill(c);
  }

  // a rounded rectangle added to the current path
  static void add_rounded(plutovg_canvas_t *c, float x, float y, float w, float h, const litehtml::border_radiuses &r) {
    if (w <= 0 || h <= 0) return;
    const float k = 0.5522847f;
    float tlx = r.top_left_x, tly = r.top_left_y, trx = r.top_right_x, try_ = r.top_right_y;
    float brx = r.bottom_right_x, bry = r.bottom_right_y, blx = r.bottom_left_x, bly = r.bottom_left_y;
    // a radius past what a float holds (Tailwind's rounded-full: calc(infinity * 1px)) comes as half the box's width,
    // or as no number: the corner of a pill
    const float half = std::min(w, h) / 2;
    const auto pill = [half](float &rx, float &ry) {
      if (!(rx >= 0 && rx < 1e9f && ry >= 0 && ry < 1e9f)) rx = ry = half;
    };
    pill(tlx, tly), pill(trx, try_), pill(brx, bry), pill(blx, bly);
    // corners that overlap are all scaled down until none does, as CSS has it
    float f = 1;
    const auto fit = [&f](float side, float a, float b) {
      if (a + b > side) f = std::min(f, side / (a + b));
    };
    fit(w, tlx, trx), fit(w, blx, brx), fit(h, tly, bly), fit(h, try_, bry);
    if (f < 1) tlx *= f, tly *= f, trx *= f, try_ *= f, brx *= f, bry *= f, blx *= f, bly *= f;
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
  // clipped to the box, its corners rounded: one with none takes clip_rect's way
  static void clip_to(plutovg_canvas_t *c, const litehtml::position &p, const litehtml::border_radiuses &r) {
    const auto none = [](litehtml::pixel_t v) { return (float)v <= 0; };
    if (none(r.top_left_x) && none(r.top_left_y) && none(r.top_right_x) && none(r.top_right_y) && none(r.bottom_right_x) &&
        none(r.bottom_right_y) && none(r.bottom_left_x) && none(r.bottom_left_y)) return clip_rect(c, p.x, p.y, p.width, p.height);
    rounded(c, p, r);
    plutovg_canvas_clip(c);
  }

  // a clip's box: one that clips a single axis (overflow-x or -y alone) reaches past everything on the other
  static litehtml::position clip_box(const litehtml::clipping &clip) {
    litehtml::position pos = clip.pos();
    if (!clip.clips_x()) pos.x -= 1e6f, pos.width += 2e6f;
    if (!clip.clips_y()) pos.y -= 1e6f, pos.height += 2e6f;
    return pos;
  }

  // a clip made outside a transformed element (an ancestor's overflow) is in the page's space, not the element's: it
  // is applied under the matrix the canvas had before that transform (clip_spaces, push_mask)
  static void apply_clip(plutovg_canvas_t *c, const litehtml::clipping *clip) {
    litehtml::clipping::apply(clip, [c](const litehtml::clipping &k) {
      const clip_space *outer = nullptr;
      for (const auto &space : clip_spaces) {
        if (space.canvas == c && (const void *)&k > space.frame) { outer = &space; break; }
      }
      plutovg_matrix_t now;
      if (outer) {
        plutovg_canvas_get_matrix(c, &now);
        plutovg_canvas_set_matrix(c, &outer->before);
      }
      clip_to(c, clip_box(k), k.radius());
      if (outer) plutovg_canvas_set_matrix(c, &now);
    });
  }

  // a gradient's layer: not repeated, it ends where its own box does (background-size), not where the layer's clip does
  static void clip_gradient(plutovg_canvas_t *c, const litehtml::background_layer &layer) {
    clip_layer(c, layer);
    if (layer.repeat != litehtml::background_repeat_no_repeat) return;
    clip_rect(c, layer.origin_box.x, layer.origin_box.y, layer.origin_box.width, layer.origin_box.height);
  }

  static void clip_layer(plutovg_canvas_t *c, const litehtml::background_layer &layer) {
    clip_to(c, layer.border_box, layer.border_radius);
    clip_rect(c, layer.clip_box.x, layer.clip_box.y, layer.clip_box.width, layer.clip_box.height);
  }

  // --- fonts

  litehtml::uint_ptr create_font(const litehtml::font_description &d, const litehtml::document *, litehtml::font_metrics *fm) override {
    auto *f = new html_font;
    f->size = d.size;
    f->list = list_of(d.family, d.weight, d.style == litehtml::font_style_italic);
    f->face = f->list->first;
    f->decoration = d.decoration_line;
    f->decoration_color = d.decoration_color;
    float ascent = f->size * 0.8f, descent = -f->size * 0.2f, gap = 0;
    if (f->face) plutovg_font_face_get_metrics(f->face, f->size, &ascent, &descent, &gap, nullptr);
    // whole pixels each, as a browser rounds them: a line of 16px Arial is 14 + 3 + 1 = 18px high, not 18.4
    ascent = std::round(ascent);
    descent = std::round(descent);
    gap = std::round(gap);
    if (tall_faces.count(f->face)) ascent += std::floor((ascent - descent) * 0.15f + 0.5f);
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

  // the text's characters, one at a time (UTF-8), for letter-spacing
  static size_t next_char(const char *text, size_t at) {
    at++;
    while (text[at] && ((unsigned char)text[at] & 0xc0) == 0x80) at++;
    return at;
  }
  static size_t char_count(const char *text) {
    size_t n = 0;
    for (size_t at = 0; text[at]; at = next_char(text, at)) n++;
    return n;
  }
  static uint32_t codepoint(const char *text, size_t at, size_t next) {
    const unsigned char *s = (const unsigned char *)text + at;
    const size_t n = next - at;
    if (n == 1) return s[0];
    if (n == 2) return ((s[0] & 0x1f) << 6) | (s[1] & 0x3f);
    if (n == 3) return ((s[0] & 0x0f) << 12) | ((s[1] & 0x3f) << 6) | (s[2] & 0x3f);
    return ((s[0] & 0x07) << 18) | ((s[1] & 0x3f) << 12) | ((s[2] & 0x3f) << 6) | (s[3] & 0x3f);
  }

  static bool text_ascii(const char *text) {
    for (const char *p = text; *p; p++) if ((unsigned char)*p >= 0x80) return false;
    return true;
  }

  // --- colour emoji: pictures in the system's emoji font (Apple's: PNGs in its sbix table), drawn in the line as a
  // browser draws them. A run of them has emoji_face() for its face, which is no face to draw with

  static plutovg_font_face_t *emoji_face() {
    static char mark;
    return (plutovg_font_face_t *)&mark;
  }
  struct emoji_font {
    // the file mapped, not read: it is ~190 MB, and only its tables and the glyphs drawn are touched
    std::string_view bytes;
    // cmap's groups (first and last character, first glyph), and the strikes' offsets in the file with their sizes
    std::vector<std::array<uint32_t, 3>> groups;
    std::vector<std::pair<uint32_t, uint32_t>> strikes;
    uint32_t glyphs = 0;
    uint32_t u16(size_t at) const { return at + 2 <= bytes.size() ? (uint8_t)bytes[at] << 8 | (uint8_t)bytes[at + 1] : 0; }
    uint32_t u32(size_t at) const { return at + 4 <= bytes.size() ? u16(at) << 16 | u16(at + 2) : 0; }
    uint32_t glyph(uint32_t cp) const {
      for (const auto &g : groups) if (cp >= g[0] && cp <= g[1]) return g[2] + (cp - g[0]);
      return 0;
    }
  };
  static const emoji_font &emojis() {
    static emoji_font font;
    static bool loaded = false;
    if (loaded) return font;
    loaded = true;
    static const char *const files[] = { "/System/Library/Fonts/Apple Color Emoji.ttc", "/System/Library/Fonts/Core/AppleColorEmoji.ttc",
      "/System/Library/Fonts/Core/AppleColorEmoji@2x.ttc" };
    for (const char *file : files) {
#ifdef __APPLE__
      const int fd = open(file, O_RDONLY);
      if (fd < 0) continue;
      struct stat st;
      void *at = fstat(fd, &st) == 0 && st.st_size > 0 ? mmap(nullptr, (size_t)st.st_size, PROT_READ, MAP_PRIVATE, fd, 0) : MAP_FAILED;
      close(fd);
      if (at != MAP_FAILED) {
        font.bytes = std::string_view((const char *)at, (size_t)st.st_size);
        break;
      }
#endif
    }
    const emoji_font &f = font;
    if (f.bytes.size() < 12) return font;
    // a collection's first font
    const size_t base = f.bytes.compare(0, 4, "ttcf") == 0 ? f.u32(12) : 0;
    size_t cmap = 0, sbix = 0, maxp = 0;
    for (uint32_t i = 0, count = f.u16(base + 4); i < count; i++) {
      const size_t entry = base + 12 + (size_t)i * 16;
      if (entry + 16 > f.bytes.size()) break;
      const std::string_view tag = f.bytes.substr(entry, 4);
      if (tag == "cmap") cmap = f.u32(entry + 8);
      else if (tag == "sbix") sbix = f.u32(entry + 8);
      else if (tag == "maxp") maxp = f.u32(entry + 8);
    }
    if (!cmap || !sbix || !maxp) return font;
    font.glyphs = f.u16(maxp + 4);
    for (uint32_t i = 0, count = f.u16(cmap + 2); i < count && font.groups.empty(); i++) {
      const size_t table = cmap + f.u32(cmap + 4 + (size_t)i * 8 + 4);
      if (f.u16(table) != 12) continue;
      for (uint32_t g = 0, n = f.u32(table + 12); g < n && g < 65536; g++) {
        const size_t at = table + 16 + (size_t)g * 12;
        font.groups.push_back({ f.u32(at), f.u32(at + 4), f.u32(at + 8) });
      }
    }
    for (uint32_t i = 0, count = f.u32(sbix + 4); i < count && i < 64; i++) {
      const uint32_t strike = sbix + f.u32(sbix + 8 + (size_t)i * 4);
      font.strikes.push_back({ strike, f.u16(strike) });
    }
    return font;
  }
  // what joins the emoji before it rather than standing alone: the variation selectors, the joiner, a skin tone
  static bool emoji_part(uint32_t cp) { return cp == 0xfe0f || cp == 0xfe0e || cp == 0x200d || (cp >= 0x1f3fb && cp <= 0x1f3ff); }
  // drawn as a picture: what the emoji font has, from the emoji blocks, or anywhere when no face has a glyph for it
  static bool emoji_char(porth_font_list &list, uint32_t cp) {
    if (cp < 0x203c) return false;
    static std::unordered_map<uint32_t, bool> known;
    const auto found = known.find(cp);
    const bool is = found != known.end() ? found->second : known[cp] = emojis().glyph(cp) != 0;
    return is && (cp >= 0x1f000 || !has_glyph(face_for(list, cp), cp));
  }
  // an emoji's picture at least px pixels tall (the largest there is otherwise), or null
  static plutovg_surface_t *emoji_picture(uint32_t cp, float px) {
    const emoji_font &f = emojis();
    const uint32_t glyph = f.glyph(cp);
    if (!glyph || glyph >= f.glyphs || f.strikes.empty()) return nullptr;
    size_t pick = 0;
    for (size_t i = 0; i < f.strikes.size(); i++) {
      const uint32_t size = f.strikes[i].second, best = f.strikes[pick].second;
      if (best < px ? size > best : size >= px && size < best) pick = i;
    }
    static std::unordered_map<uint64_t, plutovg_surface_t *> pictures;
    const uint64_t key = (uint64_t)pick << 32 | glyph;
    const auto found = pictures.find(key);
    if (found != pictures.end()) return found->second;
    plutovg_surface_t *out = nullptr;
    const uint32_t strike = f.strikes[pick].first;
    const uint32_t from = f.u32(strike + 4 + (size_t)glyph * 4), to = f.u32(strike + 4 + (size_t)(glyph + 1) * 4);
    if (to > from + 8 && (size_t)strike + to <= f.bytes.size() && f.bytes.compare(strike + from + 4, 4, "png ") == 0) {
      int w = 0, h = 0, channels = 0;
      if (unsigned char *rgba = stbi_load_from_memory((const unsigned char *)f.bytes.data() + strike + from + 8, (int)(to - from - 8), &w, &h, &channels, 4)) {
        out = plutovg_surface_create(w, h);
        unsigned char *data = out ? plutovg_surface_get_data(out) : nullptr;
        const int stride = out ? plutovg_surface_get_stride(out) : 0;
        for (int y = 0; data && y < h; y++) {
          uint32_t *row = (uint32_t *)(data + (size_t)y * stride);
          const unsigned char *p = rgba + (size_t)y * w * 4;
          for (int x = 0; x < w; x++, p += 4) {
            const uint32_t a = p[3];
            row[x] = a << 24 | (p[0] * a + 127) / 255 << 16 | (p[1] * a + 127) / 255 << 8 | (p[2] * a + 127) / 255;
          }
        }
        stbi_image_free(rgba);
      }
    }
    return pictures[key] = out;
  }
  // how far a run of emoji advances: each a square of the font's size
  static float emoji_advance(const html_font *f, const char *text, size_t start, size_t end) {
    float width = 0;
    for (size_t i = start; i < end;) {
      const size_t next = next_char(text, i);
      if (!emoji_part(codepoint(text, i, next))) width += f->size + f->spacing;
      i = next;
    }
    return width;
  }
  // the text's emoji drawn where add_text leaves room for them
  void draw_emoji(plutovg_canvas_t *c, const html_font *f, const char *text, float x, float baseline, float alpha) {
    float at = x;
    face_runs(f, text, [&](size_t start, size_t end, plutovg_font_face_t *face) {
      if (face != emoji_face()) {
        at += plutovg_font_face_text_extents(face, f->size, text + start, (int)(end - start), PLUTOVG_TEXT_ENCODING_UTF8, nullptr);
        if (f->spacing != 0) for (size_t i = start; i < end; i = next_char(text, i)) at += f->spacing;
        return;
      }
      for (size_t i = start; i < end;) {
        const size_t next = next_char(text, i);
        const uint32_t cp = codepoint(text, i, next);
        i = next;
        if (emoji_part(cp)) continue;
        if (plutovg_surface_t *picture = emoji_picture(cp, f->size * scale)) {
          // as tall as the font's size, sitting a little under the baseline as the font's own glyphs do
          const float side = f->size, top = baseline - side * 0.86f;
          plutovg_matrix_t m;
          plutovg_matrix_init_translate(&m, at, top);
          plutovg_matrix_scale(&m, side / plutovg_surface_get_width(picture), side / plutovg_surface_get_height(picture));
          plutovg_canvas_set_texture(c, toned(picture), PLUTOVG_TEXTURE_TYPE_PLAIN, alpha * this->alpha, &m);
          plutovg_canvas_fill_rect(c, at, top, side, side);
        }
        at += f->size + f->spacing;
      }
    });
  }

  // the text in runs of one face each: f(start, end, face)
  template <typename Run>
  static void face_runs(const html_font *f, const char *text, Run run) {
    bool ascii = true;
    for (const char *p = text; *p && ascii; p++) ascii = (unsigned char)*p < 0x80;
    if (ascii && f->list->ascii) {
      run((size_t)0, std::strlen(text), f->face);
      return;
    }
    size_t start = 0;
    plutovg_font_face_t *face = nullptr;
    for (size_t i = 0; text[i];) {
      const size_t next = next_char(text, i);
      const uint32_t cp = codepoint(text, i, next);
      plutovg_font_face_t *want = face == emoji_face() && emoji_part(cp) ? face : emoji_char(*f->list, cp) ? emoji_face() : face_for(*f->list, cp);
      if (face && want != face) {
        run(start, i, face);
        start = i;
      }
      face = want;
      i = next;
    }
    if (face) run(start, std::strlen(text), face);
  }

  pixel_t text_width(const char *text, litehtml::uint_ptr font) override {
    auto *f = (html_font *)font;
    if (!f || !f->face) return std::strlen(text) * (f ? f->size * 0.5f : 8);
    float width = 0;
    bool pictures = false;
    face_runs(f, text, [&](size_t start, size_t end, plutovg_font_face_t *face) {
      if (face == emoji_face()) {
        // (with its own spacing: char_count below would count the parts that take no room)
        width += emoji_advance(f, text, start, end);
        pictures = true;
      } else width += plutovg_font_face_text_extents(face, f->size, text + start, (int)(end - start), PLUTOVG_TEXT_ENCODING_UTF8, nullptr);
    });
    return f->spacing != 0 && !pictures ? width + f->spacing * char_count(text) : width;
  }

  // the text's glyphs added to a canvas's path, each from its face (one with the glyph), with the font's letter-spacing
  // after each character: its advance
  static float add_text(plutovg_canvas_t *c, const html_font *f, const char *text, float x, float baseline) {
    plutovg_canvas_set_font_size(c, f->size);
    float at = x;
    face_runs(f, text, [&](size_t start, size_t end, plutovg_font_face_t *face) {
      // (pictures, which draw_emoji draws: room is left for them)
      if (face == emoji_face()) {
        at += emoji_advance(f, text, start, end);
        return;
      }
      plutovg_canvas_set_font_face(c, face);
      if (f->spacing == 0) {
        at += plutovg_canvas_add_text(c, text + start, (int)(end - start), PLUTOVG_TEXT_ENCODING_UTF8, at, baseline);
        return;
      }
      for (size_t i = start; i < end;) {
        const size_t next = next_char(text, i);
        at += plutovg_canvas_add_text(c, text + i, (int)(next - i), PLUTOVG_TEXT_ENCODING_UTF8, at, baseline) + f->spacing;
        i = next;
      }
    });
    return at - x;
  }

  // a text shadow's shape, named by what draws it: the string, the faces (kept for the program's life) at their size and
  // spacing. Where the text sits in its shadow's surface is fixed by the bounds draw_text gives, whatever its place
  static uint64_t text_name(const html_font *f, const char *text) {
    uint64_t hash = 0xcbf29ce484222325ull;
    const auto mix = [&](uint64_t v) { hash = (hash ^ v) * 0x100000001b3ull; hash ^= hash >> 29; };
    mix((uint64_t)(uintptr_t)f->list);
    uint32_t sb, pb;
    std::memcpy(&sb, &f->size, 4);
    std::memcpy(&pb, &f->spacing, 4);
    mix((uint64_t)sb << 32 | pb);
    for (const char *p = text; *p; p++) mix((uint8_t)*p);
    mix(0xff);
    return hash | 1;
  }

  void draw_text(litehtml::uint_ptr, const char *text, litehtml::uint_ptr font, litehtml::web_color col, const litehtml::position &pos, const litehtml::clipping *clip) override {
    auto *f = (html_font *)font;
    if (!f || !f->face || split_skip()) return;
    plutovg_canvas_t *c = cv();
    if (!c) return;
    if (!area_all) {
      float reach = f->size + 2 + f->stroke;
      for (const auto &s : f->shadows) reach = std::max(reach, f->size + std::fabs(s.x) + std::fabs(s.y) + 2 * s.blur + 2);
      if (outside(pos, reach)) return;
    }
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    const float baseline = pos.y + f->ascent;
    // the shadows under the text, the first one on top
    for (auto shadow = f->shadows.rbegin(); shadow != f->shadows.rend(); ++shadow) {
      const litehtml::web_color tint = shadow->current ? col : shadow->color;
      if (tint.alpha == 0) continue;
      const float x = pos.x + shadow->x, y = baseline + shadow->y, reach = f->size;
      const litehtml::position bounds(x - reach, pos.y + shadow->y - reach, pos.width + 2 * reach, f->ascent + f->descent + 2 * reach);
      paint_blurred(c, bounds, shadow->blur, tint, PLUTOVG_FILL_RULE_NON_ZERO, [&](plutovg_canvas_t *t) { add_text(t, f, text, x, y); }, text_name(f, text));
    }
    // the outline, centred on the letters' edges: under them (paint-order: stroke) or over
    const auto outline = [&] {
      if (f->stroke <= 0) return;
      color(c, f->stroke_current ? col : f->stroke_color);
      plutovg_canvas_set_line_width(c, f->stroke);
      plutovg_canvas_set_line_join(c, PLUTOVG_LINE_JOIN_ROUND);
      plutovg_canvas_new_path(c);
      add_text(c, f, text, pos.x, baseline);
      plutovg_canvas_stroke(c);
    };
    if (f->stroke_under) outline();
    color(c, col);
    // background-clip: text: the background's gradient over the run's box, in place of the colour
    if (f->fill && f->fill->get_layer_type(0) == litehtml::background::type_linear_gradient) {
      litehtml::background_layer layer;
      // (the element's box, or this run's for one not laid out)
      const auto owner = f->fill_owner.lock();
      litehtml::position box(pos.x, pos.y, pos.width, f->ascent + f->descent);
      if (owner) fill_box(owner, box);
      layer.border_box = layer.clip_box = layer.origin_box = box;
      const auto gradient = f->fill->get_linear_gradient_layer(0, layer);
      const auto s = gradient ? stops(*gradient) : std::vector<plutovg_gradient_stop_t>();
      if (!s.empty()) plutovg_canvas_set_linear_gradient(c, gradient->start.x, gradient->start.y, gradient->end.x, gradient->end.y, PLUTOVG_SPREAD_METHOD_PAD, s.data(), (int)s.size(), nullptr);
    }
    plutovg_canvas_new_path(c);
    const float advance = add_text(c, f, text, pos.x, baseline);
    plutovg_canvas_fill(c);
    if (!f->stroke_under) outline();
    if (!text_ascii(text)) draw_emoji(c, f, text, pos.x, baseline, col.alpha / 255.f);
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
  // a browser's standard font, for a page that names none
  const char *get_default_font_name() const override { return "serif"; }

  // --- images

  html_image *image(const std::string &url) {
    auto found = images.find(url);
    if (found != images.end()) return &found->second;
    html_image img;
    if (url == "porth-window") {
      img.window = true;
    } else if (url.rfind("porth-canvas:", 0) == 0) {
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
          text = porth_svg_prepare(text, img.noises);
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
    if (img->canvas) return porth_canvas_surface(img->canvas);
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
    for (const auto &noise : img->noises) porth_svg_paint_noise(noise, dst, stride, w, h, sx, sy);
    img->raster_w = w;
    img->raster_h = h;
    return img->raster;
  }

  // the marker a transformed element masks itself with, not an image
  static bool marker(const char *src) { return std::strncmp(src, "porth-transform:", 16) == 0; }

  // litehtml's handle on an image: its url's place in image_urls, from 1 (images are kept by url, and made again
  // after clear_images)
  std::unordered_map<std::string, litehtml::uint_ptr> image_ids;
  std::vector<std::string> image_urls;
  const std::string &image_url(litehtml::uint_ptr id) const {
    static const std::string none;
    return id >= 1 && id <= image_urls.size() ? image_urls[id - 1] : none;
  }

  litehtml::uint_ptr load_image(const std::string &src, const std::string &, bool) override {
    if (src.empty()) return 0;
    if (!marker(src.c_str())) image(src);
    const auto found = image_ids.find(src);
    if (found != image_ids.end()) return found->second;
    image_urls.push_back(src);
    return image_ids[src] = image_urls.size();
  }

  void get_image_size(litehtml::uint_ptr id, litehtml::size &sz) override {
    const std::string &src = image_url(id);
    if (src.empty() || marker(src.c_str())) return;
    html_image *img = image(src);
    sz.width = img->w;
    sz.height = img->h;
  }

  void draw_image(litehtml::uint_ptr, const litehtml::background_layer &layer, litehtml::uint_ptr id, const litehtml::clipping *clip) override {
    const std::string &url = image_url(id);
    if (url.empty() || layer.origin_box.width.value() <= 0 || layer.origin_box.height.value() <= 0) return;
    if (outside(layer.clip_box, 1)) return;
    html_image *img = image(url);
    const bool split_target = split_part != 0 && img->canvas != 0 && img->canvas == split_canvas;
    if (split_part != 0 && img->canvas != 0 && !split_target) split_other = true;
    if (!split_target && split_skip()) return;
    // the window's canvas: what was painted there before it, cleared to show it (it is under the overlay)
    if (img->window) {
      plutovg_canvas_t *c = cv();
      if (!c) return;
      plutovg_canvas_save(c);
      apply_clip(c, clip);
      clip_layer(c, layer);
      plutovg_canvas_set_operator(c, PLUTOVG_OPERATOR_CLEAR);
      plutovg_canvas_new_path(c);
      plutovg_canvas_rect(c, layer.origin_box.x, layer.origin_box.y, layer.origin_box.width, layer.origin_box.height);
      plutovg_canvas_fill(c);
      plutovg_canvas_restore(c);
      return;
    }
    // where in its box the picture goes: all of it, or as object-fit puts it there (an SVG is drawn at that size)
    float bx = layer.origin_box.x, by = layer.origin_box.y, bw = layer.origin_box.width, bh = layer.origin_box.height;
    if (!object_fits.empty()) {
      const auto found = object_fits.find(fit_key(url, layer.origin_box));
      plutovg_surface_t *natural = img->canvas ? porth_canvas_surface(img->canvas) : img->surface;
      const float nw = img->w > 0 ? img->w : natural ? (float)plutovg_surface_get_width(natural) : 0;
      const float nh = img->h > 0 ? img->h : natural ? (float)plutovg_surface_get_height(natural) : 0;
      if (found != object_fits.end() && nw > 0 && nh > 0) {
        const std::string &fit = found->second.fit;
        float s = 1;
        if (fit == "contain" || fit == "scale-down") s = std::min(bw / nw, bh / nh);
        else if (fit == "cover") s = std::max(bw / nw, bh / nh);
        if (fit == "scale-down") s = std::min(s, 1.f);
        const float dw = nw * s, dh = nh * s;
        bx += found->second.x_length ? found->second.x : (bw - dw) * found->second.x;
        by += found->second.y_length ? found->second.y : (bh - dh) * found->second.y;
        bw = dw;
        bh = dh;
      }
    }
    plutovg_surface_t *px = pixels(img, (int)std::ceil(bw * scale), (int)std::ceil(bh * scale));
    if (img->canvas && recording) canvas_rects.emplace_back(img->canvas, transformed(layer.origin_box));
    plutovg_canvas_t *c = cv();
    // the canvas whose square is painted in parts: drawn in neither, its draw noted in the part under it
    if (split_target) {
      if (split_part == 1 && !split_passed) {
        canvas_draw &d = split_draw;
        d.drawn = px && c;
        plutovg_canvas_get_matrix(main, &d.matrix);
        d.clips.clear();
        litehtml::clipping::apply(clip, [&d](const litehtml::clipping &k) { d.clips.emplace_back(clip_box(k), k.radius()); });
        d.layer = layer;
        d.bx = bx, d.by = by, d.bw = bw, d.bh = bh, d.alpha = alpha;
        d.iw = px ? plutovg_surface_get_width(px) : 0;
        d.ih = px ? plutovg_surface_get_height(px) : 0;
        d.tiled = layer.repeat != litehtml::background_repeat_no_repeat;
      }
      split_passed = true;
      return;
    }
    if (!px || !c) return;
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    clip_layer(c, layer);
    const float iw = (float)plutovg_surface_get_width(px), ih = (float)plutovg_surface_get_height(px);
    plutovg_matrix_t m;
    plutovg_matrix_init_translate(&m, bx, by);
    plutovg_matrix_scale(&m, bw / iw, bh / ih);
    const bool tiled = layer.repeat != litehtml::background_repeat_no_repeat;
    plutovg_canvas_set_texture(c, toned(px), tiled ? PLUTOVG_TEXTURE_TYPE_TILED : PLUTOVG_TEXTURE_TYPE_PLAIN, alpha, &m);
    plutovg_canvas_new_path(c);
    if (tiled) plutovg_canvas_rect(c, layer.clip_box.x, layer.clip_box.y, layer.clip_box.width, layer.clip_box.height);
      else plutovg_canvas_rect(c, std::max<float>(bx, layer.origin_box.x), std::max<float>(by, layer.origin_box.y),
        std::min<float>(bx + bw, layer.origin_box.x + layer.origin_box.width) - std::max<float>(bx, layer.origin_box.x),
        std::min<float>(by + bh, layer.origin_box.y + layer.origin_box.height) - std::max<float>(by, layer.origin_box.y));
    plutovg_canvas_fill(c);
    plutovg_canvas_restore(c);
  }

  // --- inline SVG

  // an SVG's text with currentColor, which nanosvg does not know, as a colour
  static NSVGimage *parse_svg(const std::string &code, uint32_t rgb) {
    std::string text = code;
    char hex[8];
    std::snprintf(hex, sizeof hex, "#%06x", (unsigned)(rgb & 0xffffff));
    for (size_t at; (at = text.find("currentColor")) != std::string::npos;) text.replace(at, 12, hex);
    // a filter nanosvg would draw as none: its element left out, or drawn without it (porth_svg.cpp)
    std::vector<svg_noise> noises;
    text = porth_svg_prepare(text, noises);
    return nsvgParse(text.data(), "px", 96);
  }

  litehtml::uint_ptr svg_load(const char *code) override {
    NSVGimage *svg = parse_svg(code, 0);
    if (!svg) return 0;
    auto *img = new html_image;
    img->svg = svg;
    img->w = svg->width;
    img->h = svg->height;
    img->source = code;
    if (const char *number = std::strstr(code, "data-porth=\"")) svg_images[std::atoi(number + 12)] = img;
    return (litehtml::uint_ptr)img;
  }

  litehtml::size svg_size(litehtml::uint_ptr id) override {
    auto *img = (html_image *)id;
    return img ? litehtml::size(img->w, img->h) : litehtml::size(0, 0);
  }

  void svg_draw(litehtml::uint_ptr, litehtml::uint_ptr id, const litehtml::position &pos, const litehtml::web_color &color, const litehtml::svg_paint &, const litehtml::clipping *clip) override {
    auto *img = (html_image *)id;
    if (!img || pos.width.value() <= 0 || pos.height.value() <= 0 || split_skip() || outside(pos, 1)) return;
    // currentColor is the element's colour: parsed again when that changes, and rasterized again
    const uint32_t rgb = ((uint32_t)color.red << 16) | ((uint32_t)color.green << 8) | color.blue;
    if (!img->source.empty() && img->styled.empty() && rgb != img->color) {
      if (NSVGimage *svg = parse_svg(img->source, rgb)) {
        nsvgDelete(img->svg);
        img->svg = svg;
        if (img->raster) plutovg_surface_destroy(img->raster);
        img->raster = nullptr;
        img->raster_w = img->raster_h = 0;
      }
      img->color = rgb;
    }
    plutovg_surface_t *px = pixels(img, (int)std::ceil(pos.width.value() * scale), (int)std::ceil(pos.height.value() * scale));
    if (!px) return;
    plutovg_canvas_t *c = cv();
    if (!c) return;
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    plutovg_matrix_t m;
    plutovg_matrix_init_translate(&m, pos.x, pos.y);
    plutovg_matrix_scale(&m, pos.width / plutovg_surface_get_width(px), pos.height / plutovg_surface_get_height(px));
    plutovg_canvas_set_texture(c, toned(px), PLUTOVG_TEXTURE_TYPE_PLAIN, alpha, &m);
    plutovg_canvas_new_path(c);
    plutovg_canvas_rect(c, pos.x, pos.y, pos.width, pos.height);
    plutovg_canvas_fill(c);
    plutovg_canvas_restore(c);
  }

  // --- backgrounds

  void draw_solid_fill(litehtml::uint_ptr, const litehtml::background_layer &layer, const litehtml::web_color &col, const litehtml::clipping *clip) override {
    if (col.alpha == 0 || split_skip() || outside(layer.clip_box, 1)) return;
    plutovg_canvas_t *c = cv();
    if (!c) return;
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    clip_layer(c, layer);
    color(c, col);
    plutovg_canvas_paint(c);
    plutovg_canvas_restore(c);
  }

  std::vector<plutovg_gradient_stop_t> stops(const litehtml::background_layer::gradient_base &g) const {
    std::vector<plutovg_gradient_stop_t> out;
    for (const auto &p : g.color_points) {
      plutovg_gradient_stop_t s;
      s.offset = p.offset;
      // a stop at the offset of the one before it (a hard edge, red 25%, blue 25%) a hair after it: plutovg skips the
      // pair and goes on from the first one's colour, not the second's
      if (!out.empty() && s.offset <= out.back().offset) s.offset = out.back().offset + 1e-5f;
      s.color = { p.color.red / 255.f, p.color.green / 255.f, p.color.blue / 255.f, p.color.alpha / 255.f * alpha };
      toning.apply(s.color.r, s.color.g, s.color.b);
      out.push_back(s);
    }
    return out;
  }

  // a gradient smaller than what it fills (background-size) and repeated: drawn once into a tile at the canvas's
  // scale, by draw (the gradient's own drawing, given the layer of one tile), and the tile repeated. Whether it was
  bool in_tile = false;
  template <typename Draw>
  bool tiled(const litehtml::background_layer &layer, const litehtml::clipping *clip, Draw draw) {
    const litehtml::position &o = layer.origin_box, &k = layer.clip_box;
    if (in_tile || layer.repeat == litehtml::background_repeat_no_repeat || (float)o.width <= 0 || (float)o.height <= 0 ||
        ((float)o.width >= (float)k.width && (float)o.height >= (float)k.height)) return false;
    plutovg_canvas_t *c = cv();
    if (!c) return true;
    plutovg_matrix_t now;
    plutovg_canvas_get_matrix(c, &now);
    const int w = std::max(1, (int)std::lround((float)o.width * std::hypot(now.a, now.b))), h = std::max(1, (int)std::lround((float)o.height * std::hypot(now.c, now.d)));
    if ((int64_t)w * h > 4096 * 4096) return false;
    plutovg_surface_t *tile = plutovg_surface_create(w, h);
    if (!tile) return false;
    main = plutovg_canvas_create(tile);
    plutovg_canvas_scale(main, w / (float)o.width, h / (float)o.height);
    plutovg_canvas_translate(main, -(float)o.x, -(float)o.y);
    litehtml::background_layer one = layer;
    one.border_box = one.clip_box = o;
    one.border_radius = litehtml::border_radiuses();
    one.repeat = litehtml::background_repeat_no_repeat;
    // (not culled or split: the tile is not where its copies are)
    const bool all_was = area_all;
    const int part_was = split_part;
    area_all = true, split_part = 0, in_tile = true;
    draw(one);
    area_all = all_was, split_part = part_was, in_tile = false;
    plutovg_canvas_destroy(main);
    main = c;
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    clip_layer(c, layer);
    if (layer.repeat == litehtml::background_repeat_repeat_x || layer.repeat == litehtml::background_repeat_repeat_y) {
      const bool across = layer.repeat == litehtml::background_repeat_repeat_x;
      clip_rect(c, across ? k.x : o.x, across ? o.y : k.y, across ? k.width : o.width, across ? o.height : k.height);
    }
    plutovg_matrix_t m;
    plutovg_matrix_init_translate(&m, o.x, o.y);
    plutovg_matrix_scale(&m, (float)o.width / w, (float)o.height / h);
    plutovg_canvas_set_texture(c, tile, PLUTOVG_TEXTURE_TYPE_TILED, 1, &m);
    plutovg_canvas_paint(c);
    plutovg_canvas_restore(c);
    plutovg_surface_destroy(tile);
    return true;
  }

  void draw_linear_gradient(litehtml::uint_ptr, const litehtml::background_layer &layer, const litehtml::background_layer::linear_gradient &g, const litehtml::clipping *clip) override {
    if (split_skip() || outside(layer.clip_box, 1)) return;
    if (tiled(layer, clip, [&](const litehtml::background_layer &one) { draw_linear_gradient(0, one, g, nullptr); })) return;
    auto s = stops(g);
    if (s.empty()) return;
    plutovg_canvas_t *c = cv();
    if (!c) return;
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    clip_gradient(c, layer);
    // the points are in the page, as litehtml placed the layer's origin box
    plutovg_canvas_set_linear_gradient(c, g.start.x, g.start.y, g.end.x, g.end.y, PLUTOVG_SPREAD_METHOD_PAD, s.data(), (int)s.size(), nullptr);
    plutovg_canvas_paint(c);
    plutovg_canvas_restore(c);
  }

  void draw_radial_gradient(litehtml::uint_ptr, const litehtml::background_layer &layer, const litehtml::background_layer::radial_gradient &g, const litehtml::clipping *clip) override {
    if (split_skip() || outside(layer.clip_box, 1)) return;
    if (tiled(layer, clip, [&](const litehtml::background_layer &one) { draw_radial_gradient(0, one, g, nullptr); })) return;
    auto s = stops(g);
    if (s.empty() || g.radius.x <= 0 || g.radius.y <= 0) return;
    plutovg_canvas_t *c = cv();
    if (!c) return;
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    clip_gradient(c, layer);
    const float cx = g.position.x, cy = g.position.y;
    // an ellipse: a circle of the x radius, its y scaled about the centre
    plutovg_matrix_t m;
    plutovg_matrix_init_translate(&m, cx, cy);
    plutovg_matrix_scale(&m, 1, g.radius.y / g.radius.x);
    plutovg_matrix_translate(&m, -cx, -cy);
    plutovg_canvas_set_radial_gradient(c, cx, cy, g.radius.x, cx, cy, 0, PLUTOVG_SPREAD_METHOD_PAD, s.data(), (int)s.size(), &m);
    plutovg_canvas_paint(c);
    plutovg_canvas_restore(c);
  }

  // plutovg has no conic gradient: drawn as wedges around its centre, a few degrees each where the colour changes
  void draw_conic_gradient(litehtml::uint_ptr, const litehtml::background_layer &layer, const litehtml::background_layer::conic_gradient &g, const litehtml::clipping *clip) override {
    if (split_skip() || outside(layer.clip_box, 1)) return;
    if (tiled(layer, clip, [&](const litehtml::background_layer &one) { draw_conic_gradient(0, one, g, nullptr); })) return;
    if (g.color_points.empty()) return;
    plutovg_canvas_t *c = cv();
    if (!c) return;
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    clip_gradient(c, layer);
    const float cx = g.position.x, cy = g.position.y, reach = std::max(g.radius, 1.f) * 1.5f, turn = 6.2831853f;
    // from one fraction of the turn to another, in one colour: pieces of at most 30 degrees, their chords outside reach
    const auto wedge = [&](float from, float to, litehtml::web_color col) {
      if (col.alpha == 0 || to <= from) return;
      // opaque wedges overlap the next by a hair: no seam where their edges meet
      if (col.alpha == 255) to += 0.001f;
      const int pieces = std::max(1, (int)std::ceil((to - from) * 12));
      const float step = (to - from) / pieces * turn, far = reach / std::cos(step / 2);
      plutovg_canvas_new_path(c);
      plutovg_canvas_move_to(c, cx, cy);
      for (int i = 0; i <= pieces; i++) {
        const float at = g.angle * 0.017453293f + from * turn + step * i;
        plutovg_canvas_line_to(c, cx + far * std::sin(at), cy - far * std::cos(at));
      }
      plutovg_canvas_close_path(c);
      color(c, col);
      plutovg_canvas_fill(c);
    };
    // (a stop placed before the one before it is at that one's place, as CSS fixes them up)
    auto points = g.color_points;
    for (size_t i = 1; i < points.size(); i++) points[i].offset = std::max(points[i].offset, points[i - 1].offset);
    wedge(0, std::min(points.front().offset, 1.f), points.front().color);
    for (size_t i = 0; i + 1 < points.size(); i++) {
      const float from = std::max(points[i].offset, 0.f), to = std::min(points[i + 1].offset, 1.f);
      if (to <= from) continue;
      const litehtml::web_color a = points[i].color, b = points[i + 1].color;
      if (a == b) {
        wedge(from, to, a);
        continue;
      }
      // (premultiplied, as CSS mixes colours: a fade to transparent keeps its hue)
      const int steps = std::max(1, (int)std::ceil((to - from) * 120));
      for (int k = 0; k < steps; k++) {
        const float t = (k + 0.5f) / steps, aa = a.alpha + (b.alpha - a.alpha) * t;
        const auto mix = [&](litehtml::byte x, litehtml::byte y) {
          return (litehtml::byte)(aa <= 0 ? 0 : std::clamp((x * (float)a.alpha + (y * (float)b.alpha - x * (float)a.alpha) * t) / aa, 0.f, 255.f));
        };
        wedge(from + (to - from) * k / steps, from + (to - from) * (k + 1) / steps, litehtml::web_color(mix(a.red, b.red), mix(a.green, b.green), mix(a.blue, b.blue), (litehtml::byte)aa));
      }
    }
    wedge(std::max(points.back().offset, 0.f), 1, points.back().color);
    plutovg_canvas_restore(c);
  }

  // --- borders

  void draw_borders(litehtml::uint_ptr, const litehtml::borders &bd, const litehtml::position &p, bool, const litehtml::clipping *clip) override {
    auto width = [](const litehtml::border &b) -> float { return b.style > litehtml::border_style_hidden && b.color.alpha > 0 ? (float)b.width : 0.f; };
    const float t = width(bd.top), r = width(bd.right), b = width(bd.bottom), l = width(bd.left);
    if ((t <= 0 && r <= 0 && b <= 0 && l <= 0) || split_skip() || outside(p, 1)) return;
    plutovg_canvas_t *c = cv();
    if (!c) return;
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    litehtml::border_radiuses inner = bd.radius;
    inner -= litehtml::margins{ l, r, t, b };
    const float ix = p.x + l, iy = p.y + t, iw = p.width - l - r, ih = p.height - t - b;
    const bool same = bd.top.color == bd.right.color && bd.top.color == bd.bottom.color && bd.top.color == bd.left.color;
    const bool dashed = bd.top.style == litehtml::border_style_dashed || bd.top.style == litehtml::border_style_dotted;
    if (same && dashed && t == r && t == b && t == l) {
      // a dashed or dotted line along the middle of the border
      const float w = t, dash = bd.top.style == litehtml::border_style_dotted ? w : w * 3;
      const float dashes[2] = { dash, bd.top.style == litehtml::border_style_dotted ? w : w * 2 };
      litehtml::border_radiuses mid = bd.radius;
      mid -= litehtml::margins{ w / 2, w / 2, w / 2, w / 2 };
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

  // a shadow, blurred as a browser blurs one (paint_blurred): outside the box for an outer one, inside for inset
  void draw_box_shadow(litehtml::uint_ptr, const litehtml::position &box, const litehtml::border_radiuses &radius, const litehtml::shadow_paint &s, const litehtml::clipping *clip) override {
    if (s.color.alpha == 0 || split_skip() || outside(box, std::fabs((float)s.x) + std::fabs((float)s.y) + std::fabs((float)s.spread) + 2 * (float)s.blur + 2)) return;
    plutovg_canvas_t *c = cv();
    if (!c) return;
    plutovg_canvas_save(c);
    apply_clip(c, clip);
    const float blur = std::max(0.f, (float)s.blur), spread = s.spread;
    // the box grown (or, below 0, shrunk) by d, its corners with it
    auto grown = [&](float d) {
      litehtml::border_radiuses r = radius;
      r += litehtml::margins{ d, d, d, d };
      return r;
    };
    if (!s.inset) {
      plutovg_canvas_new_path(c);
      plutovg_canvas_rect(c, -1e5f, -1e5f, 2e5f, 2e5f);
      add_rounded(c, box.x, box.y, box.width, box.height, radius);
      plutovg_canvas_set_fill_rule(c, PLUTOVG_FILL_RULE_EVEN_ODD);
      plutovg_canvas_clip(c);
      plutovg_canvas_set_fill_rule(c, PLUTOVG_FILL_RULE_NON_ZERO);
      const litehtml::position shape(box.x + s.x - spread, box.y + s.y - spread, box.width + 2 * spread, box.height + 2 * spread);
      if ((float)shape.width > 0 && (float)shape.height > 0) {
        const auto corners = grown(spread);
        paint_blurred(c, shape, blur, s.color, PLUTOVG_FILL_RULE_NON_ZERO, [&](plutovg_canvas_t *t) { add_rounded(t, shape.x, shape.y, shape.width, shape.height, corners); });
      }
    } else {
      clip_to(c, box, radius);
      // everything outside the box shrunk by the spread (and moved by the offset), as far out as the blur reaches in
      const float reach = blur * 1.5f + std::fabs((float)s.x) + std::fabs((float)s.y) + 2;
      const litehtml::position outer(box.x - reach, box.y - reach, box.width + 2 * reach, box.height + 2 * reach);
      const float hole_w = box.width - 2 * spread, hole_h = box.height - 2 * spread;
      const auto corners = grown(-spread);
      paint_blurred(c, outer, blur, s.color, PLUTOVG_FILL_RULE_EVEN_ODD, [&](plutovg_canvas_t *t) {
        plutovg_canvas_rect(t, outer.x, outer.y, outer.width, outer.height);
        if (hole_w > 0 && hole_h > 0) add_rounded(t, box.x + s.x + spread, box.y + s.y + spread, hole_w, hole_h, corners);
      });
    }
    plutovg_canvas_restore(c);
  }

  // --- opacity: a layer the size of the window, composed at the opacity when it closes

  void push_opacity(litehtml::uint_ptr, float opacity) override {
    opacities.push_back(opacity);
    if (opacity <= 0.001f) hidden++;
      else alpha *= opacity;
  }

  void pop_opacity(litehtml::uint_ptr) override {
    if (opacities.empty()) return;
    const float opacity = opacities.back();
    opacities.pop_back();
    if (opacity <= 0.001f) hidden--;
    // the product again, not divided back, which would drift
    alpha = 1;
    for (float o : opacities) if (o > 0.001f) alpha *= o;
  }

  // --- markers and controls

  void draw_list_marker(litehtml::uint_ptr, const litehtml::list_marker &m, const litehtml::clipping *clip) override {
    if (split_skip() || outside(m.pos, 2)) return;
    plutovg_canvas_t *c = cv();
    if (!c) return;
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
    if (split_skip()) return;
    plutovg_canvas_t *c = cv();
    if (!c) return;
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

  // a character in the other case: ASCII, Latin-1, Greek and Cyrillic (ß and the like, which change length, stay)
  static uint32_t cased(uint32_t cp, bool upper) {
    if (cp < 0x80) return upper ? (uint32_t)std::toupper((int)cp) : (uint32_t)std::tolower((int)cp);
    const auto within = [&](uint32_t low, uint32_t high, uint32_t by) {  // lower case at low..high, upper case `by` before
      if (upper && cp >= low && cp <= high) cp -= by;
      else if (!upper && cp >= low - by && cp <= high - by) cp += by;
    };
    if (cp != 0xf7 && cp != 0xd7) within(0xe0, 0xfe, 0x20);
    if (cp != 0x3c2) within(0x3b1, 0x3c9, 0x20);
    within(0x430, 0x44f, 0x20);
    within(0x450, 0x45f, 0x50);
    return cp;
  }
  static void append_char(std::string &out, uint32_t c) {
    if (c < 0x80) out += (char)c;
    else if (c < 0x800) { out += (char)(0xc0 | c >> 6); out += (char)(0x80 | (c & 63)); }
    else if (c < 0x10000) { out += (char)(0xe0 | c >> 12); out += (char)(0x80 | (c >> 6 & 63)); out += (char)(0x80 | (c & 63)); }
    else { out += (char)(0xf0 | c >> 18); out += (char)(0x80 | (c >> 12 & 63)); out += (char)(0x80 | (c >> 6 & 63)); out += (char)(0x80 | (c & 63)); }
  }
  void transform_text(std::string &text, litehtml::text_transform tt) override {
    if (tt != litehtml::text_transform_uppercase && tt != litehtml::text_transform_lowercase && tt != litehtml::text_transform_capitalize) return;
    std::string out;
    bool start = true;
    for (size_t i = 0; i < text.size();) {
      const size_t next = next_char(text.c_str(), i);
      const uint32_t cp = codepoint(text.c_str(), i, next);
      append_char(out, tt == litehtml::text_transform_capitalize ? (start ? cased(cp, true) : cp) : cased(cp, tt == litehtml::text_transform_uppercase));
      start = cp < 0x80 && std::isspace((int)cp) != 0;
      i = next;
    }
    text = out;
  }

  void import_css(std::string &text, const std::string &url, std::string &baseurl) override {
    std::string bytes;
    if (read_url(url, bytes)) text = prepare_css(bytes);
    baseurl = url;
  }

  void get_viewport(litehtml::position &viewport) const override { viewport = litehtml::position(0, 0, width, height); }

  // a canvas in the page is an image of its pixels (src="porth-canvas:N") that keeps its tag, so rules for canvas apply
  litehtml::element::ptr create_element(const char *tag, const litehtml::string_map &attributes, const std::shared_ptr<litehtml::document> &doc) override {
    // runtime/overlay.js's porth-alias-<tag>: an element HTML's parser would have moved out of where the script put it
    if (tag && strncmp(tag, alias_prefix, sizeof alias_prefix - 1) == 0) return aliased_element(tag + sizeof alias_prefix - 1, doc);
    if (tag && strcmp(tag, "canvas") == 0) return std::make_shared<litehtml::el_image>(doc);
    if (tag && strcmp(tag, "input") == 0) {
      const auto type = attributes.find("type"), at = attributes.find("data-porth-at");
      if (type != attributes.end() && lower(type->second) == "range") {
        auto range = std::make_shared<range_element>(doc);
        range->fill(doc, at == attributes.end() ? 0.5f : std::strtof(at->second.c_str(), nullptr));
        return range;
      }
    }
    if (tag && strcmp(tag, "svg") == 0) return std::make_shared<svg_element>(doc);
    // what may be a container (litehtml's own classes for the rest)
    if (tag && strcmp(tag, "div") == 0) return std::make_shared<query_tag<litehtml::el_div>>(doc);
    static const char *const plain[] = { "section", "main", "aside", "article", "nav", "header", "footer", "ul", "ol", "li", "form" };
    for (const char *name : plain) if (tag && strcmp(tag, name) == 0) return std::make_shared<query_tag<litehtml::html_tag>>(doc);
    return nullptr;
  }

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

litehtml::element::ptr aliased_element(const char *tag, const std::shared_ptr<litehtml::document> &doc) {
  const std::string t = tag;
  if (t == "button") return std::make_shared<aliased<litehtml::el_button>>(doc);
  if (t == "a") return std::make_shared<aliased<litehtml::el_anchor>>(doc);
  if (t == "p") return std::make_shared<aliased<litehtml::el_para>>(doc);
  if (t == "table") return std::make_shared<aliased<litehtml::el_table>>(doc);
  if (t == "form") return std::make_shared<aliased<query_tag<litehtml::html_tag>>>(doc);
  if (t == "div") return std::make_shared<aliased<query_tag<litehtml::el_div>>>(doc);
  static const char *const plain[] = { "section", "main", "aside", "article", "nav", "header", "footer", "ul", "ol", "li" };
  for (const char *name : plain) if (t == name) return std::make_shared<aliased<query_tag<litehtml::html_tag>>>(doc);
  return std::make_shared<aliased<litehtml::html_tag>>(doc);
}

container *page = nullptr;
litehtml::document::ptr doc;
std::string last_html;

// a CSS function's arguments, from just past its "(": the first, and the rest after the first comma at its own depth
// (missing without one), and where it ends, past its ")". False when its parentheses do not close
bool css_call(const std::string &text, size_t from, size_t &end, std::string &first, std::string &rest, const char *missing) {
  size_t comma = std::string::npos;
  int depth = 1;
  for (end = from; end < text.size() && depth > 0; end++) {
    if (text[end] == '(') depth++;
    else if (text[end] == ')') depth--;
    else if (text[end] == ',' && depth == 1 && comma == std::string::npos) comma = end;
  }
  if (depth != 0) return false;
  first = trim(text.substr(from, (comma == std::string::npos ? end - 1 : comma) - from));
  rest = comma == std::string::npos ? missing : trim(text.substr(comma + 1, end - 1 - comma - 1));
  return true;
}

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
    size_t end;
    std::string name, value;
    if (!css_call(text, start + 4, end, name, value, "0px")) break;
    const char *sides[] = { "safe-area-inset-top", "safe-area-inset-right", "safe-area-inset-bottom", "safe-area-inset-left" };
    for (int i = 0; i < 4; i++) if (name == sides[i]) value = std::to_string(safe[i]) + "px";
    out.append(text, at, start - at);
    out += value;
    at = end;
  }
  out.append(text, at, std::string::npos);
  return out;
}

// isolation: isolate makes a stacking context, which litehtml makes only for a z-index: written as z-index: 0 too, in
// a rule that gives no z-index of its own (its ::before at z-index: -1 then stays above what is behind the element)
std::string isolate_contexts(const std::string &text) {
  if (text.find("isolation") == std::string::npos) return text;
  std::string out;
  size_t at = 0;
  for (;;) {
    const size_t found = text.find("isolation", at);
    if (found == std::string::npos) break;
    size_t value = found + 9;
    while (value < text.size() && std::isspace((unsigned char)text[value])) value++;
    const bool property = (found == 0 || !(std::isalnum((unsigned char)text[found - 1]) || text[found - 1] == '-' || text[found - 1] == '_')) && value < text.size() && text[value] == ':';
    size_t end = property ? text.find_first_of(";}\"", value) : std::string::npos;
    if (end == std::string::npos) end = property ? text.size() : found + 9;
    out.append(text, at, end - at);
    at = end;
    if (!property || trim(text.substr(value + 1, end - value - 1)) != "isolate") continue;
    // the rule's block (a style attribute's whole text), for a z-index of its own
    size_t open = text.rfind('{', found), close = text.find('}', found);
    open = open == std::string::npos ? 0 : open;
    close = close == std::string::npos ? text.size() : close;
    if (text.substr(open, close - open).find("z-index") == std::string::npos) out += ";z-index:0";
  }
  out.append(text, at, std::string::npos);
  return out;
}

const char *const text_clip_property = "--porth-background-clip";

// background-clip: text, which litehtml drops: kept as a custom property for apply_text_styles (the other values stay
// litehtml's)
std::string text_clips(const std::string &text) {
  if (text.find("background-clip") == std::string::npos) return text;
  std::string out;
  size_t at = 0;
  for (;;) {
    const size_t found = text.find("background-clip", at);
    if (found == std::string::npos) break;
    size_t value = found + 15;
    while (value < text.size() && std::isspace((unsigned char)text[value])) value++;
    size_t word = value < text.size() && text[value] == ':' ? value + 1 : std::string::npos;
    while (word < text.size() && std::isspace((unsigned char)text[word])) word++;
    const bool is_text = word != std::string::npos && text.compare(word, 4, "text") == 0 && (word + 4 >= text.size() || !std::isalnum((unsigned char)text[word + 4]));
    const size_t start = is_text && found >= 8 && text.compare(found - 8, 8, "-webkit-") == 0 ? found - 8 : found;
    out.append(text, at, start - at);
    if (is_text) out += std::string(text_clip_property) + ":text";
    else out.append(text, start, word == std::string::npos ? value - start : word - start);
    at = is_text ? word + 4 : word == std::string::npos ? value : word;
  }
  out.append(text, at, std::string::npos);
  return out;
}

// @property: a registered custom property's initial-value, as a declaration every other one overrides (in a cascade
// layer before the stylesheet's own). On every element where the property does not inherit, on the root where it does
std::string registered_properties(const std::string &text) {
  std::string own, inherited;
  for (size_t at = 0; (at = text.find("@property", at)) != std::string::npos;) {
    const size_t open = text.find('{', at), close = open == std::string::npos ? open : text.find('}', open);
    if (close == std::string::npos) break;
    const std::string name = trim(text.substr(at + 9, open - at - 9)), body = text.substr(open + 1, close - open - 1);
    at = close;
    const size_t value = body.find("initial-value");
    const size_t colon = value == std::string::npos ? value : body.find(':', value);
    if (name.rfind("--", 0) != 0 || colon == std::string::npos) continue;
    const size_t end = body.find(';', colon);
    const std::string initial = trim(body.substr(colon + 1, end == std::string::npos ? end : end - colon - 1));
    if (initial.empty()) continue;
    const size_t inherits = body.find("inherits");
    const bool down = inherits != std::string::npos && body.compare(body.find_first_not_of(": \t\n", inherits + 8), 4, "true") == 0;
    (down ? inherited : own) += name + ":" + initial + ";";
  }
  if (own.empty() && inherited.empty()) return text;
  std::string rules = "@layer porth-registered{";
  if (!own.empty()) rules += "*,:before,:after{" + own + "}";
  if (!inherited.empty()) rules += ":root{" + inherited + "}";
  return rules + "}" + text;
}

// display: -webkit-box (what -webkit-line-clamp is written with) as the block it is here: litehtml lays an unknown
// display out with no height
std::string old_boxes(const std::string &text) {
  if (text.find("-webkit-box") == std::string::npos) return text;
  std::string out = text;
  for (const char *value : { ":-webkit-box", ": -webkit-box" }) {
    for (size_t at = 0; (at = out.find(value, at)) != std::string::npos;) {
      const size_t end = at + std::strlen(value);
      if (end < out.size() && (std::isalnum((unsigned char)out[end]) || out[end] == '-')) at = end;
      else out.replace(at, end - at, ":block");
    }
  }
  return out;
}

// a container query's condition: its number among container_conditions
size_t container_condition_of(const std::string &prelude) {
  const std::string text = lower(trim(prelude));
  for (size_t i = 0; i < container_conditions.size(); i++) if (container_conditions[i].text == text) return i;
  container_condition c;
  c.text = text;
  size_t at = 0;
  const auto length = [](const std::string &v, float &px) {
    char *end;
    px = std::strtof(v.c_str(), &end);
    if (end == v.c_str()) return false;
    const std::string unit = trim(end);
    if (unit == "rem" || unit == "em") px *= 16;
    else if (!unit.empty() && unit != "px") return false;
    return true;
  };
  while (at < text.size()) {
    if (std::isspace((unsigned char)text[at])) at++;
    else if (text[at] == '(') {
      const size_t close = text.find(')', at);
      if (close == std::string::npos) break;
      const std::string inner = text.substr(at + 1, close - at - 1);
      at = close + 1;
      const size_t op = inner.find_first_of("<>=:");
      if (op == std::string::npos) { c.valid = false; continue; }
      std::string name = trim(inner.substr(0, op));
      size_t value = op + 1;
      int how = inner[op] == '<' ? -2 : inner[op] == '>' ? 2 : 0;
      if (how != 0 && value < inner.size() && inner[value] == '=') {
        how /= 2;
        value++;
      }
      if (inner[op] == ':') {
        if (name.rfind("min-", 0) == 0) how = 1;
        else if (name.rfind("max-", 0) == 0) how = -1;
        if (how != 0) name = name.substr(4);
      }
      float px = 0;
      if ((name != "width" && name != "inline-size") || !length(inner.substr(value), px)) c.valid = false;
      else c.all.emplace_back(how, px);
    } else {
      size_t end = at;
      while (end < text.size() && !std::isspace((unsigned char)text[end]) && text[end] != '(') end++;
      const std::string word = text.substr(at, end - at);
      // (any other word is the container's name: the nearest container answers for it here)
      if (word == "not") c.negate = true;
      else if (word == "or") c.valid = false;
      at = end;
    }
  }
  if (c.all.empty()) c.valid = false;
  container_conditions.push_back(c);
  return container_conditions.size() - 1;
}

// where the block opened at text[open] ('{') closes, or npos
size_t block_end(const std::string &text, size_t open) {
  int depth = 0;
  for (size_t i = open; i < text.size(); i++) {
    const char ch = text[i];
    if (ch == '"' || ch == '\'') {
      for (i++; i < text.size() && text[i] != ch; i++) if (text[i] == '\\') i++;
    } else if (ch == '{') depth++;
    else if (ch == '}' && --depth == 0) return i;
  }
  return std::string::npos;
}

// a block's rules, each selector held to what is under a container that meets the condition. scoped: under the root
// of an @scope instead, which a selector names as :scope
std::string gate_rules(const std::string &block, const std::string &gate, bool scoped = false) {
  std::string out;
  size_t at = 0;
  for (;;) {
    const size_t open = block.find('{', at);
    const size_t close = open == std::string::npos ? open : block_end(block, open);
    if (close == std::string::npos) break;
    const std::string prelude = trim(block.substr(at, open - at)), body = block.substr(open + 1, close - open - 1);
    at = close + 1;
    if (!prelude.empty() && prelude[0] == '@') {
      const bool rules = prelude.rfind("@media", 0) == 0 || prelude.rfind("@supports", 0) == 0 || prelude.rfind("@layer", 0) == 0;
      out += prelude + "{" + (rules ? gate_rules(body, gate, scoped) : body) + "}";
      continue;
    }
    int depth = 0;
    size_t start = 0;
    std::string selectors;
    for (size_t i = 0; i <= prelude.size(); i++) {
      const char ch = i < prelude.size() ? prelude[i] : ',';
      if (ch == '(' || ch == '[') depth++;
      else if (ch == ')' || ch == ']') depth--;
      if (ch != ',' || (depth > 0 && i < prelude.size())) continue;
      const std::string one = trim(prelude.substr(start, i - start));
      start = i + 1;
      if (one.empty()) continue;
      if (!selectors.empty()) selectors += ',';
      if (scoped) {
        // :scope is the scope's root; any other selector is under it
        std::string named = one;
        bool rooted = false;
        for (size_t k; (k = named.find(":scope")) != std::string::npos; rooted = true) named.replace(k, 6, gate);
        selectors += rooted ? named : gate + " " + one;
        continue;
      }
      // under the root's own part of the selector, where it has one
      size_t root = 0;
      if (one.rfind(":root", 0) == 0 || one.rfind("html", 0) == 0) {
        int inner = 0;
        while (root < one.size() && (inner > 0 || !std::strchr(" >+~", one[root]))) {
          if (one[root] == '(' || one[root] == '[') inner++;
          else if (one[root] == ')' || one[root] == ']') inner--;
          root++;
        }
      }
      selectors += root > 0 && root < one.size() ? one.substr(0, root) + " " + gate + one.substr(root) : gate + " " + one;
    }
    out += selectors + "{" + body + "}";
  }
  return out;
}

std::string container_queries(const std::string &text) {
  if (text.find("container") == std::string::npos) return text;
  // the classes whose rule makes a container
  for (size_t found = text.find("container-type"); found != std::string::npos; found = text.find("container-type", found + 1)) {
    const size_t open = text.rfind('{', found);
    if (open == std::string::npos || text.find('}', open) < found) continue;
    size_t start = text.find_last_of("{};", open - 1);
    start = start == std::string::npos ? 0 : start + 1;
    std::string selector;
    for (size_t i = start; i <= open; i++) {
      if (i < open && text[i] != ',') {
        selector += text[i];
        continue;
      }
      std::string one = trim(selector), name;
      selector.clear();
      if (one.size() < 2 || one[0] != '.') continue;
      bool simple = true;
      for (size_t k = 1; k < one.size() && simple; k++) {
        if (one[k] == '\\' && k + 1 < one.size()) name += one[++k];
        else if (std::isalnum((unsigned char)one[k]) || one[k] == '-' || one[k] == '_') name += one[k];
        else simple = false;
      }
      if (simple) container_classes.insert(name);
    }
  }
  std::string out;
  size_t at = 0;
  for (;;) {
    const size_t found = text.find("@container", at);
    const size_t open = found == std::string::npos ? found : text.find('{', found);
    const size_t close = open == std::string::npos ? open : block_end(text, open);
    if (close == std::string::npos) break;
    out.append(text, at, found - at);
    const size_t number = container_condition_of(text.substr(found + 10, open - found - 10));
    out += gate_rules(text.substr(open + 1, close - open - 1), std::string("[") + container_attr + "~=\"" + std::to_string(number) + "\"]");
    at = close + 1;
  }
  out.append(text, at, std::string::npos);
  return out;
}

// @scope (.root) { … }, which litehtml does not know: its rules held to what is in the root (the limit, `to (…)`, not
// kept to)
std::string scope_rules(const std::string &text) {
  if (text.find("@scope") == std::string::npos) return text;
  std::string out;
  size_t at = 0;
  for (;;) {
    const size_t found = text.find("@scope", at);
    const size_t open = found == std::string::npos ? found : text.find('{', found);
    const size_t close = open == std::string::npos ? open : block_end(text, open);
    if (close == std::string::npos) break;
    out.append(text, at, found - at);
    // the root's selector, in the prelude's first parentheses; with none, the rules apply as written
    const std::string prelude = text.substr(found + 6, open - found - 6);
    const size_t p0 = prelude.find('('), p1 = p0 == std::string::npos ? p0 : prelude.find(')', p0);
    const std::string root = p1 == std::string::npos ? "" : trim(prelude.substr(p0 + 1, p1 - p0 - 1));
    const std::string body = text.substr(open + 1, close - open - 1);
    out += root.empty() ? body : gate_rules(body, root, true);
    at = close + 1;
  }
  out.append(text, at, std::string::npos);
  return out;
}

// a slider's parts are elements here (range_element): the pseudo-elements that style them, as descendants
std::string slider_parts(const std::string &text) {
  if (text.find("-slider-") == std::string::npos) return text;
  static const char *const parts[][2] = { { "::-webkit-slider-runnable-track", " porth-track" }, { "::-webkit-slider-thumb", " porth-thumb" } };
  std::string out = text;
  for (const auto &part : parts) {
    const size_t length = std::strlen(part[0]);
    for (size_t at = out.find(part[0]); at != std::string::npos; at = out.find(part[0], at)) out.replace(at, length, part[1]);
  }
  return out;
}

// More CSS litehtml does not know, whose declarations are renamed to custom properties (--porth-<name>), which litehtml
// keeps, var() and all, for porth to apply: aspect-ratio after layout (fit_ratios), transform and transform-origin as
// the page is painted (push_mask)
const char *const renamed[] = { "aspect-ratio", "transform-origin", "transform", "translate", "rotate", "scale", "letter-spacing", "text-shadow",
  "animation", "animation-name", "animation-duration", "animation-delay", "animation-timing-function", "animation-iteration-count",
  "animation-direction", "animation-fill-mode", "animation-play-state", "transition", "transition-property", "transition-duration",
  "transition-delay", "transition-timing-function", "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-linecap",
  "stroke-linejoin", "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "stroke-miterlimit", "stop-color", "stop-opacity", "object-fit", "object-position", "pointer-events",
  "-webkit-text-stroke", "paint-order", "clip-path", "backface-visibility", "filter", "-webkit-line-clamp", "line-clamp" };
const char *const ratio_property = "--porth-aspect-ratio";
const char *const transform_property = "--porth-transform";
const char *const origin_property = "--porth-transform-origin";
// inherited, as custom properties are: the text of an element with either is drawn with a copy of its font that has
// them (apply_text_styles)
const char *const spacing_property = "--porth-letter-spacing";
const char *const shadow_property = "--porth-text-shadow";
const char *const stroke_property = "--porth--webkit-text-stroke";
const char *const order_property = "--porth-paint-order";
const char *const clip_property = "--porth-clip-path";
const char *const filter_property = "--porth-filter";
const char *const clamp_properties[] = { "--porth--webkit-line-clamp", "--porth-line-clamp" };
const char *const backface_property = "--porth-backface-visibility";
// the transform properties of their own, applied before transform, in this order
const char *const own_transforms[] = { "--porth-translate", "--porth-rotate", "--porth-scale" };

// shorthands litehtml does not expand, written as their two properties: place-items: center is align-items: center;
// justify-items: center
const char *const place_shorthands[] = { "place-items", "place-self", "place-content" };

// a declaration's value from at, to the ; or } that ends it (not one in parentheses or quotes)
size_t value_end(const std::string &css, size_t at) {
  int nesting = 0;
  char quote = 0;
  for (; at < css.size(); at++) {
    const char ch = css[at];
    if (quote) {
      if (ch == quote) quote = 0;
    } else if (ch == '"' || ch == '\'') quote = ch;
    else if (ch == '(') nesting++;
    else if (ch == ')') nesting--;
    else if (nesting <= 0 && (ch == ';' || ch == '}')) break;
  }
  return at;
}

// place-items: a b as align-items: a; justify-items: b (b is a when there is one value, or a var() names them both)
std::string expand_place(const std::string &name, const std::string &value) {
  std::string v = trim(value), important;
  const size_t bang = v.find("!important");
  if (bang != std::string::npos) {
    important = " !important";
    v = trim(v.substr(0, bang));
  }
  std::string first = v, second = v;
  if (v.find('(') == std::string::npos) {
    const size_t space = v.find_first_of(" \t\n");
    if (space != std::string::npos) {
      first = trim(v.substr(0, space));
      second = trim(v.substr(space));
    }
  }
  const std::string kind = name.substr(6);
  return "align-" + kind + ": " + first + important + "; justify-" + kind + ": " + second + important;
}

// in CSS text, only a name that starts a declaration (after {, ; or the start) and is followed by a colon: a media
// query's (aspect-ratio: 16/9), text-transform or a selector are left alone
std::string rename_properties(const std::string &css) {
  std::string out;
  out.reserve(css.size() + 64);
  bool start = true;
  for (size_t i = 0; i < css.size();) {
    const char ch = css[i];
    if (start && (std::isalpha((unsigned char)ch) || ch == '-')) {
      size_t end = i;
      while (end < css.size() && (std::isalnum((unsigned char)css[end]) || css[end] == '-')) end++;
      size_t colon = end;
      while (colon < css.size() && std::isspace((unsigned char)css[colon])) colon++;
      if (colon < css.size() && css[colon] == ':') {
        const std::string name = css.substr(i, end - i);
        if (std::find(std::begin(place_shorthands), std::end(place_shorthands), name) != std::end(place_shorthands)) {
          const size_t stop = value_end(css, colon + 1);
          out += expand_place(name, css.substr(colon + 1, stop - colon - 1));
          i = stop;
          start = false;
          continue;
        }
        if (std::find(std::begin(renamed), std::end(renamed), name) != std::end(renamed)) out += "--porth-";
      }
      out.append(css, i, end - i);
      i = end;
      start = false;
      continue;
    }
    if (ch == '{' || ch == ';') start = true;
    else if (!std::isspace((unsigned char)ch)) start = false;
    out += ch;
    i++;
  }
  return out;
}

// in a page, the CSS is the <style> elements' text and the style attributes' (the serializer writes them in double
// quotes): not its text, where "transform: x" would be shown renamed
std::string rename_in_page(const std::string &html) {
  bool any = false;
  for (const char *name : renamed) any = any || html.find(name) != std::string::npos;
  any = any || html.find("@property") != std::string::npos || html.find("@container") != std::string::npos || html.find("@scope") != std::string::npos || html.find("-webkit-box") != std::string::npos || html.find("place-") != std::string::npos || html.find("env(") != std::string::npos || html.find("isolation") != std::string::npos || html.find("-slider-") != std::string::npos || html.find("background-clip") != std::string::npos;
  if (!any) return html;
  std::string out;
  out.reserve(html.size() + 256);
  size_t at = 0;
  for (;;) {
    const size_t element = html.find("<style", at), attribute = html.find(" style=\"", at);
    if (element == std::string::npos && attribute == std::string::npos) break;
    size_t open, close;
    if (element < attribute) {
      open = html.find('>', element);
      close = open == std::string::npos ? open : html.find("</style", open);
      if (close == std::string::npos) break;
      open++;
    } else {
      open = attribute + 8;
      close = html.find('"', open);
      if (close == std::string::npos) break;
    }
    out.append(html, at, open - at);
    out += rename_properties(text_clips(slider_parts(isolate_contexts(scope_rules(container_queries(registered_properties(old_boxes(resolve_env(html.substr(open, close - open))))))))));
    at = close;
  }
  out.append(html, at, std::string::npos);
  return out;
}

// a stylesheet or a page, ready for litehtml: its @font-face rules registered first, for the fonts it makes as it
// reads them
std::string prepare_css(const std::string &text) {
  register_font_faces(text);
  register_keyframes(text);
  return rename_properties(text_clips(slider_parts(isolate_contexts(scope_rules(container_queries(registered_properties(old_boxes(resolve_env(text)))))))));
}
std::string prepare_page(const std::string &html) {
  if (html.find("@font-face") != std::string::npos) register_font_faces(html);
  if (html.find("keyframes") != std::string::npos) register_keyframes(html);
  // (env() only in the CSS: a class may be named after one, as Tailwind's right-[max(1rem,env(…))])
  return rename_in_page(html);
}

// every element's own values, so that they are not inherited, as the properties are not; and where litehtml's
// defaults are not a browser's: form controls in the small control font (Chrome's 13.33px Arial), small and big text
const std::string page_master_css = std::string(litehtml::master_css) + "\n* { " + ratio_property + ": none; " + transform_property +
  ": none; " + clip_property + ": none; " + filter_property + ": none; " + clamp_properties[0] + ": none; " + clamp_properties[1] + ": none; " + backface_property + ": visible; " + text_clip_property + ": border-box; " + origin_property + ": 50% 50%; " + own_transforms[0] + ": none; " + own_transforms[1] + ": none; " + own_transforms[2] + ": none; }\n" +
  "input, textarea, select, button { font: 13.3333px Arial, sans-serif; --porth-letter-spacing: normal; --porth-text-shadow: none; }\n"
  // Chrome's control boxes: its 2px borders are drawn 1px wide, the other pixel is padding here; a text field is 20
  // characters wide (the width Chrome gives one in its 13.33px Arial, in ems)
  "button, input[type=\"button\"], input[type=\"submit\"], input[type=\"reset\"] { padding: 2px 7px; border-radius: 2px; background-color: #efefef; }\n"
  "input, input[type=\"text\"], input[type=\"password\"], input[type=\"search\"], input[type=\"number\"] { padding: 2px 3px; border-radius: 2px; width: 12.675em; }\n"
  "input[type=\"checkbox\"], input[type=\"radio\"] { margin: 3px 3px 3px 4px; }\n"
  // a select shows its option's label as text (runtime/overlay.js), and Chrome's arrow after it
  "select { padding: 0 4px; white-space: pre; }\n"
  "select::after { content: \"\"; display: inline-block; margin-left: 8px; border-left: 4px solid transparent; border-right: 4px solid transparent; border-top: 5px solid currentColor; vertical-align: middle; }\n"
  // a slider: Chrome's size and colours
  "input[type=\"range\"] { display: inline-flex; align-items: center; width: 129px; height: 16px; margin: 2px; padding: 0; border: 0; background: none; cursor: default; }\n"
  "porth-track, porth-thumb, porth-space { display: block; box-sizing: border-box; }\n"
  "porth-track { display: flex; align-items: flex-start; flex: 1 1 0px; min-width: 0; height: 4px; border-radius: 2px; background: #efefef; }\n"
  "porth-thumb { flex: none; width: 16px; height: 16px; margin-top: -6px; border-radius: 8px; background: #0075ff; }\n"
  "small { font-size: smaller; }\nbig { font-size: larger; }\nhr { color: gray; }\n"
  "img, canvas { --porth-object-fit: fill; --porth-object-position: 50% 50%; }\n";

// a custom property's text with the var()s in it replaced: the element's values (custom properties inherit), or the
// fallbacks
std::string resolve_vars(const litehtml::html_tag *tag, const std::string &value, int depth = 0) {
  if (depth > 4 || value.find("var(") == std::string::npos) return value;
  std::string out;
  size_t at = 0;
  for (size_t start; (start = value.find("var(", at)) != std::string::npos;) {
    size_t end;
    std::string name, replacement;
    if (!css_call(value, start + 4, end, name, replacement, "")) break;
    litehtml::css_token_vector tokens;
    if (tag->get_custom_property(litehtml::_id(name), tokens)) replacement = litehtml::get_repr(tokens);
    out.append(value, at, start - at);
    out += resolve_vars(tag, replacement, depth + 1);
    at = end;
  }
  out.append(value, at, std::string::npos);
  return out;
}

// the transformed elements of the page, their transform and transform-origin, and where they were last painted: the
// matrix from their own coordinates (the page's, as litehtml laid it out) to the window's, and what they hold
struct transform_box {
  litehtml::element::ptr el;
  // (clip: its clip-path, which is applied with its transform; value is empty for an element with only that)
  std::string value, origin, clip;
  // backface-visibility: hidden: not painted while its transforms and its ancestors' turn it away
  bool one_sided = false;
  // its filter: the colours' tone, and its drop-shadows
  tone toning;
  std::vector<text_shadow> shadows;
  plutovg_matrix_t matrix = { 1, 0, 0, 1, 0, 0 };
  // where litehtml laid it out with all in it, which can be outside its border box
  litehtml::position bounds;
  bool painted = false;
  // made for a transition or an animation of its transforms, not for a transform of its own
  bool moving = false;
  // moved only by the scroll of the element it is in (collect_box): find_hit leaves the scroll to litehtml
  bool scroll_only = false;
};
std::vector<transform_box> transform_boxes;
std::unordered_map<const litehtml::element *, int> transform_index;

// how far each scrolled element (by its number) is scrolled, in CSS pixels: what it holds is moved by that as by a
// transform (collect_box), under its clip
struct scroll_offset { float x = 0, y = 0; };
std::unordered_map<int, scroll_offset> scrolls;

// the transformed element nearest el, itself or an ancestor, or -1
int transform_of(litehtml::element::ptr el) {
  if (transform_index.empty()) return -1;
  for (auto e = el; e; e = e->parent()) {
    const auto it = transform_index.find(e.get());
    if (it != transform_index.end()) return it->second;
  }
  return -1;
}

// a number with a unit as pixels, percentages of base (a bare number is itself)
float unit_length(float n, const std::string &unit, float base, float font) {
  const float vw = page ? page->width / 100 : 0, vh = page ? page->height / 100 : 0;
  if (unit == "%") return n * base / 100;
  if (unit == "em") return n * font;
  if (unit == "rem") return n * 16;
  if (unit == "vw") return n * vw;
  if (unit == "vh") return n * vh;
  if (unit == "vmin") return n * std::min(vw, vh);
  if (unit == "vmax") return n * std::max(vw, vh);
  return n;
}

// calc(), min(), max() and clamp() in a transform's length (Tailwind's -translate-y-1/2 is calc(calc(1 / 2 * 100%) * -1)):
// sums and products of lengths and numbers, each length in pixels as it is read
struct length_sum {
  const std::string &text;
  float base, font;
  size_t at = 0;
  void spaces() { while (at < text.size() && std::isspace((unsigned char)text[at])) at++; }
  float sum() {
    float value = product();
    for (;;) {
      spaces();
      // (a sign with a space after it is the operator, as CSS has it; one without is its number's)
      if (at + 1 >= text.size() || (text[at] != '+' && text[at] != '-') || !std::isspace((unsigned char)text[at + 1])) return value;
      const char op = text[at++];
      const float next = product();
      value = op == '+' ? value + next : value - next;
    }
  }
  float product() {
    float value = factor();
    for (;;) {
      spaces();
      if (at >= text.size() || (text[at] != '*' && text[at] != '/')) return value;
      const char op = text[at++];
      const float next = factor();
      value = op == '*' ? value * next : next != 0 ? value / next : 0;
    }
  }
  float factor() {
    spaces();
    size_t name_end = at;
    while (name_end < text.size() && (std::isalpha((unsigned char)text[name_end]) || text[name_end] == '-')) name_end++;
    if (name_end < text.size() && text[name_end] == '(') {
      const std::string name = lower(text.substr(at, name_end - at));
      at = name_end + 1;
      std::vector<float> args;
      for (;;) {
        args.push_back(sum());
        spaces();
        if (at < text.size() && text[at] == ',') { at++; continue; }
        break;
      }
      if (at < text.size() && text[at] == ')') at++;
      if (name == "min") return *std::min_element(args.begin(), args.end());
      if (name == "max") return *std::max_element(args.begin(), args.end());
      if (name == "clamp" && args.size() == 3) return std::max(args[0], std::min(args[1], args[2]));
      return args[0];
    }
    char *end = nullptr;
    const float n = std::strtof(text.c_str() + at, &end);
    size_t unit_end = end ? (size_t)(end - text.c_str()) : at;
    if (unit_end == at) {
      // not a number: skipped, as nothing
      while (at < text.size() && !std::isspace((unsigned char)text[at]) && text[at] != ')' && text[at] != ',') at++;
      return 0;
    }
    at = unit_end;
    while (unit_end < text.size() && (std::isalpha((unsigned char)text[unit_end]) || text[unit_end] == '%')) unit_end++;
    const std::string unit = lower(text.substr(at, unit_end - at));
    at = unit_end;
    return unit_length(n, unit, base, font);
  }
};

// a length in a transform, percentages of base
float transform_length(const std::string &arg, float base, float font) {
  if (arg.find('(') != std::string::npos) return length_sum{ arg, base, font }.sum();
  char *end = nullptr;
  const float n = std::strtof(arg.c_str(), &end);
  return unit_length(n, lower(trim(end ? end : "")), base, font);
}

// an angle in radians
float transform_angle(const std::string &arg) {
  char *end = nullptr;
  const float n = std::strtof(arg.c_str(), &end);
  const std::string unit = lower(trim(end ? end : ""));
  const float pi = 3.14159265358979f;
  if (unit == "deg") return n * pi / 180;
  if (unit == "grad") return n * pi / 200;
  if (unit == "turn") return n * 2 * pi;
  return n;
}

// a scale factor: a number or a percentage
float transform_number(const std::string &arg) {
  char *end = nullptr;
  const float n = std::strtof(arg.c_str(), &end);
  return end && *end == '%' ? n / 100 : n;
}

// a transform list's functions and their arguments, split at commas (or spaces, translate(10px 20px), as some pages
// write them), not inside parentheses
struct transform_function {
  std::string name;  // lower case
  std::vector<std::string> args;
};

std::vector<transform_function> parse_transform_list(const std::string &v) {
  std::vector<transform_function> out;
  for (size_t i = 0; i < v.size();) {
    while (i < v.size() && (std::isspace((unsigned char)v[i]) || v[i] == ',')) i++;
    const size_t paren = v.find('(', i);
    if (paren == std::string::npos) break;
    transform_function f;
    f.name = lower(trim(v.substr(i, paren - i)));
    size_t end = paren + 1;
    for (int nesting = 1; end < v.size() && nesting > 0; end++) {
      if (v[end] == '(') nesting++;
      else if (v[end] == ')') nesting--;
    }
    std::string arg;
    int depth = 0;
    for (size_t k = paren + 1; k + 1 < end; k++) {
      const char ch = v[k];
      if (ch == '(') depth++;
      else if (ch == ')') depth--;
      if (ch == ',' && depth == 0) {
        f.args.push_back(trim(arg));
        arg.clear();
      } else arg += ch;
    }
    if (!trim(arg).empty()) f.args.push_back(trim(arg));
    // (translate: 10px 20px: its values by the spaces outside any calc())
    if (f.args.size() == 1 && f.args[0].find_first_of(" \t") != std::string::npos) {
      const std::string all = f.args[0];
      std::vector<std::string> words;
      for (size_t k = 0; k < all.size();) {
        while (k < all.size() && std::isspace((unsigned char)all[k])) k++;
        size_t e = k;
        for (int nesting = 0; e < all.size() && (nesting > 0 || !std::isspace((unsigned char)all[e])); e++) {
          if (all[e] == '(') nesting++;
          else if (all[e] == ')') nesting--;
        }
        if (e > k) words.push_back(all.substr(k, e - k));
        k = e;
      }
      if (words.size() > 1) f.args = words;
    }
    i = end;
    out.push_back(f);
  }
  return out;
}

// one transform property's value as a transform list: translate: 10px 20px as translate(10px 20px), rotate: z 30deg as
// rotate(30deg) (a rotation about another axis is left out), empty for none
std::string transform_part(int k, const std::string &value) {
  const std::string v = trim(value);
  if (v.empty() || lower(v) == "none") return "";
  if (k == 3) return v;
  if (k == 1 && std::isalpha((unsigned char)v[0])) {
    if (std::tolower((unsigned char)v[0]) != 'z' || v.size() < 2 || !std::isspace((unsigned char)v[1])) return "";
    return "rotate(" + trim(v.substr(1)) + ")";
  }
  return std::string(k == 0 ? "translate(" : k == 1 ? "rotate(" : "scale(") + v + ")";
}

// translate, rotate, scale and transform as one transform list, empty for none
std::string compose_transform(const std::array<std::string, 4> &parts) {
  std::string out;
  for (const auto &part : parts) {
    if (part.empty()) continue;
    if (!out.empty()) out += ' ';
    out += part;
  }
  return out;
}

// the matrix of a transform for an element whose border box is box: around transform-origin, the functions applied
// right to left as CSS does. 3D functions give their 2D part; perspective and rotations out of the plane are left out
// (away: flipped for each turn about x or y past a quarter, which shows the element's back)
void transform_matrix(const transform_box &t, const litehtml::position &box, plutovg_matrix_t &m, bool *away = nullptr) {
  const float w = box.width, h = box.height, font = t.el->css().get_font_size();
  float ox = w / 2, oy = h / 2;
  {
    std::vector<std::string> parts;
    std::string part;
    for (const char ch : t.origin + " ") {
      if (std::isspace((unsigned char)ch)) {
        if (!part.empty()) parts.push_back(lower(part));
        part.clear();
      } else part += ch;
    }
    bool x_set = false, y_set = false;
    for (const auto &p : parts) {
      if (p == "left" || p == "right") ox = p == "left" ? 0 : w, x_set = true;
      else if (p == "top" || p == "bottom") oy = p == "top" ? 0 : h, y_set = true;
      else if (p == "center") continue;
      else if (!x_set) ox = transform_length(p, w, font), x_set = true;
      else if (!y_set) oy = transform_length(p, h, font), y_set = true;
    }
  }
  const float cx = box.x + ox, cy = box.y + oy;
  plutovg_matrix_init_translate(&m, cx, cy);
  for (const auto &fn : parse_transform_list(t.value)) {
    const std::string &name = fn.name;
    const std::vector<std::string> &args = fn.args;
    const auto a = [&](size_t n) { return n < args.size() ? args[n] : std::string(); };
    if (args.empty()) continue;
    if (name == "translate" || name == "translate3d") plutovg_matrix_translate(&m, transform_length(a(0), w, font), args.size() > 1 ? transform_length(a(1), h, font) : 0);
    else if (name == "translatex") plutovg_matrix_translate(&m, transform_length(a(0), w, font), 0);
    else if (name == "translatey") plutovg_matrix_translate(&m, 0, transform_length(a(0), h, font));
    else if (name == "scale" || name == "scale3d") {
      const float sx = transform_number(a(0));
      plutovg_matrix_scale(&m, sx, args.size() > 1 ? transform_number(a(1)) : sx);
    } else if (name == "scalex") plutovg_matrix_scale(&m, transform_number(a(0)), 1);
    else if (name == "scaley") plutovg_matrix_scale(&m, 1, transform_number(a(0)));
    else if (name == "rotate" || name == "rotatez") plutovg_matrix_rotate(&m, transform_angle(a(0)));
    else if (name == "rotatey" || name == "rotatex") {
      // seen flat: narrower by the angle's cosine (mirrored past a quarter turn), without perspective
      const float turned = std::cos(transform_angle(a(0)));
      plutovg_matrix_scale(&m, name == "rotatey" ? turned : 1, name == "rotatex" ? turned : 1);
      if (turned < 0 && away) *away = !*away;
    }
    else if (name == "skew" || name == "skewx" || name == "skewy") {
      const float ax = name == "skewy" ? 0 : transform_angle(a(0));
      const float ay = name == "skewx" ? 0 : name == "skewy" ? transform_angle(a(0)) : args.size() > 1 ? transform_angle(a(1)) : 0;
      plutovg_matrix_t s;
      plutovg_matrix_init(&s, 1, std::tan(ay), std::tan(ax), 1, 0, 0);
      plutovg_matrix_multiply(&m, &s, &m);
    } else if (name == "matrix" && args.size() == 6) {
      plutovg_matrix_t f;
      plutovg_matrix_init(&f, std::strtof(a(0).c_str(), nullptr), std::strtof(a(1).c_str(), nullptr), std::strtof(a(2).c_str(), nullptr),
        std::strtof(a(3).c_str(), nullptr), std::strtof(a(4).c_str(), nullptr), std::strtof(a(5).c_str(), nullptr));
      plutovg_matrix_multiply(&m, &f, &m);
    } else if (name == "matrix3d" && args.size() == 16) {
      plutovg_matrix_t f;
      plutovg_matrix_init(&f, std::strtof(a(0).c_str(), nullptr), std::strtof(a(1).c_str(), nullptr), std::strtof(a(4).c_str(), nullptr),
        std::strtof(a(5).c_str(), nullptr), std::strtof(a(12).c_str(), nullptr), std::strtof(a(13).c_str(), nullptr));
      plutovg_matrix_multiply(&m, &f, &m);
    }
  }
  plutovg_matrix_translate(&m, -cx, -cy);
}

}  // namespace

// a transformed element's marker among its mask layers: its matrix applied to everything it paints, until pop_mask.
// Its other mask layers (mask-image) have it painted in a layer of its own, composed through them
extern "C" void note_change(const litehtml::element::ptr &el);
namespace { bool clip_shape(plutovg_canvas_t *c, const std::string &value, const litehtml::position &box, float font); }

void container::open_group(mask_group &g, const litehtml::position &b) {
  plutovg_matrix_t m;
  plutovg_canvas_get_matrix(main, &m);
  const plutovg_rect_t src = { (float)b.x, (float)b.y, (float)b.width, (float)b.height };
  plutovg_rect_t dst;
  plutovg_matrix_map_rect(&m, &src, &dst);
  plutovg_surface_t *base = plutovg_canvas_get_surface(main);
  int x0 = std::max(0, (int)std::floor(dst.x)), y0 = std::max(0, (int)std::floor(dst.y));
  int x1 = std::min(plutovg_surface_get_width(base), (int)std::ceil(dst.x + dst.w)), y1 = std::min(plutovg_surface_get_height(base), (int)std::ceil(dst.y + dst.h));
  // off the canvas: a pixel, for what it paints to go to
  if (x1 <= x0 || y1 <= y0) x0 = y0 = 0, x1 = y1 = 1;
  g.surface = plutovg_surface_create(x1 - x0, y1 - y0);
  if (!g.surface) return;
  g.x = x0, g.y = y0;
  plutovg_matrix_t shift;
  plutovg_matrix_init_translate(&shift, -(float)x0, -(float)y0);
  plutovg_matrix_multiply(&g.matrix, &m, &shift);
  plutovg_canvas_t *layer = plutovg_canvas_create(g.surface);
  plutovg_canvas_set_matrix(layer, &g.matrix);
  // the clips made outside a transform, for this canvas
  const size_t count = clip_spaces.size();
  for (size_t i = 0; i < count; i++) {
    if (clip_spaces[i].canvas != main) continue;
    clip_space copy = clip_spaces[i];
    copy.canvas = layer;
    plutovg_matrix_multiply(&copy.before, &copy.before, &shift);
    clip_spaces.push_back(copy);
    g.spaces++;
  }
  g.under = main;
  main = layer;
}

void container::close_group(mask_group &g) {
  plutovg_canvas_t *layer = main;
  const int w = plutovg_surface_get_width(g.surface), h = plutovg_surface_get_height(g.surface);
  clip_spaces.resize(clip_spaces.size() - g.spaces);
  // the mask: its layers drawn as backgrounds are, bottom first, as they are (not faded, toned or culled)
  plutovg_surface_t *mask = g.layers.empty() ? nullptr : plutovg_surface_create(w, h);
  const bool shown = mask || g.layers.empty();
  if (mask) {
    main = plutovg_canvas_create(mask);
    plutovg_canvas_set_matrix(main, &g.matrix);
    const float alpha_was = alpha;
    const int hidden_was = hidden, part_was = split_part;
    const bool all_was = area_all;
    const tone toning_was = toning;
    alpha = 1, hidden = 0, split_part = 0, area_all = true, toning = tone();
    for (size_t i = g.layers.size(); i-- > 0;) {
      const litehtml::mask_layer &layer = g.layers[i];
      litehtml::background_layer box;
      box.border_box = layer.border_box;
      box.clip_box = layer.no_clip ? litehtml::position(-1e6f, -1e6f, 2e6f, 2e6f) : layer.clip_box;
      box.origin_box = layer.origin_box;
      box.repeat = layer.repeat;
      litehtml::background source;
      source.m_image.push_back(layer.source);
      source.draw_layer(0, 0, box, this, nullptr);
    }
    alpha = alpha_was, hidden = hidden_was, split_part = part_was, area_all = all_was, toning = toning_was;
    plutovg_canvas_destroy(main);
    // what was painted, times the mask's alpha
    unsigned char *px = plutovg_surface_get_data(g.surface), *mx = plutovg_surface_get_data(mask);
    const int stride = plutovg_surface_get_stride(g.surface), mask_stride = plutovg_surface_get_stride(mask);
    for (int y = 0; y < h; y++) {
      uint32_t *row = (uint32_t *)(px + (size_t)y * stride);
      const uint32_t *by = (const uint32_t *)(mx + (size_t)y * mask_stride);
      for (int x = 0; x < w; x++) {
        const uint32_t a = by[x] >> 24, c = row[x];
        if (a == 255 || c == 0) continue;
        if (a == 0) { row[x] = 0; continue; }
        const uint32_t rb = (c & 0x00ff00ff) * a + 0x00800080, ag = (c >> 8 & 0x00ff00ff) * a + 0x00800080;
        row[x] = ((rb + (rb >> 8 & 0x00ff00ff)) >> 8 & 0x00ff00ff) | ((ag + (ag >> 8 & 0x00ff00ff)) & 0xff00ff00);
      }
    }
    plutovg_surface_destroy(mask);
  }
  // each drop-shadow under what is there so far (the element and the shadows before it): its coverage moved, blurred
  // and tinted
  for (const text_shadow &shadow : g.shadows) {
    unsigned char *px = plutovg_surface_get_data(g.surface);
    const int stride = plutovg_surface_get_stride(g.surface);
    std::vector<uint8_t> cover((size_t)w * h);
    for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) cover[(size_t)y * w + x] = (uint8_t)(*(const uint32_t *)(px + (size_t)y * stride + x * 4) >> 24);
    const float scale = std::hypot(g.matrix.a, g.matrix.b);
    if (shadow.blur * scale > 0.6f) blur_coverage(cover, w, h, shadow.blur * scale / 2);
    const int dx = (int)std::lround(g.matrix.a * shadow.x + g.matrix.c * shadow.y), dy = (int)std::lround(g.matrix.b * shadow.x + g.matrix.d * shadow.y);
    const litehtml::web_color tint = toned(shadow.color);
    for (int y = 0; y < h; y++) {
      uint32_t *row = (uint32_t *)(px + (size_t)y * stride);
      const int sy = y - dy;
      if (sy < 0 || sy >= h) continue;
      for (int x = 0; x < w; x++) {
        const int sx = x - dx;
        const uint32_t over = row[x], seen = 255 - (over >> 24);
        if (sx < 0 || sx >= w || seen == 0) continue;
        // (premultiplied: the shadow's alpha is its colour's times the coverage, and shows where nothing is over it)
        const uint32_t a = (uint32_t)cover[(size_t)sy * w + sx] * tint.alpha * seen / (255 * 255);
        if (a == 0) continue;
        row[x] = over + ((a << 24) | ((a * tint.red / 255) << 16) | ((a * tint.green / 255) << 8) | (a * tint.blue / 255));
      }
    }
  }
  plutovg_canvas_destroy(layer);
  main = g.under;
  if (shown) {
    plutovg_matrix_t place;
    plutovg_matrix_init_translate(&place, (float)g.x, (float)g.y);
    plutovg_canvas_save(main);
    plutovg_canvas_reset_matrix(main);
    plutovg_canvas_set_texture(main, g.surface, PLUTOVG_TEXTURE_TYPE_PLAIN, 1, &place);
    plutovg_canvas_new_path(main);
    plutovg_canvas_rect(main, (float)g.x, (float)g.y, (float)w, (float)h);
    plutovg_canvas_fill(main);
    plutovg_canvas_restore(main);
  }
  plutovg_surface_destroy(g.surface);
}

void container::push_mask(litehtml::uint_ptr, const std::vector<litehtml::mask_layer> &layers) {
  const litehtml::mask_layer *mark = nullptr;
  mask_group group;
  for (const auto &layer : layers) {
    if (layer.source.type == litehtml::image::type_url && marker(layer.source.url.c_str())) mark = &layer;
    else if (layer.source.type == litehtml::image::type_gradient) group.layers.push_back(layer);
  }
  const int index = mark ? std::atoi(mark->source.url.c_str() + 16) : -1;
  const bool marked = index >= 0 && index < (int)transform_boxes.size();
  if (marked) {
    auto &t = transform_boxes[index];
    plutovg_matrix_t m;
    bool away = !away_stack.empty() && away_stack.back();
    transform_matrix(t, mark->border_box, m, &away);
    away_stack.push_back(away);
    tones.push_back(toning);
    toning = toning.then(t.toning);
    xf_stack.push_back(xf);
    plutovg_matrix_multiply(&xf, &m, &xf);
    t.matrix = xf;
    t.painted = true;
    // litehtml's clips are locals of its drawing calls: one above this call's layers on the stack was made before it
    clip_space space = { main, &layers, {} };
    plutovg_canvas_get_matrix(main, &space.before);
    clip_spaces.push_back(space);
    plutovg_canvas_save(main);
    plutovg_canvas_transform(main, &m);
    if (!t.clip.empty() && clip_shape(main, t.clip, mark->border_box, t.el->css().get_font_size())) plutovg_canvas_clip(main);
    if (away && t.one_sided) {
      // nothing of it is painted: all clipped away
      plutovg_canvas_new_path(main);
      plutovg_canvas_rect(main, 0, 0, 0, 0);
      plutovg_canvas_clip(main);
    }
  }
  mask_pushed.push_back(marked);
  if (hidden == 0 && !split_skip()) {
    litehtml::position box = mark ? mark->border_box : group.layers.empty() ? litehtml::position() : group.layers[0].border_box;
    if (marked && !transform_boxes[index].shadows.empty()) {
      const transform_box &t = transform_boxes[index];
      group.shadows = t.shadows;
      // all it paints (glyphs and what it holds reach past its border box), and as far as its shadows go
      float reach = 4;
      for (text_shadow &shadow : group.shadows) {
        if (shadow.current) shadow.color = t.el->css().get_color();
        reach += std::max(std::abs(shadow.x), std::abs(shadow.y)) + shadow.blur * 2;
      }
      // (bounds are where it was laid out; the box here is where it is drawn from)
      const float x0 = std::min<float>(box.x, box.x + (t.bounds.x - mark->border_box.x)) - reach, y0 = std::min<float>(box.y, box.y + (t.bounds.y - mark->border_box.y)) - reach;
      const float x1 = std::max<float>(box.x + box.width, box.x + (t.bounds.x - mark->border_box.x) + t.bounds.width) + reach;
      const float y1 = std::max<float>(box.y + box.height, box.y + (t.bounds.y - mark->border_box.y) + t.bounds.height) + reach;
      if ((float)t.bounds.width > 0 && (float)t.bounds.height > 0) box = litehtml::position(x0, y0, x1 - x0, y1 - y0);
        else box = litehtml::position(box.x - reach, box.y - reach, box.width + 2 * reach, box.height + 2 * reach);
    }
    // (nothing of it is in the part painted: no layer)
    if ((!group.layers.empty() || !group.shadows.empty()) && !outside(box, 0)) open_group(group, box);
  }
  mask_groups.push_back(std::move(group));
}

void container::pop_mask(litehtml::uint_ptr) {
  if (mask_pushed.empty()) return;
  const bool pushed = mask_pushed.back();
  mask_pushed.pop_back();
  if (!mask_groups.empty()) {
    if (mask_groups.back().surface) close_group(mask_groups.back());
    mask_groups.pop_back();
  }
  if (!pushed) return;
  plutovg_canvas_restore(main);
  if (!clip_spaces.empty()) clip_spaces.pop_back();
  xf = xf_stack.back();
  xf_stack.pop_back();
  if (!away_stack.empty()) away_stack.pop_back();
  if (!tones.empty()) {
    toning = tones.back();
    tones.pop_back();
  }
}

namespace {

// "16 / 9", "1", "auto 4/3": width over height, or 0 for none or auto alone
float parse_ratio(const std::string &value) {
  std::string text = value;
  const size_t word = text.find("auto");
  if (word != std::string::npos) text.erase(word, 4);
  const char *s = text.c_str();
  while (*s && !std::isdigit((unsigned char)*s) && *s != '.') s++;
  if (!*s) return 0;
  char *end = nullptr;
  const double width = std::strtod(s, &end);
  double height = 1;
  if (const char *slash = std::strchr(end, '/')) height = std::strtod(slash + 1, nullptr);
  return width > 0 && height > 0 ? (float)(width / height) : 0;
}

// the elements of the page with a ratio, the width and height their CSS gave them, and the size fit_ratios gave the
// auto one (0 for none yet)
struct ratio_box {
  litehtml::element::ptr el;
  float ratio;
  litehtml::css_length width, height;
  float fitted = 0;
};
std::vector<ratio_box> ratio_boxes;

// an element's transform properties, each a transform list or empty: translate, rotate and scale (as functions:
// translate: 10px 20px is translate(10px 20px)), then transform, the order CSS applies them in
std::array<std::string, 4> transform_parts(const litehtml::html_tag *tag) {
  static const litehtml::string_id keys[] = { litehtml::_id(own_transforms[0]), litehtml::_id(own_transforms[1]), litehtml::_id(own_transforms[2]),
    litehtml::_id(transform_property) };
  std::array<std::string, 4> parts;
  litehtml::css_token_vector tokens;
  for (int k = 0; k < 4; k++) {
    if (tag->get_custom_property(keys[k], tokens)) parts[k] = transform_part(k, resolve_vars(tag, litehtml::get_repr(tokens, 0, -1, true)));
  }
  return parts;
}

// whether an element has backface-visibility: hidden
bool one_sided(const litehtml::html_tag *tag) {
  static const litehtml::string_id key = litehtml::_id(backface_property);
  litehtml::css_token_vector tokens;
  return tag->get_custom_property(key, tokens) && lower(trim(litehtml::get_repr(tokens, 0, -1, true))) == "hidden";
}

// an element's filter as a tone: plain for none, and for the functions that are not a tone (blur, drop-shadow)
tone filter_tone(const litehtml::html_tag *tag) {
  static const litehtml::string_id key = litehtml::_id(filter_property);
  litehtml::css_token_vector tokens;
  tone out;
  if (!tag->get_custom_property(key, tokens)) return out;
  const std::string text = lower(resolve_vars(tag, litehtml::get_repr(tokens, 0, -1, true)));
  if (text.find('(') == std::string::npos) return out;
  for (size_t at = 0;;) {
    // (to the bracket that closes it: a drop-shadow's colour and lengths have their own)
    const size_t open = text.find('(', at);
    size_t close = open;
    for (int nesting = 0; close != std::string::npos && close < text.size(); close++) {
      if (text[close] == '(') nesting++;
      else if (text[close] == ')' && --nesting == 0) break;
    }
    if (open == std::string::npos || close >= text.size()) break;
    const std::string name = trim(text.substr(at, open - at)), arg = trim(text.substr(open + 1, close - open - 1));
    at = close + 1;
    if (name == "drop-shadow" || name == "blur") continue;
    char *end;
    float n = std::strtof(arg.c_str(), &end);
    const std::string unit = trim(end);
    if (end == arg.c_str()) n = 1;
    else if (unit == "%") n /= 100;
    else if (unit == "turn") n *= 360;
    else if (unit == "rad") n *= 180 / 3.14159265f;
    tone t;
    t.plain = false;
    // (the weights of the Filter Effects specification)
    const auto weigh = [&](const float w[3][3], const float k[3][3], float s) {
      for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) t.m[i][j] = w[i][j] + k[i][j] * s;
    };
    static const float gray[3][3] = { { 0.2126f, 0.7152f, 0.0722f }, { 0.2126f, 0.7152f, 0.0722f }, { 0.2126f, 0.7152f, 0.0722f } };
    static const float gray_rest[3][3] = { { 0.7874f, -0.7152f, -0.0722f }, { -0.2126f, 0.2848f, -0.0722f }, { -0.2126f, -0.7152f, 0.9278f } };
    static const float sepia[3][3] = { { 0.393f, 0.769f, 0.189f }, { 0.349f, 0.686f, 0.168f }, { 0.272f, 0.534f, 0.131f } };
    static const float sepia_rest[3][3] = { { 0.607f, -0.769f, -0.189f }, { -0.349f, 0.314f, -0.168f }, { -0.272f, -0.534f, 0.869f } };
    if (name == "grayscale") weigh(gray, gray_rest, 1 - std::min(1.f, std::max(0.f, n)));
    else if (name == "saturate") weigh(gray, gray_rest, std::max(0.f, n));
    else if (name == "sepia") weigh(sepia, sepia_rest, 1 - std::min(1.f, std::max(0.f, n)));
    else if (name == "brightness") t.m[0][0] = t.m[1][1] = t.m[2][2] = std::max(0.f, n);
    else if (name == "contrast") {
      for (int i = 0; i < 3; i++) t.m[i][i] = std::max(0.f, n), t.m[i][3] = 0.5f * (1 - std::max(0.f, n));
    } else if (name == "invert") {
      const float a = std::min(1.f, std::max(0.f, n));
      for (int i = 0; i < 3; i++) t.m[i][i] = 1 - 2 * a, t.m[i][3] = a;
    } else if (name == "hue-rotate") {
      const float turn = (end == arg.c_str() ? 0 : n) * 3.14159265f / 180, c = std::cos(turn), sn = std::sin(turn);
      static const float cosine[3][3] = { { 0.787f, -0.715f, -0.072f }, { -0.213f, 0.285f, -0.072f }, { -0.213f, -0.715f, 0.928f } };
      static const float sine[3][3] = { { -0.213f, -0.715f, 0.928f }, { 0.143f, 0.140f, -0.283f }, { -0.787f, 0.715f, 0.072f } };
      for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) t.m[i][j] = (j == 0 ? 0.213f : j == 1 ? 0.715f : 0.072f) + cosine[i][j] * c + sine[i][j] * sn;
    } else continue;
    out = out.then(t);
  }
  return out;
}

// filter: drop-shadow(): each one's offsets, blur and colour (the element's own when it names none), in order
std::vector<text_shadow> filter_shadows(const litehtml::html_tag *tag, float font) {
  static const litehtml::string_id key = litehtml::_id(filter_property);
  litehtml::css_token_vector tokens;
  std::vector<text_shadow> out;
  if (!tag->get_custom_property(key, tokens)) return out;
  const std::string text = resolve_vars(tag, litehtml::get_repr(tokens, 0, -1, true));
  if (lower(text).find("drop-shadow(") == std::string::npos) return out;
  for (const auto &t : litehtml::normalize(text, litehtml::f_componentize | litehtml::f_remove_whitespace)) {
    if (t.type != litehtml::CV_FUNCTION || lower(t.name()) != "drop-shadow") continue;
    text_shadow shadow;
    int lengths = 0;
    for (const auto &a : t.value) {
      const std::string fn = a.type == litehtml::CV_FUNCTION ? lower(a.name()) : "";
      const bool sum = fn == "calc" || fn == "min" || fn == "max" || fn == "clamp";
      if (a.type == litehtml::NUMBER || a.type == litehtml::DIMENSION || sum) {
        const float v = sum ? transform_length(a.get_repr(true), 0, font) : a.type == litehtml::NUMBER ? a.n.number : transform_length(std::to_string(a.n.number) + a.unit(), 0, font);
        if (lengths == 0) shadow.x = v;
        else if (lengths == 1) shadow.y = v;
        else if (lengths == 2) shadow.blur = v;
        lengths++;
        continue;
      }
      litehtml::web_color col;
      if (litehtml::parse_color(a, col, page)) {
        shadow.color = col;
        shadow.current = col.is_current_color;
      }
    }
    if (lengths >= 2) out.push_back(shadow);
  }
  return out;
}

// an element's clip-path, or empty for none
std::string clip_path(const litehtml::html_tag *tag) {
  static const litehtml::string_id clip_key = litehtml::_id(clip_property);
  litehtml::css_token_vector tokens;
  if (!tag->get_custom_property(clip_key, tokens)) return "";
  const std::string value = trim(resolve_vars(tag, litehtml::get_repr(tokens, 0, -1, true)));
  return lower(value) == "none" ? "" : value;
}

// a clip-path's shape as the canvas's path, in the element's border box: polygon(), inset(), circle() and ellipse().
// False for what is not one of them, which clips nothing
bool clip_shape(plutovg_canvas_t *c, const std::string &value, const litehtml::position &box, float font) {
  const size_t open = value.find('('), close = value.rfind(')');
  if (open == std::string::npos || close == std::string::npos || close < open) return false;
  const std::string name = lower(trim(value.substr(0, open)));
  const float x = box.x, y = box.y, w = box.width, h = box.height;
  // the arguments, by commas, each one's words by spaces
  std::vector<std::vector<std::string>> lists(1);
  std::string word;
  int depth = 0;
  const auto end_word = [&] {
    if (!word.empty()) lists.back().push_back(word);
    word.clear();
  };
  for (size_t i = open + 1; i < close; i++) {
    const char ch = value[i];
    if (ch == '(') depth++;
    if (ch == ')') depth--;
    if (depth == 0 && ch == ',') {
      end_word();
      lists.emplace_back();
    } else if (depth == 0 && std::isspace((unsigned char)ch)) end_word();
    else word += ch;
  }
  end_word();
  const auto along = [&](const std::string &text, float base) {
    const std::string l = lower(text);
    if (l == "center") return base / 2;
    if (l == "left" || l == "top") return 0.f;
    if (l == "right" || l == "bottom") return base;
    return transform_length(text, base, font);
  };
  plutovg_canvas_new_path(c);
  plutovg_canvas_set_fill_rule(c, PLUTOVG_FILL_RULE_NON_ZERO);
  if (name == "polygon") {
    bool first = true;
    for (const auto &point : lists) {
      if (point.size() == 1 && lower(point[0]) == "evenodd") plutovg_canvas_set_fill_rule(c, PLUTOVG_FILL_RULE_EVEN_ODD);
      if (point.size() != 2) continue;
      const float px = x + along(point[0], w), py = y + along(point[1], h);
      if (first) plutovg_canvas_move_to(c, px, py);
        else plutovg_canvas_line_to(c, px, py);
      first = false;
    }
    if (first) return false;
    plutovg_canvas_close_path(c);
    return true;
  }
  const auto &args = lists[0];
  if (name == "inset") {
    // top, right, bottom, left as margin's are given; then `round` and a radius
    std::vector<float> sides;
    float radius = 0;
    for (size_t i = 0; i < args.size(); i++) {
      if (lower(args[i]) == "round") {
        if (i + 1 < args.size()) radius = transform_length(args[i + 1], w, font);
        break;
      }
      sides.push_back(transform_length(args[i], sides.size() % 2 ? w : h, font));
    }
    if (sides.empty()) sides.push_back(0);
    const float top = sides[0], right = sides.size() > 1 ? sides[1] : top, bottom = sides.size() > 2 ? sides[2] : top, left = sides.size() > 3 ? sides[3] : right;
    const float cw = std::max(0.f, w - left - right), ch = std::max(0.f, h - top - bottom);
    radius = std::min(radius, std::min(cw, ch) / 2);
    if (radius > 0) plutovg_canvas_round_rect(c, x + left, y + top, cw, ch, radius, radius);
      else plutovg_canvas_rect(c, x + left, y + top, cw, ch);
    return true;
  }
  if (name == "circle" || name == "ellipse") {
    // radii, then `at` and where the centre is
    std::vector<std::string> radii, centre;
    bool at = false;
    for (const auto &arg : args) {
      if (lower(arg) == "at") at = true;
      else (at ? centre : radii).push_back(arg);
    }
    const float cx = centre.empty() ? w / 2 : along(centre[0], w), cy = centre.size() < 2 ? h / 2 : along(centre[1], h);
    const float closest_x = std::min(cx, w - cx), closest_y = std::min(cy, h - cy);
    const auto radius = [&](size_t i, float base, float closest, float farthest) {
      if (i >= radii.size() || lower(radii[i]) == "closest-side") return closest;
      if (lower(radii[i]) == "farthest-side") return farthest;
      return transform_length(radii[i], base, font);
    };
    float rx, ry;
    if (name == "circle") {
      // a percentage is of the box's diagonal over the square root of two
      rx = ry = radius(0, std::sqrt((w * w + h * h) / 2), std::min(closest_x, closest_y), std::max(std::max(cx, w - cx), std::max(cy, h - cy)));
    } else {
      rx = radius(0, w, closest_x, std::max(cx, w - cx));
      ry = radius(1, h, closest_y, std::max(cy, h - cy));
    }
    plutovg_canvas_ellipse(c, x + cx, y + cy, std::max(0.f, rx), std::max(0.f, ry));
    return true;
  }
  return false;
}

// a transformed element's box, and the marker that has push_mask apply it: its index
int add_transform_box(const litehtml::element::ptr &el, const litehtml::html_tag *tag, const std::string &value) {
  static const litehtml::string_id origin_key = litehtml::_id(origin_property);
  litehtml::css_token_vector tokens;
  std::string origin = "50% 50%";
  if (tag->get_custom_property(origin_key, tokens)) origin = resolve_vars(tag, litehtml::get_repr(tokens, 0, -1, true));
  const int index = (int)transform_boxes.size();
  transform_boxes.push_back({ el, value, origin, clip_path(tag), one_sided(tag), filter_tone(tag), filter_shadows(tag, el->css().get_font_size()) });
  transform_index[el.get()] = index;
  return index;
}

// an element's marker among its mask layers, index's (or none, for -1), in place of one from a collection before on an
// element litehtml did not compute again: the mask is copied only when one of those is there
void set_marker(const litehtml::element::ptr &el, int index) {
  const auto marker_image = [](const litehtml::image &image) {
    return image.type == litehtml::image::type_url && container::marker(image.url.c_str());
  };
  const auto &now = el->css().get_mask().m_image;
  if (index < 0 && std::none_of(now.begin(), now.end(), marker_image)) return;
  litehtml::mask mask = el->css().get_mask();
  mask.m_image.erase(std::remove_if(mask.m_image.begin(), mask.m_image.end(), marker_image), mask.m_image.end());
  if (index >= 0) {
    litehtml::image mark;
    mark.type = litehtml::image::type_url;
    mark.url = "porth-transform:" + std::to_string(index);
    mask.m_image.push_back(mark);
  }
  el->css().set_mask(mask);
}

// the elements with a ratio or a transform, once the page is parsed. A transformed element masks itself with a marker
// image, which makes it a stacking context as a transform does, and has push_mask called around all it paints
void collect_box(const litehtml::element::ptr &el) {
  static const litehtml::string_id ratio_key = litehtml::_id(ratio_property);
  if (auto tag = std::dynamic_pointer_cast<litehtml::html_tag>(el)) {
    litehtml::css_token_vector tokens;
    if (!el->is_replaced() && tag->get_custom_property(ratio_key, tokens)) {
      const float ratio = parse_ratio(resolve_vars(tag.get(), litehtml::get_repr(tokens)));
      if (ratio > 0) ratio_boxes.push_back({ el, ratio, el->css().get_width(), el->css().get_height() });
    }
    // a box whose top and bottom give its height (inset: 0): litehtml lays what is in it out as if that height were not
    // known, so a grid's rows do not stretch to it (place-items: center stays at the top) nor a percentage height
    // resolve. Laid out again at the height it got (a ratio of 0 in the list)
    const auto &css = el->css();
    if ((css.get_position() == litehtml::element_position_absolute || css.get_position() == litehtml::element_position_fixed) && css.get_height().is_predefined() &&
        !css.get_offsets().top.is_predefined() && !css.get_offsets().bottom.is_predefined())
      ratio_boxes.push_back({ el, 0, css.get_width(), css.get_height() });
    // line-clamp: no taller than that many of its lines (with the overflow: hidden it is written with; no ellipsis)
    for (const char *name : clamp_properties) {
      litehtml::css_token_vector tokens;
      if (!tag->get_custom_property(litehtml::_id(name), tokens) || !el->css().get_max_height().is_predefined()) continue;
      const int lines = std::atoi(trim(litehtml::get_repr(tokens, 0, -1, true)).c_str());
      const float line = (float)el->css().line_height().computed_value;
      if (lines > 0 && line > 0) el->css().set_max_height(litehtml::css_length((float)lines * line, litehtml::css_units_px));
    }
    std::string value = compose_transform(transform_parts(tag.get()));
    const bool own = !value.empty();
    // in a scrolled element: moved with what it holds (but for what is placed against an element further out)
    const auto parent = scrolls.empty() ? nullptr : el->parent();
    const char *number = parent ? parent->get_attr("data-porth") : nullptr;
    const auto scrolled = number ? scrolls.find(std::atoi(number)) : scrolls.end();
    const auto place = css.get_position();
    bool moved = false;
    if (scrolled != scrolls.end() && place != litehtml::element_position_fixed &&
        (place != litehtml::element_position_absolute || parent->css().get_position() != litehtml::element_position_static)) {
      value = "translate(" + std::to_string(-scrolled->second.x) + "px, " + std::to_string(-scrolled->second.y) + "px) " + value;
      moved = true;
    }
    const bool plain = clip_path(tag.get()).empty() && !one_sided(tag.get()) && filter_tone(tag.get()).plain &&
      filter_shadows(tag.get(), css.get_font_size()).empty();
    const int box = value.empty() && plain ? -1 : add_transform_box(el, tag.get(), value);
    if (box >= 0) transform_boxes[box].scroll_only = moved && !own && plain;
    set_marker(el, box);
  }
}
void collect_boxes(const litehtml::element::ptr &el) {
  collect_box(el);
  for (const auto &child : el->children()) collect_boxes(child);
}

// back to the sizes CSS gave, for a layout at another width
// (a size litehtml has since computed again from the element's style, as on :hover, is its own and left as it is)
void reset_ratios() {
  const auto fitted = [](const litehtml::css_length &now, float px) {
    return !now.is_predefined() && now.units() == litehtml::css_units_px && now.val() == px;
  };
  for (auto &b : ratio_boxes) {
    if (b.fitted == 0) continue;
    auto &css = b.el->css();
    if (b.height.is_predefined() && fitted(css.get_height(), b.fitted)) css.set_height(b.height);
    else if (b.width.is_predefined() && fitted(css.get_width(), b.fitted)) css.set_width(b.width);
    b.fitted = 0;
  }
}

// the first box litehtml laid out for an element, or null
std::shared_ptr<litehtml::render_item> first_renderer(const litehtml::element::ptr &el) {
  std::shared_ptr<litehtml::render_item> ri;
  el->run_on_renderers([&](const std::shared_ptr<litehtml::render_item> &r) {
    ri = r;
    return false;
  });
  return ri;
}

// a laid out box with its padding and borders
litehtml::position border_box(const std::shared_ptr<litehtml::render_item> &ri) {
  litehtml::position box = ri->get_placement();
  box += ri->get_paddings();
  box += ri->get_borders();
  return box;
}

// the auto side of each box with a ratio from the side laid out, in the box box-sizing names (the content box, or with
// padding and borders); whether any size changed, to lay out again
bool fit_ratios() {
  bool changed = false;
  // the boxes given a height in this pass: one inside them is measured in the next, laid out in a box of that height
  std::unordered_set<const litehtml::element *> resized;
  const auto inside_resized = [&resized](const litehtml::element::ptr &el) {
    for (auto up = el->parent(); up; up = up->parent()) if (resized.count(up.get())) return true;
    return false;
  };
  for (auto &b : ratio_boxes) {
    auto &css = b.el->css();
    if (css.get_display() == litehtml::display_none || css.get_display() == litehtml::display_inline) continue;
    const bool auto_width = b.width.is_predefined(), auto_height = b.height.is_predefined();
    if (!auto_width && !auto_height) continue;
    const auto ri = first_renderer(b.el);
    if (!ri) continue;
    if (b.ratio == 0) {
      if (!resized.empty() && inside_resized(b.el)) continue;
      const float height = (float)(ri->pos().height + ri->box_sizing_height());
      const auto now = css.get_height();
      if (now.is_predefined() || now.units() != litehtml::css_units_px || std::fabs(now.val() - height) > 0.25f) {
        css.set_height(litehtml::css_length(height, litehtml::css_units_px));
        b.fitted = height;
        changed = true;
        resized.insert(b.el.get());
      }
      continue;
    }
    if (auto_height) {
      const float box = (float)(ri->pos().width + ri->box_sizing_width()), height = box / b.ratio;
      const float now = (float)(ri->pos().height + ri->box_sizing_height());
      if (std::fabs(now - height) > 0.25f) {
        css.set_height(litehtml::css_length(height, litehtml::css_units_px));
        b.fitted = height;
        changed = true;
      }
    } else {
      const float box = (float)(ri->pos().height + ri->box_sizing_height()), width = box * b.ratio;
      const float now = (float)(ri->pos().width + ri->box_sizing_width());
      if (std::fabs(now - width) > 0.25f) {
        css.set_width(litehtml::css_length(width, litehtml::css_units_px));
        b.fitted = width;
        changed = true;
      }
    }
  }
  return changed;
}

// the boxes litehtml laid out under a render item, each with its padding and borders (a shadow or an outline past them
// is not counted)
void subtree_bounds(const std::shared_ptr<litehtml::render_item> &ri, float &x0, float &y0, float &x1, float &y1) {
  for (const auto &child : ri->children()) {
    const litehtml::position box = border_box(child);
    if ((float)box.width > 0 && (float)box.height > 0) {
      x0 = std::min(x0, (float)box.x);
      y0 = std::min(y0, (float)box.y);
      x1 = std::max(x1, (float)(box.x + box.width));
      y1 = std::max(y1, (float)(box.y + box.height));
    }
    subtree_bounds(child, x0, y0, x1, y1);
  }
}

// where each transformed element is, from the layout: the same matrices push_mask makes as it paints, for hitting the
// pointer before a paint (the boxes are collected parents first)
void place_transforms() {
  for (auto &t : transform_boxes) {
    t.painted = false;
    const auto ri = first_renderer(t.el);
    if (!ri) continue;
    const litehtml::position box = border_box(ri);
    plutovg_matrix_t m;
    transform_matrix(t, box, m);
    const int outer = t.el->parent() ? transform_of(t.el->parent()) : -1;
    if (outer >= 0 && transform_boxes[outer].painted) plutovg_matrix_multiply(&m, &m, &transform_boxes[outer].matrix);
    t.matrix = m;
    float x0 = box.x, y0 = box.y, x1 = box.x + box.width, y1 = box.y + box.height;
    subtree_bounds(ri, x0, y0, x1, y1);
    t.bounds = litehtml::position(x0, y0, x1 - x0, y1 - y0);
    t.painted = true;
  }
}

// the page laid out at the window's width: then the boxes with a ratio sized by it and laid out again, a few passes
// at most (one can size those in it), and the transformed ones placed
// an image element's object-fit and object-position, for draw_image to find by its url and content box
void collect_fits(const litehtml::element::ptr &el) {
  static const litehtml::string_id fit_id = litehtml::_id("--porth-object-fit"), position_id = litehtml::_id("--porth-object-position");
  if (std::dynamic_pointer_cast<litehtml::el_image>(el)) {
    auto tag = std::dynamic_pointer_cast<litehtml::html_tag>(el);
    litehtml::css_token_vector tokens;
    const std::string fit = tag->get_custom_property(fit_id, tokens) ? lower(trim(resolve_vars(tag.get(), litehtml::get_repr(tokens, 0, -1, true)))) : "fill";
    const char *src = el->get_attr("src");
    const auto ri = first_renderer(el);
    if (fit != "fill" && !fit.empty() && src && ri) {
      object_fit f;
      f.fit = fit;
      const std::string position = tag->get_custom_property(position_id, tokens) ? lower(resolve_vars(tag.get(), litehtml::get_repr(tokens, 0, -1, true))) : "";
      int axis = 0;
      std::vector<std::string> words;
      for (size_t k = 0; k < position.size();) {
        while (k < position.size() && std::isspace((unsigned char)position[k])) k++;
        size_t e = k;
        while (e < position.size() && !std::isspace((unsigned char)position[e])) e++;
        if (e > k) words.push_back(position.substr(k, e - k));
        k = e;
      }
      for (const auto &word : words) {
        if (word == "left" || word == "right") f.x = word == "left" ? 0.f : 1.f;
        else if (word == "top" || word == "bottom") f.y = word == "top" ? 0.f : 1.f;
        else if (!word.empty() && word.back() == '%') (axis == 0 ? f.x : f.y) = std::strtof(word.c_str(), nullptr) / 100;
        else if (!word.empty() && (std::isdigit((unsigned char)word[0]) || word[0] == '-' || word[0] == '.')) {
          (axis == 0 ? f.x : f.y) = transform_length(word, 0, el->css().get_font_size());
          (axis == 0 ? f.x_length : f.y_length) = true;
        }
        axis++;
      }
      object_fits[fit_key(src, ri->get_placement())] = f;
    }
  }
  for (const auto &child : el->children()) collect_fits(child);
}

void recollect();

// each container given the conditions its width meets; whether any was styled again for it, to lay out again
bool fit_containers() {
  // measured before any is styled again: that makes boxes again, unplaced until the next layout
  std::vector<std::pair<litehtml::element::ptr, std::string>> changed;
  for (size_t i = 0; i < containers.size();) {
    const auto el = containers[i].lock();
    if (!el) {
      containers.erase(containers.begin() + i);
      continue;
    }
    i++;
    auto top = el;
    while (top->parent()) top = top->parent();
    const auto ri = top == doc->root() ? first_renderer(el) : nullptr;
    if (!ri) continue;
    std::string met = conditions_met(ri->get_placement().width);
    const char *was = el->get_attr(container_attr);
    if (!was || met != was) changed.emplace_back(el, std::move(met));
  }
  for (const auto &[el, met] : changed) {
    // as a style attribute's change restyles (porth_html_style)
    std::vector<std::pair<litehtml::element *, litehtml::style_display>> displays;
    const auto save = [&](const auto &self, const litehtml::element::ptr &e) -> void {
      displays.emplace_back(e.get(), e->css().get_display());
      for (const auto &child : e->children()) self(self, child);
    };
    save(save, el);
    note_change(el);
    const size_t children = el->children().size();
    el->set_attr(container_attr, met.c_str());
    el->refresh_styles();
    el->compute_styles();
    bool rebuild = el->children().size() != children;
    for (const auto &[e, display] : displays) rebuild = rebuild || e->css().get_display() != display;
    if (rebuild) doc->append_children_from_string(*el, "", false);
  }
  return !changed.empty();
}

void layout() {
  for (int round = 0;; round++) {
    reset_ratios();
    doc->render(page->width);
    for (int pass = 0; pass < 4 && fit_ratios(); pass++) doc->render(page->width);
    // (a width that swings between two conditions is left at its third)
    if (round == 2 || containers.empty() || !fit_containers()) break;
    recollect();
  }
  place_transforms();
  object_fits.clear();
  if (doc->root()) collect_fits(doc->root());
}

// the ratios and transforms collected again from the styles as they are now
// text-shadow's shadows: each one's offsets, blur and colour (currentColor when it names none)
std::vector<text_shadow> parse_text_shadows(const std::string &value, float font) {
  std::vector<text_shadow> out;
  if (value.empty() || lower(value) == "none") return out;
  text_shadow shadow;
  int lengths = 0;
  const auto finish = [&] {
    if (lengths >= 2) out.push_back(shadow);
    shadow = text_shadow();
    lengths = 0;
  };
  for (const auto &t : litehtml::normalize(value, litehtml::f_componentize | litehtml::f_remove_whitespace)) {
    if (t.type == litehtml::COMMA) {
      finish();
      continue;
    }
    if (t.type == litehtml::NUMBER || t.type == litehtml::DIMENSION) {
      const float v = t.type == litehtml::NUMBER ? t.n.number : transform_length(std::to_string(t.n.number) + t.unit(), 0, font);
      if (lengths == 0) shadow.x = v;
      else if (lengths == 1) shadow.y = v;
      else if (lengths == 2) shadow.blur = v;
      lengths++;
      continue;
    }
    litehtml::web_color col;
    if (litehtml::parse_color(t, col, page)) {
      shadow.color = col;
      shadow.current = col.is_current_color;
    }
  }
  finish();
  return out;
}

// what an element's text inherits: letter-spacing and text-shadow as written, and worked out where they were (an em
// is the font size of the element that set it, as a browser computes it there)
struct text_style {
  std::string spacing_text, shadow_text, stroke_text, order_text;
  float spacing = 0, stroke = 0;
  std::vector<text_shadow> shadows;
  litehtml::web_color stroke_color;
  bool stroke_current = false;
};

// the copies of litehtml's fonts with a letter-spacing or text-shadow, by the font and the two, for as long as the
// document that made the fonts
std::map<std::tuple<const html_font *, float, std::string>, std::unique_ptr<html_font>> styled_fonts;

// every element's font, the one litehtml made for it or a copy with the letter-spacing and text-shadow it inherits or
// sets: litehtml lays text out and has it drawn with the element's font
// an element's letter-spacing and text shadows, from those its parent's text has
text_style own_text_style(const litehtml::element::ptr &el, litehtml::html_tag *tag, const text_style &inherited) {
  static const litehtml::string_id spacing_key = litehtml::_id(spacing_property), shadow_key = litehtml::_id(shadow_property);
  text_style own = inherited;
  litehtml::css_token_vector tokens;
  const float font_size = el->css().get_font_size();
  const std::string spacing = tag->get_custom_property(spacing_key, tokens) ? trim(resolve_vars(tag, litehtml::get_repr(tokens, 0, -1, true))) : "";
  if (spacing != inherited.spacing_text) {
    own.spacing_text = spacing;
    own.spacing = spacing.empty() || lower(spacing) == "normal" ? 0 : transform_length(spacing, 0, font_size);
  }
  const std::string shadow = tag->get_custom_property(shadow_key, tokens) ? trim(resolve_vars(tag, litehtml::get_repr(tokens, 0, -1, true))) : "";
  if (shadow != inherited.shadow_text) {
    own.shadow_text = shadow;
    own.shadows = parse_text_shadows(shadow, font_size);
  }
  // -webkit-text-stroke: <width> <colour>, and paint-order, both inherited where an element sets neither
  static const litehtml::string_id stroke_key = litehtml::_id(stroke_property), order_key = litehtml::_id(order_property);
  if (tag->get_custom_property(stroke_key, tokens)) {
    const std::string value = trim(resolve_vars(tag, litehtml::get_repr(tokens, 0, -1, true))), stroke = value;
    if (stroke != own.stroke_text) {
      own.stroke_text = stroke;
      own.stroke = 0;
      own.stroke_current = true;
      const auto length = [&](const litehtml::css_token &t) {
        return t.type == litehtml::NUMBER ? t.n.number : transform_length(std::to_string(t.n.number) + t.unit(), 0, font_size);
      };
      for (const auto &t : litehtml::normalize(value, litehtml::f_componentize | litehtml::f_remove_whitespace)) {
        if (t.type == litehtml::NUMBER || t.type == litehtml::DIMENSION) {
          own.stroke = length(t);
          continue;
        }
        // max(.1875rem, .13em), min(), clamp(): of plain lengths
        const std::string name = t.type == litehtml::CV_FUNCTION ? lower(t.name()) : "";
        if (name == "max" || name == "min" || name == "clamp") {
          std::vector<float> of;
          for (const auto &arg : t.value) if (arg.type == litehtml::NUMBER || arg.type == litehtml::DIMENSION) of.push_back(length(arg));
          if (name == "clamp" && of.size() == 3) own.stroke = std::max(of[0], std::min(of[1], of[2]));
          else if (!of.empty()) own.stroke = name == "min" ? *std::min_element(of.begin(), of.end()) : *std::max_element(of.begin(), of.end());
          continue;
        }
        litehtml::web_color col;
        if (litehtml::parse_color(t, col, page)) {
          own.stroke_color = col;
          own.stroke_current = col.is_current_color;
        }
      }
    }
  }
  if (tag->get_custom_property(order_key, tokens)) own.order_text = lower(trim(resolve_vars(tag, litehtml::get_repr(tokens, 0, -1, true))));
  return own;
}

// the text style an element's text has, from the page's root down to it
text_style text_style_at(const litehtml::element::ptr &el) {
  if (!el) return text_style();
  const text_style inherited = text_style_at(el->parent());
  auto tag = std::dynamic_pointer_cast<litehtml::html_tag>(el);
  return tag ? own_text_style(el, tag.get(), inherited) : inherited;
}

// the element the page has focused (data-porth-focus, from overlay.js) is litehtml's: a text field draws its caret
void focus_marked() {
  if (!doc || !doc->root()) return;
  const auto marked = doc->root()->select_one("[data-porth-focus]");
  if (marked != doc->get_focused_element()) doc->set_focus(marked, false, [](const litehtml::position &) {});
}

// the backgrounds taken from the elements with background-clip: text, which litehtml would paint as boxes
std::unordered_map<const litehtml::element *, std::shared_ptr<litehtml::background>> text_fills;

std::shared_ptr<litehtml::background> text_fill(const litehtml::element::ptr &el, litehtml::html_tag *tag) {
  static const litehtml::string_id key = litehtml::_id(text_clip_property);
  litehtml::css_token_vector tokens;
  if (!tag->get_custom_property(key, tokens) || lower(trim(litehtml::get_repr(tokens, 0, -1, true))) != "text") return nullptr;
  auto &fill = text_fills[el.get()];
  // (its style computed again has the background back)
  if (!el->css().get_bg().m_image.empty()) {
    fill = std::make_shared<litehtml::background>(el->css().get_bg());
    litehtml::background none;
    none.m_color = litehtml::web_color::transparent;
    el->css().set_bg(none);
  }
  return fill;
}

void apply_text_styles(const litehtml::element::ptr &el, const text_style &inherited) {
  auto tag = std::dynamic_pointer_cast<litehtml::html_tag>(el);
  if (!tag) return;
  const text_style own = own_text_style(el, tag.get(), inherited);
  const auto fill = text_fill(el, tag.get());
  if (auto *now = (html_font *)el->css().get_font()) {
    const html_font *base = now->base ? now->base : now;
    const html_font *want = base;
    if (own.spacing != 0 || !own.shadows.empty() || own.stroke > 0 || fill) {
      const bool under = own.order_text.rfind("stroke", 0) == 0;
      std::string key = own.stroke > 0 ? own.shadow_text + '\x1f' + own.stroke_text + (under ? "u" : "o") : own.shadow_text;
      if (fill) key += '\x1e' + std::to_string((uintptr_t)fill.get());
      auto &styled = styled_fonts[{ base, own.spacing, key }];
      if (!styled) {
        styled = std::make_unique<html_font>(*base);
        styled->spacing = own.spacing;
        styled->shadows = own.shadows;
        styled->stroke = own.stroke;
        styled->stroke_color = own.stroke_color;
        styled->stroke_current = own.stroke_current;
        styled->stroke_under = under;
        styled->fill = fill;
        if (fill) styled->fill_owner = el;
        styled->base = base;
      }
      want = styled.get();
    }
    if (want != now) {
      el->css().set_font((litehtml::uint_ptr)want);
      // its text measured again with it: litehtml measured each piece when it computed the styles
      for (const auto &child : el->children()) {
        if (std::dynamic_pointer_cast<litehtml::el_text>(child)) child->compute_styles(false);
      }
    }
  }
  for (const auto &child : el->children()) apply_text_styles(child, own);
}

// --- animations and transitions: @keyframes, and the animation and transition properties (which litehtml does not
// know, renamed to custom properties), run here on what changes without a layout: opacity and the transforms. Each
// frame (porth_html_tick) their values then are set on the elements, and the page is painted again. An element is
// known by its number (data-porth), which outlives the litehtml element a change to the page makes again

// a timing function: a cubic Bézier (linear, ease and its kin) or steps
struct easing {
  bool steps = false;
  float x1 = 0.25f, y1 = 0.1f, x2 = 0.25f, y2 = 1;
  int count = 1;
  bool jump_start = false;

  float at(float t) const {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    if (steps) return std::min(1.f, std::floor(t * count + (jump_start ? 1 : 0)) / count);
    // the curve's parameter where its x is t (Newton's method, bisection when it stalls), then its y there
    const auto bx = [&](float s) { return 3 * x1 * s * (1 - s) * (1 - s) + 3 * x2 * s * s * (1 - s) + s * s * s; };
    const auto by = [&](float s) { return 3 * y1 * s * (1 - s) * (1 - s) + 3 * y2 * s * s * (1 - s) + s * s * s; };
    float s = t;
    for (int i = 0; i < 8; i++) {
      const float dx = 3 * x1 * (1 - s) * (1 - s) + 6 * (x2 - x1) * s * (1 - s) + 3 * (1 - x2) * s * s;
      if (std::fabs(dx) < 1e-6f) break;
      s -= (bx(s) - t) / dx;
    }
    if (s < 0 || s > 1 || std::fabs(bx(s) - t) > 1e-4f) {
      float lo = 0, hi = 1;
      for (int i = 0; i < 30; i++) {
        s = (lo + hi) / 2;
        if (bx(s) < t) lo = s;
        else hi = s;
      }
    }
    return by(s);
  }
};

bool parse_easing(const std::string &word, easing &e) {
  const std::string w = lower(trim(word));
  const auto bezier = [&](float a, float b, float c, float d) {
    e = easing();
    e.x1 = a, e.y1 = b, e.x2 = c, e.y2 = d;
    return true;
  };
  if (w == "linear") return bezier(0, 0, 1, 1);
  if (w == "ease") return bezier(0.25f, 0.1f, 0.25f, 1);
  if (w == "ease-in") return bezier(0.42f, 0, 1, 1);
  if (w == "ease-out") return bezier(0, 0, 0.58f, 1);
  if (w == "ease-in-out") return bezier(0.42f, 0, 0.58f, 1);
  if (w == "step-start" || w == "step-end") {
    e = easing();
    e.steps = true;
    e.jump_start = w == "step-start";
    return true;
  }
  const auto fn = parse_transform_list(w);
  if (fn.size() != 1) return false;
  if (fn[0].name == "cubic-bezier" && fn[0].args.size() == 4)
    return bezier(std::strtof(fn[0].args[0].c_str(), nullptr), std::strtof(fn[0].args[1].c_str(), nullptr), std::strtof(fn[0].args[2].c_str(), nullptr),
      std::strtof(fn[0].args[3].c_str(), nullptr));
  if (fn[0].name == "steps" && !fn[0].args.empty()) {
    e = easing();
    e.steps = true;
    e.count = std::max(1, std::atoi(fn[0].args[0].c_str()));
    e.jump_start = fn[0].args.size() > 1 && (fn[0].args[1] == "start" || fn[0].args[1] == "jump-start");
    return true;
  }
  return false;
}

// a time, 1.6s or 200ms, in seconds
bool parse_time(const std::string &word, float &out) {
  const char *s = word.c_str();
  char *end = nullptr;
  const float v = std::strtof(s, &end);
  if (end == s) return false;
  const std::string unit = lower(end);
  if (unit == "s") out = v;
  else if (unit == "ms") out = v / 1000;
  else return false;
  return true;
}

// text split at a separator (or white space, for ' ') outside parentheses
std::vector<std::string> split_outside(const std::string &text, char separator) {
  std::vector<std::string> out;
  std::string part;
  int depth = 0;
  for (const char ch : text) {
    if (ch == '(') depth++;
    else if (ch == ')') depth--;
    const bool split = depth == 0 && (separator == ' ' ? std::isspace((unsigned char)ch) != 0 : ch == separator);
    if (split) {
      if (!trim(part).empty() || separator != ' ') out.push_back(trim(part));
      part.clear();
    } else part += ch;
  }
  if (!trim(part).empty() || (separator != ' ' && !out.empty())) out.push_back(trim(part));
  return out;
}

// @keyframes: each name's frames in order, their values as written (var()s resolved for each element as it runs)
struct keyframe {
  float offset = 0;
  std::vector<std::pair<std::string, std::string>> values;
  bool has_easing = false;
  easing ease;
};
std::unordered_map<std::string, std::vector<keyframe>> keyframes;

void register_keyframes(const std::string &css) {
  const std::string text = lower(css);
  for (size_t at = 0; (at = text.find("keyframes", at)) != std::string::npos;) {
    const size_t mark = at;
    at += 9;
    if (mark == 0 || (text[mark - 1] != '@' && text[mark - 1] != '-')) continue;
    const size_t open = css.find('{', at);
    if (open == std::string::npos) break;
    const std::string name = unquote(css.substr(at, open - at));
    // the block's end, past its frames' blocks
    size_t close = open + 1;
    for (int depth = 1; close < css.size() && depth > 0; close++) {
      if (css[close] == '{') depth++;
      else if (css[close] == '}') depth--;
    }
    std::vector<keyframe> frames;
    for (size_t pos = open + 1; pos < close - 1;) {
      const size_t brace = css.find('{', pos), end = brace == std::string::npos ? brace : css.find('}', brace);
      if (end == std::string::npos || end >= close) break;
      keyframe frame;
      for (const auto &[property, value] : declarations(css.substr(brace + 1, end - brace - 1))) {
        if (property == "animation-timing-function") frame.has_easing = parse_easing(value, frame.ease);
        else frame.values.emplace_back(property, value);
      }
      for (const auto &selector : split_outside(css.substr(pos, brace - pos), ',')) {
        const std::string s = lower(trim(selector));
        frame.offset = s == "from" ? 0 : s == "to" ? 1 : std::strtof(s.c_str(), nullptr) / 100;
        frames.push_back(frame);
      }
      pos = end + 1;
    }
    std::stable_sort(frames.begin(), frames.end(), [](const keyframe &a, const keyframe &b) { return a.offset < b.offset; });
    if (!name.empty()) keyframes[name] = frames;
    at = close;
  }
}

// the properties animated here: opacity, then the transform parts (translate, rotate, scale, transform)
const char *const moving[] = { "opacity", "translate", "rotate", "scale", "transform" };

struct animation_spec {
  std::string name;
  float duration = 0, delay = 0, iterations = 1;
  int direction = 0;  // normal, reverse, alternate, alternate-reverse
  bool forwards = false, backwards = false, paused = false;
  easing ease;
};

struct transition_spec {
  std::string property = "all";
  float duration = 0, delay = 0;
  easing ease;
};

// the animation and transition properties, as renamed: the shorthands, then their longhands
const char *const animation_properties[] = { "--porth-animation", "--porth-animation-name", "--porth-animation-duration", "--porth-animation-delay",
  "--porth-animation-timing-function", "--porth-animation-iteration-count", "--porth-animation-direction", "--porth-animation-fill-mode",
  "--porth-animation-play-state", "--porth-transition", "--porth-transition-property", "--porth-transition-duration", "--porth-transition-delay",
  "--porth-transition-timing-function" };
constexpr int motion_property_count = sizeof(animation_properties) / sizeof(animation_properties[0]);
using motion_values = std::array<std::string, motion_property_count>;

void animation_word(animation_spec &a, const std::string &word, bool &timed) {
  const std::string w = lower(word);
  float t;
  if (parse_time(w, t)) {
    if (!timed) a.duration = t;
    else a.delay = t;
    timed = true;
  } else if (parse_easing(w, a.ease)) {
  } else if (w == "infinite") a.iterations = INFINITY;
  else if (std::isdigit((unsigned char)w[0]) || w[0] == '.') a.iterations = std::strtof(w.c_str(), nullptr);
  else if (w == "normal") a.direction = 0;
  else if (w == "reverse") a.direction = 1;
  else if (w == "alternate") a.direction = 2;
  else if (w == "alternate-reverse") a.direction = 3;
  else if (w == "forwards") a.forwards = true;
  else if (w == "backwards") a.backwards = true;
  else if (w == "both") a.forwards = a.backwards = true;
  else if (w == "none") a.name = a.name.empty() ? "" : a.name;
  else if (w == "paused") a.paused = true;
  else if (w == "running") a.paused = false;
  else a.name = unquote(word);
}

std::vector<animation_spec> parse_animations(const motion_values &v) {
  std::vector<animation_spec> out;
  if (!v[0].empty()) {
    for (const auto &item : split_outside(v[0], ',')) {
      animation_spec a;
      bool timed = false;
      for (const auto &word : split_outside(item, ' ')) animation_word(a, word, timed);
      out.push_back(a);
    }
  }
  // the longhands, each a list over the animations (animation-name's sets how many)
  if (!v[1].empty()) {
    const auto names = split_outside(v[1], ',');
    out.resize(names.size());
    for (size_t i = 0; i < names.size(); i++) out[i].name = lower(names[i]) == "none" ? "" : unquote(names[i]);
  }
  for (int k = 2; k <= 8; k++) {
    if (v[k].empty() || out.empty()) continue;
    const auto items = split_outside(v[k], ',');
    for (size_t i = 0; i < out.size(); i++) {
      const std::string &item = items[i % items.size()];
      animation_spec &a = out[i];
      if (k == 2) parse_time(item, a.duration);
      else if (k == 3) parse_time(item, a.delay);
      else if (k == 4) parse_easing(item, a.ease);
      else if (k == 7) a.forwards = a.backwards = false;
      if (k >= 5) {
        bool timed = true;
        animation_word(a, item, timed);
      }
    }
  }
  out.erase(std::remove_if(out.begin(), out.end(), [](const animation_spec &a) { return a.name.empty() || !keyframes.count(a.name); }), out.end());
  return out;
}

std::vector<transition_spec> parse_transitions(const motion_values &v) {
  std::vector<transition_spec> out;
  if (!v[9].empty()) {
    for (const auto &item : split_outside(v[9], ',')) {
      transition_spec t;
      bool timed = false;
      for (const auto &word : split_outside(item, ' ')) {
        float time;
        if (parse_time(word, time)) {
          if (!timed) t.duration = time;
          else t.delay = time;
          timed = true;
        } else if (!parse_easing(word, t.ease)) t.property = lower(word);
      }
      out.push_back(t);
    }
  }
  if (!v[10].empty()) {
    const auto properties = split_outside(v[10], ',');
    out.resize(properties.size());
    for (size_t i = 0; i < properties.size(); i++) out[i].property = lower(properties[i]);
  }
  for (int k = 11; k <= 13; k++) {
    if (v[k].empty() || out.empty()) continue;
    const auto items = split_outside(v[k], ',');
    for (size_t i = 0; i < out.size(); i++) {
      const std::string &item = items[i % items.size()];
      if (k == 11) parse_time(item, out[i].duration);
      else if (k == 12) parse_time(item, out[i].delay);
      else parse_easing(item, out[i].ease);
    }
  }
  return out;
}

// --- interpolation

// a number and its unit, 12px or 0.5
struct quantity {
  float n = 0;
  std::string unit;
};
quantity parse_quantity(const std::string &text) {
  quantity q;
  const char *s = text.c_str();
  char *end = nullptr;
  q.n = std::strtof(s, &end);
  q.unit = end ? lower(trim(end)) : "";
  return q;
}
std::string format_quantity(float n, const std::string &unit) {
  char buffer[32];
  std::snprintf(buffer, sizeof(buffer), "%g", n);
  return buffer + unit;
}

// an argument between two, at t: its number where the units agree (or one is a bare 0), else the nearer one
std::string mix_argument(const std::string &a, const std::string &b, float t) {
  if (a.find('(') != std::string::npos || b.find('(') != std::string::npos) return t < 0.5f ? a : b;
  const quantity qa = parse_quantity(a), qb = parse_quantity(b);
  std::string unit = qa.unit;
  if (qa.unit != qb.unit) {
    if (qa.unit.empty() && qa.n == 0) unit = qb.unit;
    else if (!(qb.unit.empty() && qb.n == 0)) return t < 0.5f ? a : b;
  }
  return format_quantity(qa.n + (qb.n - qa.n) * t, unit);
}

// a transform function that does nothing, of f's kind
transform_function identity_of(const transform_function &f) {
  transform_function out;
  out.name = f.name;
  if (f.name == "matrix") out.args = { "1", "0", "0", "1", "0", "0" };
  else if (f.name.rfind("scale", 0) == 0) out.args.assign(f.args.size(), "1");
  else if (f.name.rfind("rotate", 0) == 0 || f.name.rfind("skew", 0) == 0) out.args.assign(f.args.size(), "0deg");
  else out.args.assign(f.args.size(), "0");
  return out;
}

// two transform lists at t: function by function, the shorter list with functions that do nothing at its end, as CSS
// does. Lists that differ in their functions jump from one to the other halfway
std::string mix_transforms(const std::string &from, const std::string &to, float t) {
  if (from == to) return from;
  auto a = parse_transform_list(from), b = parse_transform_list(to);
  while (a.size() < b.size()) a.push_back(identity_of(b[a.size()]));
  while (b.size() < a.size()) b.push_back(identity_of(a[b.size()]));
  std::string out;
  for (size_t i = 0; i < a.size(); i++) {
    if (a[i].name != b[i].name) return t < 0.5f ? from : to;
    auto &x = a[i].args, &y = b[i].args;
    const transform_function pad = identity_of(x.size() >= y.size() ? a[i] : b[i]);
    while (x.size() < y.size()) x.push_back(a[i].name.rfind("scale", 0) == 0 ? x.empty() ? "1" : x[0] : pad.args[x.size()]);
    while (y.size() < x.size()) y.push_back(b[i].name.rfind("scale", 0) == 0 ? y.empty() ? "1" : y[0] : pad.args[y.size()]);
    if (!out.empty()) out += ' ';
    out += a[i].name + "(";
    for (size_t k = 0; k < x.size(); k++) out += (k ? ", " : "") + mix_argument(x[k], y[k], t);
    out += ")";
  }
  return out;
}

// --- each element's motion

struct running_animation {
  animation_spec spec;
  double start = 0;
};

struct running_transition {
  int property = 0;  // an index into moving
  float from_opacity = 1, to_opacity = 1;
  std::string from, to;
  double start = 0;
  transition_spec spec;
};

struct motion {
  litehtml::element::ptr el;
  int generation = 0;
  bool seen = false;
  // what its style gives, and what was last shown (where a transition starts from)
  float base_opacity = 1, shown_opacity = 1, applied_opacity = -1;
  // its opacity moves: it is a stacking context throughout, as in a browser (its opacity kept a hair under 1). litehtml
  // files positioned descendants under the stacking context they are in when it lays the page out, so one that stopped
  // being one as it is drawn would leave them undrawn
  bool opacity_moves = false;
  std::array<std::string, 4> base_parts, shown_parts;
  std::string animations_written;
  std::vector<running_animation> animations;
  std::vector<running_transition> transitions;
  // nothing runs on it and the last frame left it as its style has it: frames pass it by until it is collected again
  // (birds' HUD has 156 elements with a transition written, none of them moving in flight)
  bool idle = false;
};
std::unordered_map<int, motion> motions;
int motion_generation = 0;

// now, in seconds. PORTH_ANIMATION_AT=ms shows every animation and transition that far in, for tests to compare
// with a browser whose animations are paused there
double motion_now() { return SDL_GetTicksNS() / 1e9; }
double elapsed(double start, double now) {
  static const char *fixed = getenv("PORTH_ANIMATION_AT");
  return fixed ? std::atof(fixed) / 1000 : now - start;
}

// whether an element's transitions or animations move its transforms (it is given a transform box for them)
bool moves_transforms(const motion &m) {
  if (std::any_of(m.transitions.begin(), m.transitions.end(), [](const running_transition &t) { return t.property > 0; })) return true;
  for (const auto &a : m.animations) {
    for (const auto &frame : keyframes[a.spec.name]) {
      for (const auto &value : frame.values) if (value.first != "opacity" && std::find(std::begin(moving), std::end(moving), value.first) != std::end(moving)) return true;
    }
  }
  return false;
}

bool covers(const std::string &property, int k) {
  if (property == "all") return true;
  if (property == moving[k]) return true;
  return false;
}

// the elements' animation and transition properties, read again (after a parse, or :hover): an animation that is
// new starts now, one still named runs on; a value that changed under a transition moves from what was shown
const std::vector<litehtml::string_id> &motion_keys() {
  static std::vector<litehtml::string_id> keys;
  if (keys.empty()) for (const char *name : animation_properties) keys.push_back(litehtml::_id(name));
  return keys;
}

// the animation and transition values an element has, its own or inherited (as custom properties, they inherit)
motion_values motion_values_at(const litehtml::element::ptr &el) {
  motion_values values;
  auto tag = el ? std::dynamic_pointer_cast<litehtml::html_tag>(el) : nullptr;
  if (!tag) return values;
  litehtml::css_token_vector tokens;
  for (int k = 0; k < motion_property_count; k++) {
    if (tag->get_custom_property(motion_keys()[k], tokens)) values[k] = trim(resolve_vars(tag.get(), litehtml::get_repr(tokens, 0, -1, true)));
  }
  return values;
}

void collect_motion(const litehtml::element::ptr &el, const motion_values &inherited, double now) {
  const auto &keys = motion_keys();
  auto tag = std::dynamic_pointer_cast<litehtml::html_tag>(el);
  if (!tag) return;
  motion_values values, own;
  litehtml::css_token_vector tokens;
  bool any = false;
  for (int k = 0; k < motion_property_count; k++) {
    if (tag->get_custom_property(keys[k], tokens)) values[k] = trim(resolve_vars(tag.get(), litehtml::get_repr(tokens, 0, -1, true)));
    // custom properties inherit, these do not: a value as the parent's is the parent's
    if (values[k] != inherited[k]) own[k] = values[k], any = true;
  }
  const char *number = el->get_attr("data-porth");
  const int id = number ? std::atoi(number) : 0;
  auto found = id ? motions.find(id) : motions.end();
  if (id && (any || found != motions.end())) {
    motion &m = motions[id];
    m.idle = false;
    const bool same = m.el.get() == el.get();
    // the style's opacity, not the one a frame set on this element since
    const float opacity = el->css().get_opacity();
    const float base_opacity = same && opacity == m.applied_opacity ? m.base_opacity : opacity;
    if (!same) m.applied_opacity = -1;
    const auto parts = transform_parts(tag.get());
    if (m.seen) {
      for (const auto &spec : parse_transitions(own)) {
        if (spec.duration <= 0) continue;
        for (int k = 0; k < 5; k++) {
          if (!covers(spec.property, k)) continue;
          const bool changed = k == 0 ? base_opacity != m.base_opacity : parts[k - 1] != m.base_parts[k - 1];
          if (!changed) continue;
          running_transition t;
          t.property = k;
          t.from_opacity = m.shown_opacity;
          t.to_opacity = base_opacity;
          if (k > 0) t.from = m.shown_parts[k - 1], t.to = parts[k - 1];
          t.start = now;
          t.spec = spec;
          m.transitions.erase(std::remove_if(m.transitions.begin(), m.transitions.end(), [&](const running_transition &r) { return r.property == k; }),
            m.transitions.end());
          m.transitions.push_back(t);
        }
      }
    }
    std::string written;
    for (int k = 0; k <= 8; k++) written += own[k] + ";";
    if (written != m.animations_written) {
      std::vector<running_animation> next;
      for (const auto &spec : parse_animations(own)) {
        running_animation a;
        a.spec = spec;
        a.start = now;
        for (const auto &before : m.animations) {
          if (before.spec.name == spec.name) a.start = before.start;
        }
        next.push_back(a);
      }
      m.animations = next;
      m.animations_written = written;
    }
    m.el = el;
    m.seen = true;
    m.generation = motion_generation;
    m.base_opacity = base_opacity;
    m.base_parts = parts;
    m.opacity_moves = std::any_of(m.transitions.begin(), m.transitions.end(), [](const running_transition &t) { return t.property == 0; });
    for (const auto &a : m.animations) {
      for (const auto &frame : keyframes[a.spec.name]) {
        for (const auto &value : frame.values) m.opacity_moves = m.opacity_moves || value.first == "opacity";
      }
    }
    if (m.opacity_moves && base_opacity >= 1) {
      el->css().set_opacity(0.9999f);
      m.applied_opacity = 0.9999f;
    }
    // a transform box, to move it, when what moves touches its transforms
    if (moves_transforms(m) && !transform_index.count(el.get())) {
      set_marker(el, add_transform_box(el, tag.get(), compose_transform(parts)));
      transform_boxes.back().moving = true;
    }
  }
  for (const auto &child : el->children()) collect_motion(child, values, now);
}

void collect_motions() {
  motion_generation++;
  if (doc && doc->root()) collect_motion(doc->root(), motion_values(), motion_now());
  for (auto it = motions.begin(); it != motions.end();) {
    if (it->second.generation != motion_generation) it = motions.erase(it);
    else ++it;
  }
}

// an animation's value of a property at progress p through an iteration, from the frames that have it (and the
// element's own value at 0% and 100% where none does), or false when no frame has it
bool keyframe_value(const running_animation &a, const litehtml::html_tag *tag, int k, float p, const std::string &base, std::string &out) {
  const auto &frames = keyframes[a.spec.name];
  struct stop {
    float offset;
    std::string value;
    const keyframe *frame;
  };
  std::vector<stop> stops;
  for (const auto &frame : frames) {
    for (const auto &[property, value] : frame.values) {
      if (property == moving[k]) stops.push_back({ frame.offset, k == 0 ? resolve_vars(tag, value) : transform_part(k - 1, resolve_vars(tag, value)), &frame });
    }
  }
  if (stops.empty()) return false;
  if (stops.front().offset > 0) stops.insert(stops.begin(), { 0, base, nullptr });
  if (stops.back().offset < 1) stops.push_back({ 1, base, nullptr });
  size_t i = 0;
  while (i + 2 < stops.size() && p > stops[i + 1].offset) i++;
  const stop &from = stops[i], &to = stops[i + 1];
  const float span = to.offset - from.offset;
  float t = span > 0 ? (p - from.offset) / span : 1;
  t = (from.frame && from.frame->has_easing ? from.frame->ease : a.spec.ease).at(std::clamp(t, 0.f, 1.f));
  if (k == 0) out = format_quantity(std::strtof(from.value.c_str(), nullptr) + (std::strtof(to.value.c_str(), nullptr) - std::strtof(from.value.c_str(), nullptr)) * t, "");
  else out = mix_transforms(from.value, to.value, t);
  return true;
}

// where an animation is: its progress through the iteration it is in, or false when it shows nothing (before its
// delay with no backwards fill, or done with no forwards fill); done is set once it changes no more
bool animation_progress(const running_animation &a, double now, float &p, bool &done) {
  const animation_spec &s = a.spec;
  const double local = elapsed(a.start, now) - s.delay;
  const double active = s.duration * s.iterations;
  done = false;
  double iteration = 0, into = 0;
  if (local < 0) {
    if (!s.backwards) return false;
  } else if (std::isfinite(active) && local >= active) {
    done = true;
    if (!s.forwards) return false;
    // the end: the last iteration's end, or where a part iteration stops
    const double whole = std::floor(s.iterations);
    iteration = s.iterations == whole ? std::max(0.0, whole - 1) : whole;
    into = s.iterations == whole ? 1 : s.iterations - whole;
  } else if (s.duration > 0) {
    iteration = std::floor(local / s.duration);
    into = local / s.duration - iteration;
  } else into = 1;
  const bool odd = std::fmod(iteration, 2) >= 1;
  const bool reversed = s.direction == 1 || (s.direction == 2 && odd) || (s.direction == 3 && !odd);
  p = (float)(reversed ? 1 - into : into);
  return true;
}

// the frame's values on every element that moves: whether any changed (the page is then painted again)
// the elements whose animations or transitions changed what is painted at the last tick, shown before or after it, and
// whether anything else (a :hover restyle, a layout) asked for the whole page to be painted again: porth_html_repaint
// paints only where the first moved, unless the second
std::vector<litehtml::element::ptr> motion_changed;
bool repaint_all = false;

// whether an element is drawn at all: none of it or its ancestors transparent or not displayed
bool shows(const litehtml::element::ptr &el) {
  for (auto e = el; e; e = e->parent()) {
    if (e->css().get_opacity() <= 0 || e->css().get_display() == litehtml::display_none) return false;
  }
  return true;
}

bool tick_motions() {
  if (motions.empty()) return false;
  const double now = motion_now();
  bool changed = false;
  // PORTH_DEBUG: which elements' animations or transitions changed what is painted, once a second
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  static uint64_t debug_last = 0, debug_ticks = 0, debug_changed = 0, debug_looked = 0;
  static std::string debug_what;
  const auto noted = [&](const litehtml::element::ptr &el, const char *what) {
    if (!debug || debug_what.size() > 300) return;
    const char *tag = el->get_tagName(), *cls = el->get_attr("class"), *id = el->get_attr("id");
    debug_what += std::string(" ") + (tag ? tag : "?") + (id ? std::string("#") + id : "") + (cls ? std::string(".") + cls : "") + "(" + what + ")";
  };
  for (auto &[id, m] : motions) {
    if (m.idle) continue;
    if (debug) debug_looked++;
    auto tag = std::dynamic_pointer_cast<litehtml::html_tag>(m.el);
    if (!tag) continue;
    float opacity = m.base_opacity;
    std::array<std::string, 4> parts = m.base_parts;
    // an element animating while it is not drawn (a pointer's icon at opacity 0) changes nothing on screen
    const bool was_shown = shows(m.el);
    bool moved = false, running = false;
    for (const auto &a : m.animations) {
      float p;
      bool done;
      const bool showing = animation_progress(a, now, p, done);
      if (!done) running = true;
      if (!showing) continue;
      std::string value;
      if (keyframe_value(a, tag.get(), 0, p, format_quantity(m.base_opacity, ""), value)) opacity = std::strtof(value.c_str(), nullptr);
      for (int k = 1; k < 5; k++) {
        if (keyframe_value(a, tag.get(), k, p, m.base_parts[k - 1], value)) parts[k - 1] = value;
      }
    }
    for (auto t = m.transitions.begin(); t != m.transitions.end();) {
      const double local = elapsed(t->start, now) - t->spec.delay;
      const float x = local <= 0 ? 0 : t->spec.duration > 0 ? (float)std::min(1.0, local / t->spec.duration) : 1;
      const float e = t->spec.ease.at(x);
      if (t->property == 0) opacity = t->from_opacity + (t->to_opacity - t->from_opacity) * e;
      else parts[t->property - 1] = mix_transforms(t->from, t->to, e);
      if (x >= 1) t = m.transitions.erase(t);
      else ++t;
    }
    opacity = std::clamp(opacity, 0.f, m.opacity_moves ? 0.9999f : 1.f);
    if (opacity != m.applied_opacity) {
      m.el->css().set_opacity(opacity);
      m.applied_opacity = opacity;
      moved = true;
    }
    const auto box = transform_index.find(m.el.get());
    if (box != transform_index.end()) {
      const std::string value = compose_transform(parts);
      if (transform_boxes[box->second].value != value) {
        transform_boxes[box->second].value = value;
        moved = true;
      }
    }
    if (moved && (was_shown || shows(m.el))) {
      changed = true;
      motion_changed.push_back(m.el);
      noted(m.el, "moved");
    }
    m.shown_opacity = opacity;
    m.shown_parts = parts;
    // an animation that has ended changes no more (birds' HUD: the keys' glyphs, each faded in once and then worked
    // out again every frame from its keyframes' strings): with nothing else running the element is passed by, as one
    // without animations is. PORTH_MOTION_ENDED=0 keeps looking at it, as before. PORTH_DEBUG's line names it once
    static const bool ended_idle = !getenv("PORTH_MOTION_ENDED") || atoi(getenv("PORTH_MOTION_ENDED")) != 0;
    m.idle = !moved && (ended_idle ? !running : m.animations.empty()) && m.transitions.empty();
    if (m.idle && !m.animations.empty()) noted(m.el, "ended");
  }
  if (debug) {
    debug_ticks++;
    if (changed) debug_changed++;
    const uint64_t t = SDL_GetTicksNS();
    if (t - debug_last > 1000000000ull) {
      fprintf(stderr, "porth: animations changed the page in %llu of %llu frames (%zu animated elements, %.1f of them looked at a frame):%s\n", (unsigned long long)debug_changed,
        (unsigned long long)debug_ticks, motions.size(), (double)debug_looked / debug_ticks, debug_what.c_str());
      debug_last = t;
      debug_ticks = debug_changed = debug_looked = 0;
      debug_what.clear();
    }
  }
  return changed;
}

// inline SVGs' markup with the page's CSS on their elements (below, after the elements' numbers)
void restyle_svgs();

// PORTH_DEBUG: what recollect's steps took, in all, in ns: boxes, text styles, motions, svgs
uint64_t recollect_ns[4] = {};

// the elements whose content was made again or whose style was set since the page was last laid out: where porth
// collects again (recollect_parts), not the whole page
std::vector<litehtml::element::ptr> changed_roots;

void recollect() {
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  const uint64_t t0 = debug ? SDL_GetTicksNS() : 0;
  changed_roots.clear();
  reset_ratios();
  ratio_boxes.clear();
  transform_boxes.clear();
  transform_index.clear();
  if (doc && doc->root()) collect_boxes(doc->root());
  const uint64_t t1 = debug ? SDL_GetTicksNS() : 0;
  if (doc && doc->root()) apply_text_styles(doc->root(), text_style());
  focus_marked();
  const uint64_t t2 = debug ? SDL_GetTicksNS() : 0;
  collect_motions();
  const uint64_t t3 = debug ? SDL_GetTicksNS() : 0;
  restyle_svgs();
  if (debug) {
    recollect_ns[0] += t1 - t0;
    recollect_ns[1] += t2 - t1;
    recollect_ns[2] += t3 - t2;
    recollect_ns[3] += SDL_GetTicksNS() - t3;
  }
}

// after litehtml computed some elements' styles again (:hover), which drops what porth set on them: the boxes collected
// again, and the page laid out
// each canvas's square as it is under the canvas and over it (repaint_canvases, below), while the page there stays as it is
struct canvas_cache {
  int x0 = 0, y0 = 0, x1 = 0, y1 = 0;
  std::vector<uint32_t> under, over;
  container::canvas_draw draw;
  bool kept = false;
  // the canvas's draw as a plan (plan_canvas, made once the square has been composed a few times): for each pixel of
  // the square the canvas pixel it shows (-1: none) and how much of it shows; each row's pixels in runs, by whether
  // they are the canvas's alone (1) or need what is under and over as well (2)
  struct run { int x0, x1, kind; };
  std::vector<int32_t> from;
  std::vector<uint8_t> shows;
  std::vector<run> runs;
  std::vector<uint32_t> row_runs;
  int composed = 0;
  bool planned = false, unplannable = false;
  // the square was composed on the canvas thread since the page's own pixels there were painted: they are behind
  bool behind = false;
};
std::unordered_map<int, canvas_cache> canvas_caches;

// the page changed in these device pixels (or all, with no arguments): what was kept there is not
void forget_canvases(int x0 = INT_MIN, int y0 = INT_MIN, int x1 = INT_MAX, int y1 = INT_MAX) {
  for (auto &[id, cache] : canvas_caches) {
    if (cache.kept && cache.x0 < x1 && x0 < cache.x1 && cache.y0 < y1 && y0 < cache.y1) cache.kept = false;
  }
}

void restyle() {
  if (!doc || !doc->root()) return;
  repaint_all = true;
  forget_canvases();
  recollect();
  layout();
}

// --- a change to part of the page: that part made again, not the page. A HUD's score or clock, a bar's width, an
// element moved by a transform, each frame, would otherwise have litehtml parse it all (30 to 40 ms for a game's)

// the page's elements by their number (data-porth), which runtime/overlay.js keeps for as long as a node lives
std::unordered_map<int, litehtml::element::ptr> numbered;

void number_elements(const litehtml::element::ptr &el) {
  if (const char *attr = el->get_attr("data-porth")) numbered[std::atoi(attr)] = el;
  for (const auto &child : el->children()) number_elements(child);
}

// --- inline SVG styled by the page's CSS. litehtml keeps an <svg> as its markup (nanosvg draws that), but makes its
// children elements too, which the page's rules style like any other: fill, stroke and the rest are renamed to custom
// properties (they inherit, as in SVG), and each SVG's markup is written again with what they come to on each of its
// elements as attributes, and currentColor as each element's colour

// the presentation properties, as CSS names them and as renamed (svg_properties[i] is --porth-<name>)
const char *const svg_properties[] = { "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "stroke-miterlimit", "stop-color", "stop-opacity" };

// an element's value of an SVG property, resolved, or ""
std::string svg_value(const litehtml::element::ptr &el, int k) {
  static std::vector<litehtml::string_id> keys;
  if (keys.empty()) for (const char *name : svg_properties) keys.push_back(litehtml::_id(std::string("--porth-") + name));
  auto tag = std::dynamic_pointer_cast<litehtml::html_tag>(el);
  if (!tag) return "";
  litehtml::css_token_vector tokens;
  if (!tag->get_custom_property(keys[k], tokens)) return "";
  std::string value = trim(resolve_vars(tag.get(), litehtml::get_repr(tokens, 0, -1, true)));
  // litehtml writes a comma with a space before it (rgb(0 , 0 , 255)), which nanosvg's colours do not parse
  for (size_t at; (at = value.find(" ,")) != std::string::npos;) value.erase(at, 1);
  return value;
}

std::string hex_color(const litehtml::web_color &c) {
  char out[8];
  std::snprintf(out, sizeof out, "#%02x%02x%02x", c.red, c.green, c.blue);
  return out;
}

// one start tag of an SVG's markup with attributes set (a value replacing the one there): name="value", or taken out
// for an empty value
std::string set_attributes(const std::string &tag, const std::vector<std::pair<std::string, std::string>> &values) {
  std::string out = tag;
  for (const auto &[name, value] : values) {
    // the attribute there, if it is, taken out
    const std::string low = lower(out);
    for (size_t at = 0; (at = low.find(name, at)) != std::string::npos; at++) {
      if (!std::isspace((unsigned char)low[at - 1])) continue;
      size_t eq = at + name.size();
      while (eq < low.size() && std::isspace((unsigned char)low[eq])) eq++;
      if (eq >= low.size() || low[eq] != '=') continue;
      size_t open = eq + 1;
      while (open < low.size() && std::isspace((unsigned char)low[open])) open++;
      const char quote = out[open];
      const size_t close = quote == '"' || quote == '\'' ? out.find(quote, open + 1) : std::string::npos;
      if (close == std::string::npos) break;
      out.erase(at - 1, close + 1 - (at - 1));
      break;
    }
    if (value.empty()) continue;
    const size_t end = out.size() >= 2 && out[out.size() - 2] == '/' ? out.size() - 2 : out.size() - 1;
    std::string quoted = value;
    for (size_t q; (q = quoted.find('"')) != std::string::npos;) quoted.replace(q, 1, "'");
    out.insert(end, " " + name + "=\"" + quoted + "\"");
  }
  return out;
}

// an inline SVG's markup with its elements' styles as attributes
std::string styled_svg(const std::string &source) {
  std::string out;
  out.reserve(source.size() + 256);
  size_t copied = 0;
  bool root = true;
  for (size_t at = 0; (at = source.find('<', at)) != std::string::npos;) {
    if (at + 1 >= source.size() || source[at + 1] == '/' || source[at + 1] == '!' || source[at + 1] == '?') {
      at++;
      continue;
    }
    // the tag's end, past quoted values
    size_t end = at + 1;
    for (char quote = 0; end < source.size(); end++) {
      if (quote) {
        if (source[end] == quote) quote = 0;
      } else if (source[end] == '"' || source[end] == '\'') quote = source[end];
      else if (source[end] == '>') break;
    }
    if (end >= source.size()) break;
    const std::string tag = source.substr(at, end - at + 1);
    const size_t number = tag.find("data-porth=\"");
    const auto found = number == std::string::npos ? numbered.end() : numbered.find(std::atoi(tag.c_str() + number + 12));
    if (found != numbered.end()) {
      const auto &el = found->second;
      const auto parent = el->parent();
      std::vector<std::pair<std::string, std::string>> values;
      for (int k = 0; k < (int)std::size(svg_properties); k++) {
        std::string value = svg_value(el, k);
        // its own value (one its parent does not have), or on the <svg>, any it inherits from the page
        if (value.empty() || (!root && parent && value == svg_value(parent, k))) continue;
        if (lower(value) == "currentcolor") value = hex_color(el->css().get_color());
        values.emplace_back(svg_properties[k], value);
      }
      if (!root && el->css().get_opacity() < 1 && (!parent || el->css().get_opacity() != parent->css().get_opacity())) {
        char opacity[16];
        std::snprintf(opacity, sizeof opacity, "%g", el->css().get_opacity());
        values.emplace_back("opacity", opacity);
      }
      if (!root && el->css().get_display() == litehtml::display_none) values.emplace_back("display", "none");
      // its style attribute out: litehtml applied it (opacity, on the <svg> too), and the rest is in the values
      values.emplace_back("style", "");
      std::string written = set_attributes(tag, values);
      // currentColor where the markup has it: the element's colour
      // a custom property in a presentation attribute (stroke="var(--ink)"), which a browser reads as CSS
      if (const auto styled = std::dynamic_pointer_cast<litehtml::html_tag>(el)) {
        for (size_t v = 0; (v = written.find("var(", v)) != std::string::npos;) {
          const size_t open = written.rfind('"', v), close = written.find('"', v);
          if (open == std::string::npos || close == std::string::npos) break;
          const std::string value = trim(resolve_vars(styled.get(), written.substr(open + 1, close - open - 1)));
          written.replace(open + 1, close - open - 1, value);
          v = open + 1 + value.size();
        }
      }
      for (size_t c; (c = lower(written).find("currentcolor")) != std::string::npos;) written.replace(c, 12, hex_color(el->css().get_color()));
      out.append(source, copied, at - copied);
      out += written;
      copied = end + 1;
    }
    root = false;
    at = end + 1;
  }
  out.append(source, copied, std::string::npos);
  return out;
}

// an inline SVG's markup written again with its elements' styles, and parsed again where that changed
void restyle_svg(int id, html_image *img) {
  {
    if (!numbered.count(id) || img->source.empty()) return;
    const std::string markup = styled_svg(img->source);
    if (markup == img->styled) return;
    std::vector<svg_noise> noises;
    std::string text = porth_svg_prepare(markup, noises);
    if (NSVGimage *svg = nsvgParse(text.data(), "px", 96)) {
      if (img->svg) nsvgDelete(img->svg);
      img->svg = svg;
      img->noises = noises;
      if (img->raster) plutovg_surface_destroy(img->raster);
      img->raster = nullptr;
      img->raster_w = img->raster_h = 0;
    }
    img->styled = markup;
  }
}

// every inline SVG's
void restyle_svgs() {
  for (auto &[id, img] : svg_images) restyle_svg(id, img);
}



// an element in the page's text: its number and tag, its open tag's end, and where its close tag starts
struct text_element {
  int id;
  std::string tag;
  size_t open_end, close;
};

bool void_tag(const std::string &tag) {
  static const char *const tags[] = { "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr" };
  for (const char *t : tags) if (tag == t) return true;
  return false;
}

// the deepest element of the text (as overlay.js writes it: every element closed but the void ones) whose content holds
// [from, to). Elements close inner first, so the first to close around the span is the one
bool enclosing(const std::string &html, size_t from, size_t to, text_element &out) {
  std::vector<text_element> open;
  size_t i = 0;
  while ((i = html.find('<', i)) != std::string::npos) {
    if (html.compare(i, 4, "<!--") == 0) {
      const size_t end = html.find("-->", i);
      if (end == std::string::npos) return false;
      i = end + 3;
      continue;
    }
    if (i + 1 < html.size() && (html[i + 1] == '!' || html[i + 1] == '?')) {
      i = html.find('>', i);
      if (i == std::string::npos) return false;
      i++;
      continue;
    }
    if (i + 1 < html.size() && html[i + 1] == '/') {
      const size_t end = html.find('>', i);
      if (end == std::string::npos || open.empty()) return false;
      text_element element = open.back();
      open.pop_back();
      element.close = i;
      if (element.open_end <= from && element.close >= to) {
        out = element;
        return true;
      }
      i = end + 1;
      continue;
    }
    size_t k = i + 1;
    while (k < html.size() && (std::isalnum((unsigned char)html[k]) || html[k] == '-')) k++;
    const std::string tag = lower(html.substr(i + 1, k - i - 1));
    // to the tag's end, past quoted attribute values (a > in one is not its end)
    char quote = 0;
    for (; k < html.size(); k++) {
      const char ch = html[k];
      if (quote) {
        if (ch == quote) quote = 0;
      } else if (ch == '"' || ch == '\'') quote = ch;
      else if (ch == '>') break;
    }
    if (k >= html.size()) return false;
    int id = 0;
    const size_t attr = html.find(" data-porth=\"", i);
    if (attr != std::string::npos && attr < k) id = std::atoi(html.c_str() + attr + 13);
    const size_t open_end = k + 1;
    if (void_tag(tag) || html[k - 1] == '/') {
      i = open_end;
      continue;
    }
    open.push_back({ id, tag, open_end, std::string::npos });
    // their text is not markup: on to their close tag
    if (tag == "style" || tag == "script" || tag == "textarea" || tag == "title") {
      i = html.find("</" + tag, open_end);
      if (i == std::string::npos) return false;
      continue;
    }
    i = open_end;
  }
  return false;
}

// the page made the new text by making again only the contents of the element around what changed: that element's
// parent's, when the change is to its open tag (its attributes, so its class, and the rules that match by it). Whether
// it could: not for a change to the head, a stylesheet, the body itself or most of the page, nor in an element whose
// content litehtml parses otherwise than as the body's (SVG, tables, select), which are made with the page
int patches = 0;
bool patchable(const litehtml::element::ptr &el);

bool patch(const std::string &before, const std::string &after) {
  const size_t shorter = std::min(before.size(), after.size());
  size_t prefix = 0, suffix = 0;
  while (prefix < shorter && before[prefix] == after[prefix]) prefix++;
  while (suffix < shorter - prefix && before[before.size() - 1 - suffix] == after[after.size() - 1 - suffix]) suffix++;
  text_element element;
  if (!enclosing(after, prefix, after.size() - suffix, element) || element.id <= 0) return false;
  if (element.close - element.open_end > after.size() / 2) return false;
  const auto found = numbered.find(element.id);
  if (found == numbered.end() || !patchable(found->second)) return false;
  const std::string inner = after.substr(element.open_end, element.close - element.open_end);
  if (inner.find("<style") != std::string::npos || inner.find("<link") != std::string::npos) return false;
  doc->append_children_from_string(*found->second, prepare_page(inner).c_str(), true);
  numbered.clear();
  if (doc->root()) number_elements(doc->root());
  patches++;
  return true;
}

// --- a part of the page made again by its number: runtime/overlay.js marks what the DOM changed and writes only the
// content of the elements it changed (porth_html_patch), with no text of the whole page to compare

// the numbers of an element's descendants taken away, where they are still theirs: a number may already name the
// element's new copy, made under another parent earlier in the frame
void unnumber(const litehtml::element::ptr &el) {
  for (const auto &child : el->children()) {
    if (const char *attr = child->get_attr("data-porth")) {
      const auto found = numbered.find(std::atoi(attr));
      if (found != numbered.end() && found->second == child) numbered.erase(found);
    }
    unnumber(child);
  }
}

// parts made again since the page was last laid out
bool parts_changed = false;
// PORTH_DEBUG: the time porth_html_patch and porth_html_style have taken, in all
uint64_t patch_parse_ns = 0;
// styles set in place (porth_html_style)
int styled = 0;

// litehtml makes these elements' content otherwise than as the body's, or they are not the body's: made with the page
bool patchable(const litehtml::element::ptr &el) {
  static const char *const whole[] = { "html", "head", "body", "svg", "math", "table", "thead", "tbody", "tfoot", "tr", "colgroup", "select", "style", "title" };
  for (auto e = el; e; e = e->parent()) {
    const std::string tag = lower(e->get_tagName() ? e->get_tagName() : "");
    if (e == el && (tag == "html" || tag == "body")) return false;
    if (tag == "html" || tag == "body") break;
    for (const char *t : whole) if (tag == t) return false;
  }
  return true;
}

// PORTH_DEBUG: where a layout of the page goes, once a second
void note_layout(uint64_t parse, uint64_t laying, uint64_t painting, size_t bytes) {
  static uint64_t last = 0, parses = 0, layouts = 0, paints = 0, count = 0, made = 0;
  static int patched = 0, restyled = 0;
  static size_t written = 0;
  parses += parse;
  layouts += laying;
  paints += painting;
  written += bytes;
  count++;
  const uint64_t now = SDL_GetTicksNS();
  if (now - last > 1000000000ull) {
    fprintf(stderr, "porth: page laid out %llu times (%d from parts made again, %d styles set), %zu bytes written: parse %.2f ms, layout %.2f ms, paint %.2f ms each\n",
      (unsigned long long)count, patches - patched, styled - restyled, written, parses / 1e6 / count, layouts / 1e6 / count, paints / 1e6 / count);
    // the parse's parts: what litehtml did for the parts and styles (its parse, its render tree), then porth's collecting
    fprintf(stderr, "porth:   parts and styles %.2f ms, then boxes %.2f, text styles %.2f, motions %.2f, svgs %.2f ms each\n", (patch_parse_ns - made) / 1e6 / count,
      recollect_ns[0] / 1e6 / count, recollect_ns[1] / 1e6 / count, recollect_ns[2] / 1e6 / count, recollect_ns[3] / 1e6 / count);
    made = patch_parse_ns;
    for (uint64_t &ns : recollect_ns) ns = 0;
    patched = patches;
    restyled = styled;
    last = now;
    parses = layouts = paints = count = 0;
    written = 0;
  }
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
  // painted here just now: the page's own pixels are no longer behind in a canvas's square that lies within
  for (auto &[id, cache] : canvas_caches) {
    if (cache.behind && x0 <= cache.x0 && y0 <= cache.y0 && cache.x1 <= x1 && cache.y1 <= y1) cache.behind = false;
  }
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

// the rectangle litehtml is told to draw: it leaves out what its layout puts outside, which a transform may have moved
// into the window, so with transforms everything (the surface clips)
litehtml::position draw_clip(const litehtml::position &clip) {
  if (transform_boxes.empty()) return clip;
  // and where litehtml laid out each transformed element and all in it, when its transform draws that in the rectangle
  const float cx0 = clip.x, cy0 = clip.y, cx1 = cx0 + (float)clip.width, cy1 = cy0 + (float)clip.height;
  float x0 = cx0, y0 = cy0, x1 = cx1, y1 = cy1;
  for (const auto &t : transform_boxes) {
    if (!t.painted) return litehtml::position(-1e6f, -1e6f, 2e6f, 2e6f);
    const plutovg_rect_t laid = { (float)t.bounds.x, (float)t.bounds.y, (float)t.bounds.width, (float)t.bounds.height };
    if (laid.w <= 0 || laid.h <= 0) continue;
    plutovg_rect_t drawn;
    plutovg_matrix_map_rect(&t.matrix, &laid, &drawn);
    if (drawn.x > cx1 || drawn.y > cy1 || drawn.x + drawn.w < cx0 || drawn.y + drawn.h < cy0) continue;
    x0 = std::min(x0, laid.x);
    y0 = std::min(y0, laid.y);
    x1 = std::max(x1, laid.x + laid.w);
    y1 = std::max(y1, laid.y + laid.h);
  }
  return litehtml::position(x0, y0, x1 - x0, y1 - y0);
}

bool paint() {
  const int w = (int)std::ceil(page->width * page->scale), h = (int)std::ceil(page->height * page->scale);
  page->begin(w > 0 ? w : 1, h > 0 ? h : 1);
  page->canvas_rects.clear();
  const litehtml::position clip = draw_clip(litehtml::position(0, 0, page->width, page->height));
  page->reset_opacity();
  page->reset_transforms();
  doc->draw((litehtml::uint_ptr)page->main, 0, 0, &clip);
  mark_dirty(0, 0, w > 0 ? w : 1, h > 0 ? h : 1);
  return painted(page->surface);
}

bool visible = false;

// an element's border box in the page, untransformed, as a browser's getBoundingClientRect gives it: an inline
// element's is around the pieces it was broken into on its lines (litehtml places those in its parent's box)
litehtml::position page_box(const litehtml::element::ptr &el) {
  litehtml::position out;
  bool any = false;
  const auto add = [&](const litehtml::position &box) {
    if (any) out.add_bounds(box);
    else out = box;
    any = true;
  };
  el->run_on_renderers([&](const std::shared_ptr<litehtml::render_item> &ri) {
    const auto parent = ri->parent();
    const litehtml::position base = parent ? parent->get_placement() : litehtml::position();
    const bool pieces = ri->for_inline_boxes([&](const litehtml::position &box, bool, bool) {
      add(litehtml::position(base.x + box.x, base.y + box.y, box.width, box.height));
      return true;
    });
    if (!pieces) add(border_box(ri));
    return true;
  });
  return out;
}

void fill_box(const litehtml::element::ptr &el, litehtml::position &box) {
  if (first_renderer(el)) box = page_box(el);
}

// PORTH_PAGE_DUMP=<file>: the page as last laid out, its HTML in <file> and every element's border box in
// <file>.boxes, to see what litehtml made of a page's CSS (tests/css/run.mjs compares them with a browser's)
void dump_boxes(FILE *out, const litehtml::element::ptr &el, int depth) {
  const char *tag = el->get_tagName();
  if (tag && *tag) {
    const char *cls = el->get_attr("class");
    const char *id = el->get_attr("id");
    const litehtml::position p = page_box(el);
    fprintf(out, "%*s<%s%s%s%s%s> %.1f %.1f %.1f x %.1f%s\n", depth * 2, "", tag, id ? "#" : "", id ? id : "", cls ? "." : "", cls ? cls : "",
      (float)p.x, (float)p.y, (float)p.width, (float)p.height, el->css().get_display() == litehtml::display_none ? " (none)" : "");
  }
  for (const auto &child : el->children()) dump_boxes(out, child, depth + 1);
}

// html is null when only parts were made again: the boxes alone are written then
void dump_page(const char *html) {
  static const char *path = getenv("PORTH_PAGE_DUMP");
  if (!path || !doc) return;
  if (FILE *out = html ? fopen(path, "wb") : nullptr) {
    fputs(html, out);
    fclose(out);
  }
  const std::string boxes = std::string(path) + ".boxes";
  if (FILE *out = fopen(boxes.c_str(), "wb")) {
    if (doc->root()) dump_boxes(out, doc->root(), 0);
    fclose(out);
  }
}

// porth's collecting after parts were made again or styles set (porth_html_patch, porth_html_style), in those elements
// only: in birds the whole page's took 4.6 ms when its clock's text changed. Ratios and transforms are collected again
// in them and kept elsewhere, all in the page's order (an outer transform's before those in it, the last on top for
// the pointer); text styles and motions start from what the part's parent has; only the SVGs in them are restyled
void recollect_parts() {
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  const uint64_t t0 = debug ? SDL_GetTicksNS() : 0;
  const auto attached = [](litehtml::element::ptr e) {
    while (e->parent()) e = e->parent();
    return e == doc->root();
  };
  // the outermost of them still in the page
  std::unordered_set<const litehtml::element *> in_page;
  for (const auto &r : changed_roots) if (attached(r)) in_page.insert(r.get());
  std::vector<litehtml::element::ptr> roots;
  for (const auto &r : changed_roots) {
    if (!in_page.count(r.get()) || std::find(roots.begin(), roots.end(), r) != roots.end()) continue;
    bool nested = false;
    for (auto e = r->parent(); e && !nested; e = e->parent()) nested = in_page.count(e.get()) > 0;
    if (!nested) roots.push_back(r);
  }
  changed_roots.clear();
  std::unordered_set<const litehtml::element *> root_set;
  for (const auto &r : roots) root_set.insert(r.get());
  const auto inside = [&](litehtml::element::ptr e) {
    for (; e; e = e->parent()) if (root_set.count(e.get())) return true;
    return false;
  };

  reset_ratios();
  std::unordered_map<const litehtml::element *, std::vector<ratio_box>> kept_ratios;
  for (const auto &b : ratio_boxes) kept_ratios[b.el.get()].push_back(b);
  std::unordered_map<const litehtml::element *, std::pair<transform_box, int>> kept_transforms;
  for (int i = 0; i < (int)transform_boxes.size(); i++) kept_transforms.emplace(transform_boxes[i].el.get(), std::make_pair(transform_boxes[i], i));
  ratio_boxes.clear();
  transform_boxes.clear();
  transform_index.clear();
  const auto walk = [&](const auto &self, const litehtml::element::ptr &el, bool in) -> void {
    in = in || root_set.count(el.get()) > 0;
    if (in) collect_box(el);
    else {
      const auto r = kept_ratios.find(el.get());
      if (r != kept_ratios.end()) for (const auto &b : r->second) ratio_boxes.push_back(b);
      auto k = kept_transforms.find(el.get());
      // one made for a transition or an animation that has ended goes, as a whole collect would not make it again
      if (k != kept_transforms.end() && k->second.first.moving) {
        const char *number = el->get_attr("data-porth");
        const auto m = number ? motions.find(std::atoi(number)) : motions.end();
        if (m == motions.end() || !moves_transforms(m->second)) {
          set_marker(el, -1);
          k = kept_transforms.end();
        }
      }
      if (k != kept_transforms.end()) {
        const int index = (int)transform_boxes.size();
        transform_boxes.push_back(k->second.first);
        transform_index[el.get()] = index;
        // its marker names its place in the list
        if (index != k->second.second) set_marker(el, index);
      }
    }
    for (const auto &child : el->children()) self(self, child, in);
  };
  if (doc->root()) walk(walk, doc->root(), false);
  const uint64_t t1 = debug ? SDL_GetTicksNS() : 0;
  for (const auto &r : roots) apply_text_styles(r, text_style_at(r->parent()));
  focus_marked();
  const uint64_t t2 = debug ? SDL_GetTicksNS() : 0;
  const double now = motion_now();
  for (const auto &r : roots) collect_motion(r, motion_values_at(r->parent()), now);
  // those of elements no longer in the page
  for (auto it = motions.begin(); it != motions.end();) {
    if (!numbered.count(it->first)) it = motions.erase(it);
    else ++it;
  }
  const uint64_t t3 = debug ? SDL_GetTicksNS() : 0;
  for (auto &[id, img] : svg_images) {
    const auto found = numbered.find(id);
    if (found != numbered.end() && inside(found->second)) restyle_svg(id, img);
  }
  if (debug) {
    recollect_ns[0] += t1 - t0;
    recollect_ns[1] += t2 - t1;
    recollect_ns[2] += t3 - t2;
    recollect_ns[3] += SDL_GetTicksNS() - t3;
  }
}

// PORTH_COLLECT_CHECK=1: the whole page collected again after each collect of parts, and what differs said: the
// transforms and ratios (by element), each element's font (its letter-spacing and shadows), the motions. An animated
// transform's value is the frame's, which porth_html_tick sets on either from what the motion has: not compared
void check_collect() {
  struct state {
    std::map<const litehtml::element *, std::pair<std::string, std::string>> transforms;
    std::map<const litehtml::element *, std::vector<float>> ratios;
    std::map<const litehtml::element *, litehtml::uint_ptr> fonts;
    std::map<int, std::string> motions;
  };
  const auto take = [] {
    state s;
    std::unordered_set<const litehtml::element *> animated;
    for (const auto &[id, m] : motions) animated.insert(m.el.get());
    for (const auto &t : transform_boxes) s.transforms[t.el.get()] = { animated.count(t.el.get()) ? "" : t.value, t.origin };
    for (const auto &b : ratio_boxes) s.ratios[b.el.get()].push_back(b.ratio);
    const auto fonts = [&](const auto &self, const litehtml::element::ptr &el) -> void {
      s.fonts[el.get()] = el->css().get_font();
      for (const auto &child : el->children()) self(self, child);
    };
    if (doc->root()) fonts(fonts, doc->root());
    for (const auto &[id, m] : motions) s.motions[id] = m.animations_written + "|" + std::to_string(m.transitions.size()) + "|" + std::to_string(m.base_opacity);
    return s;
  };
  const state part = take();
  recollect();
  const state whole = take();
  static uint64_t checks = 0, bad = 0, last = 0;
  checks++;
  std::string what;
  if (part.transforms != whole.transforms) what += " transforms";
  if (part.ratios != whole.ratios) what += " ratios";
  if (part.fonts != whole.fonts) what += " fonts";
  if (part.motions != whole.motions) what += " motions";
  if (!what.empty()) {
    bad++;
    fprintf(stderr, "porth: collecting parts differs from collecting the page in its%s (%zu/%zu transforms, %zu/%zu motions)\n", what.c_str(),
      part.transforms.size(), whole.transforms.size(), part.motions.size(), whole.motions.size());
  }
  const uint64_t now = SDL_GetTicksNS();
  if (now - last > 1000000000ull) {
    fprintf(stderr, "porth: collects of parts checked %llu, %llu differed\n", (unsigned long long)checks, (unsigned long long)bad);
    last = now;
  }
}

}  // namespace

extern "C" {

// below, with the partial paints: where the page changed, painted again alone (porth_html_update)
void note_change(const litehtml::element::ptr &el);
bool paint_changed();
void forget_changes();
void check_whole(const char *what);
int repaint_canvases(const int *canvases, int count);

int porth_html_render(const char *html, double width, double height, double scale) {
  if (!page) page = new container;
  // painted whole below
  motion_changed.clear();
  repaint_all = false;
  const bool resized = page->width != (float)width || page->height != (float)height || page->scale != (float)scale;
  page->width = (float)width;
  page->height = (float)height;
  page->scale = (float)scale;
  forget_changes();
  forget_canvases();
  const bool fresh = !doc || last_html != html;
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  const uint64_t t0 = debug ? SDL_GetTicksNS() : 0;
  if (fresh) {
    // the part that changed made again, or else the page (always after parts were made again by number: the last text
    // is not what the document holds then)
    if (!(doc && !last_html.empty() && patch(last_html, html))) {
      ratio_boxes.clear();
      doc = litehtml::document::createFromString(prepare_page(html), page, page_master_css);
      // the old document's fonts are gone, and the copies made of them
      styled_fonts.clear();
      text_fills.clear();
      numbered.clear();
      if (doc->root()) number_elements(doc->root());
    }
    recollect();
    last_html = html;
  }
  const uint64_t t1 = debug ? SDL_GetTicksNS() : 0;
  if (fresh || resized) {
    layout();
    dump_page(html);
  }
  const uint64_t t2 = debug ? SDL_GetTicksNS() : 0;
  tick_motions();
  visible = paint();
  parts_changed = false;
  if (debug) note_layout(t1 - t0, t2 - t1, SDL_GetTicksNS() - t2, strlen(html));
  return visible ? 1 : 0;
}

// what shows through a window canvas's transparent pixels: the root's background (body's, propagated, when the root has
// none), or the browser's white. 0xAARRGGBB
uint32_t porth_html_backdrop(void) {
  const auto pack = [](const litehtml::web_color &c) { return (uint32_t)c.alpha << 24 | (uint32_t)c.red << 16 | (uint32_t)c.green << 8 | c.blue; };
  if (!doc || !doc->root()) return 0xffffffffu;
  const litehtml::element::ptr root = doc->root();
  if (root->css().get_bg().m_color.alpha != 0) return pack(root->css().get_bg().m_color);
  for (const auto &child : root->children()) {
    const char *tag = child->get_tagName();
    if (tag && std::strcmp(tag, "body") == 0 && child->css().get_bg().m_color.alpha != 0) return pack(child->css().get_bg().m_color);
  }
  return 0xffffffffu;
}

// el_text keeps its text protected: reached through a member pointer taken in a class derived from it
struct text_access : litehtml::el_text {
  static std::string litehtml::el_text::*text() { return &text_access::m_text; }
};

// a part that held one word and holds another (a counter, a value shown): the word set in place and measured again,
// the render tree left as it is. Anything that would parse to more than one text, or to markup, goes the long way
bool patch_text(const litehtml::element::ptr &el, const std::string &markup) {
  if (markup.empty() || el->children().size() != 1) return false;
  for (const unsigned char c : markup) {
    if (c == '<' || c == '>' || c == '&' || c <= ' ') return false;
  }
  auto *text = dynamic_cast<litehtml::el_text *>(el->children().front().get());
  if (!text || text->is_white_space() || text->is_space()) return false;
  std::string &held = text->*text_access::text();
  if (held == markup) return true;
  note_change(el);
  held = markup;
  text->compute_styles(false);
  return true;
}

// a part that holds one text input and is written again with only its value changed (lil-gui's .listen() rows,
// every frame): the value set in place. Every other attribute has to match the input there already
bool patch_value(const litehtml::element::ptr &el, const std::string &markup) {
  if (el->children().size() != 1 || markup.compare(0, 7, "<input ") != 0 || markup.back() != '>') return false;
  auto *input = dynamic_cast<litehtml::el_input *>(el->children().front().get());
  if (!input || !input->is_text_control()) return false;
  std::string value;
  bool has_value = false;
  size_t i = 7;
  const size_t end = markup.size() - 1;
  while (i < end) {
    while (i < end && markup[i] == ' ') i++;
    if (i >= end) break;
    const size_t name_at = i;
    while (i < end && markup[i] != '=' && markup[i] != ' ') i++;
    const std::string name = markup.substr(name_at, i - name_at);
    if (name.empty() || name.find_first_of("<>\"'/&") != std::string::npos) return false;
    std::string val;
    bool bare = true;
    if (i < end && markup[i] == '=') {
      if (i + 1 >= end || markup[i + 1] != '"') return false;
      const size_t close = markup.find('"', i + 2);
      if (close == std::string::npos || close >= end) return false;
      val = markup.substr(i + 2, close - i - 2);
      if (val.find_first_of("&<>") != std::string::npos) return false;
      bare = false;
      i = close + 1;
    }
    if (name == "value") {
      value = val;
      has_value = true;
      continue;
    }
    const char *held = input->get_attr(name.c_str());
    if (!held || (bare ? *held != 0 : val != held)) return false;
  }
  if (!has_value) return false;
  const char *held = input->get_attr("value");
  if (held && value == held) return true;
  note_change(el);
  input->set_attr("value", value.c_str());
  litehtml::text_control_data data;
  data.text = value;
  data.caret = data.selection_start = data.selection_end = value.size();
  // porth's container leaves on_change alone: no event reaches the page
  input->update_focused(data);
  return true;
}

int porth_html_patch(int id, const char *inner) {
  if (!doc) return 0;
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  const uint64_t t0 = debug ? SDL_GetTicksNS() : 0;
  const auto found = numbered.find(id);
  if (found == numbered.end() || !patchable(found->second)) return 0;
  const std::string markup = prepare_page(inner);
  if (markup.find("<style") != std::string::npos || markup.find("<link") != std::string::npos) return 0;
  const litehtml::element::ptr el = found->second;
  // PORTH_PATCH_PARSE=1 parses every part again, as before
  static const bool parse_all = getenv("PORTH_PATCH_PARSE") != nullptr;
  // a text input's box follows its CSS, not its value: painted again, not laid out
  if (!parse_all && patch_value(el, markup)) {
    last_html.clear();
    patches++;
    if (debug) patch_parse_ns += SDL_GetTicksNS() - t0;
    return 1;
  }
  if (!parse_all && patch_text(el, markup)) {
    changed_roots.push_back(el);
    last_html.clear();
    parts_changed = true;
    patches++;
    if (debug) patch_parse_ns += SDL_GetTicksNS() - t0;
    return 1;
  }
  note_change(el);
  unnumber(el);
  doc->append_children_from_string(*el, markup.c_str(), true);
  for (const auto &child : el->children()) number_elements(child);
  changed_roots.push_back(el);
  // the last text is not what the document holds now: the next whole page is parsed, not compared with it
  last_html.clear();
  parts_changed = true;
  patches++;
  if (debug) patch_parse_ns += SDL_GetTicksNS() - t0;
  return 1;
}

int porth_html_style(int id, const char *text) {
  if (!doc) return 0;
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  const uint64_t t0 = debug ? SDL_GetTicksNS() : 0;
  const auto found = numbered.find(id);
  if (found == numbered.end()) return 0;
  const litehtml::element::ptr el = found->second;
  // an SVG's markup is what is drawn of it
  for (auto e = el; e; e = e->parent()) {
    const std::string tag = lower(e->get_tagName() ? e->get_tagName() : "");
    if (tag == "svg" || tag == "math") return 0;
  }
  const std::string css = rename_properties(resolve_env(text));
  const char *was = el->get_attr("style");
  if (css == (was ? was : "")) return 1;
  // as litehtml restyles an element for :hover (element::find_styles_changes): its rules applied again from the
  // matches it keeps, its style attribute over them, and its render tree made again when a display changed
  // (held, not pointed at: restyling makes ::before and ::after again, and frees the ones it had)
  std::vector<std::pair<litehtml::element::ptr, litehtml::style_display>> displays;
  const auto save = [&](const auto &self, const litehtml::element::ptr &e) -> void {
    displays.emplace_back(e, e->css().get_display());
    for (const auto &child : e->children()) self(self, child);
  };
  save(save, el);
  note_change(el);
  const size_t children = el->children().size();
  el->set_attr("style", css.c_str());
  el->refresh_styles();
  el->compute_styles();
  bool rebuild = el->children().size() != children;
  for (const auto &[e, display] : displays) rebuild = rebuild || e->css().get_display() != display;
  // the render tree made again, with nothing appended
  if (rebuild) doc->append_children_from_string(*el, "", false);
  changed_roots.push_back(el);
  last_html.clear();
  parts_changed = true;
  styled++;
  if (debug) patch_parse_ns += SDL_GetTicksNS() - t0;
  return 1;
}

int porth_html_update(double width, double height, double scale, const int *canvases, int count) {
  if (!page || !doc) return 0;
  // a :hover restyled the page since it was painted (restyle): painted whole below
  const bool restyled = repaint_all;
  motion_changed.clear();
  repaint_all = false;
  const bool resized = page->width != (float)width || page->height != (float)height || page->scale != (float)scale;
  page->width = (float)width;
  page->height = (float)height;
  page->scale = (float)scale;
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  static uint64_t parsed = 0;
  const uint64_t t0 = debug ? SDL_GetTicksNS() : 0;
  // PORTH_COLLECT_WHOLE=1 collects over the whole page, as before; PORTH_COLLECT_CHECK=1 does after each collect of parts
  // too, and says what differs
  static const bool whole = getenv("PORTH_COLLECT_WHOLE") != nullptr, check = getenv("PORTH_COLLECT_CHECK") != nullptr;
  if (parts_changed) {
    if (whole || changed_roots.empty()) recollect();
    else {
      recollect_parts();
      if (check) check_collect();
    }
  }
  const uint64_t t1 = debug ? SDL_GetTicksNS() : 0;
  if (parts_changed || resized) {
    layout();
    dump_page(nullptr);
  }
  parts_changed = false;
  const uint64_t t2 = debug ? SDL_GetTicksNS() : 0;
  tick_motions();
  // PORTH_REPAINT_WHOLE=1 paints the whole page, as before; PORTH_REPAINT_CHECK=1 paints it whole after each partial
  // paint too, and says where the two differ
  static const bool paint_whole = getenv("PORTH_REPAINT_WHOLE") != nullptr, paint_check = getenv("PORTH_REPAINT_CHECK") != nullptr;
  if (!resized && !restyled && !paint_whole && paint_changed()) {
    // the canvases drawn on since, where they are, as a partial paint of animations does
    if (count > 0) repaint_canvases(canvases, count);
    if (paint_check) check_whole("changes");
  } else {
    forget_canvases();
    visible = paint();
  }
  forget_changes();
  if (debug) {
    // the parts' parsing, since the last update, with the collecting after it
    note_layout(patch_parse_ns - parsed + (t1 - t0), t2 - t1, SDL_GetTicksNS() - t2, 0);
    parsed = patch_parse_ns;
  }
  return visible ? 1 : 0;
}

// the frame's values of what animates or is in a transition: whether any changed, for the page to be painted again
int porth_html_tick(void) { return doc && tick_motions() ? 1 : 0; }

void porth_html_data(int id, const char *url) { data_urls[id] = url; }

struct porth_font_list *porth_font_list_of(const char *families, int weight, int italic) { return list_of(families, weight, italic != 0); }
struct plutovg_font_face *porth_font_list_face(struct porth_font_list *list, uint32_t codepoint) { return codepoint == ' ' ? list->first : face_for(*list, codepoint); }
int porth_font_list_ascii(const struct porth_font_list *list) { return list->ascii; }
void porth_font_faces(const char *css) { register_font_faces(css); }

int porth_html_decode_svg(const uint8_t *bytes, size_t size, int *w, int *h, unsigned char **rgba) {
  const std::string text((const char *)bytes, size);
  if (lower(text.substr(0, 1024)).find("<svg") == std::string::npos) return 0;
  std::vector<svg_noise> noises;
  std::string prepared = porth_svg_prepare(text, noises);
  NSVGimage *svg = nsvgParse(prepared.data(), "px", 96);
  if (!svg) return 0;
  const int iw = (int)std::ceil(svg->width), ih = (int)std::ceil(svg->height);
  unsigned char *out = iw > 0 && ih > 0 && (int64_t)iw * ih <= 64 * 1024 * 1024 ? (unsigned char *)std::malloc((size_t)iw * ih * 4) : nullptr;
  if (out) {
    NSVGrasterizer *r = nsvgCreateRasterizer();
    nsvgRasterize(r, svg, 0, 0, 1, out, iw, ih, iw * 4);
    nsvgDeleteRasterizer(r);
    *w = iw, *h = ih, *rgba = out;
  }
  nsvgDelete(svg);
  return out ? 1 : 0;
}

int porth_html_box(int id, double *out) {
  if (!doc) return 0;
  const auto found = numbered.find(id);
  if (found == numbered.end()) return 0;
  const auto ri = first_renderer(found->second);
  if (!ri) return 0;
  const litehtml::position box = page_box(found->second);
  const litehtml::margins &borders = ri->get_borders();
  out[0] = box.x, out[1] = box.y, out[2] = box.width, out[3] = box.height;
  out[4] = borders.left, out[5] = borders.top, out[6] = borders.right, out[7] = borders.bottom;
  // what it holds, with its padding: scrollWidth and scrollHeight (the boxes in it are placed from its content box)
  float right = 0, bottom = 0;
  for (const auto &child : ri->children()) {
    const auto place = child->src_el()->css().get_position();
    if (place == litehtml::element_position_fixed) continue;
    const litehtml::position &at = child->pos();
    right = std::max(right, (float)(at.x + at.width + child->get_paddings().right + child->get_borders().right + child->get_margins().right));
    bottom = std::max(bottom, (float)(at.y + at.height + child->get_paddings().bottom + child->get_borders().bottom + child->get_margins().bottom));
  }
  const litehtml::margins &pads = ri->get_paddings();
  out[8] = pads.left + right + pads.right, out[9] = pads.top + bottom + pads.bottom;
  return 1;
}

// an element scrolled to (x, y): what it holds is collected and laid out again by the next update
int porth_html_scroll(int id, double x, double y) {
  if (!doc) return 0;
  const auto found = numbered.find(id);
  if (found == numbered.end()) return 0;
  const auto was = scrolls.find(id);
  const scroll_offset now = { (float)x, (float)y }, before = was == scrolls.end() ? scroll_offset() : was->second;
  if (now.x == before.x && now.y == before.y) return 1;
  if (now.x == 0 && now.y == 0) scrolls.erase(id);
    else scrolls[id] = now;
  note_change(found->second);
  changed_roots.push_back(found->second);
  last_html.clear();
  parts_changed = true;
  return 1;
}

// what getComputedStyle answers from the layout, in CSS pixels: padding, margin and border widths (top, right, bottom,
// left each), the font size and line height, the width and height of the box box-sizing names, and its overflow
int porth_html_computed(int id, double *out) {
  if (!doc) return 0;
  const auto found = numbered.find(id);
  if (found == numbered.end()) return 0;
  const auto ri = first_renderer(found->second);
  if (!ri) return 0;
  const litehtml::margins &padding = ri->get_paddings(), &margin = ri->get_margins(), &border = ri->get_borders();
  const litehtml::margins *sides[] = { &padding, &margin, &border };
  for (int i = 0; i < 3; i++) {
    out[i * 4] = sides[i]->top, out[i * 4 + 1] = sides[i]->right, out[i * 4 + 2] = sides[i]->bottom, out[i * 4 + 3] = sides[i]->left;
  }
  const auto &css = found->second->css();
  const bool outer = css.get_box_sizing() == litehtml::box_sizing_border_box;
  const litehtml::position box = outer ? border_box(ri) : ri->get_placement();
  out[12] = css.get_font_size();
  out[13] = css.line_height().computed_value;
  out[14] = box.width, out[15] = box.height;
  // 0 visible, 1 hidden, 2 scroll, 3 auto
  const litehtml::overflow flow = css.get_overflow_y();
  out[16] = flow == litehtml::overflow_hidden ? 1 : flow == litehtml::overflow_scroll ? 2 : flow == litehtml::overflow_auto ? 3 : 0;
  return 1;
}

// how long a transition of the property (by its CSS name) on an element lasts, its delay with it, in seconds, or 0 when
// none of the element's own transitions covers it: porth moves only opacity and the transforms, but a page waits for
// transitionend whatever the property (lil-gui's folders, on height)
double porth_html_transition(int id, const char *property) {
  if (!doc) return 0;
  const auto found = numbered.find(id);
  if (found == numbered.end()) return 0;
  // as custom properties they inherit, which transitions do not: a value as the parent's is the parent's
  motion_values own = motion_values_at(found->second);
  const motion_values parent = motion_values_at(found->second->parent());
  for (int k = 0; k < motion_property_count; k++) if (own[k] == parent[k]) own[k].clear();
  double out = 0;
  // (the last that names it wins, as in CSS)
  for (const auto &spec : parse_transitions(own)) {
    if (spec.property == "all" || spec.property == property) out = spec.duration > 0 ? std::max(0.0, (double)spec.delay + spec.duration) : 0;
  }
  return out;
}

// the margin, in CSS pixels, that an element's and its descendants' shadows paint outside their boxes (a blur pads
// 3 deviations, half its length each), or a huge one when one of them is a canvas in the page, whose rectangle
// repaint_canvases keeps from the last whole paint
float paint_margin(const litehtml::element::ptr &el) {
  const char *tag = el->get_tagName();
  if (tag && std::strcmp(tag, "canvas") == 0) return 1e6f;
  float m = 2;
  for (const auto &s : el->css().get_box_shadows()) {
    if (!s.inset) m = std::max(m, std::fabs(s.x.val()) + std::fabs(s.y.val()) + std::fabs(s.spread.val()) + 1.5f * std::fabs(s.blur.val()) + 2);
  }
  if (const auto *f = (const html_font *)el->css().get_font()) {
    for (const auto &s : f->shadows) m = std::max(m, std::fabs(s.x) + std::fabs(s.y) + 1.5f * s.blur + 2);
  }
  for (const auto &child : el->children()) m = std::max(m, paint_margin(child));
  return m;
}

// where an element and all in it are drawn, with its matrix as it stands, in CSS pixels; false when that can't be
// told from its boxes alone (another transformed element in it, a canvas in it)
bool drawn_rect(const litehtml::element::ptr &el, plutovg_rect_t &out) {
  for (const auto &t : transform_boxes) {
    if (t.el == el) continue;
    for (auto e = t.el->parent(); e; e = e->parent()) if (e == el) return false;
  }
  const float margin = paint_margin(el);
  if (margin >= 1e6f) return false;
  const auto own = transform_index.find(el.get());
  litehtml::position laid;
  plutovg_matrix_t m = { 1, 0, 0, 1, 0, 0 };
  if (own != transform_index.end()) {
    laid = transform_boxes[own->second].bounds;
    m = transform_boxes[own->second].matrix;
  } else {
    const auto ri = first_renderer(el);
    if (!ri) return false;
    const litehtml::position box = border_box(ri);
    float x0 = box.x, y0 = box.y, x1 = box.x + box.width, y1 = box.y + box.height;
    subtree_bounds(ri, x0, y0, x1, y1);
    laid = litehtml::position(x0, y0, x1 - x0, y1 - y0);
    // display: none leaves an empty box at the page's corner, which would stretch the damage over the whole page
    if ((float)laid.width <= 0 && (float)laid.height <= 0 && el->css().get_box_shadows().empty()) {
      out = { 0, 0, 0, 0 };
      return true;
    }
    const int outer = transform_of(el);
    if (outer >= 0) m = transform_boxes[outer].matrix;
  }
  const plutovg_rect_t r = { (float)laid.x, (float)laid.y, (float)laid.width, (float)laid.height };
  plutovg_matrix_map_rect(&m, &r, &out);
  // the margin as the matrix scales it
  const float k = std::max(std::fabs(m.a) + std::fabs(m.c), std::fabs(m.b) + std::fabs(m.d)), pad = margin * std::max(k, 1.f);
  out.x -= pad, out.y -= pad, out.w += 2 * pad, out.h += 2 * pad;
  return true;
}

// a frame's animations painted again where they moved: each moved element where it was drawn and where it is drawn
// now, cleared and painted again, clipped to their union (in birds' flight, the pointer's 18-pixel flower turning made
// the whole page be painted every frame, 4.4 ms). False when the whole page must be painted
bool paint_moved() {
  if (repaint_all || motion_changed.empty() || !visible || !page->surface) return false;
  float ux0 = 1e9f, uy0 = 1e9f, ux1 = -1e9f, uy1 = -1e9f;
  const auto add = [&](const plutovg_rect_t &r) {
    ux0 = std::min(ux0, r.x), uy0 = std::min(uy0, r.y), ux1 = std::max(ux1, r.x + r.w), uy1 = std::max(uy1, r.y + r.h);
  };
  for (const auto &el : motion_changed) {
    plutovg_rect_t r;
    if (!drawn_rect(el, r)) return false;
    add(r);
  }
  // the matrices the moved transforms have now
  place_transforms();
  for (const auto &el : motion_changed) {
    plutovg_rect_t r;
    if (!drawn_rect(el, r)) return false;
    add(r);
  }
  const float s = page->scale;
  const int sw = plutovg_surface_get_width(page->surface), sh = plutovg_surface_get_height(page->surface);
  const int x0 = std::max(0, (int)std::floor(ux0 * s)), y0 = std::max(0, (int)std::floor(uy0 * s));
  const int x1 = std::min(sw, (int)std::ceil(ux1 * s)), y1 = std::min(sh, (int)std::ceil(uy1 * s));
  if (x1 <= x0 || y1 <= y0) return true;
  // most of the page: painted whole
  if ((int64_t)(x1 - x0) * (y1 - y0) * 2 > (int64_t)sw * sh) return false;
  const int stride = plutovg_surface_get_stride(page->surface);
  unsigned char *data = plutovg_surface_get_data(page->surface);
  for (int y = y0; y < y1; y++) std::memset(data + (size_t)y * stride + (size_t)x0 * 4, 0, (size_t)(x1 - x0) * 4);
  page->recording = false;
  plutovg_canvas_save(page->main);
  clip_rect(page->main, x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s);
  page->reset_opacity();
  page->reset_transforms();
  const litehtml::position drawn = draw_clip(litehtml::position(x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s));
  page->area_all = false;
  page->area = litehtml::position(x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s);
  doc->draw((litehtml::uint_ptr)page->main, 0, 0, &drawn);
  page->area_all = true;
  plutovg_canvas_restore(page->main);
  page->recording = true;
  mark_dirty(x0, y0, x1, y1);
  forget_canvases(x0, y0, x1, y1);
  return true;
}

int repaint_canvases(const int *canvases, int count);

// PORTH_REPAINT_CHECK=1: the page painted whole after a partial paint, and where the two differ said
void check_whole(const char *what) {
  const int w = plutovg_surface_get_width(page->surface), h = plutovg_surface_get_height(page->surface), stride = plutovg_surface_get_stride(page->surface);
  std::vector<unsigned char> part(plutovg_surface_get_data(page->surface), plutovg_surface_get_data(page->surface) + (size_t)stride * h);
  visible = paint();
  const unsigned char *full = plutovg_surface_get_data(page->surface);
  int count = 0, worst = 0, bx0 = w, by0 = h, bx1 = -1, by1 = -1;
  if (plutovg_surface_get_width(page->surface) == w && plutovg_surface_get_height(page->surface) == h) {
    for (int y = 0; y < h; y++) for (int x = 0; x < w * 4; x++) {
      const int d = std::abs((int)part[(size_t)y * stride + x] - (int)full[(size_t)y * stride + x]);
      if (d <= 1) continue;
      count++, worst = std::max(worst, d);
      bx0 = std::min(bx0, x / 4), by0 = std::min(by0, y), bx1 = std::max(bx1, x / 4), by1 = std::max(by1, y);
    }
  }
  static uint64_t checks = 0, bad = 0, last = 0;
  checks++;
  if (count > 0) {
    bad++;
    fprintf(stderr, "porth: a partial paint (%s) differs from the whole page's in %d channels (by up to %d) in %d,%d to %d,%d\n", what, count, worst, bx0, by0, bx1, by1);
  }
  const uint64_t now = SDL_GetTicksNS();
  if (now - last > 1000000000ull) {
    fprintf(stderr, "porth: partial paints checked %llu, %llu differed\n", (unsigned long long)checks, (unsigned long long)bad);
    last = now;
  }
}

// --- what changed, painted again alone: where each element was drawn is noted before the first part or style of a
// frame (its own boxes, its shadows, through its transforms), and compared after the page is laid out again. Painted
// again: where the elements made again or restyled were and are drawn, with all in them, and where any other element
// moved. Whole when a canvas moved (its rectangle is kept from a whole paint), when animations moved too, or when that
// is most of the page

// an element's own boxes where they are drawn, in CSS pixels, with its shadows; false when it has none
bool own_drawn(const litehtml::element::ptr &el, plutovg_rect_t &out) {
  const litehtml::position box = page_box(el);
  if ((float)box.width <= 0 && (float)box.height <= 0) return false;
  float m = 2;
  for (const auto &s : el->css().get_box_shadows()) {
    if (!s.inset) m = std::max(m, std::fabs(s.x.val()) + std::fabs(s.y.val()) + std::fabs(s.spread.val()) + 1.5f * std::fabs(s.blur.val()) + 2);
  }
  if (const auto *f = (const html_font *)el->css().get_font()) {
    for (const auto &s : f->shadows) m = std::max(m, std::fabs(s.x) + std::fabs(s.y) + 1.5f * s.blur + 2);
  }
  const plutovg_rect_t r = { (float)box.x - m, (float)box.y - m, (float)box.width + 2 * m, (float)box.height + 2 * m };
  const int t = transform_of(el);
  if (t >= 0) plutovg_matrix_map_rect(&transform_boxes[t].matrix, &r, &out);
  else out = r;
  return true;
}

struct drawn_element {
  const litehtml::element *el;
  plutovg_rect_t rect;
  bool canvas;
};
// by number, where each element was drawn before this frame's first change; the rectangles to paint again so far
std::unordered_map<int, drawn_element> drawn_before;
bool drawn_known = false, damage_all = false;
std::vector<plutovg_rect_t> damage;
std::vector<litehtml::element::ptr> damaged_roots;

void forget_changes() {
  drawn_before.clear();
  drawn_known = damage_all = false;
  damage.clear();
  damaged_roots.clear();
}

bool is_canvas(const litehtml::element::ptr &el) {
  const char *tag = el->get_tagName();
  return tag && std::strcmp(tag, "canvas") == 0;
}

void note_change(const litehtml::element::ptr &el) {
  if (damage_all) return;
  if (!visible || !page || !page->surface) {
    damage_all = true;
    return;
  }
  if (!drawn_known) {
    drawn_known = true;
    for (const auto &[id, e] : numbered) {
      drawn_element d{ e.get(), {}, is_canvas(e) };
      if (own_drawn(e, d.rect)) drawn_before.emplace(id, d);
    }
  }
  plutovg_rect_t r;
  if (!drawn_rect(el, r)) damage_all = true;
  else damage.push_back(r);
  damaged_roots.push_back(el);
}

bool paint_changed() {
  if (damage_all || !drawn_known || !motion_changed.empty() || !visible || !page->surface) return false;
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  const uint64_t t0 = debug ? SDL_GetTicksNS() : 0;
  for (const auto &el : damaged_roots) {
    plutovg_rect_t r;
    if (!drawn_rect(el, r)) return false;
    damage.push_back(r);
  }
  const auto differs = [](const plutovg_rect_t &a, const plutovg_rect_t &b) {
    return std::fabs(a.x - b.x) > 0.01f || std::fabs(a.y - b.y) > 0.01f || std::fabs(a.w - b.w) > 0.01f || std::fabs(a.h - b.h) > 0.01f;
  };
  size_t seen = 0;
  for (const auto &[id, e] : numbered) {
    plutovg_rect_t now;
    const bool drawn = own_drawn(e, now);
    const auto before = drawn_before.find(id);
    if (before != drawn_before.end() && before->second.el == e.get()) {
      seen++;
      if (drawn && !differs(now, before->second.rect)) continue;
      if (before->second.canvas) return false;
      damage.push_back(before->second.rect);
    } else if (before != drawn_before.end()) {
      // its number names another element now: where the old one was, too
      seen++;
      if (before->second.canvas) return false;
      damage.push_back(before->second.rect);
    }
    if (drawn) {
      if (is_canvas(e)) return false;
      damage.push_back(now);
    }
  }
  // those gone from the page
  if (seen < drawn_before.size()) {
    for (const auto &[id, d] : drawn_before) {
      const auto found = numbered.find(id);
      if (found != numbered.end()) continue;
      if (d.canvas) return false;
      damage.push_back(d.rect);
    }
  }
  float ux0 = 1e9f, uy0 = 1e9f, ux1 = -1e9f, uy1 = -1e9f;
  for (const auto &r : damage) if (r.w > 0 && r.h > 0) ux0 = std::min(ux0, r.x), uy0 = std::min(uy0, r.y), ux1 = std::max(ux1, r.x + r.w), uy1 = std::max(uy1, r.y + r.h);
  const float s = page->scale;
  const int sw = plutovg_surface_get_width(page->surface), sh = plutovg_surface_get_height(page->surface);
  const int x0 = std::max(0, (int)std::floor(ux0 * s)), y0 = std::max(0, (int)std::floor(uy0 * s));
  const int x1 = std::min(sw, (int)std::ceil(ux1 * s)), y1 = std::min(sh, (int)std::ceil(uy1 * s));
  if (x1 <= x0 || y1 <= y0) return true;
  // most of the page: painted whole
  if ((int64_t)(x1 - x0) * (y1 - y0) * 2 > (int64_t)sw * sh) return false;
  const int stride = plutovg_surface_get_stride(page->surface);
  unsigned char *data = plutovg_surface_get_data(page->surface);
  for (int y = y0; y < y1; y++) std::memset(data + (size_t)y * stride + (size_t)x0 * 4, 0, (size_t)(x1 - x0) * 4);
  page->recording = false;
  plutovg_canvas_save(page->main);
  clip_rect(page->main, x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s);
  page->reset_opacity();
  page->reset_transforms();
  const litehtml::position drawn = draw_clip(litehtml::position(x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s));
  page->area_all = false;
  page->area = litehtml::position(x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s);
  doc->draw((litehtml::uint_ptr)page->main, 0, 0, &drawn);
  page->area_all = true;
  plutovg_canvas_restore(page->main);
  page->recording = true;
  mark_dirty(x0, y0, x1, y1);
  forget_canvases(x0, y0, x1, y1);
  if (debug) {
    // PORTH_DEBUG: what painting a change alone costs, once a second
    static uint64_t last = 0, spent = 0, times = 0, area = 0;
    const uint64_t now = SDL_GetTicksNS();
    spent += now - t0;
    times++;
    area += (uint64_t)(x1 - x0) * (y1 - y0);
    if (now - last > 1000000000ull) {
      fprintf(stderr, "porth: changes painted alone %llu times, %.2f ms each, %.1f%% of the page each time\n", (unsigned long long)times, spent / 1e6 / times,
        100.0 * area / times / ((double)sw * sh));
      last = now;
      spent = times = area = 0;
    }
  }
  return true;
}

int porth_html_repaint(const int *canvases, int count) {
  if (!doc) return 0;
  // PORTH_REPAINT_WHOLE=1 paints the whole page for every animation frame, as before; PORTH_REPAINT_CHECK=1 paints it
  // whole after each partial paint too, and says where the two differ
  static const bool whole = getenv("PORTH_REPAINT_WHOLE") != nullptr, check = getenv("PORTH_REPAINT_CHECK") != nullptr;
  const bool partial = !whole && paint_moved();
  if (!partial) {
    forget_canvases();
    visible = paint();
  }
  // a whole paint draws the canvases as they are; a partial one, where they are, if they were drawn on
  else if (count > 0) repaint_canvases(canvases, count);
  if (partial && check) check_whole("animations");
  motion_changed.clear();
  repaint_all = false;
  return visible ? 1 : 0;
}

// --- each canvas's square as it is under the canvas and over it, kept while the page there stays as it is: a canvas
// drawn on each frame (birds' minimap) is then its pixels between the two, not the page painted again around it

// the square of a canvas painted with only the part under it (1) or over it (2), into its rows of pixels
bool paint_part(int id, int part, int x0, int y0, int x1, int y1, std::vector<uint32_t> &out) {
  const float s = page->scale;
  const int stride = plutovg_surface_get_stride(page->surface);
  unsigned char *data = plutovg_surface_get_data(page->surface);
  for (int y = y0; y < y1; y++) std::memset(data + (size_t)y * stride + (size_t)x0 * 4, 0, (size_t)(x1 - x0) * 4);
  plutovg_canvas_save(page->main);
  clip_rect(page->main, x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s);
  page->reset_opacity();
  page->reset_transforms();
  const litehtml::position drawn = draw_clip(litehtml::position(x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s));
  page->area_all = false;
  page->area = litehtml::position(x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s);
  page->split_canvas = id;
  page->split_part = part;
  page->split_passed = page->split_other = false;
  doc->draw((litehtml::uint_ptr)page->main, 0, 0, &drawn);
  page->split_part = 0;
  page->area_all = true;
  plutovg_canvas_restore(page->main);
  const int w = x1 - x0;
  out.resize((size_t)w * (y1 - y0));
  for (int y = y0; y < y1; y++) std::memcpy(&out[(size_t)(y - y0) * w], data + (size_t)y * stride + (size_t)x0 * 4, (size_t)w * 4);
  return page->split_passed && !page->split_other;
}

// a canvas's square from what is kept: under it, the canvas drawn again with its pixels now, over it
void compose_canvas(const canvas_cache &cache, plutovg_surface_t *px) {
  const int stride = plutovg_surface_get_stride(page->surface), w = cache.x1 - cache.x0;
  unsigned char *data = plutovg_surface_get_data(page->surface);
  for (int y = cache.y0; y < cache.y1; y++) std::memcpy(data + (size_t)y * stride + (size_t)cache.x0 * 4, &cache.under[(size_t)(y - cache.y0) * w], (size_t)w * 4);
  if (cache.draw.drawn && px) {
    const float s = page->scale;
    plutovg_canvas_save(page->main);
    clip_rect(page->main, cache.x0 / s, cache.y0 / s, w / s, (cache.y1 - cache.y0) / s);
    page->split_draw = cache.draw;
    page->replay_canvas(px);
    plutovg_canvas_restore(page->main);
  }
  // premultiplied: over + under * (1 - over's alpha), in plutovg's arithmetic (its BYTE_MUL). Within a rounding step of
  // drawing what is over the canvas onto it, which composes each element in turn
  const auto byte_mul = [](uint32_t x, uint32_t a) {
    uint32_t lo = (x & 0xff00ff) * a;
    lo = ((lo + ((lo >> 8) & 0xff00ff) + 0x800080) >> 8) & 0xff00ff;
    uint32_t hi = ((x >> 8) & 0xff00ff) * a;
    hi = (hi + ((hi >> 8) & 0xff00ff) + 0x800080) & 0xff00ff00;
    return hi | lo;
  };
  for (int y = cache.y0; y < cache.y1; y++) {
    uint32_t *row = (uint32_t *)(data + (size_t)y * stride) + cache.x0;
    const uint32_t *top = &cache.over[(size_t)(y - cache.y0) * w];
    for (int x = 0; x < w; x++) {
      const uint32_t o = top[x], a = o >> 24;
      if (a == 0) continue;
      if (a == 255) {
        row[x] = o;
        continue;
      }
      row[x] = o + byte_mul(row[x], 255 - a);
    }
  }
}

// plutovg's BYTE_MUL: each byte of x times a / 255, rounded
static inline uint32_t byte_mul(uint32_t x, uint32_t a) {
  uint32_t lo = (x & 0xff00ff) * a;
  lo = ((lo + ((lo >> 8) & 0xff00ff) + 0x800080) >> 8) & 0xff00ff;
  uint32_t hi = ((x >> 8) & 0xff00ff) * a;
  hi = (hi + ((hi >> 8) & 0xff00ff) + 0x800080) & 0xff00ff00;
  return hi | lo;
}

// a canvas's square from its plan: each pixel what compose_canvas makes it, without plutovg drawing the canvas. Into
// rows of `across` pixels starting at out
void compose_plan(const canvas_cache &cache, plutovg_surface_t *px, uint32_t *out, size_t across) {
  const int w = cache.x1 - cache.x0, h = cache.y1 - cache.y0;
  const uint32_t *src = (const uint32_t *)plutovg_surface_get_data(px);
  const int32_t *from = cache.from.data();
  const uint8_t *shows = cache.shows.data();
  for (int y = 0; y < h; y++) {
    uint32_t *row = out + (size_t)y * across;
    const size_t base = (size_t)y * w;
    const uint32_t *under = &cache.under[base], *over = &cache.over[base];
    for (uint32_t r = cache.row_runs[y]; r < cache.row_runs[y + 1]; r++) {
      const canvas_cache::run &run = cache.runs[r];
      if (run.kind == 1) {
        for (int x = run.x0; x < run.x1; x++) {
          const uint32_t c = src[from[base + x]];
          row[x] = c >= 0xff000000u ? c : c == 0 ? under[x] : c + byte_mul(under[x], 255 - (c >> 24));
        }
        continue;
      }
      for (int x = run.x0; x < run.x1; x++) {
        uint32_t d = under[x];
        const int32_t f = from[base + x];
        if (f >= 0) {
          uint32_t c = src[f];
          const uint32_t part = shows[base + x];
          if (part != 255) c = byte_mul(c, part);
          if (c >= 0xff000000u) d = c;
          else if (c != 0) d = c + byte_mul(d, 255 - (c >> 24));
        }
        const uint32_t o = over[x], a = o >> 24;
        if (a == 255) d = o;
        else if (a != 0) d = o + byte_mul(d, 255 - a);
        row[x] = d;
      }
    }
  }
}

// into the page's own pixels
void compose_planned(const canvas_cache &cache, plutovg_surface_t *px) {
  const int stride = plutovg_surface_get_stride(page->surface);
  compose_plan(cache, px, (uint32_t *)(plutovg_surface_get_data(page->surface) + (size_t)cache.y0 * stride) + cache.x0, (size_t)stride / 4);
}

// The same on the canvas thread, in its turn after the frame's drawing on the canvas, into pixels that go from there
// to the overlay's texture (porth_overlay_part). Composed on the page's thread, a canvas drawn on each frame has that
// thread wait for the canvas thread's drawing, read the canvas's pixels from the other core's cache, write the
// square into the page's and copy it for the upload: birds' minimap, 188 pixels square in the benchmark's window,
// was half a megabyte through the page's thread's cache each frame, beside the game's own data. The page's own
// pixels stay as they were (the cache's `behind`) until something else needs them (settle_canvases).
struct canvas_part { const canvas_cache *cache; int id; };
void compose_part(void *p) {
  const canvas_part *part = (const canvas_part *)p;
  const canvas_cache &cache = *part->cache;
  const int w = cache.x1 - cache.x0, h = cache.y1 - cache.y0;
  plutovg_surface_t *px = porth_canvas_surface_queued(part->id);
  uint32_t *out = nullptr;
  if (px && plutovg_surface_get_width(px) == cache.draw.iw && plutovg_surface_get_height(px) == cache.draw.ih) out = (uint32_t *)malloc((size_t)w * h * 4);
  if (out) compose_plan(cache, px, out, (size_t)w);
  porth_overlay_part((unsigned char *)out, cache.x0, cache.y0, w, h);
}
// set while a square is composed into the page's own pixels whatever else could be done
bool compose_here = false;
uint64_t composed_apart = 0;

// A canvas drawn on each frame is composed each frame, and plutovg drawing it (its path made into spans, each pixel's
// place in the canvas worked out, each span blended) is most of that: birds' minimap, 236 pixels square, 0.16 ms a
// frame. What stays the same from frame to frame is worked out once: which canvas pixel each pixel of the square
// shows, and how much of it. plutovg is asked: it draws the canvas with other pixels in it, white ones (what arrives
// is how much shows), then ones that say where they are, three bits of the place a drawing, one in each colour
// channel (a channel that arrives at all had its bit set, however little of the pixel shows). So the plan is
// plutovg's own, whatever the transform, the clips and the corners, and it is tried against plutovg's drawing of the
// canvas as it is now before it is used.
bool plan_canvas(canvas_cache &cache, plutovg_surface_t *px) {
  const int iw = cache.draw.iw, ih = cache.draw.ih, w = cache.x1 - cache.x0, h = cache.y1 - cache.y0;
  if (!cache.draw.drawn || !px || iw <= 0 || ih <= 0 || (int64_t)iw * ih > (1 << 20) || (int64_t)w * h > (1 << 20)) return false;
  plutovg_surface_t *probe = plutovg_surface_create(iw, ih);
  if (!probe) return false;
  const int pstride = plutovg_surface_get_stride(probe) / 4;
  if (pstride != plutovg_surface_get_stride(px) / 4) {
    plutovg_surface_destroy(probe);
    return false;
  }
  uint32_t *pd = (uint32_t *)plutovg_surface_get_data(probe);
  const int stride = plutovg_surface_get_stride(page->surface);
  unsigned char *data = plutovg_surface_get_data(page->surface);
  const float s = page->scale;
  const auto draw = [&](plutovg_surface_t *pixels) {
    for (int y = cache.y0; y < cache.y1; y++) std::memset(data + (size_t)y * stride + (size_t)cache.x0 * 4, 0, (size_t)w * 4);
    plutovg_canvas_save(page->main);
    clip_rect(page->main, cache.x0 / s, cache.y0 / s, w / s, h / s);
    page->split_draw = cache.draw;
    page->replay_canvas(pixels);
    plutovg_canvas_restore(page->main);
  };
  const auto drawn = [&](int x, int y) { return ((const uint32_t *)(data + (size_t)(cache.y0 + y) * stride))[cache.x0 + x]; };
  cache.from.assign((size_t)w * h, 0);
  cache.shows.assign((size_t)w * h, 0);
  for (int i = 0; i < pstride * ih; i++) pd[i] = 0xffffffffu;
  draw(probe);
  for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) cache.shows[(size_t)y * w + x] = (uint8_t)(drawn(x, y) >> 24);
  int bits = 0;
  while ((1 << bits) < pstride * ih) bits++;
  for (int b = 0; b < bits; b += 3) {
    for (int i = 0; i < pstride * ih; i++)
      pd[i] = 0xff000000u | ((i >> b) & 1 ? 0xff0000u : 0) | ((i >> (b + 1)) & 1 ? 0xff00u : 0) | ((i >> (b + 2)) & 1 ? 0xffu : 0);
    draw(probe);
    for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
      const uint32_t c = drawn(x, y);
      cache.from[(size_t)y * w + x] |= (c & 0xff0000u ? 1 << b : 0) | (c & 0xff00u ? 1 << (b + 1) : 0) | (c & 0xffu ? 1 << (b + 2) : 0);
    }
  }
  plutovg_surface_destroy(probe);
  cache.runs.clear();
  cache.row_runs.assign((size_t)h + 1, 0);
  for (int y = 0; y < h; y++) {
    cache.row_runs[y] = (uint32_t)cache.runs.size();
    for (int x = 0; x < w; x++) {
      const size_t i = (size_t)y * w + x;
      if (cache.shows[i] == 0 || cache.from[i] >= pstride * ih) cache.from[i] = -1;
      const int kind = cache.from[i] >= 0 && cache.shows[i] == 255 && (cache.over[i] >> 24) == 0 ? 1 : 2;
      if (x > 0 && cache.runs.back().kind == kind) cache.runs.back().x1 = x + 1;
        else cache.runs.push_back({ x, x + 1, kind });
    }
  }
  cache.row_runs[h] = (uint32_t)cache.runs.size();
  // the plan against plutovg, on the canvas as it is now
  draw(px);
  std::vector<uint32_t> real((size_t)w * h), none((size_t)w * h, 0);
  for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) real[(size_t)y * w + x] = drawn(x, y);
  canvas_cache alone;
  alone.x0 = cache.x0, alone.y0 = cache.y0, alone.x1 = cache.x1, alone.y1 = cache.y1;
  alone.under = none, alone.over = none;
  alone.from = cache.from, alone.shows = cache.shows;
  alone.row_runs.assign((size_t)h + 1, 0);
  for (int y = 0; y < h; y++) {
    alone.row_runs[y] = (uint32_t)alone.runs.size();
    alone.runs.push_back({ 0, w, 2 });
  }
  alone.row_runs[h] = (uint32_t)alone.runs.size();
  compose_planned(alone, px);
  size_t off = 0;
  for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) if (drawn(x, y) != real[(size_t)y * w + x]) off++;
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  if (debug) fprintf(stderr, "porth: canvas square %d x %d planned: %zu runs, %zu of its pixels not as plutovg draws them%s\n", w, h, cache.runs.size(), off, off ? " (plan not used)" : "");
  return off == 0;
}

int repaint_canvases(const int *canvases, int count) {
  if (!doc || !visible || page->canvas_rects.empty() || count <= 0) return 0;
  static const bool debug = getenv("PORTH_DEBUG") != nullptr;
  const uint64_t t0 = debug ? SDL_GetTicksNS() : 0;
  page->recording = false;
  const int sw = plutovg_surface_get_width(page->surface), sh = plutovg_surface_get_height(page->surface);
  const int stride = plutovg_surface_get_stride(page->surface);
  unsigned char *data = plutovg_surface_get_data(page->surface);
  // each canvas drawn on, its rectangle cleared and drawn again on its own, everything in it (what is over the canvas,
  // and what it shows through): not the others, nor all that lies between them, which a pass over their union drew
  // (in birds, five canvases and the HUD's shadowed text around them, 3.6 ms a frame for the one map that changed)
  const float s = page->scale;
  bool any = false;
  for (const auto &[id, r] : page->canvas_rects) {
    if (std::find(canvases, canvases + count, id) == canvases + count) continue;
    const float rx = r.x, ry = r.y, rw = r.width, rh = r.height;
    const int x0 = std::max(0, (int)std::floor(rx * s)), y0 = std::max(0, (int)std::floor(ry * s));
    const int x1 = std::min(sw, (int)std::ceil((rx + rw) * s)), y1 = std::min(sh, (int)std::ceil((ry + rh) * s));
    if (x1 <= x0 || y1 <= y0) continue;
    // PORTH_CANVAS_WHOLE=1 paints the square again each time, as before
    static const bool whole = getenv("PORTH_CANVAS_WHOLE") != nullptr;
    canvas_cache &cache = canvas_caches[id];
    // PORTH_CANVAS_COMPOSE_THREAD=0 composes every square here, on the page's thread, as before. A square with a plan,
    // where the page and the canvas's size are as the plan found them, is composed on the canvas thread: nothing of
    // the cache changes while a job there may read it (what changes it below comes after porth_canvas_surface, which
    // waits for the canvas thread)
    static const bool apart = (!getenv("PORTH_CANVAS_COMPOSE_THREAD") || atoi(getenv("PORTH_CANVAS_COMPOSE_THREAD")) != 0) && !getenv("PORTH_REPAINT_CHECK");
    // PORTH_AB=canvas-compose: one run both ways (porth.c)
    static const bool ab_apart = porth_ab_is("canvas-compose") != 0;
    int cw = 0, ch = 0;
    if (apart && !(ab_apart && porth_ab_off) && !compose_here && !whole && cache.kept && cache.planned && cache.x0 == x0 && cache.y0 == y0 && cache.x1 == x1 && cache.y1 == y1 &&
        porth_canvas_queued_size(id, &cw, &ch) && cw == cache.draw.iw && ch == cache.draw.ih && porth_overlay_part_expect(x0, y0, x1 - x0, y1 - y0)) {
      const canvas_part part = { &cache, id };
      porth_canvas_post(compose_part, &part, sizeof part);
      cache.behind = true;
      composed_apart++;
      any = true;
      continue;
    }
    plutovg_surface_t *px = porth_canvas_surface(id);
    const bool fits = cache.kept && cache.x0 == x0 && cache.y0 == y0 && cache.x1 == x1 && cache.y1 == y1 &&
      (!cache.draw.drawn || (px && plutovg_surface_get_width(px) == cache.draw.iw && plutovg_surface_get_height(px) == cache.draw.ih));
    if (!fits && !whole) {
      // what is under it and what is over it, painted once: kept unless another canvas is drawn there too
      cache.x0 = x0, cache.y0 = y0, cache.x1 = x1, cache.y1 = y1;
      cache.kept = paint_part(id, 1, x0, y0, x1, y1, cache.under);
      cache.draw = page->split_draw;
      cache.kept = paint_part(id, 2, x0, y0, x1, y1, cache.over) && cache.kept;
      cache.planned = cache.unplannable = false;
      cache.composed = 0;
    }
    // PORTH_CANVAS_PLAN=0 has plutovg draw the canvas each time, as before
    static const bool plans = !getenv("PORTH_CANVAS_PLAN") || atoi(getenv("PORTH_CANVAS_PLAN")) != 0;
    if (cache.kept && !whole && plans && px && !cache.planned && !cache.unplannable && ++cache.composed > 4) {
      cache.planned = plan_canvas(cache, px);
      cache.unplannable = !cache.planned;
    }
    if (cache.kept && !whole && cache.planned && px) compose_planned(cache, px);
    else if (cache.kept && !whole) compose_canvas(cache, px);
    else {
      for (int y = y0; y < y1; y++) std::memset(data + (size_t)y * stride + (size_t)x0 * 4, 0, (size_t)(x1 - x0) * 4);
      plutovg_canvas_save(page->main);
      clip_rect(page->main, x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s);
      page->reset_opacity();
      page->reset_transforms();
      const litehtml::position drawn = draw_clip(litehtml::position(x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s));
      page->area_all = false;
      page->area = litehtml::position(x0 / s, y0 / s, (x1 - x0) / s, (y1 - y0) / s);
      doc->draw((litehtml::uint_ptr)page->main, 0, 0, &drawn);
      page->area_all = true;
      plutovg_canvas_restore(page->main);
    }
    mark_dirty(x0, y0, x1, y1);
    any = true;
    if (debug) {
      static uint64_t noted = 0;
      if (t0 - noted > 1000000000ull) {
        fprintf(stderr, "porth: canvas %d painted again at %d,%d, %d x %d device pixels\n", id, x0, y0, x1 - x0, y1 - y0);
        noted = t0;
      }
    }
  }
  page->recording = true;
  if (!any) return 0;
  if (debug) {
    // PORTH_DEBUG: what painting the canvases in the page again costs, once a second
    static uint64_t last = 0, spent = 0, times = 0, painted = 0;
    const uint64_t now = SDL_GetTicksNS();
    spent += now - t0;
    times++;
    painted += (uint64_t)count;
    if (now - last > 1000000000ull) {
      fprintf(stderr, "porth: canvases in the page painted again %llu times, %.2f ms each (%.1f of the %zu each time), %llu squares composed on the canvas thread\n", (unsigned long long)times, spent / 1e6 / times, (double)painted / times, page->canvas_rects.size(), (unsigned long long)composed_apart);
      last = now;
      spent = times = painted = 0;
      composed_apart = 0;
    }
  }
  return 1;
}

int porth_html_repaint_canvases(const int *canvases, int count) {
  static const bool check = getenv("PORTH_REPAINT_CHECK") != nullptr;
  if (!repaint_canvases(canvases, count)) return 0;
  if (check) check_whole("canvases");
  return 1;
}

// Before a part of the page is uploaded from its own pixels: a canvas's square composed on the canvas thread since
// (the pixels here are behind) that the part reaches into is composed here, whole. The part grows by the square,
// so the others are looked at again
static void settle_canvases() {
  for (bool again = true; again && dirty_w > 0 && dirty_h > 0;) {
    again = false;
    for (auto &[id, cache] : canvas_caches) {
      if (!cache.behind || !(cache.x0 < dirty_x + dirty_w && dirty_x < cache.x1 && cache.y0 < dirty_y + dirty_h && dirty_y < cache.y1)) continue;
      cache.behind = false;
      const int one = id;
      compose_here = true;
      repaint_canvases(&one, 1);
      compose_here = false;
      again = true;
      break;
    }
  }
}

int porth_html_dirty(int *x, int *y, int *w, int *h) {
  settle_canvases();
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
// transparent, would otherwise take every click from the canvas under it
static bool solid(const litehtml::element::ptr &el) {
  const auto &css = el->css();
  // the window's canvas (a hole in the overlay) takes the pointer where it is, as in a browser: what is painted under
  // it, the page's background, does not
  if (const char *src = el->get_attr("src")) {
    if (std::strcmp(src, "porth-window") == 0) return true;
  }
  if (!css.get_bg().is_empty() || !css.get_box_shadows().empty()) return true;
  const std::string tag = lower(el->get_tagName() ? el->get_tagName() : "");
  if (tag == "button" || tag == "a" || tag == "input" || tag == "select" || tag == "textarea" || tag == "label" || tag == "img" || tag == "canvas" || tag == "svg") return true;
  const std::string &cur = css.get_cursor();
  return !cur.empty() && cur != "auto" && cur != "default";
}

// whether an element may take the pointer at all: 0 not (inside an inert element, pointer-events: none, disabled), 2
// wherever it is (the page gave it pointer-events: auto), 1 otherwise. At opacity 0 it still does, as in a browser:
// lil-gui lays a transparent <select> over the box that shows its option
static int pointer_reach(const litehtml::element::ptr &el) {
  for (auto e = el; e; e = e->parent()) {
    if (e->get_attr("inert")) return 0;
  }
  // pointer-events: none (renamed, and inherited as it is in CSS)
  static const litehtml::string_id pointer_key = litehtml::_id("--porth-pointer-events");
  if (auto tag = std::dynamic_pointer_cast<litehtml::html_tag>(el)) {
    litehtml::css_token_vector tokens;
    if (tag->get_custom_property(pointer_key, tokens)) {
      const std::string events = lower(trim(resolve_vars(tag.get(), litehtml::get_repr(tokens, 0, -1, true))));
      if (events == "none") return 0;
      // a page that says auto means it: taken there whether or not anything is painted (the gaps of a panel)
      if (events == "auto" && !el->get_attr("disabled")) return 2;
    }
  }
  return el->get_attr("disabled") ? 0 : 1;
}

// whether an element takes the pointer: it may, and it paints there, is there to be pressed, or is in what the page
// gave pointer-events: auto
static bool takes_pointer(const litehtml::element::ptr &el) {
  const int reach = pointer_reach(el);
  return reach == 2 || (reach == 1 && solid(el));
}

// the topmost element at a point that takes the pointer, looking past those over it that do not (a transparent layer,
// a hidden step of a menu), not merely the topmost box; and the point in its own coordinates, where litehtml laid it
// out. Through transforms: the elements in each transformed one first (the last in the page first, as it is over
// those before), the point taken back through its matrix, then the rest of the page. A transformed element is taken to
// be over whatever is not transformed
// within: only what that element holds, whether or not it paints (see find_hit)
// the scrolled elements' offsets given to litehtml for as long as it lives, which hit tests through them: the point
// stays the window's and litehtml clips it by each scrolled box where that is, not where its content was laid out (a
// point mapped back through the scroll was outside the box, for every row scrolled into it). Painting moves what is
// scrolled by transform boxes (collect_box), and sees no offset
struct litehtml_scrolled {
  std::vector<std::pair<std::shared_ptr<litehtml::render_item>, litehtml::pixel_t>> undo_x, undo_y;
  std::unordered_set<const litehtml::element *> taken;
  litehtml_scrolled() {
    for (const auto &[id, offset] : scrolls) {
      const auto found = numbered.find(id);
      if (found == numbered.end()) continue;
      const auto ri = first_renderer(found->second);
      if (!ri) continue;
      const pixel_t dx = ri->h_scroll(pixel_t(offset.x)), dy = ri->v_scroll(pixel_t(offset.y));
      undo_x.push_back({ ri, dx });
      undo_y.push_back({ ri, dy });
      // (one litehtml cannot scroll as far, an overflow: hidden one, stays with its transform boxes)
      if (std::fabs(float(dx) - offset.x) < 0.5f && std::fabs(float(dy) - offset.y) < 0.5f) taken.insert(found->second.get());
    }
  }
  ~litehtml_scrolled() {
    for (auto &[ri, d] : undo_x) ri->h_scroll(-d);
    for (auto &[ri, d] : undo_y) ri->v_scroll(-d);
  }
  litehtml_scrolled(const litehtml_scrolled &) = delete;
  litehtml_scrolled &operator=(const litehtml_scrolled &) = delete;
};

// as transform_of, past the transform boxes that only scroll what litehtml scrolls itself
static int moved_by(const litehtml_scrolled &scrolled, litehtml::element::ptr el) {
  if (transform_index.empty()) return -1;
  for (auto e = el; e; e = e->parent()) {
    const auto it = transform_index.find(e.get());
    if (it == transform_index.end()) continue;
    const auto &t = transform_boxes[it->second];
    const auto parent = e->parent();
    if (t.scroll_only && parent && scrolled.taken.count(parent.get())) continue;
    return it->second;
  }
  return -1;
}

static litehtml::element::ptr find_hit_in(const litehtml::element::ptr &within, float x, float y, float &lx, float &ly) {
  auto root = doc->root_render();
  lx = x;
  ly = y;
  if (!root) return nullptr;
  const auto takes = [&within](const litehtml::element::ptr &el) {
    if (!within) return takes_pointer(el);
    for (auto e = el->parent(); e; e = e->parent()) {
      if (e == within) return pointer_reach(el) != 0;
    }
    return false;
  };
  // which boxes litehtml scrolls is known before any is: the transform pass maps the point back through its matrix,
  // scroll and all, so it runs with no offset given to litehtml
  std::unordered_set<int> scroll_boxes;
  {
    litehtml_scrolled scrolled;
    for (int i = 0; i < (int)transform_boxes.size(); i++) {
      const auto &t = transform_boxes[i];
      const auto parent = t.el ? t.el->parent() : nullptr;
      if (t.scroll_only && parent && scrolled.taken.count(parent.get())) scroll_boxes.insert(i);
    }
  }
  for (int i = (int)transform_boxes.size() - 1; i >= 0; i--) {
    const auto &t = transform_boxes[i];
    plutovg_matrix_t inverse;
    if (!t.painted || scroll_boxes.count(i) || !plutovg_matrix_invert(&t.matrix, &inverse)) continue;
    float qx, qy;
    plutovg_matrix_map(&inverse, x, y, &qx, &qy);
    const pixel_t px(qx), py(qy);
    auto hit = root->get_element_by_point(px, py, px, py, px, py, [i, &takes](const std::shared_ptr<litehtml::render_item> &ri) {
      return ri->src_el() && transform_of(ri->src_el()) == i && takes(ri->src_el());
    });
    if (hit) {
      lx = qx;
      ly = qy;
      return hit;
    }
  }
  litehtml_scrolled scrolled;
  const pixel_t px(x), py(y);
  return root->get_element_by_point(px, py, px, py, px, py, [&takes, &scrolled](const std::shared_ptr<litehtml::render_item> &ri) {
    return ri->src_el() && moved_by(scrolled, ri->src_el()) < 0 && takes(ri->src_el());
  });
}

// Then the innermost box it holds at the point, painting or not, as a browser's target is: the gap between a
// scrolling panel's rows is in the panel, and the wheel scrolls it there
litehtml::element::ptr find_hit(float x, float y, float &lx, float &ly) {
  auto hit = find_hit_in(nullptr, x, y, lx, ly);
  if (!hit) return hit;
  float ix, iy;
  if (auto inner = find_hit_in(hit, x, y, ix, iy)) {
    lx = ix;
    ly = iy;
    return inner;
  }
  return hit;
}

int porth_html_hit(double x, double y, int *repaint) {
  *repaint = 0;
  if (!doc || !visible) return 0;
  float lx, ly;
  litehtml::element::ptr hit = find_hit((float)x, (float)y, lx, ly);
  // :hover where the element is: litehtml, which knows no transforms, is told the point in its own coordinates
  const pixel_t hx(lx), hy(ly);
  bool over;
  {
    // a point the window's, not one mapped through a transform: litehtml finds it through the scrolled boxes itself
    std::optional<litehtml_scrolled> scrolled;
    if (lx == (float)x && ly == (float)y) scrolled.emplace();
    over = doc->on_mouse_over(hx, hy, hx, hy, [](const litehtml::position &) {});
  }
  if (over) {
    *repaint = 1;
    restyle();
    hit = find_hit((float)x, (float)y, lx, ly);
  }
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

const char *porth_html_cursor(void) { return page ? page->cursor.c_str() : ""; }

}
