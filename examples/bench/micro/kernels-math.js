// arithmetic with little or no allocation. The same algorithm often comes in several storages (locals, typed array, array,
// objects): the ratio between them says which layer a gap is in
import { kernel, report } from './harness.js';

// --- numbers in locals only

kernel('mandelbrot (float locals)', 64 * 64 * 50, () => {
  let total = 0;
  for (let py = 0; py < 64; py++) for (let px = 0; px < 64; px++) {
    const cr = px / 64 * 0.5 - 0.5, ci = py / 64 * 0.5 - 0.25;
    let x = 0, y = 0, i = 0;
    while (i < 50 && x * x + y * y < 4) { const t = x * x - y * y + cr; y = 2 * x * y + ci; x = t; i++; }
    total += i;
  }
  return total;
});
kernel('xorshift32 (int locals)', 10000, () => {
  let x = 123456789;
  for (let i = 0; i < 10000; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; }
  return x;
});
kernel('mulberry32 (Math.imul, >>> 0, division)', 10000, () => {
  let a = 42, sum = 0;
  for (let i = 0; i < 10000; i++) {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    sum += ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  return sum;
});
kernel('collatz (integers without |0, %, / 2)', 7357, () => {
  let steps = 0;
  for (let i = 1; i < 185; i++) { let n = i; while (n !== 1) { n = n % 2 === 0 ? n / 2 : 3 * n + 1; steps++; } }
  return steps;
});
kernel('gcd (% on integers)', 4096, () => {
  let sum = 0;
  for (let i = 1; i <= 64; i++) for (let k = 1; k <= 64; k++) { let a = i * 7919, b = k * 104729; while (b !== 0) { const t = a % b; a = b; b = t; } sum += a; }
  return sum;
});
kernel('float % float', 10000, () => { let s = 0; for (let i = 0; i < 10000; i++) s += (i * 0.37) % 6.283185307179586; return s; });
kernel('(product) | 0 past 2^31', 10000, () => { let s = 0; for (let i = 0; i < 10000; i++) s = (s + i * 1103515245) | 0; return s; });
kernel('integer division: (a / b) | 0', 10000, () => { let s = 0; for (let i = 0; i < 10000; i++) s += ((i * 31) / 7) | 0; return s; });
kernel('integer division: Math.floor(a / b)', 10000, () => { let s = 0; for (let i = 0; i < 10000; i++) s += Math.floor((i * 31) / 7); return s; });
kernel('clamp and lerp (Math.min, max)', 10000, () => {
  let s = 0;
  for (let i = 0; i < 10000; i++) { const t = Math.max(0, Math.min(1, (i - 2000) / 6000)); s += 3 + (9 - 3) * (t * t * (3 - 2 * t)); }
  return s;
});

// --- calls

const fib = n => n < 2 ? n : fib(n - 1) + fib(n - 2);
kernel('fib(18) (recursion)', 8361, () => fib(18));
const ack = (m, n) => m === 0 ? n + 1 : n === 0 ? ack(m - 1, 1) : ack(m - 1, ack(m, n - 1));
kernel('ackermann(2, 40)', 3485, () => ack(2, 40));
let moduleSeed = 1;
const moduleRandom = () => (moduleSeed = (moduleSeed * 16807) % 2147483647) / 2147483647;
kernel('random with its state in a module variable', 10000, () => { moduleSeed = 1; let s = 0; for (let i = 0; i < 10000; i++) s += moduleRandom(); return s; });
const makeRandom = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
kernel('random with its state in a closure', 10000, () => { const random = makeRandom(1); let s = 0; for (let i = 0; i < 10000; i++) s += random(); return s; });
const integrate = (f, a, b, n) => { const h = (b - a) / n; let s = 0; for (let i = 0; i < n; i++) s += f(a + (i + 0.5) * h); return s * h; };
kernel('integrate (function passed in, two of them)', 10000, () => integrate(x => x * x, 0, 1, 5000) + integrate(x => 1 / (1 + x), 0, 1, 5000));

// --- the math library. Rounded: the last bits of these are the engine's own

const rounded = x => Math.round(x * 1e6) / 1e6;
const library = (name, f) => kernel(name, 4096, () => { let s = 0; for (let i = 0; i < 4096; i++) s += f(i * 0.001 + 0.01); return rounded(s); });
library('Math.sin + Math.cos', x => Math.sin(x) + Math.cos(x));
library('Math.atan2', x => Math.atan2(x, 2));
library('Math.exp + Math.log', x => Math.exp(-x) + Math.log(x));
library('Math.pow(x, 2.2)', x => Math.pow(x, 2.2));
library('x ** 2', x => x ** 2);
library('Math.hypot of 3', x => Math.hypot(x, 1, 2));
library('Math.round + abs + sign', x => Math.round(x * 10) + Math.abs(1 - x) + Math.sign(x - 2));

// --- typed arrays against arrays

kernel('sieve (Uint8Array)', 8192, () => {
  const composite = new Uint8Array(8192);
  let count = 0;
  for (let i = 2; i < 8192; i++) { if (composite[i] === 0) { count++; for (let k = i * i; k < 8192; k += i) composite[k] = 1; } }
  return count;
});
kernel('sieve (array of booleans)', 8192, () => {
  const composite = new Array(8192).fill(false);
  let count = 0;
  for (let i = 2; i < 8192; i++) { if (!composite[i]) { count++; for (let k = i * i; k < 8192; k += i) composite[k] = true; } }
  return count;
});
const M = 32, flatA = new Float64Array(M * M), flatB = new Float64Array(M * M), flatC = new Float64Array(M * M);
for (let i = 0; i < M * M; i++) { flatA[i] = (i % 13) + 0.5; flatB[i] = (i % 7) - 1.25; }
const listA = Array.from(flatA), listB = Array.from(flatB), listC = new Array(M * M).fill(0);
const rows = list => { const out = []; for (let i = 0; i < M; i++) out.push(list.slice(i * M, i * M + M)); return out; };
const rowsA = rows(listA), rowsB = rows(listB), rowsC = rows(listC);
kernel('matrix multiply (Float64Array)', M * M * M, () => {
  for (let i = 0; i < M; i++) for (let k = 0; k < M; k++) { let s = 0; for (let j = 0; j < M; j++) s += flatA[i * M + j] * flatB[j * M + k]; flatC[i * M + k] = s; }
  return flatC[5] + flatC[M * M - 1];
});
kernel('matrix multiply (array)', M * M * M, () => {
  for (let i = 0; i < M; i++) for (let k = 0; k < M; k++) { let s = 0; for (let j = 0; j < M; j++) s += listA[i * M + j] * listB[j * M + k]; listC[i * M + k] = s; }
  return listC[5] + listC[M * M - 1];
});
kernel('matrix multiply (array of arrays)', M * M * M, () => {
  for (let i = 0; i < M; i++) for (let k = 0; k < M; k++) { let s = 0; for (let j = 0; j < M; j++) s += rowsA[i][j] * rowsB[j][k]; rowsC[i][k] = s; }
  return rowsC[0][5] + rowsC[M - 1][M - 1];
});
const crcTable = new Int32Array(256), bytes = new Uint8Array(4096);
for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; crcTable[i] = c; }
for (let i = 0; i < 4096; i++) bytes[i] = i * 31;
kernel('crc32 (Int32Array table)', 4096, () => { let c = -1; for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; });
const words = new Uint32Array(64), roundKeys = new Uint32Array(64);
for (let i = 0; i < 64; i++) roundKeys[i] = Math.imul(i + 1, 0x9E3779B9);
kernel('sha-256 block (Uint32Array, rotates)', 64, () => {
  for (let i = 0; i < 16; i++) words[i] = Math.imul(i, 0x01010101);
  for (let i = 16; i < 64; i++) {
    const p = words[i - 15], q = words[i - 2];
    const s0 = ((p >>> 7) | (p << 25)) ^ ((p >>> 18) | (p << 14)) ^ (p >>> 3), s1 = ((q >>> 17) | (q << 15)) ^ ((q >>> 19) | (q << 13)) ^ (q >>> 10);
    words[i] = (words[i - 16] + s0 + words[i - 7] + s1) | 0;
  }
  let a = 0x6a09e667, b = 0xbb67ae85 | 0, c = 0x3c6ef372, d = 0xa54ff53a | 0, e = 0x510e527f, f = 0x9b05688c | 0, g = 0x1f83d9ab, h = 0x5be0cd19;
  for (let i = 0; i < 64; i++) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)), t1 = (h + s1 + ((e & f) ^ (~e & g)) + roundKeys[i] + words[i]) | 0;
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)), t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  return (a ^ e) >>> 0;
});
const F = 256, re = new Float64Array(F), im = new Float64Array(F);
kernel('fft of 256 (Float64Array)', 1024, () => {
  for (let i = 0; i < F; i++) { re[i] = (i * 37) % 17; im[i] = 0; }
  for (let i = 1, j = 0; i < F; i++) { let bit = F >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; } }
  for (let len = 2; len <= F; len <<= 1) {
    const angle = -2 * Math.PI / len, wr = Math.cos(angle), wi = Math.sin(angle), half = len >> 1;
    for (let i = 0; i < F; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const p = i + k, q = p + half, xr = re[q] * cr - im[q] * ci, xi = re[q] * ci + im[q] * cr;
        re[q] = re[p] - xr; im[q] = im[p] - xi; re[p] += xr; im[p] += xi;
        const next = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = next;
      }
    }
  }
  return rounded(re[3] + im[7]);
});
const evalA = (i, j) => 1 / ((i + j) * (i + j + 1) / 2 + i + 1);
kernel('spectral norm step (array, small call inside)', 48 * 48, () => {
  const u = new Array(48).fill(1), v = new Array(48).fill(0);
  for (let i = 0; i < 48; i++) { let s = 0; for (let j = 0; j < 48; j++) s += evalA(i, j) * u[j]; v[i] = s; }
  return rounded(v[0] + v[47]);
});
const perm = new Uint8Array(512);
for (let i = 0; i < 512; i++) perm[i] = Math.imul(i & 255, 167) + 13;
const fade = t => t * t * t * (t * (t * 6 - 15) + 10), lerp = (t, a, b) => a + t * (b - a);
const grad = (hash, x, y) => { const h = hash & 3; return (h & 1 ? -x : x) + (h & 2 ? -y : y); };
const noise = (x, y) => {
  const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
  x -= Math.floor(x); y -= Math.floor(y);
  const u = fade(x), v = fade(y), A = perm[X] + Y, B = perm[X + 1] + Y;
  return lerp(v, lerp(u, grad(perm[A], x, y), grad(perm[B], x - 1, y)), lerp(u, grad(perm[A + 1], x, y - 1), grad(perm[B + 1], x - 1, y - 1)));
};
kernel('perlin noise 2d (small functions, Uint8Array)', 4096, () => { let s = 0; for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) s += noise(x * 0.17, y * 0.23); return rounded(s); });

// --- n-body: the same steps over objects and over one typed array

const start = [ [ 0, 0, 0, 0, 0, 0, 39.47 ], [ 4.84, -1.16, -0.1, 0.6, 2.81, -0.02, 0.037 ], [ 8.34, 4.12, -0.4, -1.01, 1.82, 0.008, 0.011 ], [ 12.89, -15.11, -0.22, 1.08, 0.86, -0.01, 0.0017 ], [ 15.37, -25.9, 0.179, 0.979, 0.594, -0.034, 0.002 ] ];
class Body { constructor([ x, y, z, vx, vy, vz, mass ]) { this.x = x; this.y = y; this.z = z; this.vx = vx; this.vy = vy; this.vz = vz; this.mass = mass; } }
kernel('n-body (class instances)', 100 * 10, () => {
  const bodies = start.map(row => new Body(row));
  for (let step = 0; step < 100; step++) {
    for (let i = 0; i < 5; i++) {
      const a = bodies[i];
      for (let j = i + 1; j < 5; j++) {
        const b = bodies[j], dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z, d2 = dx * dx + dy * dy + dz * dz, mag = 0.01 / (d2 * Math.sqrt(d2));
        a.vx -= dx * b.mass * mag; a.vy -= dy * b.mass * mag; a.vz -= dz * b.mass * mag;
        b.vx += dx * a.mass * mag; b.vy += dy * a.mass * mag; b.vz += dz * a.mass * mag;
      }
    }
    for (const b of bodies) { b.x += 0.01 * b.vx; b.y += 0.01 * b.vy; b.z += 0.01 * b.vz; }
  }
  return bodies[1].x + bodies[4].y;
});
const flatBodies = new Float64Array(35);
kernel('n-body (Float64Array)', 100 * 10, () => {
  const b = flatBodies;
  for (let i = 0; i < 5; i++) for (let k = 0; k < 7; k++) b[i * 7 + k] = start[i][k];
  for (let step = 0; step < 100; step++) {
    for (let i = 0; i < 35; i += 7) for (let j = i + 7; j < 35; j += 7) {
      const dx = b[i] - b[j], dy = b[i + 1] - b[j + 1], dz = b[i + 2] - b[j + 2], d2 = dx * dx + dy * dy + dz * dz, mag = 0.01 / (d2 * Math.sqrt(d2));
      const mi = b[i + 6] * mag, mj = b[j + 6] * mag;
      b[i + 3] -= dx * mj; b[i + 4] -= dy * mj; b[i + 5] -= dz * mj;
      b[j + 3] += dx * mi; b[j + 4] += dy * mi; b[j + 5] += dz * mi;
    }
    for (let i = 0; i < 35; i += 7) { b[i] += 0.01 * b[i + 3]; b[i + 1] += 0.01 * b[i + 4]; b[i + 2] += 0.01 * b[i + 5]; }
  }
  return rounded(b[7] + b[29]);
});

report('kernels-math');
