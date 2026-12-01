// the language operations a frame is made of
import { bench, report } from './harness.js';

class Vec {
  constructor(x, y, z) { this.x = x; this.y = y; this.z = z; }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  get length() { return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z); }
}
class Base { area() { return 1; } }
class Square extends Base { constructor(s) { super(); this.s = s; } area() { return this.s * this.s; } }
class Circle extends Base { constructor(r) { super(); this.r = r; } area() { return 3 * this.r * this.r; } }
class Rect extends Base { constructor(w, h) { super(); this.w = w; this.h = h; } area() { return this.w * this.h; } }

const N = 1024;
const vecs = [], plain = [], mixed = [], shapes = [], numbers = [], keys = [], objects = [];
for (let i = 0; i < N; i++) {
  vecs.push(new Vec(i, i + 1, i + 2));
  plain.push({ x: i, y: i + 1, z: i + 2 });
  // four layouts with x in different places
  mixed.push(i % 4 === 0 ? { x: i } : i % 4 === 1 ? { a: 1, x: i } : i % 4 === 2 ? { a: 1, b: 2, x: i } : { a: 1, b: 2, c: 3, x: i });
  shapes.push(i % 3 === 0 ? new Square(i) : i % 3 === 1 ? new Circle(i) : new Rect(i, 2));
  numbers.push(i * 0.5);
  keys.push(`key${i}`);
  objects.push({ id: i });
}
const floats = new Float32Array(N), ints = new Uint16Array(N);
const map = new Map(), weak = new WeakMap(), set = new Set(), dict = {};
for (let i = 0; i < N; i++) {
  map.set(keys[i], i);
  weak.set(objects[i], i);
  set.add(i * 3);
  dict[keys[i]] = i;
}
// what three.js's objects look like: some properties defined with descriptors, as Object3D's position and Material's id are
class Defined {
  constructor(i) {
    this.a = i;
    Object.defineProperty(this, 'id', { value: i });
    Object.defineProperties(this, { position: { configurable: true, enumerable: true, value: { x: i } } });
    this.b = i + 1;
  }
}
const defined = [], byNumber = {}, wide = [];
for (let i = 0; i < N; i++) defined.push(new Defined(i));
// gl enums as keys, the way a state cache holds them
for (let i = 0; i < 64; i++) byNumber[2800 + i * 7] = i;
// more properties than a material has
for (let i = 0; i < 64; i++) { const o = {}; for (let k = 0; k < 300; k++) o[`p${k}`] = k; o.last = i; wide.push(o); }
// three.js asks every object what it is by flags most of them lack (object.isSkinnedMesh), three classes down from
// the one that would define them, and its render items are one layout with a field only some were given
class Dispatcher { on() { return 1; } }
class Node3 extends Dispatcher { constructor(i) { super(); this.isNode3 = true; this.id = i; this.visible = true; } step() { return this.id; } }
class Solid extends Node3 { constructor(i) { super(i); this.isSolid = true; this.order = i & 7; } }
const solids = [], items = [];
for (let i = 0; i < N; i++) {
  solids.push(new Solid(i));
  const item = { id: i, order: i & 7, z: i * 0.5 };
  if (i % 2 === 0) item.variant = i;
  items.push(item);
}
const add3 = (a, b, c) => a + b + c;
const sum = (...rest) => { let s = 0; for (let i = 0; i < rest.length; i++) s += rest[i]; return s; };
const makeCounter = () => { let c = 0; return () => ++c; };

bench('property read, one class', n => { let s = 0; for (let i = 0; i < n; i++) { const v = vecs[i & 1023]; s += v.x + v.y + v.z; } return s; });
bench('property read, object literal', n => { let s = 0; for (let i = 0; i < n; i++) { const v = plain[i & 1023]; s += v.x + v.y + v.z; } return s; });
bench('property read, four layouts', n => { let s = 0; for (let i = 0; i < n; i++) s += mixed[i & 1023].x; return s; });
bench('property read, defined with a descriptor', n => { let s = 0; for (let i = 0; i < n; i++) s += defined[i & 1023].id; return s; });
bench('property read, beside a descriptor one', n => { let s = 0; for (let i = 0; i < n; i++) { const d = defined[i & 1023]; s += d.a + d.b; } return s; });
bench('property read, object of 300 properties', n => { let s = 0; for (let i = 0; i < n; i++) s += wide[i & 63].last; return s; });
bench('property read, absent, object literal', n => { let s = 0; for (let i = 0; i < n; i++) if (plain[i & 1023].w === undefined) s++; return s; });
bench('property read, absent, one class', n => { let s = 0; for (let i = 0; i < n; i++) if (vecs[i & 1023].w === undefined) s++; return s; });
bench('property read, absent, three classes deep', n => { let s = 0; for (let i = 0; i < n; i++) if (!solids[i & 1023].isSkinned) s++; return s; });
bench('property read, absent in half the objects', n => { let s = 0; for (let i = 0; i < n; i++) if (items[i & 1023].variant === undefined) s++; return s; });
bench('property read, own, three classes deep', n => { let s = 0; for (let i = 0; i < n; i++) { const o = solids[i & 1023]; if (o.isSolid && o.visible) s += o.order; } return s; });
bench('method call, two classes up', n => { let s = 0; for (let i = 0; i < n; i++) s += solids[i & 1023].step(); return s; });
bench('method call, three classes up', n => { let s = 0; for (let i = 0; i < n; i++) s += solids[i & 1023].on(); return s; });
bench('property read, number key', n => { let s = 0; for (let i = 0; i < n; i++) s += byNumber[2800 + (i & 63) * 7]; return s; });
bench('property write, number key', n => { for (let i = 0; i < n; i++) byNumber[2800 + (i & 63) * 7] = i; return byNumber[2800]; });
bench('property write', n => { for (let i = 0; i < n; i++) { const v = vecs[i & 1023]; v.x = i; v.y = i; } return vecs[5].x; });
bench('property read by computed key', n => { let s = 0; for (let i = 0; i < n; i++) s += dict[keys[i & 1023]]; return s; });
bench('getter', n => { let s = 0; for (let i = 0; i < n; i++) s += vecs[i & 1023].length; return s; });
bench('method call', n => { let s = 0; const a = vecs[3]; for (let i = 0; i < n; i++) s += a.dot(vecs[i & 1023]); return s; });
bench('method call, three classes', n => { let s = 0; for (let i = 0; i < n; i++) s += shapes[i & 1023].area(); return s; });
bench('function call', n => { let s = 0; for (let i = 0; i < n; i++) s += add3(i, 1, 2); return s; });
bench('closure call', n => { const next = makeCounter(); let s = 0; for (let i = 0; i < n; i++) s += next(); return s; });
bench('rest arguments call', n => { let s = 0; for (let i = 0; i < n; i++) s += sum(i, 1, 2, 3); return s; });
bench('spread call', n => { const args = [ 1, 2, 3 ]; let s = 0; for (let i = 0; i < n; i++) s += add3(...args); return s; });
bench('array read', n => { let s = 0; for (let i = 0; i < n; i++) s += numbers[i & 1023]; return s; });
bench('array write', n => { for (let i = 0; i < n; i++) numbers[i & 1023] = i; return numbers[7]; });
bench('Float32Array read', n => { let s = 0; for (let i = 0; i < n; i++) s += floats[i & 1023]; return s; });
bench('Float32Array write', n => { for (let i = 0; i < n; i++) floats[i & 1023] = i; return floats[7]; });
bench('Uint16Array write', n => { for (let i = 0; i < n; i++) ints[i & 1023] = i; return ints[7]; });
bench('array push and pop', n => { const a = []; let s = 0; for (let i = 0; i < n; i++) { a.push(i); if ((i & 7) === 7) for (let k = 0; k < 8; k++) s += a.pop(); } return s; });
bench('for-of over an array', n => { let s = 0; for (let r = 0; r < n; r += 1024) for (const v of numbers) s += v; return s; });
bench('forEach with a closure', n => { let s = 0; for (let r = 0; r < n; r += 1024) numbers.forEach(v => { s += v; }); return s; });
bench('object literal allocation', n => { let s = 0; for (let i = 0; i < n; i++) { const o = { x: i, y: 1, z: 2 }; s += o.x; } return s; });
bench('class instance allocation', n => { let s = 0; for (let i = 0; i < n; i++) { const o = new Vec(i, 1, 2); s += o.x; } return s; });
bench('array literal allocation', n => { let s = 0; for (let i = 0; i < n; i++) { const o = [ i, 1, 2 ]; s += o[0]; } return s; });
bench('array destructuring', n => { let s = 0; const pair = [ 1, 2 ]; for (let i = 0; i < n; i++) { const [ a, b ] = pair; s += a + b; } return s; });
bench('object destructuring', n => { let s = 0; for (let i = 0; i < n; i++) { const { x, y } = plain[i & 1023]; s += x + y; } return s; });
bench('Map get, string key', n => { let s = 0; for (let i = 0; i < n; i++) s += map.get(keys[i & 1023]); return s; });
bench('Map set, string key', n => { for (let i = 0; i < n; i++) map.set(keys[i & 1023], i); return map.size; });
bench('WeakMap get', n => { let s = 0; for (let i = 0; i < n; i++) s += weak.get(objects[i & 1023]); return s; });
bench('Set has', n => { let s = 0; for (let i = 0; i < n; i++) if (set.has(i & 4095)) s++; return s; });
bench('string concatenation', n => { let s = 0; for (let i = 0; i < n; i++) { const t = keys[i & 1023] + '_' + (i & 7); s += t.length; } return s; });
bench('string comparison', n => { let s = 0; for (let i = 0; i < n; i++) if (keys[i & 1023] === keys[(i + 1) & 1023]) s++; return s + n; });
bench('Math.sqrt and Math.sin', n => { let s = 0; for (let i = 0; i < n; i++) s += Math.sqrt(i) + Math.sin(i * 0.001); return s; });
bench('Math.floor, min and max', n => { let s = 0; for (let i = 0; i < n; i++) s += Math.floor(i * 0.37) + Math.min(i, 500) + Math.max(i & 15, 3); return s; });
bench('instanceof', n => { let s = 0; for (let i = 0; i < n; i++) if (shapes[i & 1023] instanceof Circle) s++; return s; });
bench('typeof and undefined checks', n => { let s = 0; for (let i = 0; i < n; i++) { const o = mixed[i & 1023]; if (typeof o.x === 'number' && o.c !== undefined) s++; } return s; });
bench('try block entered', n => { let s = 0; for (let i = 0; i < n; i++) { try { s += i & 3; } catch (e) { s = 0; } } return s; });
bench('array sort, 64 numbers, comparator', n => { const a = new Array(64); let s = 0; for (let r = 0; r < n; r += 64) { for (let i = 0; i < 64; i++) a[i] = (i * 7919) % 64; a.sort((x, y) => x - y); s += a[5]; } return s; });
bench('array of objects sort, 64, by field', n => { const a = plain.slice(0, 64); let s = 0; for (let r = 0; r < n; r += 64) { for (let i = 0; i < 64; i++) a[i].z = (i * 7919) % 64; a.sort((p, q) => p.z - q.z); s += a[5].z; } return s; });

report('js');
