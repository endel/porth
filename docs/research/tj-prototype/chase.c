// pointer chase through refs stored as doubles: fcvtzu vs integer decode vs raw u32
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <time.h>
#define N (1 << 12)
static uint8_t *mem;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec * 1e-9; }
__attribute__((noinline)) uint32_t chase_f(uint32_t p, long n) { while (n--) p = (uint32_t)*(double *)(mem + p); return p; }
static inline uint32_t dec(uint64_t b) { uint32_t e = (uint32_t)(b >> 52) - 1023; return (uint32_t)(((b & 0xFFFFFFFFFFFFFull) | (1ull << 52)) >> (52 - e)); }
__attribute__((noinline)) uint32_t chase_i(uint32_t p, long n) { while (n--) p = dec(*(uint64_t *)(mem + p)); return p; }
__attribute__((noinline)) uint32_t chase_u(uint32_t p, long n) { while (n--) p = *(uint32_t *)(mem + p + 8); return p; }
int main(void) {
  mem = calloc(N * 16 + 64, 1);
  uint32_t *perm = malloc(N * 4); for (int i = 0; i < N; i++) perm[i] = i;
  srand(1); for (int i = N - 1; i > 0; i--) { int j = rand() % (i + 1); uint32_t t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
  for (int i = 0; i < N; i++) { uint32_t a = 16 + perm[i] * 16, b = 16 + perm[(i + 1) % N] * 16; *(double *)(mem + a) = b; *(uint32_t *)(mem + a + 8) = b; }
  long n = 200000000; uint32_t s = 0; double t;
  t = now(); s += chase_f(16 + perm[0] * 16, n); printf("f64 + fcvtzu  %.2f ns/hop\n", (now() - t) / n * 1e9);
  t = now(); s += chase_i(16 + perm[0] * 16, n); printf("int decode    %.2f ns/hop\n", (now() - t) / n * 1e9);
  t = now(); s += chase_u(16 + perm[0] * 16, n); printf("raw u32       %.2f ns/hop\n", (now() - t) / n * 1e9);
  return s == 1;
}
