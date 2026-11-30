// a WebGL context as the graphics of an XR session: platform/porth_xr_gl.c, over platform/porth_xr.zig
#ifndef PORTH_XR_GL_H
#define PORTH_XR_GL_H

/**
 * Whether a headset can be had with the GLES this target draws with. Asked before the window's context is made:
 * the answer picks the ANGLE backend the session needs.
 */
int porth_xr_gl_available(void);

#ifdef _WIN32
#include <stdint.h>
/**
 * The GPU the headset is on, as Direct3D names one: the window's context has to be made on it. 0 with no headset.
 * Asked before the window's context is made, like porth_xr_gl_available.
 */
int porth_xr_gl_adapter(int32_t *luid_high, uint32_t *luid_low);
#endif

/** Starts a session of `mode` (porth_xr.h) drawing with the window's context, and makes its swapchain. */
int porth_xr_gl_begin(int mode);

/**
 * The framebuffer an XRWebGLLayer draws into: both eyes side by side, GL's way up. Returns its GL name, 0 on
 * failure, and writes its size. A session has one: asking again replaces it.
 */
unsigned porth_xr_gl_layer(int antialias, unsigned *width, unsigned *height);

/** Copies the layer into the headset's next image and hands that over. Between porth_xr_frame_begin and _end. */
void porth_xr_gl_submit(void);

/** Frees what the session's swapchain and layer held. The session itself is already gone. */
void porth_xr_gl_ended(void);

#endif
