// TJ: a typed tier's emitter. Given a whole-program inference's facts (infer2.mjs NODES_OUT: every expression's
// values, every allocation site's fields in order), writes C for chosen functions that works on porffor's own
// objects with no type tests: numbers as doubles, objects and arrays as references, fields at the slot their literal
// gave them. A function it cannot type whole is refused (porffor's own compiles it).
// usage: node tj.mjs <facts.json> <file.js> <fn,fn...> > out.c
import parse from '/Users/endel/Projects/porth/vendor/porffor/compiler/parser/index.js';
import fs from 'node:fs';
import path from 'node:path';

const [ factsFile, srcFile, fnList, namesFile ] = process.argv.slice(2);
// porffor's names for module globals and functions (PORF_TJ_NAMES), by their name in the source
const names = namesFile ? JSON.parse(fs.readFileSync(namesFile, 'utf8')) : { globals: [], funcs: [] };
const byBase = xs => { const m = new Map(); for (const x of xs) { if (x.name.startsWith('#')) continue; const b = x.name.split('#')[0]; m.set(b, m.has(b) ? null : x); } return m; };
const globalsByName = byBase(names.globals), funcsByName = byBase(names.funcs);
const externs = new Set();
// typed here: name -> param reps (calls between them skip boxing)
const typedFns = new Map();
const facts = JSON.parse(fs.readFileSync(factsFile, 'utf8'));
const file = path.resolve(srcFile);
const src = fs.readFileSync(file, 'utf8');
const ast = parse(src, { module: true });

// methods (TJ_METHODS=addHit,setup) are typed one by one as `name@start`, start being where porffor has the method in
// the module porth prepared (TJ_PREPARED): reformatted, every method kept in order, so the nth of a name is the nth there
const methodNames = new Set((process.env.TJ_METHODS ?? '').split(',').filter(Boolean));
const methodsOf = a => {
  const out = new Map();
  const w = x => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(w); return; }
    if ((x.type === 'Property' || x.type === 'MethodDefinition') && !x.computed && x.key?.type === 'Identifier' && methodNames.has(x.key.name) && /Function/.test(x.value?.type ?? '')) {
      if (!out.has(x.key.name)) out.set(x.key.name, []);
      out.get(x.key.name).push(x.value);
    }
    for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') w(x[k]);
  };
  w(a);
  return out;
};
const methodFns = new Map();
if (methodNames.size) {
  const here = methodsOf(ast), there = methodsOf(parse(fs.readFileSync(process.env.TJ_PREPARED, 'utf8'), { module: true }));
  for (const [ nm, xs ] of here) {
    const ys = there.get(nm) ?? [];
    if (ys.length !== xs.length) { console.error(`tj: methods ${nm}: ${xs.length} here, ${ys.length} prepared`); continue; }
    xs.forEach((x, i) => { x._tjThis = true; methodFns.set(`${nm}@${ys[i].start}`, x); });
  }
}

// `const sub = subtract$1` and `import { jsin as __jsin }`: a module name for another function
const aliases = new Map();
for (const st of ast.body) {
  if (st.type === 'VariableDeclaration') for (const d of st.declarations) if (d.id.type === 'Identifier' && d.init?.type === 'Identifier') aliases.set(d.id.name, d.init.name);
  if (st.type === 'ImportDeclaration') for (const sp of st.specifiers) if (sp.type === 'ImportSpecifier') aliases.set(sp.local.name, sp.imported.name ?? sp.imported.value);
}
// module consts: read once at a typed function's entry
const moduleConsts = new Set();
for (const st of ast.body) {
  const d = st.type === 'ExportNamedDeclaration' ? st.declaration : st;
  if (d?.type === 'VariableDeclaration' && d.kind === 'const') for (const x of d.declarations) if (x.id.type === 'Identifier') moduleConsts.add(x.id.name);
}
// constant tables: a module const of an object literal with literal keys and number values, used only as T[x] reads
const constTables = new Map();
for (const st of ast.body) {
  const d = st.type === 'ExportNamedDeclaration' ? st.declaration : st;
  if (d?.type !== 'VariableDeclaration' || d.kind !== 'const') continue;
  for (const x of d.declarations) {
    if (x.id.type !== 'Identifier' || x.init?.type !== 'ObjectExpression') continue;
    const m = new Map();
    const ok = x.init.properties.every(p => {
      if (p.type !== 'Property' || p.kind !== 'init' || p.method) return false;
      const k = p.computed ? (p.key.type === 'Literal' ? p.key.value : undefined) : p.key.type === 'Identifier' ? p.key.name : p.key.value;
      if (k === undefined || p.value.type !== 'Literal' || typeof p.value.value !== 'number') return false;
      m.set(String(k), p.value.value); return true;
    });
    if (ok) constTables.set(x.id.name, { m, node: x.id });
  }
}
{
  const w = (x, parent) => {
    if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(y => w(y, parent));
    if (x.type === 'Identifier' && constTables.has(x.name) && constTables.get(x.name).node !== x) {
      const okUse = parent?.type === 'MemberExpression' && parent.object === x && parent.computed && !parent._tjStore;
      if (!okUse && !(parent?.type === 'MemberExpression' && parent.property === x && !parent.computed) && !(parent?.type === 'Property' && parent.key === x && !parent.computed)) constTables.delete(x.name);
    }
    if ((x.type === 'AssignmentExpression' && x.left.type === 'MemberExpression') || (x.type === 'UpdateExpression' && x.argument.type === 'MemberExpression') || (x.type === 'UnaryExpression' && x.operator === 'delete' && x.argument.type === 'MemberExpression')) (x.left ?? x.argument)._tjStore = true;
    for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') w(x[k], x);
  };
  w(ast.body, null);
}
const unalias = name => { for (let i = 0; i < 8 && aliases.has(name); i++) name = aliases.get(name); return name; };

class Refuse extends Error {}
// code the facts never saw run (a training run's): compiled as a failed assumption
class Unreached extends Error {}
const refuse = (n, why) => { throw new Refuse(`${why} at ${src.slice(0, n?.start ?? 0).split('\n').length}: ${n ? src.slice(n.start, Math.min(n.end, n.start + 60)).replace(/\s+/g, ' ') : ''}`); };

// what other places with the same name saw: for code training never ran (every read is checked, so a guess is safe)
const byName = new Map(), byProp = new Map();
{
  const add = (m, k, s) => { if (s == null) return; let set = m.get(k); if (!set) m.set(k, set = new Set()); for (const v of s.split('|').filter(Boolean)) set.add(v); };
  const walk = x => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (typeof x.type === 'string') {
      const s = facts.nodes[`${file}:${x.start}:${x.end}`];
      if (x.type === 'Identifier') add(byName, x.name, s);
      if (x.type === 'MemberExpression' && !x.computed) add(byProp, x.property.name, s);
    }
    for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') walk(x[k]);
  };
  walk(ast);
}
// where training recorded anything, by start: a statement with nothing recorded inside never ran
const recStarts = Object.keys(facts.nodes).filter(k => k.startsWith(file + ':')).map(k => +k.slice(file.length + 1).split(':')[0]).sort((a, b) => a - b);
const ranInside = n => { let lo = 0, hi = recStarts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (recStarts[m] < n.start) lo = m + 1; else hi = m; } return lo < recStarts.length && recStarts[lo] < n.end; };
// whether training would have recorded anything in it, were it run (train.mjs's rules, roughly)
const recordable = n => {
  let found = false;
  const walk = (x, parent, key) => {
    if (found || !x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(y => walk(y, parent, key)); return; }
    if (typeof x.type !== 'string') return;
    if (x.type === 'BlockStatement' && x.body.length) { found = true; return; }
    if (x.type === 'MemberExpression' || x.type === 'CallExpression' || x.type === 'LogicalExpression' || x.type === 'ConditionalExpression') {
      if (!((parent?.type === 'AssignmentExpression' && key === 'left') || parent?.type === 'UpdateExpression')) { found = true; return; }
    }
    if (x.type === 'Identifier' && x.name !== 'undefined' && x.name !== 'Math') {
      const lhs = (parent?.type === 'AssignmentExpression' && key === 'left') || parent?.type === 'UpdateExpression';
      const skip = lhs || (parent?.type === 'VariableDeclarator' && key === 'id') || (parent?.type === 'MemberExpression' && key === 'property' && !parent.computed) || (parent?.type === 'Property' && key === 'key') || key === 'label';
      if (!skip) { found = true; return; }
    }
    for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') walk(x[k], x, k);
  };
  walk(n, null, null);
  return found;
};
const guessOf = n => {
  const set = n.type === 'Identifier' ? byName.get(n.name) : n.type === 'MemberExpression' && !n.computed ? byProp.get(n.property.name) : null;
  return set && set.size ? [ ...set ] : null;
};

// ---- types
const valsOf = n => {
  const s = facts.nodes[`${file}:${n.start}:${n.end}`];
  if (s == null && n._tjGuess !== false) { const g = guessOf(n); if (g) return g; }
  if (s == null) { if (process.env.TJ_WHY) console.error(`unreached: ${src.slice(n.start, Math.min(n.end, n.start + 60))} @${n.start}`); throw new Unreached(); }
  return s === '' ? [] : s.split('|');
};
const site = v => facts.sites[v];
// a representation: num, bool, obj (sites), arr (sites), nobj (objects or null/undefined)
const repOfVals = (vals, n) => {
  const vs = vals.filter(v => v !== 'undef?');
  if (vs.length === 0) refuse(n, 'never reached');
  if (vs.every(v => v === 'undef' || v === 'null')) return { k: 'nobj', sites: [] };
  if (vs.every(v => v === 'num')) return { k: 'num' };
  if (vs.every(v => v === 'bool')) return { k: 'bool' };
  if (!process.env.TJ_NOTA && vs.every(v => v === 'ta:Float64Array')) return { k: 'f64a' };
  const objs = vs.filter(v => v.startsWith('o:')), arrs = vs.filter(v => v.startsWith('a:')), nul = vs.filter(v => v === 'undef' || v === 'null');
  for (const v of [ ...objs, ...arrs ]) { const s = site(v); if (!s || s.esc || s.dict || s.unk || s.ns) refuse(n, `site ${v} not closed`); if (s.typed) refuse(n, 'typed array'); }
  if (objs.length && objs.length + nul.length === vs.length) return { k: nul.length ? 'nobj' : 'obj', sites: objs };
  if (arrs.length === vs.length) return { k: 'arr', sites: arrs };
  refuse(n, `values ${vs.join('|')}`);
};
const rep = n => repOfVals(valsOf(n), n);
// a node's kind, or null when training never saw it
const tryRep = n => { try { return rep(n); } catch (e) { if (e instanceof Unreached) return null; throw e; } };
const ctype = r => r.k === 'num' ? 'f64' : r.k === 'bool' ? 'int' : 'u32';
const sameRep = (a, b) => (a.k === b.k) || (a.k === 'obj' && b.k === 'nobj') || (a.k === 'nobj' && b.k === 'obj');
// a field's slot: the same in every site that may be read
// the layouts of r that have key, when only some do (a read there checks the object against those)
const narrowFor = (r, key) => {
  const has = r.sites.filter(v => { const st = site(v); return st && (st.fields.includes(key) || st.added.includes(key)); });
  return has.length && has.length < r.sites.length ? { ...r, k: 'obj', sites: has } : null;
};
const polySlots = [], keyedSlots = [];
const slotOf = (r, key, n, poly) => {
  let slot = null;
  if (poly && !process.env.TJ_NOPOLY) {
    const nr = narrowFor(r, key), rr = nr ?? r, js = new Set();
    for (const v of rr.sites) { const s = site(v), i = s.fields.indexOf(key); if (i < 0) { js.clear(); break; } js.add(i); }
    if (js.size > 1) { polySlots.push(key); return { poly: polySlots.length - 1 }; }
  }
  const nr = narrowFor(r, key);
  if (nr) r = nr;
  for (const v of r.sites) {
    const s = site(v), i = s.fields.indexOf(key);
    const j = i >= 0 ? i : (s.added.includes(key) ? s.fields.length + s.added.indexOf(key) : -1);
    if (j < 0) refuse(n, `no field ${key} in ${v}`);
    if (i < 0 && s.added.length > 1) refuse(n, `added field ${key}: order unknown`);
    if (slot != null && slot !== j) refuse(n, `field ${key} at slots ${slot} and ${j}`);
    slot = j;
  }
  return slot;
};
// what a field holds in every site that may be read
const fieldRep = (r, key, n) => {
  const vals = new Set();
  for (const v of r.sites) for (const x of (site(v).fieldVals[key] || '').split('|').filter(Boolean)) vals.add(x);
  return repOfVals([ ...vals ], n);
};
const elemRep = (r, n) => {
  const vals = new Set();
  // holes: a read of one fails its check
  for (const v of r.sites) for (const x of (site(v).elems || '').split('|').filter(Boolean)) if (x !== 'hole' && x !== 'empty') vals.add(x);
  return repOfVals([ ...vals ], n);
};

// ---- emission
const out = [];
const line = (ind, s) => out.push('  '.repeat(ind) + s);
let tmpN = 0;
const tmp = () => `t${++tmpN}`;
// s is one call of a function matching re, start to end: its match and its argument text
const wholeCall = (s, re) => { const m = s.match(re); if (!m || !s.endsWith(')')) return null; let d = 0; for (let i = m[0].length - 1; i < s.length; i++) { if (s[i] === '(') d++; else if (s[i] === ')' && --d === 0 && i !== s.length - 1) return null; } return d === 0 ? Object.assign(m, { inner: s.slice(m[0].length, -1) }) : null; };

// an object reference entering typed code is checked against the layouts training saw for it: its shape id against
// a small cache, and on a miss the shape's keys against each layout's (then cached). Sets of layouts by id
const layoutSets = new Map();
// field kinds (TJ_KINDS, with a porffor built with PORF_KINDS): a number field read unchecked, and every layout it may
// be read from needs its slot clear in the shape's kinds, checked where a validator first takes the shape
const KINDS = !!process.env.TJ_KINDS, kindNeed = new Map();
const layoutKeys = v => { const st = site(v); return st.added.length <= 1 ? [ ...st.fields, ...st.added ] : st.fields; };
// field shapes (TJ_OBJS, with a porffor built with PORF_OBJS): an object read from a field goes unvalidated; the
// holder's layouts need the slot to hold objects of one stable shape that the read's own validator accepts
const OBJS = !!process.env.TJ_OBJS, objNeed = new Map();
// one layout only: a field whose objects vary (a body's shape: box, plane) keeps its check
// layouts every read of a key saw, over all functions: a key read as two layouts anywhere keeps its checks everywhere
// keys a literal or class field starts as null or undefined (a collector's world until its setup): a shape's kinds and
// field shapes are fixed by what was ever stored, so relying on them would fail; those fields stay checked
const nullInit = v => v && ((v.type === 'Literal' && v.value === null && !v.regex) || (v.type === 'UnaryExpression' && v.operator === 'void') || (v.type === 'Identifier' && v.name === 'undefined'));
const nullKeys = new Set();
{
  const w = x => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(w); return; }
    if ((x.type === 'Property' || x.type === 'PropertyDefinition') && !x.computed && x.key?.type === 'Identifier' && nullInit(x.value)) nullKeys.add(x.key.name);
    for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') w(x[k]);
  };
  w(ast);
}
// TJ_OBJS_SKIP: fields a TJ_OBJS_SOFT run saw relied on before anything was stored (a null set later): left checked
const objKeyL = new Map(), objMulti = new Set([ ...nullKeys, ...(process.env.TJ_OBJS_SKIP ?? '').split(',').filter(Boolean) ]);
const noteKeyL = (r, key) => { if (!objKeyL.has(key)) objKeyL.set(key, new Set()); for (const v of r.sites ?? []) objKeyL.get(key).add(layoutKeys(v).join(',')); };
const oneLayout = r => r.k === 'obj' && new Set((r.sites ?? []).map(v => layoutKeys(v).join(','))).size === 1;
const needObj = (r, key, target) => { for (const v of r.sites ?? []) { const L = layoutKeys(v).join(','); if (!objNeed.has(L)) objNeed.set(L, new Map()); objNeed.get(L).set(key, target); } };
// array fields a TJ_KINDS_SOFT run saw hold something else (a null before its array): left checked
const kindsArrSkip = new Set([ ...nullKeys, ...(process.env.TJ_KINDS_ARR_SKIP ?? '').split(',').filter(Boolean) ]);
// TJ_KINDS_SKIP: number fields such a run saw hold something else (a null until set up): left checked
const kindsSkip = new Set([ ...nullKeys, ...(process.env.TJ_KINDS_SKIP ?? '').split(',').filter(Boolean) ]);
const needKind = (r, key, cls = 0) => { for (const v of r.sites ?? []) { const L = cls + ':' + layoutKeys(v).join(','); if (!kindNeed.has(L)) kindNeed.set(L, new Set()); kindNeed.get(L).add(key); } };
const setId = r => { const k = [ ...(r.sites ?? []) ].sort().join(','); if (!layoutSets.has(k)) layoutSets.set(k, layoutSets.size); return layoutSets.get(k); };
const okWrap = (c, r) => r.k === 'obj' ? `tj_ok${setId(r)}(${c})` : r.k === 'nobj' ? `tj_okn${setId(r)}(${c})` : c;
const cstr = x => JSON.stringify(x).replace(/\\u([0-9a-f]{4})/gi, (m) => m);
const validators = () => [ ...layoutSets ].map(([ k, id ]) => {
  const layouts = k ? k.split(',').map(v => { const st = site(v); return st.added.length <= 1 ? [ ...st.fields, ...st.added ] : st.fields; }) : [];
  const ls = layouts.map((keys, j) => `static const char *const tj_l${id}_${j}[] = { ${keys.map(cstr).join(', ') || '0'} };`).join('\n');
  const tries = layouts.map((keys, j) => `tj_shape_has(sh, tj_l${id}_${j}, ${keys.length})`).join(' || ') || '0';
  const needsOf = cls => layouts.map(keys => [ ...(kindNeed.get(cls + ':' + keys.join(',')) ?? []) ].filter(x => keys.includes(x)));
  const needs = needsOf(0), needa = needsOf(1);
  const kn = layouts.map((_, j) => (needs[j].length ? `static const char *const tj_kn${id}_${j}[] = { ${needs[j].map(cstr).join(', ')} };\n` : '') + (needa[j].length ? `static const char *const tj_ka${id}_${j}[] = { ${needa[j].map(cstr).join(', ')} };` : '')).join('\n');
  const needo = layouts.map(keys => [ ...(objNeed.get(keys.join(',')) ?? []) ].filter(([ x ]) => keys.includes(x)));
  const kcheck = needs.some(ks => ks.length) || needa.some(ks => ks.length) || needo.some(ks => ks.length) ? '\n  ' + layouts.map((keys, j) => `if (tj_shape_has(sh, tj_l${id}_${j}, ${keys.length})) { ${needs[j].length ? `tj_kinds_need(sh, tj_kn${id}_${j}, ${needs[j].length}, 0);` : ''}${needa[j].length ? ` tj_kinds_need(sh, tj_ka${id}_${j}, ${needa[j].length}, 1);` : ''}${needo[j].map(([ x, t ]) => ` tj_objs_need(sh, ${cstr(x)}, tj_acc${t});`).join('')} }`).join(' else ') : '';
  return `${ls}
${kn}
static u16 tj_sc${id}[4];
// the shape passes: a layout's keys, then what typed code relies on in it (memoized: 1 taken, which also ends cycles)
static u8 tj_accm${id}[65536];
static int tj_acc${id}(u16 sh) {
  if (tj_accm${id}[sh]) return 1;
  if (!(${tries})) return 0;
  tj_accm${id}[sh] = 1;${kcheck}
  return 1;
}
// pure to the compiler: its one write is its own cache, which only these checks read (so loads hoist past it)
TJ_SLOWATTR static u32 tj_okslow${id}(u32 o, u16 sh) {
#ifdef TJ_SLOW_COUNT
  tj_slown[${id}]++;
#endif
  // the result opaque: a pure function seen to return its argument has its calls dropped, and the check with them
  __asm__("" : "+r"(o));
  for (int i = 0; i < 4; i++) if (tj_sc${id}[i] == sh && sh) return o;
  if (!tj_acc${id}(sh)) tj_fail(40);
  memmove(tj_sc${id} + 1, tj_sc${id}, 3 * sizeof(u16)); tj_sc${id}[0] = sh;
  return o;
}
static inline u32 tj_ok${id}(u32 o) {
#ifdef TJ_SLOW_COUNT
  tj_okn[${id}]++;
#endif
#ifdef TJ_NOOKV
  const u16 sh = *(u16*)(MEM + o + 6); return TJ_CKV(sh == tj_sc${id}[0] && sh) ? o : tj_okslow${id}(o, sh); }
#else
  // the values block checked inline too (o + 16 computed first): reads after this use o + 16 rather than wait on the load
  const u32 e = o + 16u; const u16 sh = *(u16*)(MEM + o + 6);
  if (!TJ_LIKELY(TJ_CKV(sh == tj_sc${id}[0] && sh) && *(u32*)(MEM + o + 12) == e)) o = tj_okslow${id}(o, sh);
  return o; }
#endif
static inline u32 tj_okn${id}(u32 o) { return o > 1u ? tj_ok${id}(o) : o; }`;
});

// extra functions a typed one needs (comparators, their sorts), written before it
const helpers = [];
let sortN = 0;
// caps: variables of an enclosing function a nested one reads, passed after its own parameters
class VbRetry extends Error {}
// with calls of growth-free typed functions keeping values bases; again without if one of them is emitted untyped
let vbHarmless = !process.env.TJ_NOGF;
const compileFn = (name, fn, caps = []) => {
  // a method: `this` becomes its first parameter, each use a name at the same place (where training recorded it)
  if (fn._tjThis && !fn._tjThisDone) {
    fn._tjThisDone = true;
    const w = x => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) { x.forEach(w); return; }
      if (x.type === 'FunctionExpression' || x.type === 'FunctionDeclaration') return;
      if (x.type === 'ThisExpression') { x.type = 'Identifier'; x.name = '__this'; }
      for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') w(x[k]);
    };
    w(fn.body);
    fn.params.unshift({ type: 'Identifier', name: '__this', start: fn.start, end: fn.start });
  }
  const was = vbHarmless;
  try { return compileFn0(name, fn, caps); }
  catch (e) { if (!(e instanceof VbRetry)) throw e; vbHarmless = false; try { return compileFn0(name, fn, caps); } finally { vbHarmless = was; } }
};
const compileFn0 = (name, fn, caps = []) => {
  let gfUntyped = false;
  const locals = new Map(); // cname -> ctype
  let scopes = [ new Map() ];
  const bind = (id, r) => { const c = `v_${id.name}_${locals.size}`; locals.set(c, r.int ? 'i64' : ctype(r)); scopes[0].set(id.name, { c, r }); return c; };
  // a counter: set only from integer literals, stepped only by ++, --, or += / -= of one; an i64 (no double it holds
  // past 2^53 could be reached by steps of one in any run)
  const intVars = new Set();
  {
    const isInt = x => x?.type === 'Literal' && Number.isInteger(x.value) && Math.abs(x.value) < 2 ** 31;
    const declInt = new Map(), bad = new Set();
    const walk = (x, parent, key) => {
      if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(y => walk(y, parent, key));
      if (x.type === 'VariableDeclarator' && x.id.type === 'Identifier') { if (!isInt(x.init)) bad.add(x.id.name); else declInt.set(x.id.name, true); }
      if (x.type === 'AssignmentExpression' && x.left.type === 'Identifier') {
        if (!(x.operator === '=' && isInt(x.right)) && !((x.operator === '+=' || x.operator === '-=') && isInt(x.right) && Math.abs(x.right.value) === 1)) bad.add(x.left.name);
      }
      if (/Function/.test(x.type) && x !== fn) { for (const p of x.params) if (p.type === 'Identifier') bad.add(p.name); }
      if (x.type === 'Identifier' && (key === 'left' && parent?.type === 'ForOfStatement')) bad.add(x.name);
      for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') walk(x[k], x, k);
    };
    walk(fn.body, fn, 'body');
    for (const p of fn.params) if (p.type === 'Identifier') bad.add(p.name);
    for (const [ name ] of declInt) if (!bad.has(name)) intVars.add(name);
  }
  const lookupOr = (id) => { for (const s of scopes) if (s.has(id.name)) return s.get(id.name); return null; };
  const lookup = (id) => lookupOr(id) ?? refuse(id, `free variable ${id.name}`);
  // a binding facts can key on: a local, or a module const (held in its g_ local for the function)
  const factBind = (id) => {
    const b = lookupOr(id); if (b || process.env.TJ_NOGFACTS) return b;
    if (!moduleConsts.has(id.name) || globalsByName.get(id.name)?.type !== 'jsval') return null;
    try { const [ c, r ] = ex(id); return (r.k === 'obj' || r.k === 'arr') && /^g_/.test(c) ? { c, r } : null; } catch (e) { if (e instanceof Refuse || e instanceof Unreached) return null; throw e; }
  };
  // a typed array index: an integer below 2^32 (the read or store checks the length)
  const taIdx = (p, n) => { if (p.type === 'Literal' && Number.isInteger(p.value) && p.value >= 0) return `${p.value}u`; const [ i, ri ] = ex(p); if (ri.k !== 'num') refuse(n, 'index not a number'); if (ri.ic) return `tj_idxi(${ri.ic})`; const sb = p.type === 'Identifier' && lookupOr(p); return sb?.ix ? `tj_ix(${sb.ix}, ${i})` : `tj_idx(${i})`; };
  // a jsval as a representation, its type checked
  const unbox = (c, r, n) => {
    if (r.k === 'num') return [ `tj_jnum(${c})`, r ];
    if (r.k === 'bool') return [ `tj_jbool(${c})`, r ];
    if (r.k === 'obj') return [ okWrap(`tj_jobj(${c})`, r), r ];
    if (r.k === 'arr') return [ `tj_jarr(${c})`, r ];
    if (r.k === 'f64a') return [ `tj_jf64a(${c})`, r ];
    if (r.k === 'nobj') return [ okWrap(`tj_jnobj(${c})`, r), r ];
    refuse(n, 'unbox ' + r.k);
  };
  // a call of a function of the module: typed here (direct), else porffor's own, arguments boxed
  const call = (n, wantValue) => {
    const c = n.callee;
    if (c.type === 'MemberExpression' && !c.computed && !c.optional && !(c.object.type === 'Identifier' && !lookupOr(c.object) && !globalsByName.has(c.object.name))) {
      const [ o, ro ] = ex(c.object);
      const name = c.property.name;
      const isSort = ro.k === 'arr' && name === 'sort' && n.arguments.length === 1 && /Function/.test(n.arguments[0].type);
      const args = isSort ? [] : n.arguments.map(a => { if (a.type === 'SpreadElement') refuse(a, 'spread'); return ex(a); });
      if (ro.k === 'arr' && name === 'push') {
        // each element through porffor's store (it grows); the new length
        const t = tmp(); locals.set(t, 'u32');
        const text = `(${t} = ${o}, ${args.map(([ x, r ]) => `tj_push(${t}, ${box(x, r)})`).join(', ') || `(f64)tj_alen(${t})`})`;
        return [ text, { k: 'num' } ];
      }
      if (isSort && n.arguments[0].body.type === 'BlockStatement') {
        // a comparator over numbers: typed as a function of its own, the variables it reads passed in; a stable merge sort
        const arrow = n.arguments[0];
        // elements never seen (always empty in training): numbers, each read checked
        const els = ro.sites.flatMap(v => (site(v).elems || '').split('|').filter(x => x && x !== 'hole' && x !== 'empty'));
        if (els.length && elemRep(ro, n).k !== 'num') refuse(n, 'sort of non-numbers');
        const inner = new Set(arrow.params.map(p => p.name));
        const declared = x => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(declared); if (x.type === 'VariableDeclarator' && x.id.type === 'Identifier') inner.add(x.id.name); for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') declared(x[k]); };
        declared(arrow.body);
        const capsSeen = new Map();
        const uses = (x, parent, key) => {
          if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(y => uses(y, parent, key));
          if (x.type === 'Identifier' && !(parent?.type === 'MemberExpression' && key === 'property' && !parent.computed) && !(parent?.type === 'Property' && key === 'key') && !inner.has(x.name)) {
            const b = lookupOr(x);
            if (b) { if ((parent?.type === 'AssignmentExpression' && key === 'left') || parent?.type === 'UpdateExpression') refuse(x, 'comparator assigns a captured variable'); capsSeen.set(x.name, b); }
          }
          for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') uses(x[k], x, k);
        };
        uses(arrow.body, null, null);
        const caps = [ ...capsSeen ].map(([ name, b ]) => ({ name, r: b.r, c: b.c }));
        const id = ++sortN, cname = `${name}_cmp${id}`;
        arrow._tjName = `#cmp${id}`;
        const text = compileFn(`cmp${id}`, arrow, caps);
        const t = typedFns.get(arrow._tjName);
        if (!t || t.ret.k !== 'num' || t.params.slice(0, 2).some(p => p.k !== 'num')) refuse(n, 'comparator kinds');
        const capDecl = caps.map((cp, i) => `, ${ctype(cp.r)} c${i}`).join(''), capArgs = caps.map((cp, i) => `, c${i}`).join('');
        helpers.push(text, `static void tj_sort${id}(u32 a${capDecl}) {
  const u32 n = tj_alen(a);
  if (n < 2u) return;
  f64 sbuf[64], *x = n <= 32u ? sbuf : (f64*)malloc(16ull * n), *y = x + n;
  for (u32 i = 0; i < n; i++) x[i] = tj_enum(a, i);
  for (u32 w = 1; w < n; w <<= 1) {
    for (u32 lo = 0; lo < n; lo += 2 * w) {
      u32 mid = lo + w < n ? lo + w : n, hi = lo + 2 * w < n ? lo + 2 * w : n, i = lo, j = mid, k = lo;
      // the right one first only when the comparator says it is smaller (NaN: equal)
      while (i < mid && j < hi) y[k++] = tj_cmp${id}_u(x[i], x[j]${capArgs}) > 0.0 ? x[j++] : x[i++];
      while (i < mid) y[k++] = x[i++];
      while (j < hi) y[k++] = x[j++];
    }
    f64 *t = x; x = y; y = t;
  }
  for (u32 i = 0; i < n; i++) tj_setenumk(a, i, x[i]);
  if (n > 32u) free(x < y ? x : y);
}`);
        const tv = tmp(); locals.set(tv, 'u32');
        return [ `(${tv} = ${o}, tj_sort${id}(${tv}${caps.map(cp => `, ${cp.c}`).join('')}), ${tv})`, ro ];
      }
      if (ro.k === 'arr' && name === 'pop' && args.length === 0) {
        const text = `tj_pop(${o})`;
        return wantValue ? unbox(text, rep(n), n) : [ text, null ];
      }
      if ((ro.k === 'obj' || ro.k === 'nobj') && args.length <= 6) {
        // a method: the function in its slot, called by porffor with the object as this
        const sl = slotOf(ro, name, c, true), t = tmp(); locals.set(t, 'u32');
        const slot = sl && typeof sl === 'object' ? `tj_pk${sl.poly}(${t})` : sl;
        const text = `(${t} = ${deref(o, ro, n)}, porf_call${args.length}(tj_fjsv(${t}, ${slot}), porf_box((f64)${t}, 7)${args.map(([ x, r ]) => `, ${box(x, r)}`).join('')}))`;
        return wantValue ? unbox(text, rep(n), n) : [ text, null ];
      }
      refuse(n, 'method call');
    }
    if (c.type !== 'Identifier' || lookupOr(c)) refuse(n, 'call');
    const args = n.arguments.map(a => { if (a.type === 'SpreadElement') refuse(a, 'spread'); return ex(a); });
    const callee = unalias(c.name);
    const t = typedFns.get(callee);
    if (t && args.length <= t.params.length && args.every(([ , r ], i) => sameRep(r, t.params[i])) && t.params.slice(args.length).every(p => p.k === 'nobj')) {
      // unboxed: a nullable argument to a non-null parameter checked
      const cargs = t.params.map((p, i) => i >= args.length ? '1u' : p.k === 'obj' && args[i][1].k === 'nobj' ? `tj_nn(${args[i][0]})` : args[i][0]);
      const text = `tj_${t.cname}_u(${cargs.join(', ')})`;
      if (!wantValue) return [ text, null ];
      if (t.ret.k === 'void') return [ `((void)${text}, 1u)`, { k: 'nobj', sites: [] } ];
      if (t.ret.k === 'jsval') return unbox(text, rep(n), n);
      return [ text, t.ret ];
    }
    if (t?.gf) { gfUntyped = true; if (vbHarmless && VB) throw new VbRetry(); }
    const f = funcsByName.get(callee);
    if (!f) refuse(n, `call of ${c.name}`);
    // porffor's own leading parameters (#newtarget, #this): undefined for a plain call
    const hidden = (f.pnames ?? []).filter(x => String(x).startsWith('#')).length;
    if (args.length > f.params.length - hidden) refuse(n, 'call with extra arguments');
    const cargs = f.params.map((pt, j) => {
      const i = j - hidden;
      if (i < 0) { if (pt !== 'jsval') refuse(n, 'hidden parameter'); return 'JV_UNDEFINED'; }
      if (i >= args.length) { if (pt !== 'jsval') refuse(n, 'missing typed argument'); return 'JV_UNDEFINED'; }
      const [ x, r ] = args[i];
      if (pt === 'jsval') return box(x, r);
      if (pt === 'f64' && r.k === 'num') return x;
      refuse(n, `argument of C type ${pt}`);
    });
    externs.add(`PORF_CC ${f.ret} ${f.sym}(${f.params.join(', ') || 'void'});`);
    const text = `${f.sym}(${cargs.join(', ')})`;
    if (!wantValue) return [ text, null ];
    if (f.ret === 'jsval') return unbox(text, rep(n), n);
    if (f.ret === 'f64' && rep(n).k === 'num') return [ text, { k: 'num' } ];
    refuse(n, 'call result of C type ' + f.ret);
  };
  const body = [], rets = [], gconst = new Map();
  const emit = (ind, s) => body.push('  '.repeat(ind) + s);

  // a variable's representation: what its declaration and every assignment to it hold
  const varRep = (id, fnNode) => {
    // what this variable's own places saw, no guesses from same-named ones elsewhere
    const tryVals = n => { const s = facts.nodes[`${file}:${n.start}:${n.end}`]; return s ? s.split('|') : []; };
    const vals = new Set(tryVals(id));
    // the declaring scope: the innermost block or for that declares it (off with TJ_NOSCOPES), else the whole function
    const isScope = x => x.type === 'BlockStatement' || x.type === 'ForStatement' || x.type === 'ForOfStatement' || x.type === 'ForInStatement' || x.type === 'SwitchStatement';
    const declsIn = x => {
      const ds = x.type === 'BlockStatement' ? x.body : x.type === 'SwitchStatement' ? x.cases.flatMap(c => c.consequent) : [ x.init ?? x.left ];
      return ds.some(d => d && ((d.type === 'VariableDeclaration' && d.kind !== 'var' && d.declarations.some(v => v.id.type === 'Identifier' && v.id.name === id.name)) || (d.type === 'FunctionDeclaration' && d.id?.name === id.name)));
    };
    const scoped = !process.env.TJ_NOSCOPES;
    let scope = fnNode.body;
    if (scoped) { const find = x => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(find); if (x.start > id.start || x.end < id.end) return; if (isScope(x) && declsIn(x)) scope = x; for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') find(x[k]); }; find(fnNode.body); }
    const walk = x => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) { x.forEach(walk); return; }
      // a nested declaration of the same name is another variable
      if (scoped && x !== scope && ((isScope(x) && declsIn(x)) || (/Function/.test(x.type) && (x.params ?? []).some(p => p.type === 'Identifier' && p.name === id.name)))) return;
      if (x.type === 'AssignmentExpression' && x.operator === '=' && x.left.type === 'Identifier' && x.left.name === id.name) for (const v of tryVals(x.left)) vals.add(v);
      if (x.type === 'AssignmentExpression' && x.operator !== '=' && x.left.type === 'Identifier' && x.left.name === id.name) vals.add('num');
      // its reads (a destructured name is recorded only where it is read)
      if (x.type === 'Identifier' && x.name === id.name && x !== id) for (const v of tryVals(x)) vals.add(v);
      for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') walk(x[k]);
    };
    walk(scope);
    if (fnNode === fn && intVars.has(id.name) && [ ...vals ].every(v => v === 'num')) return { k: 'num', int: true };
    // a variable only ever assigned in code that never ran: a number nobody reads
    return vals.size ? repOfVals([ ...vals ], id) : { k: 'num' };
  };

  // a nullable reference: 0 null, 1 undefined, else the object
  // a test of a && b or a || b needs only each side's truth, whatever kinds they have
  const truthy = (n) => {
    if (n.type === 'LogicalExpression' && (n.operator === '&&' || n.operator === '||')) { const a = truthy(n.left); return `(${a} ${n.operator} ${condEx(() => truthy(n.right))})`; }
    const [ c, r ] = ex(n); return r.k === 'bool' ? c : r.k === 'num' ? `tj_truthy(${c})` : r.k === 'nobj' ? `(${c} > 1u)` : `(${c} != 0u)`;
  };
  const deref = (c, r, n) => r.k === 'nobj' ? `tj_nn(${c})` : c;

  // an expression: [C text, representation]
  const ex = (n) => {
    switch (n.type) {
      case 'Literal':
        if (typeof n.value === 'number') return [ `${Number.isInteger(n.value) ? n.value.toFixed(1) : String(n.value)}`, { k: 'num' } ];
        if (typeof n.value === 'boolean') return [ n.value ? '1' : '0', { k: 'bool' } ];
        if (n.value === null && !n.regex && n.bigint === undefined) return [ '0u', { k: 'nobj', sites: [] } ];
        refuse(n, 'literal');
      case 'Identifier': {
        const b = lookupOr(n);
        if (b && b.r.int) return [ `((f64)${b.c})`, { k: 'num', ic: b.c } ];
        if (b) return [ b.c, b.r ];
        if (n.name === 'Infinity') return [ '(1.0/0.0)', { k: 'num' } ];
        if (n.name === 'NaN') return [ '(0.0/0.0)', { k: 'num' } ];
        if (n.name === 'undefined') return [ '1u', { k: 'nobj', sites: [] } ];
        const g = globalsByName.get(n.name);
        if (!g || g.type !== 'jsval') refuse(n, `free variable ${n.name}`);
        externs.add(`extern jsval ${g.c};`);
        const gr = rep(n);
        if (moduleConsts.has(n.name) && gr.k !== 'nobj') {
          const have = gconst.get(g.c);
          if (!have) { const c = `g_${g.c}`; const [ u ] = unbox(g.c, gr, n); gconst.set(g.c, { c, r: gr, u }); locals.set(c, ctype(gr)); return [ c, gr ]; }
          if (have.r.k === gr.k) return [ have.c, { ...gr, sites: [ ...new Set([ ...(have.r.sites ?? []), ...(gr.sites ?? []) ]) ] } ];
        }
        return unbox(g.c, gr, n);
      }
      case 'UnaryExpression': {
        if (n.operator === '!') return [ `(!${truthy(n.argument)})`, { k: 'bool' } ];
        const [ c, r ] = ex(n.argument);
        if (r.k !== 'num') refuse(n, 'unary on non-number');
        if (n.operator === '-') return [ `(-${c})`, r ];
        if (n.operator === '+') return [ c, r ];
        if (n.operator === '~') return [ `((f64)(~tj_i32(${c})))`, r ];
        refuse(n, 'unary ' + n.operator);
      }
      case 'BinaryExpression': {
        const [ a, ra ] = ex(n.left), [ b, rb ] = ex(n.right), op = n.operator;
        if (ra.k === 'num' && rb.k === 'num') {
          if ([ '+', '-', '*', '/' ].includes(op)) return [ `(${a} ${op} ${b})`, { k: 'num' } ];
          if (op === '%') return [ `fmod(${a}, ${b})`, { k: 'num' } ];
          if ([ '<', '>', '<=', '>=' ].includes(op)) return [ `(${a} ${op} ${b})`, { k: 'bool' } ];
          if (op === '===' || op === '==') return [ `(${a} == ${b})`, { k: 'bool' } ];
          if (op === '!==' || op === '!=') return [ `(${a} != ${b})`, { k: 'bool' } ];
        }
        if (ra.k === 'num' && rb.k === 'num' && [ '&', '|', '^', '<<', '>>' ].includes(op)) return [ `((f64)(i32)(${op === '<<' ? `(u32)tj_i32(${a}) << (tj_i32(${b}) & 31)` : op === '>>' ? `tj_i32(${a}) >> (tj_i32(${b}) & 31)` : `tj_i32(${a}) ${op} tj_i32(${b})`}))`, { k: 'num' } ];
        if (ra.k === 'num' && rb.k === 'num' && op === '>>>') return [ `((f64)((u32)tj_i32(${a}) >> (tj_i32(${b}) & 31)))`, { k: 'num' } ];
        const isRef = r => r.k === 'obj' || r.k === 'nobj' || r.k === 'arr';
        if (isRef(ra) && isRef(rb) && [ '===', '!==' ].includes(op)) return [ `(${a} ${op.slice(0, 2)} ${b})`, { k: 'bool' } ];
        if (isRef(ra) && isRef(rb) && [ '==', '!=' ].includes(op)) return [ `(${op === '!=' ? '!' : ''}tj_looseq(${a}, ${b}))`, { k: 'bool' } ];
        if (ra.k === rb.k && ra.k === 'bool' && [ '===', '==', '!==', '!=' ].includes(op)) return [ `(${a} ${op.length === 3 ? op.slice(0, 2) : op} ${b})`, { k: 'bool' } ];
        refuse(n, `binary ${op} on ${ra.k}, ${rb.k}`);
      }
      case 'LogicalExpression': {
        let r = tryRep(n);
        const [ a, ra ] = ex(n.left);
        // never seen: what its sides give (?? and || of numbers, && of booleans)
        if (!r) r = n.operator === '??' && ra.k === 'nobj' ? tryRep(n.right) ?? refuse(n, 'logical never ran') : ra;
        const [ b, rb ] = condEx(() => exOr(n.right, r.k === 'bool' ? r : ra));
        if (r.k !== 'bool' || ra.k !== 'bool' || rb.k !== 'bool') {
          // a || b, a && b, a ?? b: the left kept once
          if (!sameRep(ra, r) && !(n.operator !== '&&' && ra.k === 'nobj' && rb.k === 'obj' && r.k === 'obj')) refuse(n, 'logical of mixed kinds');
          if (!sameRep(rb, r)) refuse(n, 'logical of mixed kinds');
          const t = tmp(); locals.set(t, ctype(ra));
          const test = n.operator === '??' ? (ra.k === 'nobj' ? `${t} > 1u` : '1') : ra.k === 'num' ? `tj_truthy(${t})` : ra.k === 'bool' ? t : ra.k === 'nobj' ? `${t} > 1u` : `${t} != 0u`;
          return [ `((${t} = ${a}), ${n.operator === '&&' ? `!(${test})` : `(${test})`} ? ${t} : ${b})`, rb.k === 'obj' && r.k !== 'nobj' ? rb : r ];
        }
        if (ra.k !== 'bool' || rb.k !== 'bool') refuse(n, 'logical on non-booleans');
        return [ `(${a} ${n.operator} ${b})`, r ];
      }
      case 'ConditionalExpression': {
        const r = rep(n), [ a, ra ] = condEx(() => exOr(n.consequent, r)), [ b, rb ] = condEx(() => exOr(n.alternate, r));
        if (!sameRep(ra, r) || !sameRep(rb, r)) refuse(n, 'conditional of mixed kinds');
        return [ `(${truthy(n.test)} ? ${a} : ${b})`, r ];
      }
      case 'MemberExpression': return member(n, n._tjNum);
      case 'ChainExpression': {
        // o?.k: the read when o is an object, else undefined (a number expected there fails)
        const m = n.expression;
        if (m.type === 'MemberExpression' && m.optional && !m.computed && !(m.object.type === 'MemberExpression' && m.object.optional)) {
          const r = tryRep(n) ?? repOfVals(valsOf(m), m), [ o, ro ] = ex(m.object);
          if (ro.k !== 'obj' && ro.k !== 'nobj') refuse(n, 'optional member of a non-object');
          const t = tmp(); locals.set(t, 'u32');
          const none = r.k === 'num' ? '(tj_fail(94), 0.0)' : r.k === 'bool' ? '(tj_fail(94), 0)' : r.k === 'nobj' ? '1u' : '(tj_fail(94), 0u)';
          // never an object in training: reading it is the assumption failing
          if (!ro.sites?.length) return [ `((${t} = ${o}) > 1u ? (tj_fail(93), ${r.k === 'num' ? '0.0' : r.k === 'bool' ? '0' : '0u'}) : ${none})`, r ];
          const [ v ] = member({ ...m, object: { type: '_tjRaw', c: t, r: { ...ro, k: 'obj' } }, optional: false }, false, r);
          return [ `((${t} = ${o}) > 1u ? ${v} : ${none})`, r ];
        }
        // x?.a?.(...) where x was only ever null or undefined: nothing happens; otherwise not handled
        let root = n.expression; while (root.type === 'CallExpression' || root.type === 'MemberExpression') { if (root.optional && (root.type === 'MemberExpression' ? root.object : root.callee).type === 'Identifier') { root = root.type === 'MemberExpression' ? root.object : root.callee; break; } root = root.type === 'MemberExpression' ? root.object : root.callee; }
        if (root.type !== 'Identifier') refuse(n, 'ChainExpression');
        const [ c, r ] = ex(root);
        if (r.k !== 'nobj' || r.sites.length) refuse(n, 'ChainExpression');
        return [ `(${c} > 1u ? (tj_fail(97), 1u) : 1u)`, { k: 'nobj', sites: [] } ];
      }
      case 'CallExpression': {
        const c = n.callee;
        if (c.type === 'MemberExpression' && !c.computed && c.object.type === 'Identifier' && c.object.name === 'Math') {
          const args = n.arguments.map(a => { const [ x, r ] = ex(a); if (r.k !== 'num') refuse(a, 'Math of a non-number'); return x; });
          const f = c.property.name;
          if ((f === 'max' || f === 'min') && args.length >= 2) return [ args.slice(1).reduce((acc, x) => `tj_${f}(${acc}, ${x})`, args[0]), { k: 'num' } ];
          if ([ 'sqrt', 'abs', 'floor', 'ceil', 'trunc' ].includes(f) && args.length === 1) return [ `${f === 'abs' ? 'fabs' : f}(${args[0]})`, { k: 'num' } ];
          refuse(n, 'Math.' + f);
        }
        return call(n, true);
      }
      case 'AssignmentExpression': {
        const t = assign(n.left, n.operator, n.right, n);
        return t;
      }
      case 'UpdateExpression': {
        if (n.argument.type === 'MemberExpression') {
          // a member's ++: its new value, less one when postfix
          const [ v ] = assign(n.argument, n.operator === '++' ? '+=' : '-=', { type: 'Literal', value: 1, start: n.start, end: n.start }, n);
          return [ n.prefix ? v : `(${v} ${n.operator === '++' ? '-' : '+'} 1.0)`, { k: 'num' } ];
        }
        if (n.argument.type !== 'Identifier') refuse(n, 'update of a member');
        const b = lookup(n.argument);
        if (b.r.k !== 'num') refuse(n, 'update of a non-number');
        return [ `(${n.prefix ? n.operator : ''}${b.c}${n.prefix ? '' : n.operator})`, { k: 'num' } ];
      }
      case '_tjRaw': return [ n.c, n.r ];
      default: refuse(n, n.type);
    }
  };
  // numeric: the target of ++ or +=, which training does not record; read as a number, its type checked
  const NUMBER_CONSTS = { MAX_VALUE: '1.7976931348623157e308', MIN_VALUE: '5e-324', EPSILON: '2.220446049250313e-16', MAX_SAFE_INTEGER: '9007199254740991.0', MIN_SAFE_INTEGER: '-9007199254740991.0', POSITIVE_INFINITY: '(1.0/0.0)', NEGATIVE_INFINITY: '(-1.0/0.0)', NaN: '(0.0/0.0)' };
  const MATH_CONSTS = { PI: '3.141592653589793', E: '2.718281828459045', SQRT2: '1.4142135623730951', SQRT1_2: '0.7071067811865476', LN2: '0.6931471805599453', LN10: '2.302585092994046', LOG2E: '1.4426950408889634', LOG10E: '0.4342944819032518' };
  // an operand that never ran (a short circuit's other side): fails if it ever does, as the kind the rest needs
  const exOr = (n, r) => {
    const mark = body.length;
    try { return ex(n); }
    catch (e) {
      if (!(e instanceof Unreached)) throw e;
      body.length = mark;
      return [ `(tj_fail(95), ${r.k === 'num' ? '0.0' : r.k === 'bool' ? '0' : '0u'})`, r ];
    }
  };
  // values bases: an object local's block address, held while no call has run since it was taken (fresh)
  const VB = !process.env.TJ_NOVB;
  let fresh = new Set([ '@g' ]); const gvb = new Set();
  // a call that cannot add a property to an object (so move its values): Math's, an array's push or pop, a growth-free typed function's
  const harmless = y => (y.callee.type === 'MemberExpression' && !y.callee.computed && ((y.callee.object.type === 'Identifier' && y.callee.object.name === 'Math' && !lookupOr(y.callee.object)) || (vbHarmless && (y.callee.property.name === 'push' || y.callee.property.name === 'pop')))) ||
    (vbHarmless && y.callee.type === 'Identifier' && !lookupOr(y.callee) && typedFns.get(unalias(y.callee.name))?.gf === true);
  const hasCall = x => deepHas(x, y => (y.type === 'CallExpression' && !harmless(y)) || y.type === 'NewExpression' || y.type === 'TaggedTemplateExpression');
  // kinds by base (TJ_VBK; neutral on crashcat): a fresh base's field types checked once where it is taken, eight bytes a
  // load, for the slots its region reads as numbers or arrays and never stores; those reads then check nothing
  const VBK = VB && !!process.env.TJ_VBK, vbKid = new Map(), vbks = [];
  // only reads every path through the base's region makes: at its statement depth, not under && ?: or after an exit
  let curInd = 0, ccond = 0;
  const condEx = f => { ccond++; try { return f(); } finally { ccond--; } };
  // setters keep the object too: a store that changes a slot's type marks its shape's kinds
  const vbUse0 = (s, c, g) => VB && (g || fresh.has(c)) ? s.replace(new RegExp(`\\b(tj_(?:fnum|fbool|frefo|frefa|fnref|fidx|fidxq|setnum|setbool|ftk|ftk4)(?:_n)?)\\(${c}, `, 'g'), (_, f) => /^tj_set/.test(f) ? `${f}_v(${c}, ${c}_vb, ` : `${f}_v(${c}_vb, `) : s;
  const vbUse = (s, c, g) => {
    s = vbUse0(s, c, g);
    const kid = !g && VBK && fresh.has(c) ? vbKid.get(c) : undefined;
    if (kid === undefined) return s;
    const k = vbks[kid];
    if (k.closed || k.ind !== curInd || ccond) { for (const m of s.matchAll(new RegExp(`\\btj_set(?:num|bool)(?:_n)?_v\\(${c}_vb, (\\d+)u?,`, 'g'))) k.stored.add(+m[1]); return s; }
    for (const m of s.matchAll(new RegExp(`\\btj_set(?:num|bool)(?:_n)?_v\\(${c}_vb, (\\d+)u?,`, 'g'))) k.stored.add(+m[1]);
    return s.replace(new RegExp(`\\btj_(fnum|frefa)_v\\(${c}_vb, (\\d+)u?\\)`, 'g'), (_, f, sl) => { k.read.set(+sl, f === 'fnum' ? 1 : 72); return `tj_${f}@K${kid}:${sl}@_v(${c}_vb, ${sl})`; });
  };
  const vbTake = (c, ind) => {
    if (!VB) return; locals.set(`${c}_vb`, 'u32');
    if (VBK) { vbks.push({ c, ind, read: new Map(), stored: new Set() }); vbKid.set(c, vbks.length - 1); }
    emit(ind, `${c}_vb = tj_vb(${c});${VBK ? `@@VBK${vbks.length - 1}@@` : ''}`); fresh.add(c);
  };
  const member = (n, numeric, given) => {
    const res = member0(n, numeric, given);
    if (VB && n.object.type === 'Identifier') {
      const b = lookupOr(n.object);
      if (b && (b.r.k === 'obj') && fresh.has(b.c)) {
        // one layout only: another's reads sit under the branch that tells them apart
        const kid = vbKid.get(b.c); if (kid !== undefined && new Set(b.r.sites.map(v => site(v).fields.join(','))).size > 1) vbks[kid].poly = true;
        return [ vbUse(res[0], b.c), res[1] ];
      }
      // a module const's g_ local: its base taken in the prologue, good until the first call
      const g = !b && fresh.has('@g') && globalsByName.get(n.object.name), gc = g && gconst.get(g.c);
      if (gc && gc.r.k === 'obj' && gc.c === res[0].match(/\(([A-Za-z0-9_$]+), /)?.[1]) { gvb.add(gc.c); return [ vbUse(res[0], gc.c, true), res[1] ]; }
    }
    return res;
  };
  const member0 = (n, numeric, given) => {
    if (!n.computed && n.object.type === 'Identifier' && !lookupOr(n.object)) {
      if (n.object.name === 'Number' && NUMBER_CONSTS[n.property.name]) return [ NUMBER_CONSTS[n.property.name], { k: 'num' } ];
      if (n.object.name === 'Math' && MATH_CONSTS[n.property.name]) return [ MATH_CONSTS[n.property.name], { k: 'num' } ];
    }
    const tb = n.computed && n.object.type === 'Identifier' && !lookupOr(n.object) && constTables.get(n.object.name);
    if (tb && !process.env.TJ_NOTABLES) {
      const [ i, ri ] = ex(n.property);
      if (ri.k !== 'num') refuse(n, 'table key not a number');
      const ks = [ ...tb.m ].filter(([ k ]) => String(Number(k)) === k);
      if (ks.length !== tb.m.size) refuse(n, 'table with non-number keys');
      const t = tmp(); locals.set(t, 'f64');
      return [ `(${t} = ${i}, ${ks.map(([ k, v ]) => `${t} == ${Number(k)}.0 ? ${Number.isInteger(v) ? v + '.0' : v} : `).join('')}(tj_fail(41), 0.0))`, { k: 'num' } ];
    }
    const [ o, ro ] = ex(n.object);
    const r = given ?? (numeric ? { k: 'num' } : n.computed && ro.k === 'arr' ? (tryRep(n) ?? elemRep(ro, n)) : rep(n));
    if (ro.k === 'obj' || ro.k === 'nobj') {
      if (n.computed) {
        // a number key (a table of defs by type): its slot found by name in the shape, cached per key at this read
        if (process.env.TJ_NOKEYED) refuse(n, 'computed key on an object');
        if (r.k !== 'num' && r.k !== 'arr' && r.k !== 'obj') refuse(n, 'keyed field kind');
        const [ kx, kr ] = ex(n.property);
        if (kr.k !== 'num') refuse(n, 'object key not a number');
        keyedSlots.push(1);
        const id = keyedSlots.length - 1, t = tmp(); locals.set(t, 'u32');
        const sl = `tj_kk${id}(${t}, ${kx})`;
        const call = r.k === 'num' ? `tj_fnum(${t}, ${sl})` : r.k === 'arr' ? `tj_frefa(${t}, ${sl})` : okWrap(`tj_frefo(${t}, ${sl})`, r);
        return [ `(${t} = ${deref(o, ro, n)}, ${call})`, r ];
      }
      let slot = slotOf(ro, n.property.name, n, true);
      const nr = narrowFor(ro, n.property.name);
      let p = nr ? okWrap(deref(o, ro, n), nr) : deref(o, ro, n);
      if (typeof slot === 'object') {
        // a field at different slots by layout: its slot from the shape, cached at this read
        if (r.k !== 'num' && r.k !== 'arr' && r.k !== 'obj') refuse(n, 'polymorphic field kind');
        const t = tmp(); locals.set(t, 'u32');
        const call = r.k === 'num' ? `tj_fnum(${t}, tj_pk${slot.poly}(${t}))` : r.k === 'arr' ? `tj_frefa(${t}, tj_pk${slot.poly}(${t}))` : okWrap(`tj_frefo(${t}, tj_pk${slot.poly}(${t}))`, r);
        return [ `(${t} = ${p}, ${call})`, r ];
      }
      const fb = !nr && ro.k === 'obj' && n.object.type === 'Identifier' && factBind(n.object), fk = fb && fieldKnown.get(`${fb.c}.${n.property.name}`);
      const vk = fb && !process.env.TJ_NOVALS && valKnown.get(`${fb.c}.${n.property.name}`);
      if (vk && vk.r.k === r.k && (r.k !== 'obj' || setId(vk.r) === setId(r))) return [ vk.t, r ];
      if (fk && fk === r.k && (r.k === 'num' || r.k === 'bool' || r.k === 'arr')) return [ `tj_f${r.k === 'num' ? 'num' : r.k === 'bool' ? 'bool' : 'refa'}_n(${p}, ${slot})`, r ];
      if (fk && fk === r.k && r.k === 'obj') { if (OBJS && r.k === 'obj') noteKeyL(r, n.property.name); const fo = OBJS && !objMulti.has(n.property.name) && oneLayout(r) ; if (fo) needObj(nr ?? ro, n.property.name, setId(r)); return [ process.env.TJ_SZ_FK || fo ? `tj_frefo_n(${p}, ${slot})` : okWrap(`tj_frefo_n(${p}, ${slot})`, r), r ]; }
      if (r.k === 'num' && KINDS && !kindsSkip.has(n.property.name)) { needKind(nr ?? ro, n.property.name); return [ `tj_fnum_n(${p}, ${slot})`, r ]; }
      if (r.k === 'num') return [ `tj_fnum(${p}, ${slot})`, r ];
      if (r.k === 'bool') return [ `tj_fbool(${p}, ${slot})`, r ];
      if (r.k === 'obj') { if (OBJS && r.k === 'obj') noteKeyL(r, n.property.name); const fo = OBJS && !objMulti.has(n.property.name) && oneLayout(r) ; if (fo) needObj(nr ?? ro, n.property.name, setId(r)); return [ process.env.TJ_SZ_FK || fo ? `tj_frefo(${p}, ${slot})` : okWrap(`tj_frefo(${p}, ${slot})`, r), r ]; }
      if (r.k === 'arr' && KINDS && process.env.TJ_KINDS_ARR && !kindsArrSkip.has(n.property.name)) { needKind(nr ?? ro, n.property.name, 1); return [ `tj_frefa_n(${p}, ${slot})`, r ]; }
      if (r.k === 'arr') return [ `tj_frefa(${p}, ${slot})`, r ];
      if (r.k === 'nobj') return [ okWrap(`tj_fnref(${p}, ${slot})`, r), r ];
    }
    if (ro.k === 'f64a') {
      if (!n.computed && n.property.name === 'length') return [ `((f64)tj_tlen(${o}))`, { k: 'num' } ];
      if (!n.computed) refuse(n, 'typed array member');
      return [ `tj_tf64(${o}, ${taIdx(n.property, n)})`, { k: 'num' } ];
    }
    if (ro.k === 'arr') {
      if (!n.computed && n.property.name === 'length') return [ `((f64)tj_alen(${o}))`, { k: 'num' } ];
      if (!n.computed) refuse(n, 'array member');
      const idx = n.property.type === 'Literal' && Number.isInteger(n.property.value) && n.property.value >= 0 ? `${n.property.value}u` : (() => { const [ i, ri ] = ex(n.property); if (ri.k !== 'num') refuse(n, 'index not a number'); if (ri.ic) return `tj_idxi(${ri.ic})`; const sb = n.property.type === 'Identifier' && lookupOr(n.property); if (sb?.ix) return `tj_ix(${sb.ix}, ${i})`; const fc = !process.env.TJ_NOFIDX && wholeCall(i, /^tj_fnum(_n)?\(/); if (fc) return `tj_fidx${fc[1] ?? ''}(${fc.inner})`; const ec = !process.env.TJ_NOFIDX && wholeCall(i, /^tj_enum(_nn|_n)?\(/); return ec ? `tj_eidx${ec[1] ? '_n' : ''}(${ec.inner})` : `tj_idx(${i})`; })();
      const rb = !constIdx(n) && n.property.type === 'Identifier' && arrKey(n.object), rv = rb && lookupOr(n.property);
      const cb = constIdx(n) && arrKey(n.object), nc = (cb && (capKnown.get(cb.key) ?? -1) >= n.property.value) || (rv && rangeKnown.has(`${rb.key}[${rv.c}]`)) ? '_n' : '';
      if (r.k === 'num' && cb && (numKnown.get(cb.key) ?? -1) >= n.property.value) return [ `tj_enum_nn(${o}, ${idx})`, r ];
      const bs = process.env.TJ_BSITES && !nc ? `tj_bsite(${src.slice(0, n.start).split('\n').length}), ` : '';
      if (r.k === 'num') return [ `(${bs}tj_enum${nc}(${o}, ${idx}))`, r ];
      if (r.k === 'obj') return [ okWrap(`(${bs}tj_erefo${nc}(${o}, ${idx}))`, r), r ];
      if (r.k === 'arr') return [ `(${bs}tj_erefa${nc}(${o}, ${idx}))`, r ];
      refuse(n, 'element of kind ' + r.k);
    }
    refuse(n, 'member of ' + ro.k);
  };
  // an assignment's value: [C text, representation]
  const assign = (left, op, right, n) => {
    const res = assign0(left, op, right, n);
    if (VB && left.type === 'MemberExpression' && left.object.type === 'Identifier') { const b = lookupOr(left.object); if (b && b.r.k === 'obj' && fresh.has(b.c)) return [ vbUse(res[0], b.c), res[1] ]; }
    return res;
  };
  const assign0 = (left, op, right, n) => {
    const bop = op === '=' ? null : op.slice(0, -1);
    if (left.type === 'Identifier') {
      const b = lookup(left);
      const [ v, rv ] = bop ? ex({ type: 'BinaryExpression', operator: bop, left, right, start: n.start, end: n.end }) : ex(right);
      if (!sameRep(rv, b.r) && !(rv.k === 'num' && b.r.k === 'num')) refuse(n, 'assignment of another kind');
      fresh.delete(b.c);
      return [ `(${b.c} = ${v})`, b.r ];
    }
    if (left.type === 'MemberExpression') {
      if (bop) left = { ...left, _tjNum: true };
      const [ o, ro ] = ex(left.object);
      const [ v, rv ] = bop ? ex({ type: 'BinaryExpression', operator: bop, left, right, start: n.start, end: n.end }) : ex(right);
      if (ro.k === 'obj' || ro.k === 'nobj') {
        if (left.computed) refuse(n, 'computed store');
        const slot = slotOf(ro, left.property.name, n), nr = narrowFor(ro, left.property.name), p = nr ? okWrap(deref(o, ro, n), nr) : deref(o, ro, n);
        if (rv.k === 'bool') return [ `tj_setbool(${p}, ${slot}, ${v})`, rv ];
        if (rv.k === 'obj' || rv.k === 'arr') return [ `tj_setref(${p}, ${slot}, ${v}, ${rv.k === 'arr' ? 72 : 7})`, rv ];
        if (rv.k === 'nobj') return [ `tj_setnref(${p}, ${slot}, ${v})`, rv ];
        // the field holds only numbers (its type byte never changes)
        return [ `tj_setnum(${deref(o, ro, n)}, ${slotOf(ro, left.property.name, n)}, ${v})`, rv ];
      }
      if (ro.k === 'f64a' && left.computed && rv.k === 'num') return [ `tj_settf64(${o}, ${taIdx(left.property, n)}, ${v})`, rv ];
      if (ro.k === 'arr' && !left.computed && left.property.name === 'length' && rv.k === 'num') {
        const t = tmp(); locals.set(t, 'f64');
        return [ `(${t} = ${v}, porf_arr_set_len(${o}, tj_idx(${t})), ${t})`, rv ];
      }
      if (ro.k === 'arr') {
        if (!left.computed) refuse(n, 'array member store');
        const idx = left.property.type === 'Literal' && Number.isInteger(left.property.value) && left.property.value >= 0 ? `${left.property.value}u` : (() => { const [ i, ri ] = ex(left.property); if (ri.k !== 'num') refuse(n, 'index'); if (ri.ic) return `tj_idxi(${ri.ic})`; const sb = left.property.type === 'Identifier' && lookupOr(left.property); if (sb?.ix) return `tj_ix(${sb.ix}, ${i})`; const fc = !process.env.TJ_NOFIDX && wholeCall(i, /^tj_fnum(_n)?\(/); if (fc) return `tj_fidx${fc[1] ?? ''}(${fc.inner})`; const ec = !process.env.TJ_NOFIDX && wholeCall(i, /^tj_enum(_nn|_n)?\(/); return ec ? `tj_eidx${ec[1] ? '_n' : ''}(${ec.inner})` : `tj_idx(${i})`; })();
        if (rv.k === 'obj' || rv.k === 'arr') return [ `tj_setereff(${o}, ${idx}, ${v}, ${rv.k === 'arr' ? 72 : 7})`, rv ];
        if (rv.k !== 'num') refuse(n, 'store of a non-number');
        // a store training saw only within the array: no growing path (so no call, and no reloads after it)
        const seen = facts.nodes[`${file}:${left.start}:${left.end}`];
        const cb = constIdx(left) && arrKey(left.object);
        if (cb && (lenKnown.get(cb.key) ?? -1) >= left.property.value) return [ `tj_setenum_n(${o}, ${idx}, ${v})`, rv ];
        if (cb && (capKnown.get(cb.key) ?? -1) >= left.property.value) return [ `tj_setenum_c(${o}, ${idx}, ${v})`, rv ];
        return [ `${seen === 'in' ? 'tj_setenumk' : 'tj_setenum'}(${o}, ${idx}, ${v})`, rv ];
      }
    }
    refuse(n, 'assignment target');
  };

  // a never-reassigned number variable used as an index gets a u32 copy decoded from the same bits (TJ_NOFIDX: none)
  let ixUsed = null;
  const ixShadow = (id, c, r, v, ind, after) => {
    if (!ixUsed) { ixUsed = new Set(); deepHas(fn.body, x => { if (x.type === 'MemberExpression' && x.computed && x.property.type === 'Identifier') ixUsed.add(x.property.name); return false; }); }
    if (process.env.TJ_NOFIDX || r.k !== 'num' || r.int || reassigned.has(id.name) || !ixUsed.has(id.name)) return;
    const fc = wholeCall(v, /^tj_fnum(_n)?\(/), ec = !fc && wholeCall(v, /^tj_enum(_nn|_n)?\(/);
    if (!fc && !ec) return;
    const ix = `${c}_ix`; locals.set(ix, 'u32');
    const q = fc ? `tj_fidxq(${fc.inner})` : `tj_eidxq(${ec.inner})`;
    emit(ind, `${ix} = ${q};`);
    scopes[0].get(id.name).ix = ix;
  };
  const declare = (decl, ind) => {
    for (const d of decl.declarations) {
      if (d.id.type === 'Identifier') {
        const r = varRep(d.id, fn);
        if (d.init && hasCall(d.init)) fresh.clear();
        const [ v, rv ] = d.init ? ex(d.init) : [ null, null ];
        if (d.init && !sameRep(rv, r)) refuse(d, 'initializer of another kind');
        const c = bind(d.id, r);
        if (v != null) emit(ind, `${c} = ${v};`);
        if (v != null && r.k === 'obj') vbTake(c, ind);
        if (v != null) ixShadow(d.id, c, r, v, ind);
      } else if (d.id.type === 'ObjectPattern') {
        const [ o, ro ] = ex(d.init);
        if (ro.k !== 'obj') refuse(d, 'destructuring a non-object');
        const t = tmp(); locals.set(t, 'u32'); emit(ind, `${t} = ${o};`);
        for (const p of d.id.properties) {
          if (p.type !== 'Property' || p.computed || p.value.type !== 'Identifier') refuse(p, 'pattern');
          const r = varRep(p.value, fn), slot = slotOf(ro, p.key.name, p);
          if (narrowFor(ro, p.key.name)) emit(ind, `tj_keep(${okWrap(t, narrowFor(ro, p.key.name))});`);
          const c = bind(p.value, r);
          emit(ind, `${c} = ${r.k === 'num' ? `tj_fnum(${t}, ${slot})` : r.k === 'bool' ? `tj_fbool(${t}, ${slot})` : r.k === 'nobj' ? okWrap(`tj_fnref(${t}, ${slot})`, r) : r.k === 'arr' ? `tj_frefa(${t}, ${slot})` : okWrap(`tj_frefo(${t}, ${slot})`, r)};`);
        }
      } else if (d.id.type === 'ArrayPattern') {
        const [ a, ra ] = ex(d.init);
        if (ra.k !== 'arr') refuse(d, 'destructuring a non-array');
        const t = tmp(); locals.set(t, 'u32'); emit(ind, `${t} = ${a};`);
        d.id.elements.forEach((e, i) => {
          if (!e) return;
          if (e.type !== 'Identifier') refuse(e, 'pattern');
          const r = varRep(e, fn), c = bind(e, r);
          if (r.k !== 'num' && r.k !== 'obj' && r.k !== 'arr') refuse(e, 'element pattern kind');
          emit(ind, `${c} = ${r.k === 'num' ? `tj_enum(${t}, ${i}u)` : r.k === 'arr' ? `tj_erefa(${t}, ${i}u)` : okWrap(`tj_erefo(${t}, ${i}u)`, r)};`);
        });
      } else refuse(d, 'pattern');
    }
  };
  // capacity facts: an array variable never reassigned whose capacity is known past an index (a capacity only grows,
  // so the fact holds to the end of its statement list); length facts hold only until something could shrink it
  const reassigned = new Set();
  {
    const w = x => {
      if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(w);
      if (x.type === 'AssignmentExpression' && x.left.type === 'Identifier') reassigned.add(x.left.name);
      if (x.type === 'UpdateExpression' && x.argument.type === 'Identifier') reassigned.add(x.argument.name);
      if ((x.type === 'ForOfStatement' || x.type === 'ForInStatement') && x.left.type === 'Identifier') reassigned.add(x.left.name);
      for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') w(x[k]);
    };
    w(fn.body);
  }
  const capKnown = new Map(), lenKnown = new Map(), fieldKnown = new Map();
  // a field's value held in a local: 'c.f' -> { t, r }, until a store of any kind to f, a call, or the list's end
  const valKnown = new Map();
  const allStored = st => { const out = new Set(); deepHas(st, x => { const l = x.type === 'AssignmentExpression' ? x.left : x.type === 'UpdateExpression' ? x.argument : null; if (l && l.type === 'MemberExpression' && !l.computed) out.add(l.property.name); return false; }); return out; };
  // field names a statement may store other than with -=, *=, /=, ++ or -- (which keep a number a number)
  const storedNames = st => { const out = new Set(); deepHas(st, x => { if (x.type === 'AssignmentExpression' && x.left.type === 'MemberExpression' && !x.left.computed && !/^[-*\/]=$/.test(x.operator)) out.add(x.left.property.name); return false; }); return out; };
  // a run's unconditional reads of fields of plain variables
  const uncondFields = (st, acc) => {
    const w = x => {
      if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(w);
      if (isFn(x) || x.type === 'ChainExpression') return;
      if (x.type === 'ConditionalExpression') return w(x.test);
      if (x.type === 'LogicalExpression') return w(x.left);
      if (x.type === 'AssignmentExpression' && x.left.type === 'MemberExpression') { w(x.left.object); if (x.left.computed) w(x.left.property); return w(x.right); }
      if (x.type === 'MemberExpression' && !x.computed && x.object.type === 'Identifier') { const l = acc.get(x.object.name) ?? []; l.push(x); acc.set(x.object.name, l); return; }
      for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') w(x[k]);
    };
    switch (st.type) {
      case 'ExpressionStatement': w(st.expression); break;
      case 'VariableDeclaration': for (const d of st.declarations) w(d.init); break;
      case 'ReturnStatement': w(st.argument); break;
      case 'IfStatement': w(st.test); break;
      case 'ForStatement': w(st.init); w(st.test); break;
      case 'WhileStatement': w(st.test); break;
      case 'SwitchStatement': w(st.discriminant); break;
    }
  };
  const FKIND = { num: 1, bool: 2, arr: 72, obj: 7 };
  const isFieldOf = o => o.type === 'MemberExpression' && !o.computed && o.object.type === 'Identifier';
  const constIdx = m => m.type === 'MemberExpression' && m.computed && (m.object.type === 'Identifier' || isFieldOf(m.object)) && m.property.type === 'Literal' && Number.isInteger(m.property.value) && m.property.value >= 0 && m.property.value < 2 ** 20;
  const accName = o => o.type === 'Identifier' ? o.name : `${o.object.name}.${o.property.name}`;
  // the fact key of an array expression: a plain variable's C name, or a field of one (its facts die with the field's)
  const arrKey = o => {
    if (o.type === 'Identifier') { const b = factBind(o); return b && b.r.k === 'arr' && !reassigned.has(o.name) ? { key: b.c, field: false } : null; }
    if (isFieldOf(o)) { const b = factBind(o.object); return b && b.r.k === 'obj' && !reassigned.has(o.object.name) && !narrowFor(b.r, o.property.name) ? { key: `${b.c}.${o.property.name}`, field: true } : null; }
    return null;
  };
  const numKnown = new Map();
  // an expression that is a number whatever its operands hold
  const numExpr = x => {
    if (!x) return false;
    if (x.type === 'Literal') return typeof x.value === 'number';
    if (x.type === 'UnaryExpression') return x.operator === '-' || x.operator === '+' || x.operator === '~';
    if (x.type === 'UpdateExpression') return true;
    if (x.type === 'BinaryExpression') return x.operator === '+' ? numExpr(x.left) && numExpr(x.right) : /^(-|\*|\/|%|\*\*|\||&|\^|<<|>>|>>>)$/.test(x.operator);
    if (x.type === 'ConditionalExpression') return numExpr(x.consequent) && numExpr(x.alternate);
    if (x.type === 'AssignmentExpression') return x.operator === '=' ? numExpr(x.right) : x.operator !== '+=' && x.operator !== '||=' && x.operator !== '&&=' && x.operator !== '??=';
    if (x.type === 'CallExpression') return x.callee.type === 'MemberExpression' && x.callee.object.type === 'Identifier' && x.callee.object.name === 'Math';
    if (x.type === 'Identifier') { const b = lookupOr(x); return !!b && b.r.k === 'num'; }
    if (x.type === 'MemberExpression') { const r = tryRep(x); return !!r && r.k === 'num'; }
    return false;
  };
  // a store into an array of something that may not be a number (clears porffor's numbers-only flag)
  const otherElemStore = st => deepHas(st, x => x.type === 'AssignmentExpression' && x.left.type === 'MemberExpression' && x.left.computed && !numExpr(x));
  const isFn = x => /Function/.test(x.type);
  // accesses that run whenever the statement completes: not behind ?:, &&, ||, ?. or a nested statement
  const uncondAcc = (st, acc) => {
    const add = (m, store, read) => { const nm = accName(m.object); const e = acc.get(nm) ?? { r: -1, s: -1, node: m.object, reads: [] }; if (read) e.reads.push(m); if (read) e.r = Math.max(e.r, m.property.value); if (store && facts.nodes[`${file}:${m.start}:${m.end}`] === 'in') e.s = Math.max(e.s, m.property.value); acc.set(nm, e); };
    // reads behind ?: and && too, where training saw them run and nothing in the statement reads a length
    const condOk = !process.env.TJ_NOCONDCAP && !deepHas(st, x => x.type === 'MemberExpression' && !x.computed && x.property.name === 'length');
    const wc = x => {
      if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(wc);
      if (isFn(x) || x.type === 'ChainExpression' || x.type === 'AssignmentExpression' || x.type === 'UpdateExpression' || x.type === 'CallExpression') return;
      if (constIdx(x) && facts.nodes[`${file}:${x.start}:${x.end}`]) return add(x, false, true);
      for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') wc(x[k]);
    };
    const w = x => {
      if (!x || typeof x !== 'object') return; if (Array.isArray(x)) return x.forEach(w);
      if (isFn(x) || x.type === 'ChainExpression') return;
      if (x.type === 'ConditionalExpression') { if (condOk) { wc(x.consequent); wc(x.alternate); } return w(x.test); }
      if (x.type === 'LogicalExpression') { if (condOk) wc(x.right); return w(x.left); }
      if (x.type === 'AssignmentExpression' && constIdx(x.left)) { add(x.left, true, x.operator !== '='); return w(x.right); }
      if (x.type === 'UpdateExpression' && constIdx(x.argument)) return add(x.argument, true, true);
      if (constIdx(x)) return add(x, false, true);
      for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object') w(x[k]);
    };
    switch (st.type) {
      case 'ExpressionStatement': w(st.expression); break;
      case 'VariableDeclaration': for (const d of st.declarations) w(d.init); break;
      case 'ReturnStatement': w(st.argument); break;
      case 'IfStatement': w(st.test); break;
      case 'ForStatement': w(st.init); w(st.test); break;
      case 'WhileStatement': w(st.test); break;
      case 'SwitchStatement': w(st.discriminant); break;
    }
  };
  const deepHas = (x, pred) => {
    if (!x || typeof x !== 'object') return false; if (Array.isArray(x)) return x.some(y => deepHas(y, pred));
    if (isFn(x)) return false;
    if (pred(x)) return true;
    for (const k in x) if (k !== 'parent' && x[k] && typeof x[k] === 'object' && deepHas(x[k], pred)) return true;
    return false;
  };
  const abrupt = st => deepHas(st, x => x.type === 'ReturnStatement' || x.type === 'BreakStatement' || x.type === 'ContinueStatement' || x.type === 'ThrowStatement');
  // what could shrink an array's length: a call (other than Math's), a length store, delete
  const mayShrink = st => deepHas(st, x => (x.type === 'CallExpression' && !(x.callee.type === 'MemberExpression' && x.callee.object.type === 'Identifier' && x.callee.object.name === 'Math')) || x.type === 'NewExpression' || x.type === 'TaggedTemplateExpression' || (x.type === 'UnaryExpression' && x.operator === 'delete') ||
    (x.type === 'AssignmentExpression' && x.left.type === 'MemberExpression' && !x.left.computed && x.left.property.name === 'length'));
  // for (let i = k; i < B; i++) with a call-free body that leaves i, B and the arrays it indexes by i alone, and
  // cannot leave early: one capacity check of each array against B before the loop covers every A[i] in it
  const rangeKnown = new Set();
  const rangeFacts = (n, ind) => {
    const out = [];
    if (process.env.TJ_NORANGE) return out;
    const d = n.init?.type === 'VariableDeclaration' && n.init.declarations.length === 1 ? n.init.declarations[0] : null;
    if (!d || d.id.type !== 'Identifier' || d.init?.type !== 'Literal' || !Number.isInteger(d.init.value) || d.init.value < 0) return out;
    const iname = d.id.name, ib = lookupOr(d.id);
    if (!ib || !ib.r.int) return out;
    const t = n.test, u = n.update;
    if (!t || t.type !== 'BinaryExpression' || t.operator !== '<' || t.left.type !== 'Identifier' || t.left.name !== iname) return out;
    if (!u || !((u.type === 'UpdateExpression' && u.operator === '++' && u.argument.name === iname) || (u.type === 'AssignmentExpression' && u.operator === '+=' && u.left.name === iname && u.right.type === 'Literal' && u.right.value === 1))) return out;
    const body = n.body;
    if (mayShrink(body) || abrupt(body) || deepHas(body, x => (x.type === 'AssignmentExpression' && x.left.type === 'Identifier' && x.left.name === iname) || (x.type === 'UpdateExpression' && x.argument.name === iname))) return out;
    const stored = allStored(body);
    const assignsVar = nm => deepHas(body, x => (x.type === 'AssignmentExpression' && x.left.type === 'Identifier' && x.left.name === nm) || (x.type === 'UpdateExpression' && x.argument.type === 'Identifier' && x.argument.name === nm));
    const B = t.right;
    const invariant = e => e.type === 'Literal' ? typeof e.value === 'number' : e.type === 'Identifier' ? !assignsVar(e.name) : isFieldOf(e) && !assignsVar(e.object.name) && !stored.has(e.property.name);
    if (!invariant(B)) return out;
    let bc, br; try { [ bc, br ] = ex(B); } catch (e) { if (e instanceof Refuse || e instanceof Unreached) return out; throw e; }
    if (br.k !== 'num') return out;
    const seen = new Map();
    deepHas(body, x => { if (x.type === 'MemberExpression' && x.computed && x.property.type === 'Identifier' && x.property.name === iname && (x.object.type === 'Identifier' || isFieldOf(x.object)) && !seen.has(accName(x.object))) seen.set(accName(x.object), x.object); return false; });
    if (!seen.size) return out;
    const bt = tmp(); locals.set(bt, 'f64'); let first = true;
    for (const [ , o ] of seen) {
      if (o.type === 'Identifier' ? assignsVar(o.name) : assignsVar(o.object.name) || stored.has(o.property.name)) continue;
      const ak = arrKey(o); if (!ak) continue;
      let ac; try { const [ c, r ] = ex(o); if (r.k !== 'arr') continue; ac = c; } catch (e) { if (e instanceof Refuse || e instanceof Unreached) continue; throw e; }
      if (first) { emit(ind, `${bt} = ${bc};`); first = false; }
      emit(ind, `tj_needcf(${ac}, ${bt});`);
      const k = `${ak.key}[${ib.c}]`; rangeKnown.add(k); out.push(k);
    }
    return out;
  };
  const declares = st => st.type === 'VariableDeclaration' ? st.declarations.flatMap(d => d.id.type === 'Identifier' ? [ d.id.name ] : []) : [];
  let killStack = [], vkillStack = [];
  const outerKill = ks => { if (killStack.length) for (const k of ks) killStack[killStack.length - 1].add(k); };
  const stmts = (list, ind) => {
    const savedC = new Map(capKnown), savedL = new Map(lenKnown), savedF = new Map(fieldKnown), savedN = new Map(numKnown), savedV = new Map(valKnown);
    const vkilled = new Set(); vkillStack.push(vkilled);
    const killed = new Set(); killStack.push(killed);
    for (let i = 0; i < list.length; i++) {
      if (mayShrink(list[i]) || otherElemStore(list[i])) numKnown.clear();
      if (mayShrink(list[i])) { for (const k of valKnown.keys()) vkilled.add(k.split('.')[1]); valKnown.clear(); }
      for (const nm of allStored(list[i])) { vkilled.add(nm); for (const k of [ ...valKnown.keys() ]) if (k.endsWith('.' + nm)) valKnown.delete(k); }
      if (mayShrink(list[i])) { lenKnown.clear(); for (const k of [ ...fieldKnown.keys(), ...capKnown.keys() ]) if (k.includes('.')) killed.add(k.split('.')[1]); fieldKnown.clear(); for (const k of [ ...capKnown.keys() ]) if (k.includes('.')) capKnown.delete(k); }
      for (const nm of storedNames(list[i])) { killed.add(nm); for (const m of [ fieldKnown, capKnown, lenKnown, numKnown ]) for (const k of [ ...m.keys() ]) if (k.endsWith('.' + nm)) m.delete(k); }
      // the run from here: statements that all complete if this one starts, until one may leave the list
      const acc = new Map(), accL = new Map(), decl = new Set();
      let callFree = true, numFree = true;
      const accF = new Map(), runStored = new Set(), accN = new Map(), runAll = new Set();
      for (let j = i; j < list.length; j++) {
        for (const d of declares(list[j])) decl.add(d);
        if (callFree && mayShrink(list[j])) callFree = false;
        uncondAcc(list[j], acc);
        if (numFree && (mayShrink(list[j]) || otherElemStore(list[j]))) numFree = false;
        if (numFree) uncondAcc(list[j], accN);
        if (callFree) { uncondAcc(list[j], accL); for (const nm of storedNames(list[j])) runStored.add(nm); for (const nm of allStored(list[j])) runAll.add(nm); uncondFields(list[j], accF); }
        if (abrupt(list[j])) break;
      }
      for (const [ name, ms ] of accF) {
        if (decl.has(name) || reassigned.has(name)) continue;
        const b = factBind({ type: 'Identifier', name });
        if (!b || b.r.k !== 'obj') continue;
        const groups = new Map();
        for (const m of ms) {
          const f = m.property.name, key = `${b.c}.${f}`;
          if (runStored.has(f) || fieldKnown.has(key) || narrowFor(b.r, f)) continue;
          let r, slot;
          try { r = tryRep(m); if (!r || !FKIND[r.k]) continue; slot = slotOf(b.r, f, m); } catch (e) { if (e instanceof Refuse || e instanceof Unreached) continue; throw e; }
          if (typeof slot !== 'number') continue;
          // a type the shape's kinds answer for: required of the shape when validated, nothing checked here
          if (KINDS && ((r.k === 'num' && !kindsSkip.has(f)) || (r.k === 'arr' && process.env.TJ_KINDS_ARR && !kindsArrSkip.has(f)))) { needKind(b.r, f, r.k === 'arr' ? 1 : 0); fieldKnown.set(key, r.k); continue; }
          const g = slot >> 3, e = groups.get(g) ?? { mask: 0n, want: 0n, keys: [] };
          e.mask |= 0xFFn << BigInt(8 * (slot & 7)); e.want |= BigInt(FKIND[r.k]) << BigInt(8 * (slot & 7)); e.keys.push([ key, r.k ]);
          groups.set(g, e);
        }
        for (const [ g, e ] of groups) {
          if (new Set(e.keys.map(k => k[0])).size < +(process.env.TJ_FMIN ?? 2)) continue;
          const lo = e.mask >> 32n === 0n, hi = (e.mask & 0xFFFFFFFFn) === 0n;
          if (lo || hi) { const sh = hi ? 32n : 0n; emit(ind, vbUse(`tj_ftk4(${b.c}, ${72 * g + (hi ? 4 : 0)}u, 0x${(e.mask >> sh).toString(16)}u, 0x${(e.want >> sh).toString(16)}u);`, b.c)); }
          else emit(ind, vbUse(`tj_ftk(${b.c}, ${g}u, 0x${e.mask.toString(16)}ull, 0x${e.want.toString(16)}ull);`, b.c));
          for (const [ key, k ] of e.keys) fieldKnown.set(key, k);
        }
      }
      if (!process.env.TJ_NOVALS) for (const [ name, ms ] of accF) {
        if (decl.has(name) || reassigned.has(name)) continue;
        const b = factBind({ type: 'Identifier', name });
        if (!b || b.r.k !== 'obj') continue;
        const byF = new Map();
        for (const m of ms) { const l = byF.get(m.property.name) ?? []; l.push(m); byF.set(m.property.name, l); }
        for (const [ f, l ] of byF) {
          const key = `${b.c}.${f}`;
          if (l.length < 2 || runAll.has(f) || valKnown.has(key) || narrowFor(b.r, f)) continue;
          const r = tryRep(l[0]);
          if (!r || !(r.k === 'num' || r.k === 'arr' || r.k === 'obj')) continue;
          let c; try { [ c ] = member(l[0]); } catch (e) { if (e instanceof Refuse || e instanceof Unreached) continue; throw e; }
          const t = tmp(); locals.set(t, ctype(r)); emit(ind, `${t} = ${c};`);
          valKnown.set(key, { t, r });
        }
      }
      for (const [ name, e0 ] of acc) {
        const base = name.split('.')[0];
        if (decl.has(base)) continue;
        const ak = arrKey(e0.node);
        if (!ak) continue;
        // a field's array: only what the call-free part of the run reads, and not a field it stores
        const e = ak.field ? accL.get(name) : e0;
        if (!e || (ak.field && runStored.has(name.split('.')[1]))) continue;
        let c = ak.key;
        if (ak.field) { try { const [ t, rt ] = ex(e0.node); if (rt.k !== 'arr') continue; c = t; } catch (err) { if (err instanceof Refuse || err instanceof Unreached) continue; throw err; } }
        const en = accN.get(name);
        // needs porffor's numbers-only flag (porffor-numbers-flag.diff)
        if (process.env.TJ_NUMS && en && en.r >= 0 && !((numKnown.get(ak.key) ?? -1) >= en.r) && en.reads.every(m => { const r = tryRep(m); return r && r.k === 'num'; })) {
          emit(ind, `tj_neednum(${c}, ${en.r}u);`); numKnown.set(ak.key, en.r);
          capKnown.set(ak.key, Math.max(capKnown.get(ak.key) ?? -1, en.r));
        }
        const sl = accL.get(name)?.s ?? -1;
        const needL = sl >= 0 && !((lenKnown.get(ak.key) ?? -1) >= sl);
        const k = Math.max(e.r, needL ? sl : -1);
        if (needL) { const kk = Math.max(k, sl); emit(ind, `tj_needl(${c}, ${kk}u);`); lenKnown.set(ak.key, sl); capKnown.set(ak.key, Math.max(capKnown.get(ak.key) ?? -1, kk)); }
        else if (k >= 0 && !((capKnown.get(ak.key) ?? -1) >= k)) { emit(ind, `tj_needc(${c}, ${k}u);`); capKnown.set(ak.key, k); }
      }
      stmt(list[i], ind);
    }
    capKnown.clear(); for (const [ k, v ] of savedC) if (!(k.includes('.') && killed.has(k.split('.')[1]))) capKnown.set(k, v);
    fieldKnown.clear(); for (const [ k, v ] of savedF) if (!killed.has(k.split('.')[1])) fieldKnown.set(k, v);
    killStack.pop(); outerKill(killed);
    valKnown.clear(); for (const [ k, v ] of savedV) if (!vkilled.has(k.split('.')[1])) valKnown.set(k, v);
    vkillStack.pop(); if (vkillStack.length) for (const k of vkilled) vkillStack[vkillStack.length - 1].add(k);
    numKnown.clear(); for (const [ k, v ] of savedN) if (!(k.includes('.') && killed.has(k.split('.')[1]))) numKnown.set(k, v);
    lenKnown.clear(); for (const [ k, v ] of savedL) if (!(k.includes('.') && killed.has(k.split('.')[1]))) lenKnown.set(k, v);
  };
  const stmt = (n, ind) => {
    const f0 = new Set(fresh), pi = curInd;
    if (/^(Return|Break|Continue|Throw)Statement$/.test(n.type)) for (const k of vbks) if (k.ind < ind) k.closed = true;
    curInd = ind;
    try { return stmt0(n, ind); } catch (e) { fresh = f0; throw e; } finally { curInd = pi; }
  };
  const stmt0 = (n, ind) => {
    const mark = body.length, ntmp = tmpN, nloc = locals.size, fs = new Set(fresh);
    // something to record in it, nothing recorded: never ran (its declarations still bound)
    if (!ranInside(n) && recordable(n) && n.type !== 'EmptyStatement' && n.type !== 'BreakStatement' && n.type !== 'ContinueStatement' && !(n.type === 'ReturnStatement' && !n.argument) && !(n.type === 'BlockStatement' && n.body.length === 0)) {
      // compiled from guesses where it can be (every read is checked), else a failure if reached
      try { stmt1(n, ind); return; }
      catch (e) { if (!(e instanceof Unreached) && !(e instanceof Refuse)) throw e; body.length = mark; fresh = new Set(fs); }
      if (n.type === 'VariableDeclaration') for (const d of n.declarations) if (d.id.type === 'Identifier' && !scopes[0].has(d.id.name)) bind(d.id, varRep(d.id, fn));
      emit(ind, 'tj_fail(99); /* never ran */');
      return;
    }
    try { stmt1(n, ind); }
    catch (e) {
      if (!(e instanceof Unreached)) throw e;
      body.length = mark; fresh = new Set(fs);
      // what it declares still exists, for code after it that ran
      if (n.type === 'VariableDeclaration') for (const d of n.declarations) if (d.id.type === 'Identifier' && !scopes[0].has(d.id.name)) bind(d.id, varRep(d.id, fn));
      emit(ind, 'tj_fail(99); /* never ran */');
    }
  };
  // what a loop or switch may assign: those locals' bases end where it begins
  const assignedIn = x => { const out = new Set(); deepHas(x, y => { const l = y.type === 'AssignmentExpression' ? y.left : y.type === 'UpdateExpression' ? y.argument : null; if (l && l.type === 'Identifier') { const b = lookupOr(l); if (b) out.add(b.c); } return false; }); return out; };
  const stmt1 = (n, ind) => {
    if (!VB) return stmt2(n, ind);
    const simple = n.type === 'VariableDeclaration' || n.type === 'ExpressionStatement' || n.type === 'ReturnStatement' || n.type === 'ThrowStatement';
    if (simple) {
      if (hasCall(n)) fresh.clear();
      stmt2(n, ind);
      // a statement that is one assignment of an object local: its base taken after
      const x = n.type === 'ExpressionStatement' && n.expression;
      if (x && x.type === 'AssignmentExpression' && x.operator === '=' && x.left.type === 'Identifier') { const b = lookupOr(x.left); if (b && b.r.k === 'obj') vbTake(b.c, ind); }
      return;
    }
    // a header with a call: no base survives into it
    const hdr = n.type === 'IfStatement' ? n.test : n.type === 'ForStatement' ? [ n.init, n.test, n.update ] : n.type === 'SwitchStatement' ? n.discriminant : n.type === 'ForOfStatement' ? n.right : n.type === 'WhileStatement' || n.type === 'DoWhileStatement' ? n.test : null;
    if (hdr && hasCall(hdr)) fresh.clear();
    stmt2(n, ind);
  };
  // at a loop's head: what the loop may assign (or everything, if it calls) ends; after it, the head's set
  const loopIn = n => { const rest = n.type === 'ForStatement' ? [ n.test, n.update, n.body ] : n.type === 'SwitchStatement' ? n.cases : n.type === 'ForOfStatement' ? n.body : [ n.test, n.body ]; if (hasCall(rest)) fresh.clear(); else for (const c of assignedIn(rest)) fresh.delete(c); return new Set(fresh); };
  const stmt2 = (n, ind) => {
    switch (n.type) {
      case 'VariableDeclaration': declare(n, ind); return;
      case 'ExpressionStatement': emit(ind, `(void)${n.expression.type === 'CallExpression' && !(n.expression.callee.type === 'MemberExpression') ? call(n.expression, false)[0] : ex(n.expression)[0]};`); return;
      case 'BlockStatement': scopes.unshift(new Map()); emit(ind, '{'); stmts(n.body, ind + 1); emit(ind, '}'); scopes.shift(); return;
      case 'IfStatement':
        emit(ind, `if (${truthy(n.test)}) {`);
        const fr = new Set(fresh); block(n.consequent, ind + 1); const ft = fresh; fresh = new Set(fr);
        if (n.alternate) { emit(ind, '} else {'); block(n.alternate, ind + 1); }
        fresh = new Set([ ...ft ].filter(c => fresh.has(c)));
        emit(ind, '}'); return;
      case 'ForStatement': {
        scopes.unshift(new Map());
        if (n.init) { if (n.init.type === 'VariableDeclaration') declare(n.init, ind); else emit(ind, `(void)${ex(n.init)[0]};`); }
        const rk = rangeFacts(n, ind);
        const fh = loopIn(n);
        emit(ind, `for (; ${n.test ? truthy(n.test) : '1'}; ${n.update ? `(void)${ex(n.update)[0]}` : ''}) {`);
        block(n.body, ind + 1); emit(ind, '}'); fresh = fh;
        for (const k of rk) rangeKnown.delete(k);
        scopes.shift(); return;
      }
      case 'ForOfStatement': {
        const [ a, ra ] = ex(n.right);
        if (ra.k !== 'arr') refuse(n, 'for-of over a non-array');
        if (n.left.type !== 'VariableDeclaration' || n.left.declarations[0].id.type !== 'Identifier') refuse(n, 'for-of target');
        const t = tmp(), it = tmp(); locals.set(t, 'u32'); locals.set(it, 'u32');
        emit(ind, `${t} = ${a};`);
        scopes.unshift(new Map());
        const id = n.left.declarations[0].id, r = varRep(id, fn), c = bind(id, r);
        const er = elemRep(ra, n);
        if (!sameRep(er, r)) refuse(n, 'for-of element kind');
        const fh = loopIn(n); fresh.delete(c);
        emit(ind, `for (${it} = 0; ${it} < tj_alen(${t}); ${it}++) {`);
        // the index is below the length, and so the capacity
        const fn_ = process.env.TJ_NORANGE ? '' : '_n';
        if (r.k === 'num') ixShadow(id, c, r, `tj_enum_n(${t}, ${it})`, ind + 1, true);
        emit(ind + 1, `${c} = ${r.k === 'num' ? `tj_enum${fn_}(${t}, ${it})` : r.k === 'arr' ? `tj_erefa${fn_}(${t}, ${it})` : r.k === 'nobj' ? refuse(n, 'for-of over nullable elements') : okWrap(`tj_erefo${fn_}(${t}, ${it})`, r)};`);
        if (r.k === 'obj') vbTake(c, ind + 1);
        block(n.body, ind + 1); emit(ind, '}'); fresh = fh;
        scopes.shift(); return;
      }
      case 'WhileStatement': { const fh = loopIn(n); emit(ind, `while (${truthy(n.test)}) {`); block(n.body, ind + 1); emit(ind, '}'); fresh = fh; return; }
      case 'DoWhileStatement': { const fh = loopIn(n); emit(ind, 'do {'); block(n.body, ind + 1); emit(ind, `} while (${truthy(n.test)});`); fresh = fh; return; }
      case 'BreakStatement': if (n.label) refuse(n, 'label'); emit(ind, 'break;'); return;
      case 'ContinueStatement': if (n.label) refuse(n, 'label'); emit(ind, 'continue;'); return;
      case 'ReturnStatement': {
        // its form waits for every return's kind
        const [ v, r ] = n.argument ? ex(n.argument) : [ '1u', { k: 'undef' } ];
        rets.push({ v, r });
        emit(ind, `return @@R${rets.length - 1}@@;`); return;
      }
      case 'EmptyStatement': return;
      case 'ThrowStatement': emit(ind, 'tj_fail(98); /* throws */'); return;
      case 'SwitchStatement': {
        // integer cases: C's switch breaks and falls through as JavaScript's does
        const [ d, rd ] = ex(n.discriminant);
        if (rd.k !== 'num') refuse(n, 'switch on a non-number');
        const caseVal = c => { const t = c.test; if (t.type === 'Literal' && Number.isInteger(t.value)) return t.value; if (t.type === 'UnaryExpression' && t.operator === '-' && t.argument.type === 'Literal' && Number.isInteger(t.argument.value)) return -t.argument.value; refuse(c, 'case'); };
        const fh = loopIn(n);
        emit(ind, `switch (tj_swint(${d})) {`);
        scopes.unshift(new Map());
        for (const c of n.cases) { emit(ind, c.test ? `case ${caseVal(c)}: {` : 'default: {'); fresh = new Set(fh); stmts(c.consequent, ind + 1); emit(ind, '}'); }
        fresh = fh;
        scopes.shift();
        emit(ind, '}'); return;
      }
      default: refuse(n, n.type);
    }
  };
  const block = (n, ind) => { if (n.type === 'BlockStatement') { scopes.unshift(new Map()); stmts(n.body, ind); scopes.shift(); } else stmts([ n ], ind); };
  const box = (v, r) => r.k === 'num' ? `porf_box_num(${v})` : r.k === 'bool' ? `porf_box((f64)(${v}), 2)` : r.k === 'arr' ? `porf_box((f64)(${v}), 72)` : r.k === 'nobj' ? `tj_box_nobj(${v})` : `porf_box((f64)(${v}), 7)`;

  if (!ranInside(fn.body)) refuse(fn, 'never ran');
  // parameters: checked once, at entry, for the kind inference found
  const params = fn.params.map((p, i) => {
    if (p.type !== 'Identifier') refuse(p, 'parameter pattern');
    const r = varRep(p, fn);
    return { c: bind(p, r), r, j: `a${i}` };
  }).concat(caps.map((cp, i) => ({ c: bind({ name: cp.name }, cp.r), r: cp.r, j: `a${fn.params.length + i}` })));
  const entry = params.map(p => p.r.k === 'num' ? `${p.j}.type != 1` : p.r.k === 'bool' ? `${p.j}.type != 2` : p.r.k === 'arr' ? `${p.j}.type != 72` : p.r.k === 'obj' ? `${p.j}.type != 7 || (u32)${p.j}.val == 0u` : `${p.j}.type != 7 && ${p.j}.type != 0`);
  if (!ranInside(fn.body)) refuse(fn, 'never ran');
  // an arrow's expression body: its return
  const fbody = fn.body.type === 'BlockStatement' ? fn.body.body : [ { type: 'ReturnStatement', argument: fn.body, start: fn.body.start, end: fn.body.end } ];
  for (const p of params) if (p.r.k === 'obj') vbTake(p.c, 1);
  stmts(fbody, 1);
  // falling off the end returns undefined
  const last = fbody[fbody.length - 1];
  const fallsOff = !last || !(last.type === 'ReturnStatement' || last.type === 'ThrowStatement');
  if (fallsOff) rets.push({ v: '1u', r: { k: 'undef' } });
  const ks = new Set(rets.map(x => x.r.k));
  const only = k => [ ...ks ].every(x => x === k);
  const ret = ks.size === 0 || only('undef') ? { k: 'void' } : only('num') ? { k: 'num' } : only('bool') ? { k: 'bool' } : only('arr') ? { k: 'arr', sites: [ ...new Set(rets.flatMap(x => x.r.sites)) ] } :
    only('obj') ? { k: 'obj', sites: [ ...new Set(rets.flatMap(x => x.r.sites)) ] } :
    [ ...ks ].every(x => x === 'obj' || x === 'nobj' || x === 'undef') ? { k: 'nobj', sites: [ ...new Set(rets.flatMap(x => x.r.sites ?? [])) ] } : { k: 'jsval' };
  const rtype = ret.k === 'void' ? 'void' : ret.k === 'jsval' ? 'jsval' : ctype(ret);
  const retText = x => ret.k === 'void' ? '' : ret.k === 'jsval' ? (x.r.k === 'undef' ? 'JV_UNDEFINED' : box(x.v, x.r)) : x.v;
  const vbkOk = (k, sl) => !k.poly && k.read.has(sl) && !k.stored.has(sl);
  const text = body.join('\n').replace(/@@VBK(\d+)@@/g, (_, i) => {
    const k = vbks[+i], gs = new Map();
    for (const [ sl, t ] of k.read) if (vbkOk(k, sl)) { const g = sl >> 3, b = BigInt(sl & 7) * 8n, e = gs.get(g) ?? [ 0n, 0n ]; e[0] |= 0xFFn << b; e[1] |= BigInt(t) << b; gs.set(g, e); }
    return [ ...gs ].map(([ g, [ m, e ] ]) => ` if (!TJ_LIKELY((*(u64*)(MEM + ${k.c}_vb + ${72 * g}u) & 0x${m.toString(16)}ull) == 0x${e.toString(16)}ull)) tj_fail(44);`).join('');
  }).replace(/return @@R(\d+)@@;/g, (_, i) => { const x = rets[+i]; return ret.k === 'void' ? (x.v !== '1u' ? `{ (void)(${x.v}); return; }` : 'return;') : `return ${retText(x)};`; });
  const textK = text.replace(/tj_(fnum|frefa)@K(\d+):(\d+)@_v\(/g, (_, f, i, sl) => vbkOk(vbks[+i], +sl) ? `tj_${f}_n_v(` : `tj_${f}_v(`);
  // growth-free: every call one that cannot add a property (calls of growth-free functions emitted typed)
  const gf = !gfUntyped && !deepHas(fn.body, y => (y.type === 'CallExpression' && !(y.callee.type === 'MemberExpression' && !y.callee.computed && ((y.callee.object.type === 'Identifier' && y.callee.object.name === 'Math') || y.callee.property.name === 'push' || y.callee.property.name === 'pop')) && !(y.callee.type === 'Identifier' && typedFns.get(unalias(y.callee.name))?.gf === true)) || y.type === 'NewExpression' || y.type === 'TaggedTemplateExpression');
  typedFns.set(fn._tjName, { cname: name, params: params.map(p => p.r), ret, rtype, gf });
  const pnames = new Set(params.map(p => p.c));
  const lines = [ `static ${rtype} tj_${name}_u(${params.map(p => `${ctype(p.r)} ${p.c}`).join(', ') || 'void'}) {` ];
  for (const [ c, t ] of locals) if (!pnames.has(c)) lines.push(`  ${t} ${c} = ${t === "jsval" ? "JV_UNDEFINED" : "0"};`);
  for (const { c, u } of gconst.values()) { lines.push(`  ${c} = ${u};`); if (gvb.has(c)) lines.push(`  const u32 ${c}_vb = tj_vb(${c});`); }
  lines.push(textK);
  if (fallsOff) lines.push(ret.k === 'void' ? '' : `  return ${retText({ v: '1u', r: { k: 'undef' } })};`);
  else lines.push(ret.k === 'void' ? '' : '  tj_fail(96);');
  lines.push('}');
  // porffor's entry: arguments checked and unboxed
  const unb = p => p.r.k === 'num' ? `${p.j}.val` : p.r.k === 'bool' ? `(int)${p.j}.val` : p.r.k === 'nobj' ? okWrap(`tj_jnobj(${p.j})`, p.r) : p.r.k === 'obj' ? okWrap(`(u32)${p.j}.val`, p.r) : `(u32)${p.j}.val`;
  lines.push(`static int tj_${name}(${[ ...params.map(p => `jsval ${p.j}`), 'jsval *tj_ret' ].join(', ')}) {`);
  if (entry.length) lines.push(`  if (${entry.map(e => `(${e})`).join(' || ')}) { TJ_MISS("${name}", ${params.length}, ${params.length ? `((jsval[]){ ${params.map(p => p.j).join(', ')} })` : 'NULL'}); return 0; }`);
  const inner = `tj_${name}_u(${params.map(unb).join(', ')})`;
  lines.push(ret.k === 'void' ? `  ${inner}; *tj_ret = JV_UNDEFINED; return 1;` : ret.k === 'jsval' ? `  *tj_ret = ${inner}; return 1;` : `  *tj_ret = ${box(inner, ret)}; return 1;`);
  lines.push('}');
  return lines.join('\n');
};

// ---- the functions asked for
const findFn = name => {
  if (methodFns.has(name)) return methodFns.get(name);
  let found = null;
  const walk = x => {
    if (found || !x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (x.type === 'FunctionDeclaration' && x.id?.name === name) { found = x; return; }
    if (x.type === 'VariableDeclarator' && x.id.type === 'Identifier' && x.id.name === name && /Function/.test(x.init?.type)) { found = x.init; return; }
    for (const k in x) if (x[k] && typeof x[k] === 'object') walk(x[k]);
  };
  walk(ast);
  return found;
};

const compileAll = () => {
  const out = [];
  helpers.length = 0; sortN = 0; objNeed.clear();
  for (const name of [ ...fnList.split(','), ...methodFns.keys() ]) {
    const fn = findFn(name);
    if (!fn) { out.push([ name, null, 'not found' ]); continue; }
    fn._tjName = name;
    try { out.push([ name, compileFn(name.replace(/\W/g, '_'), fn), null ]); }
    catch (e) { if (!(e instanceof Refuse)) throw e; out.push([ name, null, e.message ]); }
  }
  return out;
};
// again until every typed function's signature settles (calls between them depend on them); ones refused lose theirs
let results = compileAll(), sigs = '';
for (let i = 0; i < 8; i++) {
  const ok = new Set(results.filter(r => r[1]).map(r => r[0]));
  for (const k of [ ...typedFns.keys() ]) if (!ok.has(k)) typedFns.delete(k);
  const now = JSON.stringify([ ...typedFns ]);
  if (now === sigs) break;
  sigs = now;
  results = compileAll();
}
for (let i = 0; OBJS && i < 4; i++) {
  const multi = [ ...objKeyL ].filter(([ k, L ]) => L.size > 1 && !objMulti.has(k)).map(([ k ]) => k);
  if (!multi.length) break;
  multi.forEach(k => objMulti.add(k)); console.error(`tj: field shapes left checked: ${multi.join(', ')}`);
  results = compileAll();
}
const runtime = fs.readFileSync(new URL('./tj-runtime.h', import.meta.url), 'utf8');
const parts = [ '#ifndef TJ_OUT_C', '#define TJ_OUT_C', (KINDS ? '#define TJ_KINDS 1\n' : '') + (OBJS ? '#define TJ_OBJS 1\n' : '') + runtime ];
for (const [ name, text, why ] of results) {
  if (text) { parts.push(text); console.error(`tj: ${name}: typed`); }
  else console.error(`tj: ${name}: ${why === 'not found' ? 'not found' : `refused: ${why}`}`);
}
// prototypes first: a typed function may call one written after it
const protos = [ ...typedFns.values() ].flatMap(t => [ `static int tj_${t.cname}(${[ ...t.params.map((_, i) => `jsval a${i}`), 'jsval *tj_ret' ].join(', ')});`,
  `static ${t.rtype} tj_${t.cname}_u(${t.params.map((p, i) => `${ctype(p)} a${i}`).join(', ') || 'void'});` ]);
parts.splice(3, 0, ...externs, `#ifdef TJ_SLOW_COUNT
static unsigned long long tj_bsites[40000];
static void tj_bsite_report(void);
static void tj_bsite(int l) { static int reg; if (!reg) { reg = 1; atexit(tj_bsite_report); } tj_bsites[l]++; }
static void tj_bsite_report(void) { unsigned long long t = 0; for (int i = 0; i < 40000; i++) { t += tj_bsites[i]; if (tj_bsites[i] > 4800) fprintf(stderr, "bsite %d %llu\\n", i, tj_bsites[i] / 480); } fprintf(stderr, "bsite total %llu a step\\n", t / 480); }

#else
#define tj_bsite(l) ((void)0)
#endif
#ifdef TJ_SLOW_COUNT
static unsigned long long tj_slown[${layoutSets.size + 1}], tj_okn[${layoutSets.size + 1}];
static void tj_slow_report(void) { for (int i = 0; i < ${layoutSets.size + 1}; i++) { if (tj_slown[i] > 1000) fprintf(stderr, "okslow %d %llu\\n", i, tj_slown[i]); if (tj_okn[i] > 100000) fprintf(stderr, "ok %d %llu\\n", i, tj_okn[i]); } }
__attribute__((constructor)) static void tj_slow_reg(void) { atexit(tj_slow_report); }
#endif`, ...[ ...layoutSets.values() ].map(id => `static int tj_acc${id}(u16 sh);`), ...validators(), ...polySlots.map((key, id) => `static u16 tj_pks${id}[2]; static u8 tj_pkk${id}[2];
TJ_SLOWATTR static u32 tj_pkslow${id}(u16 sh) { const u32 k = tj_shape_find(sh, ${cstr(key)}); tj_pks${id}[1] = tj_pks${id}[0]; tj_pkk${id}[1] = tj_pkk${id}[0]; tj_pks${id}[0] = sh; tj_pkk${id}[0] = (u8)k; return k; }
static inline u32 tj_pk${id}(u32 o) { const u16 sh = *(u16*)(MEM + o + 6); return TJ_LIKELY(sh == tj_pks${id}[0] && sh) ? tj_pkk${id}[0] : sh == tj_pks${id}[1] && sh ? tj_pkk${id}[1] : tj_pkslow${id}(sh); }`), ...keyedSlots.map((_, id) => `static u16 tj_kks${id}[32]; static u8 tj_kkk${id}[32];
TJ_SLOWATTR static u32 tj_kkslow${id}(u16 sh, u32 k) { char b[12]; snprintf(b, sizeof b, "%u", k); const u32 s = tj_shape_find(sh, b); tj_kks${id}[k] = sh; tj_kkk${id}[k] = (u8)s; return s; }
static inline u32 tj_kk${id}(u32 o, f64 kf) { const u32 k = (u32)kf; if (!TJ_LIKELY((f64)k == kf && k < 32u)) tj_fail(43); const u16 sh = *(u16*)(MEM + o + 6); return TJ_LIKELY(sh == tj_kks${id}[k] && sh) ? tj_kkk${id}[k] : tj_kkslow${id}(sh, k); }`), ...protos, ...new Set(helpers));
parts.push('#endif');
process.stdout.write(parts.join('\n') + '\n');
