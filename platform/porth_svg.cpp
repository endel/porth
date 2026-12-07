// SVG filters nanosvg does not draw. A page's SVG images use them for texture: a noise of feTurbulence, coloured by
// feColorMatrix, as a paper's grain (a tile drawn once and repeated), or a turbulence that roughens a shape's edge
// (feDisplacementMap). nanosvg draws a filtered element as if it had no filter: the grain's rectangle black, over all.
//
// Here a filter that only makes noise is painted as SVG 1.1 defines feTurbulence (its reference code, below), in
// linearRGB as filters work, through the colour matrix; any other filter is dropped, its element drawn unfiltered.
#include "porth_svg.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <map>

namespace {

std::string lower(std::string s) {
  for (auto &c : s) c = (char)std::tolower((unsigned char)c);
  return s;
}

// an attribute's value in a tag's text, or "" (and found false)
std::string attribute(const std::string &tag, const char *name, bool *found = nullptr) {
  const std::string text = lower(tag), key = lower(name);
  for (size_t at = 0; (at = text.find(key, at)) != std::string::npos; at += key.size()) {
    if (at > 0 && !std::isspace((unsigned char)text[at - 1])) continue;
    size_t eq = at + key.size();
    while (eq < text.size() && std::isspace((unsigned char)text[eq])) eq++;
    if (eq >= text.size() || text[eq] != '=') continue;
    size_t open = eq + 1;
    while (open < text.size() && std::isspace((unsigned char)text[open])) open++;
    if (open >= text.size()) break;
    const char quote = tag[open];
    if (quote != '"' && quote != '\'') continue;
    const size_t close = tag.find(quote, open + 1);
    if (close == std::string::npos) break;
    if (found) *found = true;
    return tag.substr(open + 1, close - open - 1);
  }
  if (found) *found = false;
  return "";
}

std::vector<float> numbers(const std::string &text) {
  std::vector<float> out;
  const char *s = text.c_str();
  while (*s) {
    while (*s && (std::isspace((unsigned char)*s) || *s == ',')) s++;
    if (!*s) break;
    char *end = nullptr;
    const float v = std::strtof(s, &end);
    if (end == s) break;
    out.push_back(v);
    s = end;
  }
  return out;
}

// --- feTurbulence, as SVG 1.1 gives it (https://www.w3.org/TR/SVG11/filters.html#feTurbulenceElement)

constexpr int BSize = 0x100, BM = 0xff, PerlinN = 0x1000;

struct turbulence {
  int lattice[BSize + BSize + 2];
  double gradient[4][BSize + BSize + 2][2];

  static long random(long seed) {
    const long m = 2147483647, a = 16807, q = 127773, r = 2836;
    long result = a * (seed % q) - r * (seed / q);
    if (result <= 0) result += m;
    return result;
  }

  explicit turbulence(long seed) {
    const long m = 2147483647;
    if (seed <= 0) seed = -(seed % (m - 1)) + 1;
    if (seed > m - 1) seed = m - 1;
    int i, j, k;
    for (k = 0; k < 4; k++) {
      for (i = 0; i < BSize; i++) {
        lattice[i] = i;
        for (j = 0; j < 2; j++) gradient[k][i][j] = (double)(((seed = random(seed)) % (BSize + BSize)) - BSize) / BSize;
        const double s = std::sqrt(gradient[k][i][0] * gradient[k][i][0] + gradient[k][i][1] * gradient[k][i][1]);
        if (s > 0) {
          gradient[k][i][0] /= s;
          gradient[k][i][1] /= s;
        }
      }
    }
    while (--i) {
      k = lattice[i];
      lattice[i] = lattice[j = (seed = random(seed)) % BSize];
      lattice[j] = k;
    }
    for (i = 0; i < BSize + 2; i++) {
      lattice[BSize + i] = lattice[i];
      for (k = 0; k < 4; k++)
        for (j = 0; j < 2; j++) gradient[k][BSize + i][j] = gradient[k][i][j];
    }
  }

  struct stitch_info {
    int width, height, wrap_x, wrap_y;
  };

  double noise2(int channel, double x, double y, const stitch_info *stitch) const {
    const auto s_curve = [](double t) { return t * t * (3. - 2. * t); };
    const auto lerp = [](double t, double a, double b) { return a + t * (b - a); };
    double t = x + PerlinN;
    int bx0 = ((int)t) & BM, bx1 = (bx0 + 1) & BM;
    const double rx0 = t - (int)t, rx1 = rx0 - 1.0;
    t = y + PerlinN;
    int by0 = ((int)t) & BM, by1 = (by0 + 1) & BM;
    const double ry0 = t - (int)t, ry1 = ry0 - 1.0;
    if (stitch) {
      if (bx0 >= stitch->wrap_x) bx0 -= stitch->width;
      if (bx1 >= stitch->wrap_x) bx1 -= stitch->width;
      if (by0 >= stitch->wrap_y) by0 -= stitch->height;
      if (by1 >= stitch->wrap_y) by1 -= stitch->height;
    }
    bx0 &= BM;
    bx1 &= BM;
    by0 &= BM;
    by1 &= BM;
    const int i = lattice[bx0], j = lattice[bx1];
    const int b00 = lattice[i + by0], b10 = lattice[j + by0], b01 = lattice[i + by1], b11 = lattice[j + by1];
    const double sx = s_curve(rx0), sy = s_curve(ry0);
    const double *q = gradient[channel][b00];
    double u = rx0 * q[0] + ry0 * q[1];
    q = gradient[channel][b10];
    double v = rx1 * q[0] + ry0 * q[1];
    const double a = lerp(sx, u, v);
    q = gradient[channel][b01];
    u = rx0 * q[0] + ry1 * q[1];
    q = gradient[channel][b11];
    v = rx1 * q[0] + ry1 * q[1];
    const double b = lerp(sx, u, v);
    return lerp(sy, a, b);
  }

  double at(int channel, double px, double py, double fx, double fy, int octaves, bool fractal, bool stitching, double tile_x, double tile_y, double tile_w,
    double tile_h) const {
    stitch_info info{}, *stitch = nullptr;
    if (stitching) {
      if (fx != 0.0) {
        const double lo = std::floor(tile_w * fx) / tile_w, hi = std::ceil(tile_w * fx) / tile_w;
        fx = lo > 0 && fx / lo < hi / fx ? lo : hi;
      }
      if (fy != 0.0) {
        const double lo = std::floor(tile_h * fy) / tile_h, hi = std::ceil(tile_h * fy) / tile_h;
        fy = lo > 0 && fy / lo < hi / fy ? lo : hi;
      }
      stitch = &info;
      info.width = (int)(tile_w * fx + 0.5);
      info.wrap_x = (int)(tile_x * fx + PerlinN + info.width);
      info.height = (int)(tile_h * fy + 0.5);
      info.wrap_y = (int)(tile_y * fy + PerlinN + info.height);
    }
    double sum = 0, x = px * fx, y = py * fy, ratio = 1;
    for (int octave = 0; octave < octaves; octave++) {
      const double n = noise2(channel, x, y, stitch);
      sum += (fractal ? n : std::fabs(n)) / ratio;
      x *= 2;
      y *= 2;
      ratio *= 2;
      if (stitch) {
        info.width *= 2;
        info.wrap_x = 2 * info.wrap_x - PerlinN;
        info.height *= 2;
        info.wrap_y = 2 * info.wrap_y - PerlinN;
      }
    }
    return sum;
  }
};

// a filter's primitives: each one's name (lower case) and its tag's text
struct primitive {
  std::string name, tag;
};

// the end of an element that starts at a tag ending at tag_end: past its closing tag, or the tag itself when it
// closes itself
size_t element_end(const std::string &svg, size_t tag_end, const std::string &name) {
  if (tag_end > 0 && svg[tag_end - 1] == '/') return tag_end + 1;
  const std::string text = lower(svg), open = "<" + name, close = "</" + name;
  int depth = 1;
  for (size_t at = tag_end + 1; at < text.size();) {
    const size_t next_open = text.find(open, at), next_close = text.find(close, at);
    if (next_close == std::string::npos) return std::string::npos;
    if (next_open != std::string::npos && next_open < next_close) {
      const size_t gt = text.find('>', next_open);
      if (gt == std::string::npos) return std::string::npos;
      if (text[gt - 1] != '/') depth++;
      at = gt + 1;
      continue;
    }
    const size_t gt = text.find('>', next_close);
    if (gt == std::string::npos) return std::string::npos;
    if (--depth == 0) return gt + 1;
    at = gt + 1;
  }
  return std::string::npos;
}

}  // namespace

// a gradient's coordinates in its box's units (gradientUnits="objectBoundingBox", the default) as percentages: nanosvg
// takes x2="1" as one pixel, not the box's width
std::string box_gradients(const std::string &svg) {
  const std::string text = lower(svg);
  if (text.find("gradient") == std::string::npos) return svg;
  std::string out;
  size_t copied = 0;
  for (size_t at = 0; (at = text.find("gradient", at)) != std::string::npos; at += 8) {
    const size_t start = text.rfind('<', at);
    if (start == std::string::npos || start < copied || (text.compare(start, 15, "<lineargradient") != 0 && text.compare(start, 15, "<radialgradient") != 0)) continue;
    const size_t gt = text.find('>', at);
    if (gt == std::string::npos) break;
    std::string tag = svg.substr(start, gt - start + 1);
    if (lower(attribute(tag, "gradientUnits")) == "userspaceonuse") continue;
    for (const char *name : { "x1", "y1", "x2", "y2", "cx", "cy", "r", "fx", "fy" }) {
      bool found = false;
      const std::string value = attribute(tag, name, &found);
      char *end = nullptr;
      const float v = std::strtof(value.c_str(), &end);
      if (!found || end == value.c_str() || *end != 0) continue;
      char percent[32];
      std::snprintf(percent, sizeof percent, "%g%%", v * 100);
      const std::string low = lower(tag);
      for (size_t a = 0; (a = low.find(name, a)) != std::string::npos; a++) {
        if (!std::isspace((unsigned char)low[a - 1]) || low.compare(a + std::strlen(name), 1, "=") != 0) continue;
        const size_t open = a + std::strlen(name) + 1, close = tag.find(tag[open], open + 1);
        if (close == std::string::npos) break;
        tag.replace(open + 1, close - open - 1, percent);
        break;
      }
    }
    out.append(svg, copied, start - copied);
    out += tag;
    copied = gt + 1;
  }
  out.append(svg, copied, std::string::npos);
  return out;
}

// paint-order in short ("stroke"), which nanosvg reads only written out in full
static std::string paint_orders(std::string text) {
  if (text.find("paint-order") == std::string::npos) return text;
  for (size_t at = 0; (at = text.find("paint-order", at)) != std::string::npos;) {
    size_t from = at + 11;
    while (from < text.size() && (text[from] == '=' || text[from] == ':' || text[from] == '"' || text[from] == '\'' || text[from] == ' ')) from++;
    const size_t to = text.find_first_of("\"';", from);
    at = from;
    if (to == std::string::npos) break;
    std::string order = text.substr(from, to - from);
    while (!order.empty() && order.back() == ' ') order.pop_back();
    const char *full = order == "stroke" ? "stroke fill markers" : order == "markers" ? "markers fill stroke" : order == "stroke markers" ? "stroke markers fill"
      : order == "markers stroke" ? "markers stroke fill" : order == "fill markers" ? "fill markers stroke" : order == "fill" || order == "fill stroke" ? "normal" : nullptr;
    if (full) text.replace(from, to - from, full);
  }
  return text;
}

// an <svg> inside the svg (an icon in a badge) as the group it amounts to: its viewBox scaled to its width and height
// at its x and y, which the SVG library does not do. One without both a size and a viewBox is left as it is
static std::string nested_svgs(const std::string &source) {
  const std::string text = lower(source);
  const size_t first = text.find("<svg");
  if (first == std::string::npos || text.find("<svg", first + 4) == std::string::npos) return source;
  const auto length = [](const std::string &value, float &out) {
    char *end;
    out = std::strtof(value.c_str(), &end);
    if (end == value.c_str()) return false;
    std::string unit = lower(end);
    while (!unit.empty() && std::isspace((unsigned char)unit.back())) unit.pop_back();
    if (unit == "rem" || unit == "em") out *= 16;
    else if (!unit.empty() && unit != "px") return false;
    return true;
  };
  std::string out;
  size_t copied = 0;
  // whether each open <svg> became a group
  std::vector<bool> open;
  for (size_t at = first; (at = text.find("svg", at)) != std::string::npos; at += 3) {
    const bool closing = at >= 2 && text.compare(at - 2, 2, "</") == 0, opening = at >= 1 && text[at - 1] == '<';
    if (!closing && !opening) continue;
    if (at + 3 < text.size() && (std::isalnum((unsigned char)text[at + 3]) || text[at + 3] == '-')) continue;
    const size_t start = closing ? at - 2 : at - 1, gt = text.find('>', at);
    if (gt == std::string::npos) break;
    if (closing) {
      if (open.empty()) continue;
      if (open.back()) {
        out.append(source, copied, start - copied);
        out += "</g>";
        copied = gt + 1;
      }
      open.pop_back();
      continue;
    }
    const std::string tag = source.substr(start, gt - start + 1);
    float w = 0, h = 0, x = 0, y = 0;
    const auto box = numbers(attribute(tag, "viewBox"));
    const bool group = !open.empty() && box.size() == 4 && box[2] > 0 && box[3] > 0 && length(attribute(tag, "width"), w) && length(attribute(tag, "height"), h);
    if (group) {
      length(attribute(tag, "x"), x), length(attribute(tag, "y"), y);
      // (xMidYMid meet, the default)
      const float k = std::min(w / box[2], h / box[3]);
      char transform[160];
      std::snprintf(transform, sizeof transform, "<g transform=\"translate(%g %g) scale(%g) translate(%g %g)\"", x + (w - box[2] * k) / 2, y + (h - box[3] * k) / 2, k, -box[0], -box[1]);
      out.append(source, copied, start - copied);
      out += transform;
      // what it paints with goes on to the group
      for (const char *name : { "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "opacity", "color", "display" }) {
        bool has = false;
        const std::string value = attribute(tag, name, &has);
        if (has) out += std::string(" ") + name + "=\"" + value + "\"";
      }
      out += ">";
      copied = gt + 1;
    }
    if (tag.size() < 2 || tag[tag.size() - 2] != '/') open.push_back(group);
    else if (group) out += "</g>";
  }
  out.append(source, copied, std::string::npos);
  return out;
}

std::string porth_svg_prepare(const std::string &source, std::vector<svg_noise> &noises) {
  const std::string svg = box_gradients(paint_orders(nested_svgs(source)));
  if (lower(svg).find("<filter") == std::string::npos) return svg;
  std::string text = lower(svg);
  // the filters, by id
  std::map<std::string, std::vector<primitive>> filters;
  for (size_t at = 0; (at = text.find("<filter", at)) != std::string::npos;) {
    const size_t gt = text.find('>', at);
    if (gt == std::string::npos) break;
    const std::string id = attribute(svg.substr(at, gt - at), "id");
    const size_t end = element_end(svg, gt, "filter");
    if (end == std::string::npos) break;
    auto &list = filters[id];
    for (size_t p = gt + 1; (p = text.find("<fe", p)) != std::string::npos && p < end;) {
      const size_t pgt = text.find('>', p);
      if (pgt == std::string::npos) break;
      size_t name_end = p + 1;
      while (name_end < pgt && !std::isspace((unsigned char)text[name_end]) && text[name_end] != '/' && text[name_end] != '>') name_end++;
      list.push_back({ text.substr(p + 1, name_end - p - 1), svg.substr(p, pgt - p + 1) });
      p = pgt + 1;
    }
    at = end;
  }
  // the svg's size, for an element whose region is all of it
  float view_w = 0, view_h = 0;
  {
    const size_t at = text.find("<svg");
    const size_t gt = at == std::string::npos ? at : text.find('>', at);
    if (gt != std::string::npos) {
      const std::string tag = svg.substr(at, gt - at);
      const auto box = numbers(attribute(tag, "viewBox"));
      if (box.size() == 4) view_w = box[2], view_h = box[3];
      else view_w = std::strtof(attribute(tag, "width").c_str(), nullptr), view_h = std::strtof(attribute(tag, "height").c_str(), nullptr);
    }
  }
  // each filtered element: taken out when its filter only makes noise, else drawn without the filter
  std::string out;
  size_t copied = 0;
  for (size_t at = 0; (at = text.find("filter=", at)) != std::string::npos;) {
    const size_t start = text.rfind('<', at), gt = text.find('>', at);
    if (start == std::string::npos || gt == std::string::npos || start < copied) {
      at += 7;
      continue;
    }
    const std::string tag = svg.substr(start, gt - start + 1);
    std::string ref = attribute(tag, "filter");
    const size_t hash = ref.find('#'), close = ref.find(')');
    const std::string id = hash == std::string::npos ? "" : ref.substr(hash + 1, close == std::string::npos ? std::string::npos : close - hash - 1);
    const auto found = filters.find(id);
    size_t name_end = start + 1;
    while (name_end < text.size() && !std::isspace((unsigned char)text[name_end]) && text[name_end] != '>' && text[name_end] != '/') name_end++;
    const std::string name = text.substr(start + 1, name_end - start - 1);
    bool generator = found != filters.end() && !found->second.empty() && found->second[0].name == "feturbulence";
    for (size_t i = 1; generator && i < found->second.size(); i++) generator = found->second[i].name == "fecolormatrix" && lower(found->second[i].tag).find("sourcegraphic") == std::string::npos;
    if (generator) {
      svg_noise noise;
      const std::string &turb = found->second[0].tag;
      const auto frequency = numbers(attribute(turb, "baseFrequency"));
      noise.frequency_x = frequency.empty() ? 0 : frequency[0];
      noise.frequency_y = frequency.size() > 1 ? frequency[1] : noise.frequency_x;
      bool has = false;
      const std::string octaves = attribute(turb, "numOctaves", &has);
      noise.octaves = has ? std::max(0, std::atoi(octaves.c_str())) : 1;
      noise.fractal = lower(attribute(turb, "type")) == "fractalnoise";
      noise.stitch = lower(attribute(turb, "stitchTiles")) == "stitch";
      noise.seed = std::atol(attribute(turb, "seed").c_str());
      for (size_t i = 1; i < found->second.size(); i++) {
        const std::string &m = found->second[i].tag;
        const std::string type = lower(attribute(m, "type"));
        if (!type.empty() && type != "matrix") continue;
        const auto values = numbers(attribute(m, "values"));
        if (values.size() != 20) continue;
        if (noise.has_matrix) {
          // two matrices: the second applied to the first's result
          float product[20];
          for (int r = 0; r < 4; r++) {
            for (int c = 0; c < 5; c++) {
              float v = c == 4 ? values[r * 5 + 4] : 0;
              for (int k = 0; k < 4; k++) v += values[r * 5 + k] * noise.matrix[k * 5 + c];
              product[r * 5 + c] = v;
            }
          }
          std::memcpy(noise.matrix, product, sizeof product);
        } else std::copy(values.begin(), values.end(), noise.matrix);
        noise.has_matrix = true;
      }
      // its region: a rectangle's own, or the whole svg
      bool sized = false;
      const std::string w = attribute(tag, "width", &sized);
      if (name == "rect" && sized && w.find('%') == std::string::npos) {
        noise.x = std::strtof(attribute(tag, "x").c_str(), nullptr);
        noise.y = std::strtof(attribute(tag, "y").c_str(), nullptr);
        noise.width = std::strtof(w.c_str(), nullptr);
        noise.height = std::strtof(attribute(tag, "height").c_str(), nullptr);
      } else {
        noise.width = view_w;
        noise.height = view_h;
      }
      noises.push_back(noise);
      const size_t end = element_end(svg, gt, name);
      out.append(svg, copied, start - copied);
      copied = end == std::string::npos ? gt + 1 : end;
      at = copied;
      continue;
    }
    // the filter attribute dropped
    const size_t attr = at;
    const char quote = svg[attr + 7];
    const size_t attr_end = quote == '"' || quote == '\'' ? svg.find(quote, attr + 8) : std::string::npos;
    if (attr_end == std::string::npos) {
      at += 7;
      continue;
    }
    out.append(svg, copied, attr - copied);
    copied = attr_end + 1;
    at = copied;
  }
  out.append(svg, copied, std::string::npos);
  return out;
}

void porth_svg_paint_noise(const svg_noise &noise, unsigned char *pixels, int stride, int w, int h, float scale_x, float scale_y) {
  if (noise.width <= 0 || noise.height <= 0 || scale_x <= 0 || scale_y <= 0) return;
  static std::map<long, turbulence *> made;
  turbulence *&t = made[noise.seed];
  if (!t) t = new turbulence(noise.seed);
  const int x0 = std::max(0, (int)std::floor(noise.x * scale_x)), y0 = std::max(0, (int)std::floor(noise.y * scale_y));
  const int x1 = std::min(w, (int)std::ceil((noise.x + noise.width) * scale_x)), y1 = std::min(h, (int)std::ceil((noise.y + noise.height) * scale_y));
  // linearRGB, which filters work in, to the sRGB shown
  static float to_srgb[256];
  static bool table = false;
  if (!table) {
    for (int i = 0; i < 256; i++) {
      const float c = i / 255.f;
      to_srgb[i] = c <= 0.0031308f ? c * 12.92f : 1.055f * std::pow(c, 1 / 2.4f) - 0.055f;
    }
    table = true;
  }
  for (int y = y0; y < y1; y++) {
    for (int x = x0; x < x1; x++) {
      // the point in the svg's units, at the pixel's corner as browsers sample it
      const double px = x / scale_x, py = y / scale_y;
      float c[4];
      for (int k = 0; k < 4; k++) {
        double v = t->at(k, px, py, noise.frequency_x, noise.frequency_y, noise.octaves, noise.fractal, noise.stitch, noise.x, noise.y, noise.width, noise.height);
        v = noise.fractal ? (v + 1) / 2 : v;
        c[k] = (float)std::clamp(v, 0.0, 1.0);
      }
      // the colour matrix works on straight (not premultiplied) values
      float r = c[0], g = c[1], b = c[2], a = c[3];
      if (noise.has_matrix) {
        const float *m = noise.matrix;
        const float nr = m[0] * r + m[1] * g + m[2] * b + m[3] * a + m[4];
        const float ng = m[5] * r + m[6] * g + m[7] * b + m[8] * a + m[9];
        const float nb = m[10] * r + m[11] * g + m[12] * b + m[13] * a + m[14];
        const float na = m[15] * r + m[16] * g + m[17] * b + m[18] * a + m[19];
        r = std::clamp(nr, 0.f, 1.f), g = std::clamp(ng, 0.f, 1.f), b = std::clamp(nb, 0.f, 1.f), a = std::clamp(na, 0.f, 1.f);
      }
      r = to_srgb[(int)(r * 255 + 0.5f)], g = to_srgb[(int)(g * 255 + 0.5f)], b = to_srgb[(int)(b * 255 + 0.5f)];
      // over what is there
      uint32_t *p = (uint32_t *)(pixels + (size_t)y * stride + x * 4);
      const uint32_t was = *p;
      const float wa = (was >> 24) / 255.f, wr = ((was >> 16) & 0xff) / 255.f, wg = ((was >> 8) & 0xff) / 255.f, wb = (was & 0xff) / 255.f;
      const float oa = a + wa * (1 - a), orr = r * a + wr * (1 - a), og = g * a + wg * (1 - a), ob = b * a + wb * (1 - a);
      *p = ((uint32_t)(oa * 255 + 0.5f) << 24) | ((uint32_t)(orr * 255 + 0.5f) << 16) | ((uint32_t)(og * 255 + 0.5f) << 8) | (uint32_t)(ob * 255 + 0.5f);
    }
  }
}
