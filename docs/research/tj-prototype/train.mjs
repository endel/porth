// TJ's training: a copy of a module whose chosen functions record, for every expression TJ asks about, the kinds of
// value it gave in a run (objects by their own keys in order, arrays by their elements), written at exit in the
// shape infer2.mjs writes (nodes and sites), keyed by the original file's positions.
// usage: node train.mjs <in.js> <out.js> <facts.json> <fn,fn...|*>
import parse from '/Users/endel/Projects/porth/vendor/porffor/compiler/parser/index.js';
import fs from 'node:fs';
import path from 'node:path';

const [ inFile, outFile, factsFile, fnList ] = process.argv.slice(2);
const file = path.resolve(inFile);
const src = fs.readFileSync(file, 'utf8');
const ast = parse(src, { module: true });
const want = fnList === '*' ? null : new Set(fnList.split(','));
const methodNames = new Set((process.env.TJ_METHODS ?? '').split(',').filter(Boolean));

// insertions at positions: [pos, order, text]
const ins = [];
const keys = [];
const idOf = n => { keys.push(`${file}:${n.start}:${n.end}`); return keys.length - 1; };
const wrap = n => { const id = idOf(n); ins.push([ n.start, 1, `__tjr(${id}, (`, n.end ]); ins.push([ n.end, 0, `))` ]); };
// record a value under another node's key (a declaration's or an assignment's target)
const wrapAs = (key, n) => { const id = idOf(key); ins.push([ n.start, 1, `__tjr(${id}, (`, n.end ]); ins.push([ n.end, 0, `))` ]); };

// inside an optional chain (below its top): wrapping a link would end the short circuit there
const inChain = (n, parent) => {
  for (let p = parent, c = n; p; c = p, p = p.parent) {
    if (p.type === 'ChainExpression') return true;
    if (!(p.type === 'MemberExpression' && c === p.object) && !(p.type === 'CallExpression' && c === p.callee)) return false;
    if (p.optional) return true;
  }
  return false;
};
const isFn = t => t === 'FunctionDeclaration' || t === 'FunctionExpression' || t === 'ArrowFunctionExpression';
const visitFn = fn => {
  // parameters, at entry
  if (fn.body.type === 'BlockStatement') {
    const recs = fn.params.filter(p => p.type === 'Identifier').map(p => `__tjr(${idOf(p)}, ${p.name});`).join(' ');
    if (recs) ins.push([ fn.body.start + 1, 2, ` ${recs} ` ]);
  }
  const walk = (n, parent, key) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(x => walk(x, parent, key)); return; }
    if (typeof n.type !== 'string') return;
    // nested functions (a comparator, a callback): their own places, parameters at entry
    if (isFn(n.type) && n !== fn) { visitFn(n); return; }
    const lhs = (parent?.type === 'AssignmentExpression' && key === 'left') || (parent?.type === 'UpdateExpression') ||
      (parent?.type === 'ForOfStatement' && key === 'left') || (parent?.type === 'ForInStatement' && key === 'left');
    const isCallee = (parent?.type === 'CallExpression' || parent?.type === 'NewExpression') && key === 'callee' || (parent?.type === 'TaggedTemplateExpression' && key === 'tag');
    const declId = parent?.type === 'VariableDeclarator' && key === 'id';
    const propKey = (parent?.type === 'MemberExpression' && key === 'property' && !parent.computed) || (parent?.type === 'Property' && key === 'key');
    const patternish = (parent?.type === 'Property' && (key === 'value' || parent.shorthand) && (parent.parent?.type === 'ObjectPattern' || parent.shorthand)) ||
      parent?.type === 'ArrayPattern' || parent?.type === 'RestElement' || (parent?.type === 'AssignmentPattern' && key === 'left') || parent?.type === 'CatchClause';
    const label = key === 'label';
    // what wrapping would change: typeof of an undeclared name, delete's target, a link of an optional chain
    const keepAsIs = (parent?.type === 'UnaryExpression' && (parent.operator === 'typeof' || parent.operator === 'delete')) || inChain(n, parent);
    if (!lhs && !isCallee && !declId && !propKey && !patternish && !label && !keepAsIs) {
      if ((n.type === 'MemberExpression' || n.type === 'CallExpression') && n.optional) {}
      else if (n.type === 'MemberExpression' || n.type === 'CallExpression' || n.type === 'Identifier' || n.type === 'ThisExpression' || n.type === 'LogicalExpression' || n.type === 'ConditionalExpression' || n.type === 'ChainExpression') {
        if (!(n.type === 'Identifier' && (n.name === 'undefined' || n.name === 'Math'))) wrap(n);
      }
    }
    // blocks and cases entered: what tells code that ran from code that did not, when nothing in it is a value
    if (n.type === 'BlockStatement' && n !== fn.body) ins.push([ n.start + 1, 2, ` __tjr(${idOf(n)}, 0); ` ]);
    if (n.type === 'SwitchCase' && n.consequent.length) ins.push([ n.consequent[0].start, 2, ` __tjr(${idOf(n)}, 0); ` ]);
    if (n.type === 'VariableDeclarator' && n.init && n.id.type === 'Identifier') wrapAs(n.id, n.init);
    if (n.type === 'AssignmentExpression' && n.left.type === 'Identifier' && n.operator === '=') wrapAs(n.left, n.right);
    // o[i] = v: whether it ever stored past the end (recorded under the target's key as grow or in)
    if (n.type === 'AssignmentExpression' && n.operator === '=' && n.left.type === 'MemberExpression' && n.left.computed && !n.left.optional) {
      const id = idOf(n.left), L = n.left;
      // (__tjO = (o))[__tjst(id, __tjO, (i))] = v: the object read before the key is evaluated
      ins.push([ L.object.start, 1, `(__tjO = (`, L.object.end ]);
      ins.push([ L.object.end, 0, `))` ]);
      ins.push([ L.property.start, 1, `__tjst(${id}, __tjO, (`, L.property.end ]);
      ins.push([ L.property.end, 0, `))` ]);
    }
    for (const k in n) {
      if (k === 'parent' || k === 'loc' || k === 'range') continue;
      const c = n[k];
      if (c && typeof c === 'object') { if (Array.isArray(c)) c.forEach(x => { if (x && typeof x === 'object') x.parent = n; }); else c.parent = n; walk(c, n, k); }
    }
  };
  walk(fn.body, fn, 'body');
};
const top = x => {
  if (!x || typeof x !== 'object') return;
  if (Array.isArray(x)) { x.forEach(top); return; }
  if (x.type === 'FunctionDeclaration' && x.id && (!want || want.has(x.id.name))) { visitFn(x); return; }
  if (x.type === 'VariableDeclarator' && x.id.type === 'Identifier' && isFn(x.init?.type) && (!want || want.has(x.id.name))) { visitFn(x.init); return; }
  // TJ_METHODS=addHit,setup: those methods too, `this` recorded where it is used
  if ((x.type === 'Property' || x.type === 'MethodDefinition') && !x.computed && x.key?.type === 'Identifier' && methodNames.has(x.key.name) && isFn(x.value?.type)) { visitFn(x.value); return; }
  for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') top(x[k]);
};
top(ast);

// sorted by position; at one place closings come before openings, and openings outermost first
ins.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const groups = new Map();
for (const i of ins) { if (!groups.has(i[0])) groups.set(i[0], []); groups.get(i[0]).push(i); }
let outSrc = '', last = 0;
for (const [ pos, list ] of [ ...groups ].sort((a, b) => a[0] - b[0])) {
  outSrc += src.slice(last, pos);
  const closes = list.filter(i => i[1] === 0).map(i => i[2]).join('');
  const entry = list.filter(i => i[1] === 2).map(i => i[2]).join('');
  // openings at one position: the wider expression first (its end is later)
  const opens = list.filter(i => i[1] === 1).sort((a, b) => b[3] - a[3]).map(i => i[2]).join('');
  outSrc += closes + entry + opens;
  last = pos;
}
outSrc += src.slice(last);

const rec = `
const __tjKeys = ${JSON.stringify(keys)};
const __tjSeen = new Map();
const __tjLayouts = new Map();
const __tjLayout = o => {
  const proto = Object.getPrototypeOf(o);
  if (proto === Map.prototype) return 'map'; if (proto === Set.prototype) return 'set';
  if (ArrayBuffer.isView(o)) return 'ta:' + o.constructor.name;
  const ks = Reflect.ownKeys(o).filter(k => typeof k === 'string');
  const name = (proto === Object.prototype || proto === null ? '' : 'cls ' + (proto.constructor?.name ?? '?') + ':') + ks.join(',');
  let id = __tjLayouts.get(name); if (!id) { id = 'L' + (__tjLayouts.size + 1); __tjLayouts.set(name, id); }
  return id;
};
const __tjElems = new Map();
const __tjKind = v => {
  switch (typeof v) {
    case 'number': return 'num'; case 'boolean': return 'bool'; case 'string': return 'str'; case 'undefined': return 'undef';
    case 'bigint': return 'big'; case 'function': return 'fn'; case 'symbol': return 'sym';
  }
  if (v === null) return 'null';
  if (Array.isArray(v)) {
    const ek = new Set(); const n = v.length, step = Math.max(1, Math.floor(n / 16));
    for (let i = 0; i < n; i += step) { const e = v[i]; ek.add(e === undefined && !(i in v) ? 'hole' : Array.isArray(e) ? 'arr' : __tjKind(e)); }
    const k = [ ...ek ].sort().join('|') || 'empty';
    let id = __tjElems.get(k); if (!id) { id = 'E' + (__tjElems.size + 1); __tjElems.set(k, id); }
    return 'a:' + id;
  }
  const l = __tjLayout(v);
  return l.startsWith('ta:') || l === 'map' || l === 'set' ? l : 'o:' + l;
};
// each place: every value its first 256 times, then one in 32 (a kind first seen later is caught by TJ's checks)
const __tjCount = new Int32Array(${keys.length});
const __tjObj = new WeakMap();
const __tjKindCached = v => {
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) { let k = __tjObj.get(v); if (!k) { k = __tjKind(v); __tjObj.set(v, k); } return k; }
  return __tjKind(v);
};
globalThis.__tjO = undefined;
globalThis.__tjst = (id, o, i) => {
  if (Array.isArray(o) && typeof i === 'number') { let s = __tjSeen.get(id); if (!s) __tjSeen.set(id, s = new Set()); s.add(i >= o.length ? 'grow' : 'in'); }
  return i;
};
globalThis.__tjr = (id, v) => {
  const c = __tjCount[id]++;
  if (c > 256 && (c & 31) !== 0) { const t = typeof v; if (t === 'number' || t === 'boolean' || t === 'undefined') { const s = __tjSeen.get(id); s.add(t === 'number' ? 'num' : t === 'boolean' ? 'bool' : 'undef'); } return v; }
  let s = __tjSeen.get(id); if (!s) __tjSeen.set(id, s = new Set()); if (s.size < 24) s.add(c > 256 ? __tjKind(v) : __tjKindCached(v)); return v;
};
globalThis.process?.on?.('exit', () => {
  const nodes = {}, sites = {};
  for (const [ id, s ] of __tjSeen) nodes[__tjKeys[id]] = [ ...s ].sort().join('|');
  for (const [ name, id ] of __tjLayouts) { const c = name.indexOf(':'); const cls = name.startsWith('cls ') ? name.slice(4, c) : null; const fields = (cls ? name.slice(c + 1) : name).split(',').filter(Boolean); sites['o:' + id] = { kind: 'o', cls, fields, added: [], fieldVals: {} }; }
  for (const [ k, id ] of __tjElems) sites['a:' + id] = { kind: 'a', elems: k.replace(/\\barr\\b/g, 'a:any') };
  require('fs').writeFileSync(${JSON.stringify(path.resolve(factsFile))}, JSON.stringify({ nodes, sites }));
});
`;
const header = `import { createRequire as __tjCreateRequire } from 'node:module'; const require = __tjCreateRequire(import.meta.url);\n`;
fs.writeFileSync(outFile, header + rec + outSrc);
console.error(`train: ${keys.length} places recorded`);
