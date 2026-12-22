// data structures written in JavaScript, and the built-in ones under the loads that programs put on them
import { kernel, report } from './harness.js';

const N = 1024;
const next = seed => (seed * 16807) % 2147483647;
const numbers = [], keys = [];
for (let i = 0, seed = 1; i < N; i++) { seed = next(seed); numbers.push(seed % 100000); keys.push(`k${seed % 5000}`); }

// --- linked objects

class ListNode { constructor(value, next) { this.value = value; this.next = next; } }
const makeList = () => { let head = null; for (let i = 0; i < N; i++) head = new ListNode(i, head); return head; };
kernel('linked list: build', N, () => makeList().value);
const list = makeList();
kernel('linked list: walk', N, () => { let s = 0; for (let node = list; node !== null; node = node.next) s += node.value; return s; });
const bottomUp = depth => depth === 0 ? { left: null, right: null } : { left: bottomUp(depth - 1), right: bottomUp(depth - 1) };
const countNodes = tree => tree.left === null ? 1 : 1 + countNodes(tree.left) + countNodes(tree.right);
kernel('binary trees: build and count', 1023, () => countNodes(bottomUp(9)));
const insert = (root, key) => {
  if (root === null) return { key, left: null, right: null };
  let node = root;
  for (;;) {
    if (key === node.key) return root;
    if (key < node.key) { if (node.left === null) { node.left = { key, left: null, right: null }; return root; } node = node.left; }
    else { if (node.right === null) { node.right = { key, left: null, right: null }; return root; } node = node.right; }
  }
};
const makeSearchTree = () => { let root = null; for (const n of numbers) root = insert(root, n); return root; };
kernel('search tree: insert', N, () => makeSearchTree().key);
const searchTree = makeSearchTree();
kernel('search tree: look up', N, () => { let found = 0; for (let i = 0; i < N; i++) { const key = numbers[i] + (i & 1); let node = searchTree; while (node !== null && node.key !== key) node = key < node.key ? node.left : node.right; if (node !== null) found++; } return found; });

// --- arrays as structures

class Heap {
  constructor() { this.items = []; }
  push(x) { const a = this.items; let i = a.length; a.push(x); while (i > 0) { const p = (i - 1) >> 1; if (a[p] <= x) break; a[i] = a[p]; i = p; } a[i] = x; }
  pop() {
    const a = this.items, top = a[0], x = a.pop(), n = a.length;
    if (n > 0) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && a[c + 1] < a[c]) c++; if (a[c] >= x) break; a[i] = a[c]; i = c; } a[i] = x; }
    return top;
  }
}
kernel('binary heap of numbers: push all, pop all', N, () => { const h = new Heap(); for (let i = 0; i < N; i++) h.push(numbers[i]); let s = 0; for (let i = 0; i < N; i++) s = (s * 31 + h.pop()) | 0; return s; });
class HeapBy {
  constructor(compare) { this.items = []; this.compare = compare; }
  push(x) { const a = this.items; let i = a.length; a.push(x); while (i > 0) { const p = (i - 1) >> 1; if (this.compare(a[p], x) <= 0) break; a[i] = a[p]; i = p; } a[i] = x; }
  pop() {
    const a = this.items, top = a[0], x = a.pop(), n = a.length;
    if (n > 0) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && this.compare(a[c + 1], a[c]) < 0) c++; if (this.compare(a[c], x) >= 0) break; a[i] = a[c]; i = c; } a[i] = x; }
    return top;
  }
}
const jobs = numbers.map((cost, id) => ({ id, cost }));
kernel('binary heap of objects, comparator in a field', N, () => { const h = new HeapBy((p, q) => p.cost - q.cost); for (let i = 0; i < N; i++) h.push(jobs[i]); let s = 0; for (let i = 0; i < N; i++) s = (s * 31 + h.pop().cost) | 0; return s; });
const quicksort = (a, lo, hi) => { while (lo < hi) { const pivot = a[(lo + hi) >> 1]; let i = lo, j = hi; while (i <= j) { while (a[i] < pivot) i++; while (a[j] > pivot) j--; if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; } } quicksort(a, lo, j); lo = i; } };
const digest = a => { let s = 0; for (let i = 0; i < a.length; i++) s = (s * 31 + a[i]) | 0; return s; };
kernel('quicksort (array)', N, () => { const a = numbers.slice(); quicksort(a, 0, N - 1); return digest(a); });
const typedNumbers = Int32Array.from(numbers);
kernel('quicksort (Int32Array)', N, () => { const a = typedNumbers.slice(); quicksort(a, 0, N - 1); return digest(a); });
kernel('Array.sort, comparator', N, () => digest(numbers.slice().sort((x, y) => x - y)));
class Ring { constructor(size) { this.buffer = new Array(size).fill(0); this.mask = size - 1; this.head = 0; this.tail = 0; } push(x) { this.buffer[this.tail++ & this.mask] = x; } shift() { return this.buffer[this.head++ & this.mask]; } }
kernel('ring buffer: push and shift', N, () => { const q = new Ring(64); let s = 0; for (let i = 0; i < N; i++) { q.push(i); if (i >= 32) s += q.shift(); } return s; });
kernel('array as a queue: push and shift', N, () => { const q = []; let s = 0; for (let i = 0; i < N; i++) { q.push(i); if (i >= 32) s += q.shift(); } return s; });
kernel('array: push from empty', N, () => { const a = []; for (let i = 0; i < N; i++) a.push(i); return a.length + a[N - 1]; });
kernel('array: splice in and out of the middle', 256, () => { const a = numbers.slice(0, 64); let s = 0; for (let i = 0; i < 128; i++) { a.splice(i & 63, 0, i); s += a.splice((i * 7) & 63, 1)[0]; } return s; });
kernel('map, filter, reduce', N, () => numbers.map(x => x * 2).filter(x => x % 3 === 0).reduce((a, b) => a + b, 0));
const small = numbers.slice(0, 16);
kernel('spread copy of 16', 64 * 16, () => { let s = 0; for (let i = 0; i < 64; i++) { const a = [ ...small ]; a[0] = i; s += a[0] + a[15]; } return s; });

// --- grids, graphs, tables

const S = 48;
const life = (make, copy) => () => {
  let a = make(), b = make();
  for (let i = 0; i < S * S; i++) a[i] = numbers[i & 1023] & 1;
  for (let step = 0; step < 2; step++) {
    for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
      const i = y * S + x, n = a[i - S - 1] + a[i - S] + a[i - S + 1] + a[i - 1] + a[i + 1] + a[i + S - 1] + a[i + S] + a[i + S + 1];
      b[i] = n === 3 || (n === 2 && a[i] === 1) ? 1 : 0;
    }
    const t = a; a = b; b = t;
  }
  let alive = 0;
  for (let i = 0; i < S * S; i++) alive += a[i];
  return alive;
};
kernel('game of life (Uint8Array)', 2 * S * S, life(() => new Uint8Array(S * S)));
kernel('game of life (array)', 2 * S * S, life(() => new Array(S * S).fill(0)));
const graph = [];
for (let i = 0; i < N; i++) graph.push([ (i * 7 + 1) % N, (i * 13 + 5) % N, (i + 1) % N ]);
kernel('breadth-first search (arrays of neighbours)', 3 * N, () => {
  const distance = new Array(N).fill(-1), queue = [ 0 ];
  distance[0] = 0;
  let sum = 0;
  for (let head = 0; head < queue.length; head++) { const node = queue[head]; sum += distance[node]; for (const to of graph[node]) if (distance[to] === -1) { distance[to] = distance[node] + 1; queue.push(to); } }
  return sum;
});
kernel('union-find (array, path halving)', N, () => {
  const parent = []; let groups = N;
  for (let i = 0; i < N; i++) parent.push(i);
  const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let i = 0; i < N; i++) { const a = find(i), b = find(numbers[i] & 1023); if (a !== b) { parent[a] = b; groups--; } }
  return groups;
});
kernel('knapsack (Int32Array)', 32 * 512, () => { const best = new Int32Array(512); for (let i = 0; i < 32; i++) { const w = 1 + numbers[i] % 60, v = numbers[i + 32] % 1000; for (let c = 511; c >= w; c--) { const t = best[c - w] + v; if (t > best[c]) best[c] = t; } } return best[511]; });
class OpenTable {
  constructor(size) { this.mask = size - 1; this.keys = new Int32Array(size).fill(-1); this.values = new Float64Array(size); }
  slot(key) { let i = Math.imul(key, 0x9E3779B1) >>> 8 & this.mask; while (this.keys[i] !== -1 && this.keys[i] !== key) i = (i + 1) & this.mask; return i; }
  set(key, value) { const i = this.slot(key); this.keys[i] = key; this.values[i] = value; }
  get(key) { const i = this.slot(key); return this.keys[i] === key ? this.values[i] : 0; }
}
kernel('hash table by hand (typed arrays in a class)', 2 * N, () => { const t = new OpenTable(4096); for (let i = 0; i < N; i++) t.set(numbers[i], i); let s = 0; for (let i = 0; i < N; i++) s += t.get(numbers[i]); return s; });

// --- built-in collections

kernel('Map, number keys: fill and read', 2 * N, () => { const m = new Map(); for (let i = 0; i < N; i++) m.set(numbers[i], i); let s = 0; for (let i = 0; i < N; i++) s += m.get(numbers[i]); return s; });
kernel('Map, string keys: count words', N, () => { const m = new Map(); for (let i = 0; i < N; i++) m.set(keys[i], (m.get(keys[i]) ?? 0) + 1); return m.size; });
kernel('object as a dictionary: count words', N, () => { const o = {}; for (let i = 0; i < N; i++) o[keys[i]] = (o[keys[i]] ?? 0) + 1; let s = 0; for (const k in o) s += o[k]; return s; });
kernel('Set: add, has, delete', 3 * N, () => { const set = new Set(); let s = 0; for (let i = 0; i < N; i++) set.add(numbers[i]); for (let i = 0; i < N; i++) if (set.has(i)) s++; for (let i = 0; i < N; i++) if (set.delete(numbers[i])) s++; return s; });
kernel('LRU cache on a Map', N, () => {
  const cache = new Map(); let hits = 0;
  for (let i = 0; i < N; i++) { const key = numbers[i] % 200, value = cache.get(key); if (value !== undefined) { hits++; cache.delete(key); } else if (cache.size >= 100) cache.delete(cache.keys().next().value); cache.set(key, i); }
  return hits;
});
const filled = new Map(numbers.map((x, i) => [ x, i ]));
kernel('Map: for-of with [key, value]', filled.size, () => { let s = 0; for (const [ k, v ] of filled) s += k ^ v; return s; });
function* count(n) { for (let i = 0; i < n; i++) yield i; }
kernel('generator in for-of', N, () => { let s = 0; for (const x of count(N)) s += x; return s; });

// --- strings

const text = keys.join(' ');
kernel('split words with charCodeAt and slice', text.length, () => { let total = 0, from = 0; for (let i = 0; i <= text.length; i++) if (i === text.length || text.charCodeAt(i) === 32) { total += text.slice(from, i).length; from = i + 1; } return total; });
kernel('hash of a string (charCodeAt)', text.length, () => { let h = 5381; for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0; return h; });
kernel('string built one character at a time', N, () => { let s = ''; for (let i = 0; i < N; i++) s += 'abcdefgh'[i & 7]; return s.length + s.charCodeAt(N - 1); });
kernel('edit distance (string index, array rows)', 64 * 64, () => {
  const a = text.slice(0, 64), b = text.slice(100, 164); let row = [];
  for (let j = 0; j <= 64; j++) row.push(j);
  for (let i = 1; i <= 64; i++) { let diagonal = row[0]; row[0] = i; for (let j = 1; j <= 64; j++) { const up = row[j]; row[j] = Math.min(up + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1)); diagonal = up; } }
  return row[64];
});

// --- dispatch

const code = [];
for (let i = 0; i < 256; i++) code.push(i % 5);
kernel('interpreter loop (switch, stack in an array)', 256 * 4, () => {
  const stack = [ 1, 2, 3, 4 ]; let top = 4;
  for (let r = 0; r < 4; r++) for (let pc = 0; pc < code.length; pc++) switch (code[pc]) {
    case 0: stack[top++] = pc; break;
    case 1: stack[top - 1] = (stack[top - 1] + stack[top - 2]) | 0; break;
    case 2: { const t = stack[top - 1]; stack[top - 1] = stack[top - 2]; stack[top - 2] = t; break; }
    case 3: stack[top - 1] ^= 0x55; break;
    default: top--; stack[top - 1] = (stack[top - 1] - stack[top]) | 0;
  }
  return stack[top - 1];
});

report('kernels-data');
