// profdata.mjs <binary> <in.profraw> <out.profdata>: a -fprofile-generate run's raw profile as LLVM's indexed format
// (version 5), what -fprofile-use reads: llvm-profdata merge without LLVM. One raw file, no value profiles
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const [bin, src, dst] = process.argv.slice(2);
const raw = readFileSync(src);
const q = (b, o) => b.readBigUInt64LE(o);
if (q(raw, 0) !== 0xff6c70726f667281n) throw new Error('not a 64-bit little-endian raw profile');
const version = q(raw, 8);
const [ids, nd, padC0, nc, padC1, nb, padB, namesSize] = [16, 24, 32, 40, 48, 56, 64, 72].map(o => Number(q(raw, o)));
const cdelta = q(raw, 80);
const D = 128 + ids, C = D + nd * 64 + padC0, N = C + nc * 8 + padC1 + nb + padB;

// zig's Mach-O linker leaves a rebase on each record's counter pointer, so dyld slides it: the binary's own copy is right
let cur = null; const secs = {};
for (const l of execFileSync('otool', ['-l', bin], { maxBuffer: 1 << 28 }).toString().split('\n')) {
  const t = l.trim().split(/\s+/);
  if (t[0] === 'sectname') secs[cur = t[1]] = {};
  else if (cur && ['size', 'offset'].includes(t[0]) && t.length > 1) secs[cur][t[0]] = Number(t[1]);
}
const sec = secs.__llvm_prf_data;
if (!sec || sec.size !== nd * 64) throw new Error('the profile is not this binary\'s');
const own = readFileSync(bin).subarray(sec.offset, sec.offset + sec.size);

const names = [];
for (let p = N; p < N + namesSize;) {
  const uleb = () => { let v = 0, s = 0, b; do { b = raw[p++]; v += (b & 127) * 2 ** s; s += 7; } while (b & 128); return v; };
  const len = uleb(), packed = uleb();
  if (!len && !packed) break;
  if (packed) throw new Error('compressed names: build with -mllvm -enable-name-compression=false');
  let from = p;
  for (let i = p; i <= p + len; i++) if (i === p + len || raw[i] === 1) { names.push(raw.subarray(from, i)); from = i + 1; }
  p += len;
}
const md5 = b => createHash('md5').update(b).digest().readBigUInt64LE(0);
const byRef = new Map(names.map(n => [md5(n), n]));
const funcs = new Map(); // name -> Map(hash -> counters)
for (let i = 0; i < nd; i++) {
  const o = D + i * 64, name = byRef.get(q(raw, o)), n = raw.readUInt32LE(o + 48);
  const off = Number(BigInt.asUintN(64, q(own, i * 64 + 16) - (cdelta - BigInt(i * 64))));
  if (!name || off + n * 8 > nc * 8) continue;
  const cs = Array.from({ length: n }, (_, k) => q(raw, C + off + k * 8));
  const key = name.toString('latin1'), hash = q(raw, o + 8);
  if (!funcs.has(key)) funcs.set(key, { name, hashes: new Map() });
  const prev = funcs.get(key).hashes.get(hash);
  funcs.get(key).hashes.set(hash, prev?.length === n ? prev.map((a, k) => a + cs[k]) : cs);
}

const all = []; let nfun = 0, maxF = 0n, maxI = 0n, total = 0n;
const big = (a, b) => a > b ? a : b;
for (const f of funcs.values()) for (const cs of f.hashes.values()) {
  if (!cs.length) continue;
  nfun++; maxF = big(maxF, cs[0]);
  for (let k = 0; k < cs.length; k++) { all.push(cs[k]); total += cs[k]; if (k) maxI = big(maxI, cs[k]); }
}
const sorted = all.slice().sort((a, b) => a < b ? 1 : a > b ? -1 : 0);
const cutoffs = [10000, 100000, 200000, 300000, 400000, 500000, 600000, 700000, 800000, 900000, 950000, 990000, 999000, 999900, 999990, 999999];
const u64 = (...v) => { const b = Buffer.alloc(v.length * 8); v.forEach((x, i) => b.writeBigUInt64LE(BigInt(x), i * 8)); return b; };
const entries = []; let acc = 0n, k = 0;
for (const c of cutoffs) {
  const want = (total * BigInt(c) + 999999n) / 1000000n;
  while (k < sorted.length && acc < want) acc += sorted[k++];
  entries.push(u64(c, k ? sorted[k - 1] : 0, k));
}
const summary = Buffer.concat([u64(6, entries.length, nfun, all.length, sorted[0] ?? 0, maxI, maxF, total), ...entries]);

const items = [...funcs.values()].map(f => ({ hash: md5(f.name), name: f.name, data: Buffer.concat([...f.hashes].map(([h, cs]) => Buffer.concat([u64(h, cs.length, ...cs), Buffer.alloc(8, 0).fill(8, 0, 1)]))) }));
let nbuckets = 64;
while (items.length * 4 > nbuckets * 3) nbuckets *= 2;
const buckets = Array.from({ length: nbuckets }, () => []);
for (const it of items) buckets[Number(it.hash & BigInt(nbuckets - 1))].push(it);
const base = 40 + summary.length, parts = [], offs = []; let size = 0;
const put = b => { parts.push(b); size += b.length; };
for (const b of buckets) {
  if (!b.length) { offs.push(0); continue; }
  offs.push(base + size);
  const n = Buffer.alloc(2); n.writeUInt16LE(b.length); put(n);
  for (const it of b) { put(u64(it.hash, it.name.length, it.data.length)); put(it.name); put(it.data); }
}
if ((base + size) % 8) put(Buffer.alloc(8 - (base + size) % 8));
writeFileSync(dst, Buffer.concat([u64(0x8169666f72706cffn, 5n | (version & 0xff00000000000000n), 0, 0, base + size), summary, ...parts, u64(nbuckets, items.length, ...offs)]));
console.log(`${nfun} functions, ${all.length} counters`);
