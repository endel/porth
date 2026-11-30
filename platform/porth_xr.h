// WebXR's device model over OpenXR: platform/porth_xr.zig. Linked only into programs that name navigator.xr.
// It knows no graphics API: the host enables its binding's extension, hands over the binding struct, and gets
// swapchain images back in that API's own image struct (platform/porth_xr_gl.c is the host for GLES).
#ifndef PORTH_XR_H
#define PORTH_XR_H
#include <stdint.h>

/** XRSessionMode, as porth_xr_supports and porth_xr_begin take it. */
enum { PORTH_XR_VR = 1, PORTH_XR_AR = 2 };

/** XRReferenceSpaceType. */
enum { PORTH_XR_VIEWER, PORTH_XR_LOCAL, PORTH_XR_LOCAL_FLOOR, PORTH_XR_BOUNDED_FLOOR, PORTH_XR_UNBOUNDED, PORTH_XR_SPACES };

/** What porth_xr_poll answers. */
enum {
  PORTH_XR_ENDED = -1, /* the session just ended: said once, then PORTH_XR_NONE */
  PORTH_XR_NONE = 0,
  PORTH_XR_IDLE = 1,   /* a session the runtime has not started yet */
  PORTH_XR_HIDDEN = 2, /* frames run and nothing is shown */
  PORTH_XR_VISIBLE = 3,
  PORTH_XR_FOCUSED = 4,
};

/** Floats porth_xr_views writes for each view: position (3), orientation (4), projection matrix (16, column-major, GL clip space). */
#define PORTH_XR_VIEW_FLOATS 23
#define PORTH_XR_MAX_VIEWS 2

/**
 * Connects to the system's OpenXR runtime and looks for a headset. `graphics_extension` is the binding the host
 * will hand to porth_xr_begin ("XR_KHR_metal_enable", "XR_KHR_D3D11_enable", "XR_KHR_opengl_es_enable").
 * 1 when there is a runtime, it has that extension, and a headset answers. Asked once: later calls repeat the answer.
 */
int porth_xr_init(const char *app_name, const char *graphics_extension);

/** The XrInstance and XrSystemId, for the calls only the host's graphics API has (its xrGet*GraphicsRequirementsKHR). */
void *porth_xr_instance(void);
uint64_t porth_xr_system(void);
/** xrGetInstanceProcAddr: extension functions are not the loader's exports. NULL when the runtime lacks it. */
void *porth_xr_function(const char *name);

/** Whether the headset can show a session of this mode. */
int porth_xr_supports(int mode);
/** The size the runtime recommends for one eye's image. */
void porth_xr_view_size(uint32_t *width, uint32_t *height);

/** Starts a session. `graphics_binding` is the host's XrGraphicsBinding*KHR. One session at a time. */
int porth_xr_begin(int mode, const void *graphics_binding);
/** The image formats the runtime takes, its preferred first, in the graphics API's own numbering. Returns how many it wrote. */
int porth_xr_formats(int64_t *out, int capacity);
/**
 * Makes the session's one colour swapchain: both eyes side by side in an image of `width` x `height`, as
 * XRWebGLLayer's framebuffer is laid out. Returns how many images it has, 0 on failure.
 */
int porth_xr_swapchain(int64_t format, uint32_t width, uint32_t height);
/** Fills `images`, an array of the graphics API's XrSwapchainImage*KHR with each `type` already set. */
int porth_xr_images(void *images, int count);

/** Takes the runtime's events and moves the session along with them. Call once a frame, session or not. */
int porth_xr_poll(void);

/**
 * Waits until the runtime wants the next frame and begins it. 1 when the frame should be drawn, 0 when it
 * should only be ended, -1 when no session is running (and nothing was begun).
 */
int porth_xr_frame_begin(void);
/**
 * Where each eye is in `space` at the frame's display time, into `out` (PORTH_XR_VIEW_FLOATS a view).
 * Returns the number of views, 0 while tracking has no answer.
 */
int porth_xr_views(int space, double depth_near, double depth_far, float *out);
/** Where `space` is in `base` at the frame's display time: position (3), orientation (4). 0 while tracking has no answer. */
int porth_xr_locate(int space, int base, float *out);
/** The swapchain image to draw this frame into: its index, or -1. */
int porth_xr_acquire(void);
/** Hands the acquired image to the runtime. What was drawn into it must have reached the GPU by now. */
void porth_xr_release(void);
/** Ends the frame, showing the image released during it if there was one. */
void porth_xr_frame_end(void);

/** Asks the runtime to end the session: porth_xr_poll says PORTH_XR_ENDED once it has. */
void porth_xr_end(void);

#endif
