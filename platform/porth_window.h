// the window, for a layer that draws into it with something other than GLES (platform/porth_gpu.c)
#ifndef PORTH_WINDOW_H
#define PORTH_WINDOW_H
#include <SDL3/SDL.h>

/** What porth_present, porth_vsync and porth_dump do for a window that has no GL context. */
typedef struct {
  void (*present)(void);
  void (*vsync)(int on);
  void (*dump)(const char *path);
  /** The page's elements as painted, to draw over each frame: page is its w by h premultiplied BGRA pixels (stride
   * bytes a row), of which x, y, dw, dh changed since the last call; NULL when the page has nothing to draw. */
  void (*overlay)(const unsigned char *page, int stride, int w, int h, int x, int y, int dw, int dh);
} porth_presenter;

/**
 * Opens the window with w x h CSS pixels of content and no GL context: `api` is the SDL window flag of the
 * graphics API that will draw into it (SDL_WINDOW_METAL, or 0). NULL when it fails or a window is already open.
 */
SDL_Window *porth_open_window(const char *title, double w, double h, SDL_WindowFlags api, const porth_presenter *with);

#endif
