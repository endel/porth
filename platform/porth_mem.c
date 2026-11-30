// mmap for the generated runtime, which asks for its heap arena at a 4GB-aligned address as a hint.
// Porffor's collector tells a raw pointer into the heap from other words by its low 32 bits, which only
// holds while the arena starts on a 4GB boundary: when the system places the mapping elsewhere (it does,
// in about one launch in seven of a program with a GUI's libraries loaded), objects reachable only through
// such pointers are collected while in use. A displaced hint is retried at the next boundaries instead.
#ifndef _WIN32
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>

void *porth_mmap(void *addr, size_t length, int prot, int flags, int fd, off_t offset) {
  const uintptr_t boundary = 1ull << 32;
  // PORTH_ARENA=hint leaves the arena wherever the system puts it, PORTH_ARENA=0x400010000 asks for that address:
  // both to reproduce what a displaced arena does
  const char *mode = getenv("PORTH_ARENA");
  if (mode && addr != NULL && ((uintptr_t)addr & (boundary - 1)) == 0 && length >= boundary) {
    if (strcmp(mode, "hint") == 0) return mmap(addr, length, prot, flags, fd, offset);
    return mmap((void *)(uintptr_t)strtoull(mode, NULL, 16), length, prot, flags, fd, offset);
  }
  void *got = mmap(addr, length, prot, flags, fd, offset);
  if (addr == NULL || (flags & MAP_FIXED) || got == addr || got == MAP_FAILED || ((uintptr_t)addr & (boundary - 1)) != 0) return got;

  munmap(got, length);
  for (uintptr_t base = (uintptr_t)addr + boundary; base < (1ull << 46); base += boundary) {
    got = mmap((void *)base, length, prot, flags, fd, offset);
    if (got == (void *)base) return got;
    if (got != MAP_FAILED) munmap(got, length);
  }
  // no boundary is free: as the system places it
  return mmap(addr, length, prot, flags, fd, offset);
}
#endif
