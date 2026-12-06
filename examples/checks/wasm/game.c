// the WebAssembly of examples/checks/wasm.js, a stand-in for a game's (a physics step):
//   zig cc --target=wasm32-freestanding -nostdlib -O2 -Wl,--no-entry -Wl,--export-memory game.c -o game.wasm
extern void js_log(int value) __attribute__((import_module("env"), import_name("log")));
extern double js_now(void) __attribute__((import_module("env"), import_name("now")));
extern int js_boom(int value) __attribute__((import_module("env"), import_name("boom")));

static float positions[4096], velocities[4096];

__attribute__((export_name("add"))) int add(int a, int b) { return a + b; }
__attribute__((export_name("positions"))) float *positions_ptr(void) { return positions; }
// what the page wrote in, stepped: gravity and a floor
__attribute__((export_name("step"))) double step(int count, float dt) {
  double began = js_now();
  for (int i = 0; i < count; i++) {
    velocities[i] -= 9.8f * dt;
    positions[i] += velocities[i] * dt;
    if (positions[i] < 0) { positions[i] = -positions[i]; velocities[i] = -velocities[i] * 0.9f; }
  }
  js_log(count);
  return js_now() - began;
}
__attribute__((export_name("fib"))) int fib(int n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
__attribute__((export_name("trap"))) int trap(int n) { if (n > 0) __builtin_trap(); return n; }
// the memory grown by pages from inside: the page's memory.buffer is then a new ArrayBuffer
__attribute__((export_name("grow"))) int grow(int pages) { return __builtin_wasm_memory_grow(0, pages); }
// an import that throws: the page's error comes out of this call
__attribute__((export_name("callBoom"))) int call_boom(int n) { return js_boom(n) + 1; }
