// C++'s global allocation functions, defined here and hidden (built for macOS only). zig's libc++ defines them weak
// and exported, and a program exporting a weak operator new makes dyld patch every use of it throughout the system's
// shared cache at each launch: ~3 ms. zig's linker ignores -exported_symbols_list, which would make this file unneeded
#include <stdlib.h>
#define HIDDEN __attribute__((visibility("hidden")))
HIDDEN void *porth_new(size_t n) __asm__("__Znwm");
HIDDEN void *porth_new_array(size_t n) __asm__("__Znam");
HIDDEN void porth_delete(void *p) __asm__("__ZdlPv");
HIDDEN void porth_delete_sized(void *p, size_t n) __asm__("__ZdlPvm");
HIDDEN void porth_delete_array(void *p) __asm__("__ZdaPv");
// running out of memory ends the program, as it does everywhere else in porth: nothing catches bad_alloc
void *porth_new(size_t n) {
  void *p = malloc(n ? n : 1);
  if (!p) abort();
  return p;
}
void *porth_new_array(size_t n) { return porth_new(n); }
void porth_delete(void *p) { free(p); }
void porth_delete_sized(void *p, size_t n) { (void)n; free(p); }
void porth_delete_array(void *p) { free(p); }
