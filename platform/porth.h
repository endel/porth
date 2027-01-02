// porth platform layer: one window with a GLES 3.0 context, its input events, and image decoding
#ifndef PORTH_H
#define PORTH_H
#include <stddef.h>
#include <stdint.h>
#include "porth_gl.h"

/** The framebuffer that shows in the window: 0, except where the system draws GLES through one of its own (iOS). */
unsigned porth_default_framebuffer(void);

/** Opens a window with w x h CSS pixels of content and makes a GLES 3.0 context current. Returns 0 on failure. */
int porth_open(const char *title, double w, double h, int antialias);

/** Drains window events without blocking. Returns 0 once the window is closed, 2 when it resized, else 1. */
int porth_pump(void);

/** Content size in CSS pixels, and device pixels per CSS pixel. */
double porth_width(void);
double porth_height(void);
double porth_scale(void);
/** devicePixelRatio of the primary display, usable before a window exists. */
double porth_screen_scale(void);
/** Whether the window's WebGL canvas is premultiplied with alpha: then the page's background shows through it. */
void porth_gl_backdrop(int on);
/** A window for a page with no canvas, drawn without a graphics API; closed (porth_page_close) for a canvas's. */
int porth_page_open(const char *title, double w, double h);
void porth_page_close(void);
/** The window's canvas's CSS box as fractions of the window: its buffer is drawn there. */
void porth_canvas_box(double x, double y, double w, double h);
// the calling thread's CPU time in ms (win32/porth_win32.c on Windows)
double porth_thread_time(void);

/** Whether the window can be seen: not minimized, covered or, on a phone, in the background. */
int porth_on_screen(void);
/** Whether it is the one the keyboard types into: yes until the system says it stopped being, so also for one never shown. */
int porth_has_focus(void);
/** The size of the canvas the window shows, in its own pixels: scaled to fill the window where the two differ. */
void porth_canvas_size(double w, double h);
void porth_safe_area(double *out);
int porth_touch_points(void);
int porth_touch_primary(void);
double porth_max_fps(void);
/** Whether porth_present waits for the display: on by default. */
void porth_vsync(int on);
void porth_present(void);
/** Draw and clear calls made so far: whether there is anything new to present. */
extern unsigned porth_draws;
/** Writes the back buffer to a binary PPM. */
void porth_dump(const char *path);

/** For a touch, `button` is which finger (0 to PORTH_TOUCHES - 1) and `dx` its pressure. */
enum { PORTH_DOWN = 1, PORTH_UP, PORTH_MOVE, PORTH_KEYDOWN, PORTH_KEYUP, PORTH_WHEEL, PORTH_TOUCH_DOWN, PORTH_TOUCH_UP, PORTH_TOUCH_MOVE, PORTH_TOUCH_CANCEL, PORTH_TEXT };
#define PORTH_TOUCHES 10
/** The leading doubles are copied to JS as one Float64Array. */
typedef struct {
  double type, button, x, y, key, repeat, mods, dx, dy; /* dx, dy: what a wheel scrolled or the pointer moved by */
  char chars[16]; /* what the key types, unshifted, utf-8 */
  char code[24];  /* DOM KeyboardEvent.code */
} porth_event;
#define PORTH_EVENT_FIELDS 9

/** Events queued by the last porth_pump. */
int porth_event_count(void);
const porth_event *porth_event_at(int i);

/** Hides the pointer and keeps it in the window, which then reports its motion only. Returns 0 when it cannot. */
int porth_pointer_lock(int on);

/** Asks for the window to fill its display, or to stop, which it does some frames later. Returns 0 when it cannot. */
int porth_fullscreen(int on);
/* text typed is reported (PORTH_TEXT, in chars) while on: a phone shows its keyboard */
void porth_text_input(int on);
/** Whether it does, whoever asked: the program, or the person at the window with the system's own control. */
int porth_is_fullscreen(void);

/** Shows the system's cursor for a CSS `cursor` keyword, hides it for "none", and shows the arrow for any other. */
void porth_cursor(const char *keyword);

/** Slots as navigator.getGamepads() indexes them: a pad keeps its slot until it is unplugged. */
#define PORTH_GAMEPADS 4
#define PORTH_GAMEPAD_BUTTONS 17
#define PORTH_GAMEPAD_AXES 4
/** Per slot: the pad's id (0 for an empty slot), then the standard mapping's button values and axes. */
#define PORTH_GAMEPAD_FIELDS (1 + PORTH_GAMEPAD_BUTTONS + PORTH_GAMEPAD_AXES)
/** Starts SDL's gamepads, once. Left to the page's first interest in one: listing the devices takes 36 ms on Windows. */
void porth_gamepads_start(void);
/** Every slot's state, PORTH_GAMEPADS * PORTH_GAMEPAD_FIELDS doubles, as of the last porth_pump. */
void porth_gamepads_read(double *out);
/** The name a browser gives the pad, vendor and product ids included. Valid until the next call. */
const char *porth_gamepad_id(int slot);
/** Magnitudes 0 to 1 of the low and high frequency motors; a zero duration stops them. */
void porth_gamepad_rumble(int slot, double strong, double weak, double ms);

/**
 * Where this program's saved data lives, with a trailing separator: PORTH_DATA, else the system's per-app directory
 * for the name it was built with. Made if missing; "" when there is none.
 */
const char *porth_data_path(void);
/** Replaces a file's contents in one step: a crash part way leaves the old ones. Returns 0 on failure. */
int porth_write_file(const char *path, const uint8_t *bytes, size_t size);

/** Directory of the executable (the bundle's resources on iOS), with a trailing separator. */
const char *porth_base_path(void);
/** Reads a whole file. The bytes stay valid until the next call; NULL when it cannot be read. */
const uint8_t *porth_read_file(const char *path, size_t *size);
/** Fills a buffer from the system's secure random source. */
void porth_random(void *buffer, size_t size);

/**
 * TCP connections (platform/porth_net.zig), under TLS when secure. Only resolving the host name blocks: JS polls
 * them from its event loop. porth_tcp_connect returns a handle, or -1 when the host cannot be reached.
 */
int porth_tcp_connect(const char *host, int port, int secure);
/** 0 while connecting or in the TLS handshake, 1 once bytes flow, -1 after an error or close. */
int porth_tcp_state(int handle);
/** Bytes accepted (possibly fewer than given, 0 while connecting or when the socket is full), or -1 on error. */
long porth_tcp_send(int handle, const uint8_t *bytes, size_t size);
/** Bytes read, 0 when none are waiting, or -1 once the peer closed or the connection failed. */
long porth_tcp_recv(int handle, uint8_t *buffer, size_t capacity);
void porth_tcp_close(int handle);

/**
 * gzip, zlib and raw deflate a chunk at a time (platform/porth_flate.zig). porth_flate_open returns a handle, -1
 * without memory; format is 0 for raw deflate, 1 for zlib, 2 for gzip.
 */
int porth_flate_open(int format, int inflating);
/** Bytes used, fewer than given when output waits to be taken first or the compressed data has ended; -1 when invalid. */
long porth_flate_write(int handle, const uint8_t *bytes, size_t size);
/** The end of the input: 0, or -1 when the compressed data isn't whole. */
int porth_flate_finish(int handle);
/** Bytes of output that wait; porth_flate_take moves them all. */
size_t porth_flate_waiting(int handle);
void porth_flate_take(int handle, uint8_t *to);
void porth_flate_close(int handle);

/**
 * WebTransport sessions (platform/porth_wt.zig), one QUIC connection each. porth_wt_connect returns a handle, or -1
 * when the host cannot be resolved: headers is name, NUL, value, NUL... for the CONNECT request, hashes hash_count
 * SHA-256 certificate fingerprints to accept in place of the trust store, bidi_streams and uni_streams how many
 * streams the server may have open at once when more than the default. porth_wt_poll moves the connection along
 * and copies the next record of what happened into buffer: its size, 0 for none, or minus the size it needs.
 */
int porth_wt_connect(const char *host, int port, const char *path, const uint8_t *headers, size_t headers_size, const uint8_t *hashes, size_t hash_count, int bidi_streams, int uni_streams);
long porth_wt_poll(int handle, uint8_t *buffer, size_t capacity);
/** The new stream's id, or -1. */
double porth_wt_open(int handle, int bidirectional);
/** Bytes taken (0 while flow control has no room), or -1 once the stream is gone. */
long porth_wt_send(int handle, double stream, const uint8_t *bytes, size_t size);
/** how: 0 finishes the sending side, 1 resets it with code, 2 asks the peer to stop sending, with code. */
void porth_wt_end(int handle, double stream, int how, double code);
int porth_wt_datagram(int handle, const uint8_t *bytes, size_t size);
double porth_wt_max_datagram(int handle);
/** which: 0, 1 the incoming and outgoing max age in ms; 2, 3 the incoming and outgoing high water marks. */
void porth_wt_datagram_option(int handle, int which, double value);
int porth_wt_stats(int handle, double *out);
int porth_wt_stream_stats(int handle, double stream, int sending, double *out);
/** Keying material from a label and a context of at most 255 bytes each. 0, or -1 with no session to ask. */
int porth_wt_export(int handle, const uint8_t *label, size_t label_size, const uint8_t *context, size_t context_size, uint8_t *out, size_t size);
void porth_wt_close(int handle, double code, const uint8_t *reason, size_t size);
void porth_wt_destroy(int handle);

/** Like porth_decode, from encoded bytes in memory. */
int porth_decode_memory(const uint8_t *bytes, size_t size);
/** Decodes an image file to straight-alpha RGBA8, row 0 at the top. The pixels stay valid until the next call. */
int porth_decode(const char *path);
const uint8_t *porth_image_pixels(void);
/** A PNG of w x h straight RGBA pixels: its size (0 when it failed), its bytes in porth_encoded_png until the next. */
size_t porth_encode_png(const uint8_t *rgba, int w, int h);
const uint8_t *porth_encoded_png(void);
/** The last PNG as a data: URL (base64), until the next. */
const char *porth_encoded_png_url(void);
int porth_image_width(void);
int porth_image_height(void);

// workers as processes (porth_workers.c): a child of the program's own executable per Worker, messages framed over
// pipes. Handle 0 is the parent, in a worker's process
int porth_worker_spawn(const char *name);
int porth_worker_send(int handle, const void *bytes, uint32_t length);
int porth_worker_next(int handle);
int porth_worker_take(int handle, void *bytes, uint32_t capacity);
void porth_worker_kill(int handle);
int porth_worker_status(int handle);
int porth_worker_supported(void);
void porth_worker_exit(int code);
int porth_worker_cores(void);
int porth_is_worker(void);

#endif
