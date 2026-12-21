// Texture uploads from client memory on ANGLE's Metal backend, through buffers porth keeps: ANGLE's own path makes
// a new Metal buffer for every upload (a kernel call, ~15 us for 64x64), while an upload from a bound pixel-unpack
// buffer is a blit from that buffer. A ring of them, each grown to the largest upload it has carried.
#include "porth_gl.h"
#include <stdlib.h>
#include <string.h>

#define RING 8

static porth_gl_api real;
static GLuint ring[RING];
static size_t ring_size[RING];
static unsigned next;
// the unpack state as the context has it: wrapped calls run where the context is current
static GLuint unpack_buffer;
static GLint alignment = 4, row_length, skip_rows, skip_pixels;

static size_t pixel_bytes(GLenum format, GLenum type) {
  size_t parts;
  switch (format) {
    case GL_RED: case GL_RED_INTEGER: case GL_ALPHA: case GL_LUMINANCE: parts = 1; break;
    case GL_RG: case GL_RG_INTEGER: case GL_LUMINANCE_ALPHA: parts = 2; break;
    case GL_RGB: case GL_RGB_INTEGER: parts = 3; break;
    case GL_RGBA: case GL_RGBA_INTEGER: parts = 4; break;
    default: return 0;
  }
  switch (type) {
    case GL_UNSIGNED_BYTE: case GL_BYTE: return parts;
    case GL_UNSIGNED_SHORT: case GL_SHORT: case GL_HALF_FLOAT: case 0x8D61: return parts * 2;
    case GL_UNSIGNED_INT: case GL_INT: case GL_FLOAT: return parts * 4;
    case GL_UNSIGNED_SHORT_5_6_5: case GL_UNSIGNED_SHORT_4_4_4_4: case GL_UNSIGNED_SHORT_5_5_5_1: return 2;
  }
  return 0;
}

// the bytes an upload reads from its pointer, the last row unpadded; 0 for what this does not stage
static size_t image_bytes(GLsizei w, GLsizei h, GLenum format, GLenum type) {
  const size_t px = pixel_bytes(format, type);
  if (!px || w <= 0 || h <= 0) return 0;
  const size_t a = alignment > 0 ? (size_t)alignment : 1, across = row_length > 0 ? (size_t)row_length : (size_t)w;
  const size_t row = (across * px + a - 1) / a * a;
  return (size_t)(skip_rows + h - 1) * row + (size_t)(skip_pixels + w) * px;
}

// the data in the next ring buffer, left bound to GL_PIXEL_UNPACK_BUFFER
static int stage(const void *pixels, size_t bytes) {
  const unsigned i = next++ % RING;
  if (!ring[i]) real.GenBuffers(1, &ring[i]);
  if (!ring[i]) return 0;
  real.BindBuffer(GL_PIXEL_UNPACK_BUFFER, ring[i]);
  if (ring_size[i] < bytes) {
    size_t size = 4096;
    while (size < bytes) size *= 2;
    real.BufferData(GL_PIXEL_UNPACK_BUFFER, (GLsizeiptr)size, NULL, GL_STREAM_DRAW);
    ring_size[i] = size;
  }
  real.BufferSubData(GL_PIXEL_UNPACK_BUFFER, 0, (GLsizeiptr)bytes, pixels);
  return 1;
}

static void GL_APIENTRY staged_TexSubImage2D(GLenum target, GLint level, GLint x, GLint y, GLsizei w, GLsizei h, GLenum format, GLenum type, const void *pixels) {
  const size_t bytes = pixels && !unpack_buffer ? image_bytes(w, h, format, type) : 0;
  if (!bytes || !stage(pixels, bytes)) { real.TexSubImage2D(target, level, x, y, w, h, format, type, pixels); return; }
  real.TexSubImage2D(target, level, x, y, w, h, format, type, (const void *)0);
  real.BindBuffer(GL_PIXEL_UNPACK_BUFFER, 0);
}

static void GL_APIENTRY staged_TexImage2D(GLenum target, GLint level, GLint internal, GLsizei w, GLsizei h, GLint border, GLenum format, GLenum type, const void *pixels) {
  const size_t bytes = pixels && !unpack_buffer ? image_bytes(w, h, format, type) : 0;
  if (!bytes || !stage(pixels, bytes)) { real.TexImage2D(target, level, internal, w, h, border, format, type, pixels); return; }
  real.TexImage2D(target, level, internal, w, h, border, format, type, (const void *)0);
  real.BindBuffer(GL_PIXEL_UNPACK_BUFFER, 0);
}

static void GL_APIENTRY staged_BindBuffer(GLenum target, GLuint buffer) {
  if (target == GL_PIXEL_UNPACK_BUFFER) unpack_buffer = buffer;
  real.BindBuffer(target, buffer);
}

static void GL_APIENTRY staged_DeleteBuffers(GLsizei n, const GLuint *ids) {
  for (GLsizei i = 0; ids && i < n; i++) if (ids[i] == unpack_buffer) unpack_buffer = 0;
  real.DeleteBuffers(n, ids);
}

static void GL_APIENTRY staged_PixelStorei(GLenum pname, GLint param) {
  switch (pname) {
    case GL_UNPACK_ALIGNMENT: alignment = param; break;
    case GL_UNPACK_ROW_LENGTH: row_length = param; break;
    case GL_UNPACK_SKIP_ROWS: skip_rows = param; break;
    case GL_UNPACK_SKIP_PIXELS: skip_pixels = param; break;
  }
  real.PixelStorei(pname, param);
}

// on ANGLE's Metal backend (PORTH_GL_STAGE=0: not at all); before the GL thread copies the table
void porth_gl_stage_uploads(void) {
  const char *off = getenv("PORTH_GL_STAGE");
  if (off && !strcmp(off, "0")) return;
  const char *renderer = (const char *)porth_gl.GetString(GL_RENDERER);
  if (!renderer || !strstr(renderer, "Metal")) return;
  real = porth_gl;
  porth_gl.TexSubImage2D = staged_TexSubImage2D;
  porth_gl.TexImage2D = staged_TexImage2D;
  porth_gl.BindBuffer = staged_BindBuffer;
  porth_gl.DeleteBuffers = staged_DeleteBuffers;
  porth_gl.PixelStorei = staged_PixelStorei;
}
