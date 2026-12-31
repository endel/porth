// WOFF and WOFF2 fonts as the TrueType or OpenType file they were packed from: what the runtime reads. The build
// unpacks them, since a program carries no brotli decompressor.
import zlib from 'node:zlib';

// the tables WOFF2 names by a number (its flags' low six bits)
const known = ('cmapheadhheahmtxmaxpnameOS/2postcvt fpgmglyflocaprepCFF VORGEBDTEBLCgasphdmxkernLTSHPCLTVDMXvheavmtxBASEGDEFGPOSGSUBEBSCJSTFMATHCBDT'
  + 'CBLCCOLRCPALSVG sbixacntavarbdatblocbslncvarfdscfeatfmtxfvargvarhstyjustlcarmortmorxopbdproptrakZapfSilfGlatGlocFeatSill').match(/.{4}/g);

class Reader {
  constructor(bytes) { this.bytes = bytes; this.at = 0; }
  u8() { return this.bytes[this.at++]; }
  u16() { const v = this.bytes.readUInt16BE(this.at); this.at += 2; return v; }
  i16() { const v = this.bytes.readInt16BE(this.at); this.at += 2; return v; }
  u32() { const v = this.bytes.readUInt32BE(this.at); this.at += 4; return v; }
  take(n) { const v = this.bytes.subarray(this.at, this.at + n); this.at += n; return v; }
  // a number of seven bits a byte
  base128() {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const b = this.u8();
      v = v * 128 + (b & 127);
      if (b < 128) return v;
    }
    throw new Error('a length runs over');
  }
  // 255UInt16: small numbers in one byte
  short() {
    const b = this.u8();
    return b === 253 ? this.u16() : b === 254 ? this.u8() + 506 : b === 255 ? this.u8() + 253 : b;
  }
}

// a font file from its tables, [ tag, bytes ]
const sfnt = (flavor, tables) => {
  const pad = n => n + 3 & ~3, sorted = [ ...tables ].sort((a, b) => a[0] < b[0] ? -1 : 1), power = Math.floor(Math.log2(sorted.length)), range = 16 << power;
  const out = Buffer.alloc(12 + sorted.length * 16 + sorted.reduce((n, t) => n + pad(t[1].length), 0));
  out.writeUInt32BE(flavor, 0);
  [ sorted.length, range, power, sorted.length * 16 - range ].forEach((v, i) => out.writeUInt16BE(v, 4 + i * 2));
  const sum = (from, to) => { let s = 0; for (let i = from; i < to; i += 4) s = s + out.readUInt32BE(i) >>> 0; return s; };
  let at = 12 + sorted.length * 16, head = 0;
  sorted.forEach(([ tag, bytes ], i) => {
    out.write(tag, 12 + i * 16, 'latin1');
    bytes.copy(out, at);
    if (tag === 'head') out.writeUInt32BE(0, (head = at) + 8);
    out.writeUInt32BE(sum(at, at + pad(bytes.length)), 16 + i * 16);
    out.writeUInt32BE(at, 20 + i * 16);
    out.writeUInt32BE(bytes.length, 24 + i * 16);
    at += pad(bytes.length);
  });
  if (head) out.writeUInt32BE(0xb1b0afba - sum(0, out.length) >>> 0, head + 8);
  return out;
};

// WOFF2 keeps the outlines apart by kind: how many contours and points, the points' steps in one to four bytes
// each, instructions, boxes only where the points don't give them. Returns the tables glyf and loca, and each
// glyph's left edge
const outlines = bytes => {
  const r = new Reader(bytes);
  r.u16();
  const options = r.u16(), glyphs = r.u16(), longs = r.u16(), sizes = Array.from({ length: 7 }, () => r.u32());
  const [ contours, points, flags, steps, composites, boxes, code ] = sizes.map(n => new Reader(r.take(n)));
  const hasBox = boxes.take(Math.ceil(glyphs / 32) * 4), overlaps = options & 1 ? r.take(Math.ceil(glyphs / 8)) : null;
  const bit = (bits, i) => (bits[i >> 3] & 128 >> (i & 7)) !== 0;
  const parts = [], starts = [ 0 ], lefts = [];
  let size = 0;
  const put = (...list) => { for (const b of list) { parts.push(b); size += b.length; } };
  const shorts = list => { const b = Buffer.alloc(list.length * 2); list.forEach((v, i) => b.writeInt16BE(v << 16 >> 16, i * 2)); return b; };
  for (let g = 0; g < glyphs; g++) {
    const n = contours.i16();
    let left = 0;
    if (n === 0) {
      if (bit(hasBox, g)) throw new Error('an empty glyph has a box');
    } else if (n < 0) {
      // made of others: as it was, its instructions apart
      const from = composites.at, box = boxes.take(8);
      let more = true, coded = false;
      while (more) {
        const f = composites.u16();
        composites.at += 2 + (f & 1 ? 4 : 2) + (f & 8 ? 2 : f & 64 ? 4 : f & 128 ? 8 : 0);
        more = (f & 32) !== 0;
        coded ||= (f & 256) !== 0;
      }
      left = box.readInt16BE(0);
      put(shorts([ -1 ]), box, composites.bytes.subarray(from, composites.at));
      if (coded) { const length = steps.short(); put(shorts([ length ]), code.take(length)); }
    } else {
      const ends = [];
      let count = 0;
      for (let i = 0; i < n; i++) ends.push((count += points.short()) - 1);
      const xs = [], ys = [], on = [];
      let x = 0, y = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < count; i++) {
        const f = flags.u8(), k = f & 127, signed = (v, plus) => plus ? v : -v;
        let dx, dy;
        if (k < 10) { dx = 0; dy = signed(((k & 14) << 7) + steps.u8(), k & 1); }
        else if (k < 20) { dx = signed(((k - 10 & 14) << 7) + steps.u8(), k & 1); dy = 0; }
        else if (k < 84) {
          const j = k - 20, b = steps.u8();
          dx = signed(1 + (j & 48) + (b >> 4), k & 1);
          dy = signed(1 + ((j & 12) << 2) + (b & 15), k & 2);
        } else if (k < 120) {
          const j = k - 84;
          dx = signed(1 + (Math.floor(j / 12) << 8) + steps.u8(), k & 1);
          dy = signed(1 + ((j % 12 >> 2) << 8) + steps.u8(), k & 2);
        } else if (k < 124) {
          const a = steps.u8(), b = steps.u8(), c = steps.u8();
          dx = signed((a << 4) + (b >> 4), k & 1);
          dy = signed(((b & 15) << 8) + c, k & 2);
        } else {
          dx = signed(steps.u16(), k & 1);
          dy = signed(steps.u16(), k & 2);
        }
        x += dx; y += dy;
        xs.push(dx); ys.push(dy); on.push(f < 128 ? 1 : 0);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
      const length = steps.short(), box = bit(hasBox, g) ? boxes.take(8) : shorts([ x0, y0, x1, y1 ]);
      left = box.readInt16BE(0);
      put(shorts([ n ]), box, shorts([ ...ends, length ]), code.take(length));
      // each point's flag, how its steps are written: none for 0, a byte, or two
      const at = v => v === 0 ? [] : Math.abs(v) < 256 ? [ Math.abs(v) ] : [ v >> 8 & 255, v & 255 ];
      put(Buffer.from(on.map((o, i) => o | (xs[i] === 0 ? 16 : Math.abs(xs[i]) < 256 ? xs[i] > 0 ? 18 : 2 : 0)
        | (ys[i] === 0 ? 32 : Math.abs(ys[i]) < 256 ? ys[i] > 0 ? 36 : 4 : 0) | (i === 0 && overlaps && bit(overlaps, g) ? 64 : 0))), Buffer.from(xs.flatMap(at)), Buffer.from(ys.flatMap(at)));
    }
    if (size & 3) put(Buffer.alloc(4 - (size & 3)));
    starts.push(size);
    lefts.push(left);
  }
  const loca = Buffer.alloc(starts.length * (longs ? 4 : 2));
  starts.forEach((v, i) => longs ? loca.writeUInt32BE(v, i * 4) : loca.writeUInt16BE(v / 2, i * 2));
  return { glyf: Buffer.concat(parts), loca, lefts };
};

// the left edges WOFF2 leaves out of hmtx where they are the outlines'
const widths = (bytes, count, glyphs, lefts) => {
  const r = new Reader(bytes), omitted = r.u8(), out = Buffer.alloc(count * 4 + (glyphs - count) * 2);
  for (let i = 0; i < count; i++) out.writeUInt16BE(r.u16(), i * 4);
  for (let i = 0; i < count; i++) out.writeInt16BE(omitted & 1 ? lefts[i] : r.i16(), i * 4 + 2);
  for (let i = count; i < glyphs; i++) out.writeInt16BE(omitted & 2 ? lefts[i] : r.i16(), count * 4 + (i - count) * 2);
  return out;
};

const fromWoff = bytes => {
  const r = new Reader(bytes);
  r.at = 4;
  const flavor = r.u32();
  r.at = 12;
  const n = r.u16(), tables = [];
  r.at = 44;
  for (let i = 0; i < n; i++) {
    const tag = r.take(4).toString('latin1'), at = r.u32(), packed = r.u32(), length = r.u32(), data = bytes.subarray(at, at + packed);
    r.u32();
    tables.push([ tag, packed < length ? zlib.inflateSync(data) : data ]);
  }
  return sfnt(flavor, tables);
};

const fromWoff2 = bytes => {
  const r = new Reader(bytes);
  r.at = 4;
  const flavor = r.u32();
  if (flavor === 0x74746366) throw new Error('a collection of fonts');
  r.at = 12;
  const n = r.u16(), list = [];
  r.at = 20;
  const packed = r.u32();
  r.at = 48;
  for (let i = 0; i < n; i++) {
    const f = r.u8(), tag = (f & 63) === 63 ? r.take(4).toString('latin1') : known[f & 63], version = f >> 6, length = r.base128();
    const changed = tag === 'glyf' || tag === 'loca' ? version === 0 : version !== 0;
    list.push({ tag, changed, length: changed ? r.base128() : length });
  }
  const all = new Reader(zlib.brotliDecompressSync(r.take(packed)));
  for (const t of list) t.bytes = all.take(t.length);
  const get = tag => list.find(t => t.tag === tag);
  let lefts = null;
  if (get('glyf')?.changed) {
    const made = outlines(get('glyf').bytes);
    get('glyf').bytes = made.glyf;
    get('loca').bytes = made.loca;
    lefts = made.lefts;
  }
  if (get('hmtx')?.changed) get('hmtx').bytes = widths(get('hmtx').bytes, get('hhea').bytes.readUInt16BE(34), get('maxp').bytes.readUInt16BE(4), lefts);
  return sfnt(flavor, list.map(t => [ t.tag, t.bytes ]));
};

/** A web font's bytes as a TrueType or OpenType file, or null where they are neither WOFF nor WOFF2. */
export const unpackFont = bytes => {
  const kind = bytes.length < 48 ? '' : bytes.toString('latin1', 0, 4);
  return kind === 'wOFF' ? fromWoff(bytes) : kind === 'wOF2' ? fromWoff2(bytes) : null;
};

const readTables = bytes => {
  const out = new Map();
  for (let i = 0, n = bytes.readUInt16BE(4); i < n; i++) {
    const at = 12 + i * 16, from = bytes.readUInt32BE(at + 8);
    out.set(bytes.toString('latin1', at, at + 4), bytes.subarray(from, from + bytes.readUInt32BE(at + 12)));
  }
  return out;
};

/** The weights a variable font covers, [ least, most ], or null for a font with one. */
export const weightsOf = bytes => {
  const fvar = readTables(bytes).get('fvar');
  if (!fvar) return null;
  for (let i = 0, at = fvar.readUInt16BE(4), size = fvar.readUInt16BE(10); i < fvar.readUInt16BE(8); i++, at += size) {
    if (fvar.toString('latin1', at, at + 4) === 'wght') return [ fvar.readInt32BE(at + 4) / 65536, fvar.readInt32BE(at + 12) / 65536 ];
  }
  return null;
};

// a simple glyph's points: x and y as they are, whether each is on the curve, the contours' last ones
const readGlyph = data => {
  const r = new Reader(data), n = r.i16();
  r.at = 10;
  const ends = Array.from({ length: n }, () => r.u16()), code = r.take(r.u16()), count = n ? ends[n - 1] + 1 : 0, flags = [];
  while (flags.length < count) {
    const f = r.u8();
    flags.push(f);
    if (f & 8) for (let k = r.u8(); k > 0; k--) flags.push(f);
  }
  const axis = (short, same) => { let v = 0; return flags.map(f => v += f & short ? f & same ? r.u8() : -r.u8() : f & same ? 0 : r.i16()); };
  return { ends, code, on: flags.map(f => f & 1), overlap: flags[0] & 64, xs: axis(2, 16), ys: axis(4, 32) };
};
const writeGlyph = ({ ends, code, on, overlap, xs, ys }) => {
  const words = list => { const b = Buffer.alloc(list.length * 2); list.forEach((v, i) => b.writeUInt16BE(v & 0xffff, i * 2)); return b; };
  const steps = list => list.map((v, i) => i ? v - list[i - 1] : v), dx = steps(xs), dy = steps(ys);
  const bytes = v => v === 0 ? [] : Math.abs(v) < 256 ? [ Math.abs(v) ] : [ v >> 8 & 255, v & 255 ], kind = (v, short, same) => v === 0 ? same : Math.abs(v) < 256 ? v > 0 ? short | same : short : 0;
  return Buffer.concat([ words([ ends.length, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), ...ends, code.length ]), code,
    Buffer.from(on.map((o, i) => o | kind(dx[i], 2, 16) | kind(dy[i], 4, 32) | (i ? 0 : overlap))), Buffer.from(dx.flatMap(bytes)), Buffer.from(dy.flatMap(bytes)) ]);
};
// a composite glyph's parts: which glyph and where it goes, and what follows them
const readParts = data => {
  const r = new Reader(data), parts = [];
  r.at = 10;
  for (let more = true; more;) {
    const f = r.u16(), glyph = r.u16(), byte = () => f & 2 ? r.u8() << 24 >> 24 : r.u8();
    const x = f & 1 ? r.i16() : byte(), y = f & 1 ? r.i16() : byte(), part = { f, glyph, x, y, a: 1, b: 0, c: 0, d: 1 }, unit = () => r.i16() / 16384, from = r.at;
    if (f & 8) part.a = part.d = unit(); else if (f & 64) { part.a = unit(); part.d = unit(); } else if (f & 128) { part.a = unit(); part.b = unit(); part.c = unit(); part.d = unit(); }
    part.turned = r.bytes.subarray(from, r.at);
    parts.push(part);
    more = (f & 32) !== 0;
  }
  parts.rest = data.subarray(r.at);
  return parts;
};
// (its place in two bytes each: moved, it may not fit in one any more)
const writeParts = (box, parts) => Buffer.concat([ box, ...parts.flatMap(p => {
  const b = Buffer.alloc(8);
  [ p.f | 1, p.glyph, p.x & 0xffff, p.y & 0xffff ].forEach((v, i) => b.writeUInt16BE(v, i * 2));
  return [ b, p.turned ];
}), parts.rest ]);

/** A variable font fixed at one weight: outlines and widths, everything else as it is by default. */
export const atWeight = (bytes, weight) => {
  const tables = readTables(bytes), fvar = tables.get('fvar'), gvar = tables.get('gvar'), axes = fvar.readUInt16BE(8);
  if (!gvar || !tables.has('glyf')) return bytes;
  // where the weight lies between the default (0) and the ends (-1, 1), bent as avar says
  const where = Array.from({ length: axes }, (_, i) => {
    const at = fvar.readUInt16BE(4) + i * fvar.readUInt16BE(10), [ low, usual, high ] = [ 4, 8, 12 ].map(k => fvar.readInt32BE(at + k) / 65536);
    if (fvar.toString('latin1', at, at + 4) !== 'wght') return 0;
    const w = Math.min(Math.max(weight, low), high);
    return w < usual ? (w - usual) / (usual - low) : w > usual ? (w - usual) / (high - usual) : 0;
  });
  const avar = tables.get('avar');
  if (avar) for (let i = 0, at = 8; i < avar.readUInt16BE(6); i++) {
    const n = avar.readUInt16BE(at), pairs = Array.from({ length: n }, (_, k) => [ avar.readInt16BE(at + 2 + k * 4) / 16384, avar.readInt16BE(at + 4 + k * 4) / 16384 ]), v = where[i];
    at += 2 + n * 4;
    const k = pairs.findIndex(p => p[0] >= v);
    if (k >= 0) where[i] = pairs[k][0] === v || k === 0 ? pairs[k][1] : pairs[k - 1][1] + (v - pairs[k - 1][0]) * (pairs[k][1] - pairs[k - 1][1]) / (pairs[k][0] - pairs[k - 1][0]);
  }
  const position = where.map(v => Math.round(v * 16384) / 16384);

  const head = Buffer.from(tables.get('head')), hhea = Buffer.from(tables.get('hhea')), hmtx = tables.get('hmtx'), glyf = tables.get('glyf'), loca = tables.get('loca');
  const glyphs = tables.get('maxp').readUInt16BE(4), longs = head.readInt16BE(50), metrics = hhea.readUInt16BE(34);
  const start = i => longs ? loca.readUInt32BE(i * 4) : loca.readUInt16BE(i * 2) * 2;
  const shared = gvar.readUInt32BE(8), arrays = gvar.readUInt32BE(16), wide = gvar.readUInt16BE(14) & 1;
  const change = i => wide ? gvar.readUInt32BE(20 + i * 4) : gvar.readUInt16BE(20 + i * 2) * 2;

  // the steps of each of count points for a glyph. contours: which points lie between which, where a point the font
  // is silent about follows its neighbours
  const stepsOf = (glyph, count, contours, xs, ys) => {
    const dx = new Float64Array(count), dy = new Float64Array(count), data = gvar.subarray(arrays + change(glyph), arrays + change(glyph + 1));
    if (data.length === 0) return [ dx, dy ];
    const r = new Reader(data), info = r.u16(), body = new Reader(data);
    body.at = r.u16();
    const numbers = () => {
      let n = body.u8();
      if (n === 0) return null;
      if (n & 128) n = (n & 127) << 8 | body.u8();
      const out = [];
      for (let last = 0; out.length < n;) { const f = body.u8(); for (let k = f & 127; k >= 0; k--) out.push(last += f & 128 ? body.u16() : body.u8()); }
      return out;
    };
    const values = n => { const out = []; while (out.length < n) { const f = body.u8(); for (let k = f & 63; k >= 0; k--) out.push(f & 128 ? 0 : f & 64 ? body.i16() : body.u8() << 24 >> 24); } return out; };
    const all = info & 0x8000 ? numbers() : null;
    for (let t = info & 0xfff; t > 0; t--) {
      const size = r.u16(), index = r.u16(), tuple = () => Array.from({ length: axes }, () => r.i16() / 16384);
      const peak = index & 0x8000 ? tuple() : Array.from({ length: axes }, (_, k) => gvar.readInt16BE(shared + ((index & 0xfff) * axes + k) * 2) / 16384);
      const [ low, high ] = index & 0x4000 ? [ tuple(), tuple() ] : [ peak.map(v => Math.min(v, 0)), peak.map(v => Math.max(v, 0)) ];
      const next = body.at + size;
      let share = 1;
      for (let k = 0; k < axes; k++) {
        const v = position[k], p = peak[k];
        if (p === 0 || v === p) continue;
        if (v <= low[k] || v >= high[k]) { share = 0; break; }
        share *= v < p ? (v - low[k]) / (p - low[k]) : (high[k] - v) / (high[k] - p);
      }
      if (share !== 0) {
        const points = index & 0x2000 ? numbers() : all, n = points ? points.length : count, x = values(n), y = values(n);
        if (!points) for (let k = 0; k < count; k++) { dx[k] += x[k] * share; dy[k] += y[k] * share; }
        else {
          const gx = new Map(points.map((p, k) => [ p, x[k] ])), gy = new Map(points.map((p, k) => [ p, y[k] ]));
          for (const [ into, given, at ] of [ [ dx, gx, xs ], [ dy, gy, ys ] ]) {
            for (const [ p, v ] of given) if (p < count) into[p] += v * share;
            for (const [ from, to ] of contours) {
              const told = [];
              for (let p = from; p <= to; p++) if (given.has(p)) told.push(p);
              if (told.length === 0 || told.length === to - from + 1) continue;
              for (let p = from; p <= to; p++) {
                if (given.has(p)) continue;
                const b = told.find(q => q > p) ?? told[0], a = told.findLast(q => q < p) ?? told.at(-1), [ i, j ] = at[a] <= at[b] ? [ a, b ] : [ b, a ], v = at[p];
                into[p] += share * (at[i] === at[j] ? given.get(i) === given.get(j) ? given.get(i) : 0 : v <= at[i] ? given.get(i) : v >= at[j] ? given.get(j)
                  : given.get(i) + (v - at[i]) * (given.get(j) - given.get(i)) / (at[j] - at[i]));
              }
            }
          }
        }
      }
      body.at = next;
    }
    return [ dx, dy ];
  };

  const made = [], widthsOut = Buffer.alloc(glyphs * 4), kept = [], round = v => Math.floor(v + 0.5);
  for (let g = 0; g < glyphs; g++) {
    const data = glyf.subarray(start(g), start(g + 1)), m = Math.min(g, metrics - 1);
    let advance = hmtx.readUInt16BE(m * 4), left = g < metrics ? hmtx.readInt16BE(g * 4 + 2) : hmtx.readInt16BE(metrics * 4 + (g - metrics) * 2);
    const n = data.length ? data.readInt16BE(0) : 0, edge = data.length ? data.readInt16BE(2) - left : 0;
    const glyph = n > 0 ? readGlyph(data) : null, parts = n < 0 ? readParts(data) : null, count = glyph ? glyph.xs.length : parts ? parts.length : 0;
    const xs = glyph ? glyph.xs : parts ? parts.map(p => p.x) : [], ys = glyph ? glyph.ys : parts ? parts.map(p => p.y) : [];
    const [ dx, dy ] = stepsOf(g, count + 4, glyph ? glyph.ends.map((e, i) => [ i ? glyph.ends[i - 1] + 1 : 0, e ]) : [], [ ...xs, edge, edge + advance, 0, 0 ], [ ...ys, 0, 0, 0, 0 ]);
    const x0 = round(edge + dx[count]);
    advance = Math.max(0, round(edge + advance + dx[count + 1]) - x0);
    if (glyph) {
      glyph.xs = xs.map((v, i) => round(v + dx[i]));
      glyph.ys = ys.map((v, i) => round(v + dy[i]));
      made.push(writeGlyph(glyph));
    } else if (parts) {
      // (those without this flag are placed by matching points)
      parts.forEach((p, i) => { if (p.f & 2) { p.x = round(p.x + dx[i]); p.y = round(p.y + dy[i]); } });
      made.push(writeParts(data.subarray(0, 10), parts));
    } else made.push(data);
    kept.push({ glyph, parts, x0 });
    widthsOut.writeUInt16BE(advance, g * 4);
  }
  // boxes of what is made of others, once those are known
  const points = g => {
    const { glyph, parts } = kept[g];
    return glyph ? glyph.xs.map((x, i) => [ x, glyph.ys[i] ]) : (parts ?? []).flatMap(p => points(p.glyph).map(([ x, y ]) => [ x * p.a + y * p.c + (p.f & 2 ? p.x : 0), x * p.b + y * p.d + (p.f & 2 ? p.y : 0) ]));
  };
  kept.forEach(({ parts, x0 }, g) => {
    if (parts) { const all = points(g); if (all.length) [ Math.min(...all.map(p => p[0])), Math.min(...all.map(p => p[1])), Math.max(...all.map(p => p[0])), Math.max(...all.map(p => p[1])) ].forEach((v, i) => made[g].writeInt16BE(round(v), 2 + i * 2)); }
    widthsOut.writeInt16BE(made[g].length ? made[g].readInt16BE(2) - x0 : 0, g * 4 + 2);
  });
  const starts = Buffer.alloc((glyphs + 1) * 4), padded = [];
  let size = 0;
  made.forEach((b, g) => { const n = b.length + 3 & ~3; padded.push(b, Buffer.alloc(n - b.length)); size += n; starts.writeUInt32BE(size, (g + 1) * 4); });
  head.writeInt16BE(1, 50);
  hhea.writeUInt16BE(glyphs, 34);
  const os2 = tables.has('OS/2') ? Buffer.from(tables.get('OS/2')) : null;
  os2?.writeUInt16BE(weight, 4);
  for (const [ tag, b ] of [ [ 'head', head ], [ 'hhea', hhea ], [ 'hmtx', widthsOut ], [ 'glyf', Buffer.concat(padded) ], [ 'loca', starts ], ...(os2 ? [ [ 'OS/2', os2 ] ] : []) ]) tables.set(tag, b);
  for (const tag of [ 'fvar', 'gvar', 'avar', 'cvar', 'HVAR', 'MVAR', 'STAT', 'DSIG' ]) tables.delete(tag);
  return sfnt(bytes.readUInt32BE(0), [ ...tables ]);
};

// CSS split where no quote or parenthesis holds the separator
const split = (text, by) => {
  const out = [];
  let from = 0, depth = 0, quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) quote = c === quote ? '' : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === by && depth <= 0) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  return [ ...out, text.slice(from) ].map(x => x.trim()).filter(Boolean);
};
const weightOf = text => ({ normal: 400, bold: 700 })[text.toLowerCase()] ?? (parseFloat(text) || 400);

/** CSS text whose @font-face rules name files porth reads (TrueType and OpenType): a WOFF or WOFF2 one is unpacked, and
 * a variable font's rule becomes one for each weight it covers, in hundreds, with the font fixed at that weight.
 * read(url) gives the bytes a url() names or null, write(name, bytes) the url of a file made here. */
export const readableFonts = (css, read, write) => css.replace(/@font-face\s*\{([^}]*)\}/gi, (whole, body) => {
  const rules = split(body, ';').map(x => [ x.slice(0, x.indexOf(':')).trim().toLowerCase(), x.slice(x.indexOf(':') + 1).trim() ]);
  const value = name => rules.findLast(x => x[0] === name)?.[1] ?? '';
  for (const source of split(value('src'), ',')) {
    const url = /url\(\s*(['"]?)([^'")]+)\1\s*\)/i.exec(source)?.[2], bytes = url ? read(url) : null;
    if (!bytes || !/^(\0\x01\0\0|OTTO|true|ttcf|wOFF|wOF2)/.test(bytes.toString('latin1', 0, 4))) continue;
    let unpacked = null;
    try {
      unpacked = unpackFont(bytes);
    } catch (err) {
      console.warn(`porth: a font of ${value('font-family')} not read: ${err.message}`);
      continue;
    }
    const font = unpacked ?? bytes, covered = weightsOf(font);
    if (!unpacked && !covered) return whole;
    const name = url.startsWith('data:') ? value('font-family').replace(/[^\w-]+/g, '') || 'font' : decodeURIComponent(url.replace(/[?#].*$/, '')).replace(/^.*\//, '').replace(/\.\w+$/, '');
    const rule = (weight, made, file) => `@font-face { ${rules.filter(x => x[0] !== 'src' && (weight === null || x[0] !== 'font-weight')).map(x => `${x[0]}: ${x[1]}; `).join('')}${weight === null ? '' : `font-weight: ${weight}; `}src: url("${write(file, made)}"); }`;
    if (!covered) return rule(null, font, `${name}.ttf`);
    const [ low, high = low ] = (value('font-weight') || 'normal').split(/\s+/).map(weightOf), within = w => Math.min(Math.max(w, covered[0]), covered[1]);
    if (low === high) return rule(low, atWeight(font, low), `${name}-${low}.ttf`);
    const weights = new Set([ within(low), within(high) ]);
    for (let w = Math.ceil(within(low) / 100) * 100; w < within(high); w += 100) weights.add(w);
    return [ ...weights ].sort((a, b) => a - b).map(w => rule(w, atWeight(font, w), `${name}-${w}.ttf`)).join('\n');
  }
  return whole;
});
