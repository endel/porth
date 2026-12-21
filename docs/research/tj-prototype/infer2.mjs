// Whole-program, flow-insensitive value inference over ES modules: which fields of which allocation sites are
// provably always numbers (or arrays of numbers). A prototype to size what a porffor pass could prove.
// usage: node infer.mjs <entry.js> [unknownModulePrefix...]
import parse from '/Users/endel/Projects/porth/vendor/porffor/compiler/parser/index.js';
import fs from 'node:fs';
import path from 'node:path';

const entry = path.resolve(process.argv[2]);
const importMap = JSON.parse(process.env.IMPORT_MAP ?? '{}'); // bare specifier -> path ('' = unknown)

const TOP = 'top';
const sets = new Map(); // key -> Set of abstract values
let changed = true;
const get = k => sets.get(k) ?? new Set();
const add = (k, vals) => {
  if (process.env.DEBUG_KEY === k && [ ...vals ].some(v => !(sets.get(k)?.has(v))) && typeof curModule !== 'undefined' && curModule && curStmt) console.error('add', k, [ ...vals ].join('|'), path.basename(curModule.file) + ':' + lineOf(curModule, curStmt.start), 'via', callStack.join(' < '));
  let s = sets.get(k);
  if (!s) sets.set(k, s = new Set());
  for (const v of vals) if (!s.has(v)) { s.add(v); changed = true; }
};
const S = (...v) => new Set(v);
const union = (...xs) => { const s = new Set(); for (const x of xs) for (const v of x) s.add(v); return s; };

// allocation sites
const sites = new Map(); // id -> { kind: 'o'|'a', fn, file, line, fields: Set }
const siteOf = new Map(); // context|node id -> site id
const nodeIds = new WeakMap(); let nodeN = 0;
const nodeId = n => { let id = nodeIds.get(n); if (id == null) nodeIds.set(n, id = ++nodeN); return id; };
let ctx = ''; // the factory calls an allocation is made under: each call of a factory makes its own sites
const siteKey = n => `${ctx}|${nodeId(n)}`;
let siteN = 0;
const escapeWhy = new Map();
let curStmt = null;
const escaped = new Set(); // site ids that reached code the analysis cannot see
const shapeAdded = new Map(); // site id -> Set of keys written that the literal did not have
const unknownWrites = new Set(); // sites written through a computed key we could not follow
const typedSites = new Set();
const dicts = new Set(); // objects written by computed keys: any key may hold what those writes stored
const classes = new Map(); // class id -> { methods: Map name -> Set, statics: Map, ctor: fn id|null, sup: Set }
const instOf = new Map(); // instance site id -> class ids
const escape = vals => {
  for (const v of vals) {
    if ((v.startsWith('o:') || v.startsWith('a:') || v.startsWith('m:')) && !escaped.has(v)) {
      escaped.add(v); changed = true;
      if (curStmt && curModule) escapeWhy.set(v, `${path.basename(curModule.file)}:${lineOf(curModule, curStmt.start)}`);
      const id = v.slice(2);
      for (const [k, s] of sets) if (k.startsWith(`f:${id}.`) || k === `e:${id}` || k === `mv:${id}`) escape(s);
    }
    if (v.startsWith('fn:')) escapeFn(v.slice(3));
  }
};
// a function that escapes may be called with anything
const escapedFns = new Set();
const escapeFn = id => {
  if (escapedFns.has(id)) return;
  escapedFns.add(id); changed = true;
  const f = fns.get(Number(id));
  if (!f) return;
  for (let i = 0; i < f.params.length; i++) add(`p:${id}:${i}`, S(TOP));
  add(`this:${id}`, S(TOP));
  escape(get(`r:${id}`));
};

// functions
const fns = new Map(); // id -> node
const fnOf = new WeakMap();
let fnN = 0;
const fnId = node => { let id = fnOf.get(node); if (id == null) { id = ++fnN; fnOf.set(node, id); fns.set(id, node); } return id; };

// modules
const modules = new Map(); // file -> { ast, exports: Map name -> key | {from, name}, star: [] }
const loadModule = file => {
  if (modules.has(file)) return modules.get(file);
  const src = fs.readFileSync(file, 'utf8');
  const ast = parse(src, { module: true });
  const lines = []; for (let i = 0, n = 1; i < src.length; i++) if (src[i] === '\n') lines.push(i);
  const m = { file, ast, src, lines, exports: new Map(), star: [] };
  modules.set(file, m);
  return m;
};
const resolve = (from, spec) => {
  if (spec in importMap) return importMap[spec] || null;
  for (const [k, v] of Object.entries(importMap)) if (k.endsWith('/') && spec.startsWith(k)) return v ? path.join(v, spec.slice(k.length)) : null;
  if (spec.startsWith('.')) return path.resolve(path.dirname(from), spec);
  return null;
};
const lineOf = (m, pos) => { let lo = 0, hi = m.lines.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (m.lines[mid] < pos) lo = mid + 1; else hi = mid; } return lo + 1; };

// scopes: a chain of Maps name -> key
const scopeOf = new WeakMap();
let scopeN = 0;
const newScope = (node, parent) => {
  let sc = scopeOf.get(node);
  if (!sc) { sc = { id: ++scopeN, vars: new Map(), parent }; scopeOf.set(node, sc); }
  sc.parent = parent;
  return sc;
};
const declare = (sc, name) => { if (!sc.vars.has(name)) sc.vars.set(name, `v:${sc.id}:${name}`); return sc.vars.get(name); };
const lookup = (sc, name) => { for (let s = sc; s; s = s.parent) if (s.vars.has(name)) return s.vars.get(name); return null; };

const patternNames = (p, out = []) => {
  if (!p) return out;
  if (p.type === 'Identifier') out.push(p.name);
  else if (p.type === 'ObjectPattern') for (const q of p.properties) patternNames(q.type === 'RestElement' ? q.argument : q.value, out);
  else if (p.type === 'ArrayPattern') for (const q of p.elements) patternNames(q, out);
  else if (p.type === 'AssignmentPattern') patternNames(p.left, out);
  else if (p.type === 'RestElement') patternNames(p.argument, out);
  return out;
};
// hoist the declarations a block or function body makes
const hoist = (body, sc, fnScope) => {
  const walkVar = n => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walkVar); return; }
    if (/Function/.test(n.type) && n.type !== 'FunctionDeclaration') return;
    if (n.type === 'FunctionDeclaration') return;
    if (n.type === 'VariableDeclaration' && n.kind === 'var') for (const d of n.declarations) for (const x of patternNames(d.id)) declare(fnScope, x);
    for (const k in n) if (k !== 'type' && n[k] && typeof n[k] === 'object') walkVar(n[k]);
  };
  if (fnScope === sc) walkVar(body);
  for (const st of body) {
    if (st.type === 'FunctionDeclaration' && st.id) declare(sc, st.id.name);
    if (st.type === 'ClassDeclaration' && st.id) declare(sc, st.id.name);
    if (st.type === 'VariableDeclaration' && st.kind !== 'var') for (const d of st.declarations) for (const x of patternNames(d.id)) declare(sc, x);
    const inner = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration' ? st.declaration : null;
    if (inner?.type === 'FunctionDeclaration' && inner.id) declare(sc, inner.id.name);
    if (inner?.type === 'ClassDeclaration' && inner.id) declare(sc, inner.id.name);
    if (inner?.type === 'VariableDeclaration') for (const d of inner.declarations) for (const x of patternNames(d.id)) declare(sc, x);
  }
};

const NUMOPS = new Set([ '-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>' ]);
const BOOLOPS = new Set([ '==', '!=', '===', '!==', '<', '>', '<=', '>=', 'in', 'instanceof' ]);
const isNum = s => s.size > 0 && [ ...s ].every(v => v === 'num');
const plus = (a, b) => (isNum(a) && isNum(b)) ? S('num') : union([ ...a, ...b ].some(v => v === 'str' || v === TOP || v.startsWith('o:') || v.startsWith('a:')) ? S('str') : S(), S('num'));
const MATH_NUM = new Set([ 'sqrt', 'abs', 'min', 'max', 'sin', 'cos', 'tan', 'atan2', 'acos', 'asin', 'atan', 'floor', 'ceil', 'round', 'pow', 'exp', 'log', 'sign', 'hypot', 'random', 'trunc', 'fround', 'cbrt', 'log2', 'log10', 'imul', 'clz32' ]);

// member read of key on a set of values
const readMember = (objs, key, node, m) => {
  const out = new Set();
  for (const v of objs) {
    if (v.startsWith('o:')) {
      if (escaped.has(v)) { out.add(TOP); continue; }
      // a computed key (a dispatch table): any of its fields, while nothing writes it by a computed key
      if (key == null) {
        if (unknownWrites.has(v)) { out.add(TOP); continue; }
        const id = v.slice(2);
        for (const f of sites.get(id).fields) for (const x of get(`f:${id}.${f}`)) out.add(x);
        for (const f of shapeAdded.get(id) ?? []) for (const x of get(`f:${id}.${f}`)) out.add(x);
        for (const x of get(`f:${id}.*`)) out.add(x);
        out.add('undef');
        continue;
      }
      const id = v.slice(2);
      const s = sets.get(`f:${id}.${key}`);
      if (s) for (const x of s) out.add(x);
      else {
        // an instance's method, from its class or the classes it extends
        let found = false;
        const walk = (cs, seen = new Set()) => { for (const c of cs) { if (seen.has(c)) continue; seen.add(c); const k = classes.get(c); if (!k) continue; if (k.methods.has(key)) { for (const x of k.methods.get(key)) out.add(x); found = true; } else walk([ ...k.sup ].filter(x => x.startsWith('cls:')).map(x => x.slice(4)), seen); } };
        if (instOf.has(id)) walk(instOf.get(id));
        if (!found) out.add('undef');
      }
      if (dicts.has(v)) for (const x of get(`f:${id}.*`)) out.add(x);
    } else if (v.startsWith('a:')) {
      if (key === 'length') { out.add('num'); continue; }
      if (key == null || /^\d+$/.test(key)) {
        if (typedSites.has(v)) { out.add('num'); out.add('undef?'); continue; }
        if (escaped.has(v)) { out.add(TOP); continue; }
        for (const x of get(`e:${v.slice(2)}`)) out.add(x);
        out.add('undef?');
        continue;
      }
      out.add(`am:${key}`); // an array method
    } else if (v.startsWith('m:')) out.add(`mm:${key}`);
    else if (v.startsWith('cls:')) { const k = classes.get(v.slice(4)); if (k?.statics.has(key)) for (const x of k.statics.get(key)) out.add(x); else out.add(TOP); }
    else if (v === 'Math') out.add(MATH_NUM.has(key) ? 'mathfn' : 'num');
    else if (v === 'Number') out.add(/^(MAX_VALUE|MIN_VALUE|EPSILON|MAX_SAFE_INTEGER|MIN_SAFE_INTEGER|POSITIVE_INFINITY|NEGATIVE_INFINITY|NaN)$/.test(key) ? 'num' : `g:Number.${key}`);
    else if (v === 'Object' || v === 'Array' || v === 'console') out.add(`g:${v}.${key}`);
    else if (v === 'num' || v === 'str' || v === 'bool') out.add(key === 'length' ? 'num' : 'primfn');
    else if (v === 'undef' || v === 'null' || v === 'hole' || v === 'undef?') {} // throws
    else out.add(TOP);
  }
  return out;
};
const writeMember = (objs, key, vals) => {
  for (const v of objs) {
    if (v.startsWith('o:')) {
      if (escaped.has(v)) { escape(vals); continue; }
      const id = v.slice(2);
      if (key == null) { add(`f:${id}.*`, vals); dicts.add(v); continue; }
      if (!sites.get(id).fields.has(key)) { if (!shapeAdded.has(id)) shapeAdded.set(id, new Set()); shapeAdded.get(id).add(key); }
      add(`f:${id}.${key}`, vals);
    } else if (v.startsWith('a:')) {
      if (typedSites.has(v)) continue;
      if (escaped.has(v)) { escape(vals); continue; }
      const id = v.slice(2);
      if (key === 'length') continue;
      if (key == null || /^\d+$/.test(key)) add(`e:${id}`, new Set([ ...vals ].filter(x => x !== 'undef?')));
      else { unknownWrites.add(v); escape(vals); }
    } else escape(vals);
  }
};

let curFn = 0; // function id being walked (0 = module top level)
let curRet = null, curThis = null; // a per-call walk's return and receiver
const cloneScopes = new Map();
const callStack = [];
let curModule = null;

const call = (callee, calleeObj, args, node, sc) => {
  const fnsHit = [], out = new Set();
  // a factory's literal is made anew under this call
  const direct = [ ...callee ].filter(v => v.startsWith('fn:'));
  if (direct.length === 1 && node) {
    const f = fns.get(Number(direct[0].slice(3)));
    const lit = factoryReturn(f);
    if (lit && fnScopes.has(Number(direct[0].slice(3))) && ctx.split('/').length < (Number(process.env.CTX_DEPTH) || 4)) {
      const saved = ctx, savedFn = curFn; ctx = `${nodeId(node)}/${ctx}`; curFn = Number(direct[0].slice(3));
      const v = expr(lit, fnScopes.get(curFn));
      ctx = saved; curFn = savedFn;
      return v;
    }
  }
  for (const v of callee) {
    if (v.startsWith('fn:')) fnsHit.push(v.slice(3));
    else if (v === 'mathfn') out.add('num');
    else if (v === 'primfn') { out.add(TOP); for (const a of args) for (const x of a) if (x.startsWith('fn:')) escape(S(x)); }
    else if (v.startsWith('g:')) {
      const g = v.slice(2);
      const arrSite = elems => {
        let id = siteOf.get(siteKey(node));
        if (!id) { id = String(++siteN); siteOf.set(siteKey(node), id); sites.set(id, { kind: 'a', fn: curFn, file: curModule.file, line: lineOf(curModule, node.start) }); }
        add(`e:${id}`, elems); return `a:${id}`;
      };
      const fieldsOf = vals => { const o = new Set(); for (const x of vals) { if (x.startsWith('o:') && !escaped.has(x)) { const id = x.slice(2); for (const f of sites.get(id).fields) for (const y of get(`f:${id}.${f}`)) o.add(y); for (const f of shapeAdded.get(id) ?? []) for (const y of get(`f:${id}.${f}`)) o.add(y); for (const y of get(`f:${id}.*`)) o.add(y); } else o.add(TOP); } return o; };
      if (g === 'Object.values') out.add(arrSite(fieldsOf(args[0] ?? S())));
      else if (g === 'Object.keys') out.add(arrSite(S('str')));
      else if (g === 'Object.entries') out.add(arrSite(S(TOP)));
      else if (g === 'Object.freeze' || g === 'Object.seal') for (const x of args[0] ?? []) out.add(x);
      else if (g === 'Object.assign') { for (const src of args.slice(1)) for (const x of src) { if (x.startsWith('o:') && !escaped.has(x)) { const id = x.slice(2); for (const f of [ ...sites.get(id).fields, ...(shapeAdded.get(id) ?? []) ]) writeMember(args[0], f, get(`f:${id}.${f}`)); } else escape(args[0]); } for (const x of args[0] ?? []) out.add(x); }
      else if (g === 'Array.from') {
        // Array.from({ length }, fn): the elements are fn's results
        const fs = [ ...(args[1] ?? []) ].filter(x => x.startsWith('fn:'));
        if (fs.length) { for (const f of fs) { add(`p:${f.slice(3)}:0`, S('undef')); add(`p:${f.slice(3)}:1`, S('num')); } out.add(arrSite(union(...fs.map(f => get(`r:${f.slice(3)}`))))); }
        else out.add(arrSite(readMember(args[0] ?? S(), null)));
      }
      else if (g === 'Array.isArray' || g.startsWith('Number.is')) out.add('bool');
      else if (g.startsWith('Number.')) out.add('num');
      else if (g.startsWith('console.')) out.add('undef');
      else { out.add(TOP); for (const a of args) escape(a); }
    }
    else if (v.startsWith('mm:')) {
      const name = v.slice(3);
      for (const m of calleeObj) if (m.startsWith('m:')) {
        const id = m.slice(2);
        if (name === 'set') { add(`mv:${id}`, args[1] ?? S('undef')); out.add(m); }
        else if (name === 'add') { add(`mv:${id}`, args[0] ?? S('undef')); out.add(m); }
        else if (name === 'get') { for (const x of get(`mv:${id}`)) out.add(x); out.add('undef'); }
        else if (name === 'has' || name === 'delete') out.add('bool');
        else if (name === 'clear') out.add('undef');
        else if (name === 'forEach') { for (const f of args[0] ?? []) if (f.startsWith('fn:')) add(`p:${f.slice(3)}:0`, get(`mv:${id}`)); }
        else { out.add(TOP); escape(get(`mv:${id}`)); }
      }
    }
    else if (v.startsWith('am:')) {
      const name = v.slice(3);
      for (const a of calleeObj) if (a.startsWith('a:')) {
        if (name === 'push' || name === 'unshift') writeMember(S(a), null, union(...args));
        else if (name === 'pop' || name === 'shift' || name === 'at') { for (const x of readMember(S(a), null)) out.add(x); }
        else if (name === 'indexOf' || name === 'includes' || name === 'findIndex' || name === 'lastIndexOf') out.add('num');
        else if (name === 'forEach' || name === 'map' || name === 'filter' || name === 'find' || name === 'some' || name === 'every' || name === 'sort' || name === 'reduce') {
          // callbacks get the elements
          for (const f of args[0] ?? []) if (f.startsWith('fn:')) { add(`p:${f.slice(3)}:0`, readMember(S(a), null)); add(`p:${f.slice(3)}:1`, S('num')); add(`p:${f.slice(3)}:2`, S(a)); }
          if (name === 'find') for (const x of readMember(S(a), null)) out.add(x);
          if (name === 'sort') out.add(a);
          if (name === 'map' || name === 'filter') out.add(TOP);
          if (name === 'reduce') out.add(TOP);
        } else if (name === 'fill') writeMember(S(a), null, union(...args.slice(0, 1)));
        else if (name === 'splice') { out.add(TOP); writeMember(S(a), null, union(...args.slice(2))); }
        else if (name === 'slice' || name === 'concat') out.add(TOP);
        else if (name === 'join') out.add('str');
        else { escape(S(a)); out.add(TOP); }
      }
    } else if (v === TOP || v.startsWith('o:') || v.startsWith('a:') || v.startsWith('cls:')) { out.add(TOP); for (const a of args) escape(a); escape(calleeObj); }
    // calling undefined, a number or a string throws: nothing escapes through it
  }
  const small = id => { const f = fns.get(Number(id)); return f && f.end - f.start < (Number(process.env.INLINE_CHARS) || 700) && fnScopes.has(Number(id)); };
  for (const id of fnsHit) if (node && small(id) && ctx.split('/').length < (Number(process.env.CTX_DEPTH) || 4)) {
    // per call: its own scope, so one caller's values do not reach another's
    const f = fns.get(Number(id));
    const key = `${nodeId(node)}/${ctx}`;
    let csc = cloneScopes.get(`${id}@${key}`);
    if (!csc) { csc = { id: ++scopeN, vars: new Map(), parent: fnScopes.get(Number(id)).parent }; cloneScopes.set(`${id}@${key}`, csc); f.params.forEach(p => { for (const x of patternNames(p)) declare(csc, x); }); }
    const saved = ctx, savedFn = curFn, savedR = curRet, savedThis = curThis;
    ctx = key; curFn = Number(id); curRet = `r:${id}@${key}`; curThis = calleeObj.size ? calleeObj : S('undef');
    callStack.unshift(`${path.basename(curModule.file)}:${lineOf(curModule, node.start)}[${args.map(a => [ ...a ].join('|')).join(' ; ').slice(0, 160)}]`);
    f.params.forEach((p, i) => assignPattern(p, args[i] ?? S('undef'), csc));
    if (f.body.type === 'BlockStatement') { hoist(f.body.body, csc, csc); stmts(f.body.body, csc); }
    else add(curRet, expr(f.body, csc));
    callStack.shift();
    for (const x of get(curRet)) out.add(x);
    ctx = saved; curFn = savedFn; curRet = savedR; curThis = savedThis;
    fnsHit.splice(fnsHit.indexOf(id), 1, null);
  }
  for (const id of fnsHit) {
    if (id == null) continue;
    const f = fns.get(Number(id));
    args.forEach((a, i) => add(`p:${id}:${i}`, a));
    for (let i = args.length; i < f.params.length; i++) add(`p:${id}:${i}`, S('undef'));
    if (calleeObj.size) add(`this:${id}`, calleeObj);
    for (const x of get(`r:${id}`)) out.add(x);
  }
  return out;
};

const assignPattern = (p, vals, sc) => {
  if (!p) return;
  if (p.type === 'Identifier') { const k = lookup(sc, p.name); if (k) add(k, vals); noteNode(p, vals); return; }
  if (p.type === 'MemberExpression') { writeMember(expr(p.object, sc), memberKey(p, sc), vals); return; }
  if (p.type === 'AssignmentPattern') { assignPattern(p.left, union(vals, expr(p.right, sc)), sc); return; }
  if (p.type === 'ObjectPattern') {
    for (const q of p.properties) {
      if (q.type === 'RestElement') { assignPattern(q.argument, S(TOP), sc); continue; }
      const key = q.computed ? null : (q.key.name ?? String(q.key.value));
      assignPattern(q.value, readMember(vals, key), sc);
    }
    return;
  }
  if (p.type === 'ArrayPattern') {
    p.elements.forEach((q, i) => q && assignPattern(q.type === 'RestElement' ? q.argument : q, q.type === 'RestElement' ? S(TOP) : readMember(vals, String(i)), sc));
    return;
  }
  if (p.type === 'RestElement') assignPattern(p.argument, S(TOP), sc);
};
const memberKey = (n, sc) => {
  if (!n.computed) return n.property.name;
  if (n.property.type === 'Literal') return String(n.property.value);
  return null; // a number index into an array reads its elements; into an object, unknown
};

const factoryReturn = f => {
  if (f.params.length) return null;
  if (f.body.type !== 'BlockStatement') return /ObjectExpression|ArrayExpression/.test(f.body.type) ? f.body : null;
  const b = f.body.body;
  return b.length === 1 && b[0].type === 'ReturnStatement' && /ObjectExpression|ArrayExpression/.test(b[0].argument?.type) ? b[0].argument : null;
};
const fnScopes = new Map();
const funcValue = (node, sc) => {
  const id = fnId(node);
  const fsc = newScope(node, sc);
  fnScopes.set(id, fsc);
  node.params.forEach((p, i) => { for (const x of patternNames(p)) declare(fsc, x); });
  if (node.id && node.type === 'FunctionExpression') declare(fsc, node.id.name);
  const saved = curFn, savedR = curRet, savedThis = curThis; curFn = id; curRet = null; curThis = null;
  if (node.id && node.type === 'FunctionExpression') add(lookup(fsc, node.id.name), S(`fn:${id}`));
  node.params.forEach((p, i) => assignPattern(p, get(`p:${id}:${i}`), fsc));
  if (node.body.type === 'BlockStatement') { hoist(node.body.body, fsc, fsc); stmts(node.body.body, fsc); }
  else add(`r:${id}`, expr(node.body, fsc));
  curFn = saved; curRet = savedR; curThis = savedThis;
  return S(`fn:${id}`);
};

// per node (file:start:end): the union of its values over every context it was walked in
const nodeVals = new Map();
const noteNode = (n, vals) => {
  if (!curModule || n.start == null) return;
  const k = `${curModule.file}:${n.start}:${n.end}`;
  let s = nodeVals.get(k); if (!s) nodeVals.set(k, s = new Set());
  for (const v of vals) s.add(v);
};
const expr = (n, sc) => { const r = expr0(n, sc); if (n) noteNode(n, r); return r; };
const expr0 = (n, sc) => {
  if (!n) return S('undef');
  switch (n.type) {
    case 'Literal': return S(typeof n.value === 'number' ? 'num' : typeof n.value === 'string' ? 'str' : typeof n.value === 'boolean' ? 'bool' : n.value === null ? 'null' : TOP);
    case 'TemplateLiteral': n.expressions.forEach(e => expr(e, sc)); return S('str');
    case 'Identifier': {
      if (n.name === 'undefined') return S('undef');
      if (n.name === 'NaN' || n.name === 'Infinity') return S('num');
      const k = lookup(sc, n.name);
      if (!k && (n.name === 'Math' || n.name === 'Object' || n.name === 'Number' || n.name === 'Array' || n.name === 'console')) return S(n.name);
      return k ? get(k) : S(TOP);
    }
    // not known yet is empty, not unknown: an escape is never undone
    case 'ThisExpression': return curThis ?? (curFn ? get(`this:${curFn}`) : S('undef'));
    case 'ArrayExpression': {
      let id = siteOf.get(siteKey(n));
      if (!id) { id = String(++siteN); siteOf.set(siteKey(n), id); sites.set(id, { kind: 'a', fn: curFn, file: curModule.file, line: lineOf(curModule, n.start) }); }
      for (const e of n.elements) {
        if (!e) add(`e:${id}`, S('hole'));
        else if (e.type === 'SpreadElement') add(`e:${id}`, readMember(expr(e.argument, sc), null));
        else add(`e:${id}`, expr(e, sc));
      }
      if (!n.elements.length) sets.has(`e:${id}`) || sets.set(`e:${id}`, new Set());
      return S(`a:${id}`);
    }
    case 'ObjectExpression': {
      let id = siteOf.get(siteKey(n));
      if (!id) {
        id = String(++siteN); siteOf.set(siteKey(n), id);
        sites.set(id, { kind: 'o', fn: curFn, file: curModule.file, line: lineOf(curModule, n.start), fields: new Set(n.properties.filter(p => p.type === 'Property' && !p.computed).map(p => p.key.name ?? String(p.key.value))) });
      }
      for (const p of n.properties) {
        if (p.type === 'SpreadElement') { expr(p.argument, sc); unknownWrites.add(`o:${id}`); continue; }
        const key = p.computed ? null : (p.key.name ?? String(p.key.value));
        if (p.computed) expr(p.key, sc);
        const v = p.kind === 'get' || p.kind === 'set' ? (funcValue(p.value, sc), S(TOP)) : expr(p.value, sc);
        if (key == null) unknownWrites.add(`o:${id}`); else add(`f:${id}.${key}`, v);
        if (p.method || p.value?.type === 'FunctionExpression' || p.value?.type === 'ArrowFunctionExpression') for (const f of v) if (f.startsWith('fn:')) add(`this:${f.slice(3)}`, S(`o:${id}`));
      }
      return S(`o:${id}`);
    }
    case 'FunctionExpression': case 'ArrowFunctionExpression': return funcValue(n, sc);
    case 'ClassExpression': return classValue(n, sc);
    case 'UnaryExpression': {
      const v = expr(n.argument, sc);
      if (n.operator === '-' || n.operator === '+' || n.operator === '~') return S('num');
      if (n.operator === '!' || n.operator === 'delete') { if (n.operator === 'delete' && n.argument.type === 'MemberExpression') for (const o of expr(n.argument.object, sc)) unknownWrites.add(o); return S('bool'); }
      if (n.operator === 'typeof') return S('str');
      return S('undef');
    }
    case 'UpdateExpression': assignPattern(n.argument, S('num'), sc); expr(n.argument, sc); return S('num');
    case 'BinaryExpression': {
      const a = expr(n.left, sc), b = expr(n.right, sc);
      if (NUMOPS.has(n.operator)) return S('num');
      if (BOOLOPS.has(n.operator)) return S('bool');
      if (n.operator === '+') return plus(a, b);
      return S(TOP);
    }
    case 'LogicalExpression': return union(expr(n.left, sc), expr(n.right, sc));
    case 'ConditionalExpression': expr(n.test, sc); return union(expr(n.consequent, sc), expr(n.alternate, sc));
    case 'SequenceExpression': { let v; for (const e of n.expressions) v = expr(e, sc); return v; }
    case 'AssignmentExpression': {
      let v;
      if (n.operator === '=') v = expr(n.right, sc);
      else {
        const cur = expr(n.left, sc), r = expr(n.right, sc), op = n.operator.slice(0, -1);
        v = op === '+' ? plus(cur, r) : NUMOPS.has(op) ? S('num') : union(cur, r);
      }
      assignPattern(n.left, v, sc);
      return v;
    }
    case 'MemberExpression': {
      const o = expr(n.object, sc);
      if (n.computed) expr(n.property, sc);
      return readMember(o, memberKey(n, sc), n);
    }
    case 'ChainExpression': return expr(n.expression, sc);
    case 'CallExpression': {
      // a bundler's namespace object (rolldown's __exportAll): its fields are what each getter returns
      if (n.callee.type === 'Identifier' && n.callee.name === '__exportAll' && n.arguments[0]?.type === 'ObjectExpression') {
        const o = n.arguments[0];
        let id = siteOf.get(siteKey(o));
        if (!id) { id = String(++siteN); siteOf.set(siteKey(o), id); sites.set(id, { kind: 'o', fn: curFn, file: curModule.file, line: lineOf(curModule, o.start), fields: new Set(o.properties.map(p => p.key.name ?? String(p.key.value))), ns: true }); }
        for (const p of o.properties) {
          const key = p.key.name ?? String(p.key.value);
          const g = p.value;
          add(`f:${id}.${key}`, g.type === 'ArrowFunctionExpression' && g.body.type !== 'BlockStatement' ? expr(g.body, sc) : S(TOP));
        }
        return S(`o:${id}`);
      }
      let callee, obj = new Set();
      if (n.callee.type === 'MemberExpression') { obj = expr(n.callee.object, sc); if (n.callee.computed) expr(n.callee.property, sc); callee = readMember(obj, memberKey(n.callee, sc)); }
      else callee = expr(n.callee, sc);
      const args = n.arguments.map(a => a.type === 'SpreadElement' ? (escape(expr(a.argument, sc)), S(TOP)) : expr(a, sc));
      if (process.env.DEBUG_LINE && lineOf(curModule, n.start) === Number(process.env.DEBUG_LINE) && path.basename(curModule.file) === 'index.js') console.error('call', [ ...callee ].slice(0, 8), 'obj', [ ...obj ].slice(0, 8));
      return call(callee, obj, args, n, sc);
    }
    case 'NewExpression': {
      const c = expr(n.callee, sc);
      if (n.callee.type === 'Identifier' && (n.callee.name === 'Map' || n.callee.name === 'Set' || n.callee.name === 'WeakMap') && !lookup(sc, n.callee.name)) {
        let id = siteOf.get(siteKey(n));
        if (!id) { id = String(++siteN); siteOf.set(siteKey(n), id); sites.set(id, { kind: 'm', fn: curFn, file: curModule.file, line: lineOf(curModule, n.start), fields: new Set() }); }
        if (n.arguments.length) escape(expr(n.arguments[0], sc));
        return S(`m:${id}`);
      }
      // a typed array holds numbers whatever is stored into it
      if (n.callee.type === 'Identifier' && /^(Float32|Float64|Int8|Int16|Int32|Uint8|Uint8Clamped|Uint16|Uint32)Array$/.test(n.callee.name) && !lookup(sc, n.callee.name)) {
        let id = siteOf.get(siteKey(n));
        if (!id) { id = String(++siteN); siteOf.set(siteKey(n), id); sites.set(id, { kind: 'a', fn: curFn, file: curModule.file, line: lineOf(curModule, n.start), typed: true }); typedSites.add(`a:${id}`); }
        n.arguments.forEach(a => expr(a, sc));
        add(`e:${id}`, S('num'));
        return S(`a:${id}`);
      }
      const known = [ ...c ].filter(v => v.startsWith('cls:'));
      if (known.length && known.length === c.size) {
        let id = siteOf.get(siteKey(n));
        if (!id) { id = String(++siteN); siteOf.set(siteKey(n), id); sites.set(id, { kind: 'o', fn: curFn, file: curModule.file, line: lineOf(curModule, n.start), fields: new Set() }); instOf.set(id, known.map(v => v.slice(4))); }
        const args = n.arguments.map(a => a.type === 'SpreadElement' ? (escape(expr(a.argument, sc)), S(TOP)) : expr(a, sc));
        for (const v of known) {
          const k = classes.get(v.slice(4));
          for (const [ f, vals ] of k.fields) add(`f:${id}.${f}`, vals);
          const ctor = k.ctor ?? [ ...k.sup ].filter(x => x.startsWith('cls:')).map(x => classes.get(x.slice(4))?.ctor).find(x => x);
          if (ctor) { args.forEach((a, i) => add(`p:${ctor}:${i}`, a)); add(`this:${ctor}`, S(`o:${id}`)); }
          // methods see the instance as this
          const walk = (kk, seen = new Set()) => { if (!kk || seen.has(kk)) return; seen.add(kk); for (const [ , fs ] of kk.methods) for (const f of fs) if (f.startsWith('fn:')) add(`this:${f.slice(3)}`, S(`o:${id}`)); if (kk.ctor) add(`this:${kk.ctor}`, S(`o:${id}`)); for (const x of kk.sup) if (x.startsWith('cls:')) walk(classes.get(x.slice(4)), seen); };
          walk(k);
        }
        return S(`o:${id}`);
      }
      const args = n.arguments.map(a => expr(a.type === 'SpreadElement' ? a.argument : a, sc));
      // a constructor known to us still makes an object we do not follow: arguments and the constructor escape
      for (const a of args) escape(a);
      escape(c);
      return S(TOP);
    }
    case 'AwaitExpression': case 'YieldExpression': expr(n.argument, sc); return S(TOP);
    case 'TaggedTemplateExpression': expr(n.tag, sc); expr(n.quasi, sc); return S(TOP);
    case 'SpreadElement': return expr(n.argument, sc);
    case 'ImportExpression': return S(TOP);
    default: return S(TOP);
  }
};
const classIds = new WeakMap(); let classN = 0;
const classValue = (n, sc) => {
  let id = classIds.get(n); if (!id) classIds.set(n, id = String(++classN));
  const k = classes.get(id) ?? { methods: new Map(), statics: new Map(), fields: new Map(), ctor: null, sup: new Set() };
  classes.set(id, k);
  if (n.superClass) for (const x of expr(n.superClass, sc)) k.sup.add(x);
  for (const m of n.body.body) {
    const name = m.computed ? null : (m.key?.name ?? String(m.key?.value));
    if (m.type === 'MethodDefinition') {
      const f = funcValue(m.value, sc);
      if (m.kind === 'constructor') k.ctor = Number([ ...f ][0].slice(3));
      else if (m.kind === 'get' || m.kind === 'set' || name == null) { for (const x of f) escape(S(x)); }
      else { const tgt = m.static ? k.statics : k.methods; if (!tgt.has(name)) tgt.set(name, new Set()); for (const x of f) tgt.get(name).add(x); }
    } else if (m.type === 'PropertyDefinition') {
      const v = m.value ? expr(m.value, sc) : S('undef');
      if (name == null) continue;
      if (m.static) { if (!k.statics.has(name)) k.statics.set(name, new Set()); for (const x of v) k.statics.get(name).add(x); }
      else { if (!k.fields.has(name)) k.fields.set(name, new Set()); for (const x of v) k.fields.get(name).add(x); }
    } else if (m.type === 'StaticBlock') stmts(m.body, sc);
  }
  return S(`cls:${id}`);
};

const stmts = (list, sc) => { for (const s of list) stmt(s, sc); };
const stmt = (n, sc) => {
  if (!n) return;
  curStmt = n;
  switch (n.type) {
    case 'ExpressionStatement': expr(n.expression, sc); return;
    case 'VariableDeclaration':
      for (const d of n.declarations) { if (d.init) assignPattern(d.id, expr(d.init, sc), sc); else assignPattern(d.id, S('undef'), sc); }
      return;
    case 'FunctionDeclaration': { const v = funcValue(n, sc); if (n.id) add(lookup(sc, n.id.name), v); return; }
    case 'ClassDeclaration': { const v = classValue(n, sc); if (n.id) add(lookup(sc, n.id.name), v); return; }
    case 'ReturnStatement': if (curFn) add(curRet ?? `r:${curFn}`, n.argument ? expr(n.argument, sc) : S('undef')); return;
    case 'IfStatement': expr(n.test, sc); stmt(n.consequent, sc); stmt(n.alternate, sc); return;
    case 'BlockStatement': { const b = newScope(n, sc); hoist(n.body, b, null); stmts(n.body, b); return; }
    case 'ForStatement': { const b = newScope(n, sc); if (n.init?.type === 'VariableDeclaration') hoist([ n.init ], b, null); n.init && (n.init.type === 'VariableDeclaration' ? stmt(n.init, b) : expr(n.init, b)); expr(n.test, b); expr(n.update, b); stmt(n.body, b); return; }
    case 'ForOfStatement': case 'ForInStatement': {
      const b = newScope(n, sc);
      if (n.left.type === 'VariableDeclaration') hoist([ n.left ], b, null);
      const it = expr(n.right, b);
      const vals = n.type === 'ForInStatement' ? S('str') : readMember(it, null);
      const target = n.left.type === 'VariableDeclaration' ? n.left.declarations[0].id : n.left;
      assignPattern(target, new Set([ ...vals ].filter(v => v !== 'undef?')), b);
      stmt(n.body, b);
      return;
    }
    case 'WhileStatement': case 'DoWhileStatement': expr(n.test, sc); stmt(n.body, sc); return;
    case 'SwitchStatement': { expr(n.discriminant, sc); const b = newScope(n, sc); for (const c of n.cases) hoist(c.consequent, b, null); for (const c of n.cases) { expr(c.test, b); stmts(c.consequent, b); } return; }
    case 'TryStatement': stmt(n.block, sc); if (n.handler) { const b = newScope(n.handler, sc); for (const x of patternNames(n.handler.param)) declare(b, x); assignPattern(n.handler.param, S(TOP), b); stmt(n.handler.body, b); } stmt(n.finalizer, sc); return;
    case 'ThrowStatement': escape(expr(n.argument, sc)); return;
    case 'LabeledStatement': stmt(n.body, sc); return;
    case 'ExportNamedDeclaration': if (n.declaration) stmt(n.declaration, sc); return;
    case 'ExportDefaultDeclaration': if (/Declaration/.test(n.declaration.type)) stmt(n.declaration, sc); else expr(n.declaration, sc); return;
    default: return;
  }
};

// linking: each module's top scope, imports bound to the exporting module's keys
const moduleScopes = new Map();
const setupModule = file => {
  const m = loadModule(file);
  if (moduleScopes.has(file)) return;
  const sc = { id: ++scopeN, vars: new Map(), parent: null };
  moduleScopes.set(file, sc);
  hoist(m.ast.body, sc, sc);
  for (const st of m.ast.body) {
    if (st.type === 'ImportDeclaration') {
      const target = resolve(file, st.source.value);
      for (const sp of st.specifiers) declare(sc, sp.local.name);
      if (target && fs.existsSync(target)) { setupModule(target); m.imports ??= []; m.imports.push({ st, target }); }
      else for (const sp of st.specifiers) add(sc.vars.get(sp.local.name), S(TOP));
    }
    if (st.type === 'ExportNamedDeclaration') {
      if (st.declaration) for (const x of (st.declaration.declarations ? st.declaration.declarations.flatMap(d => patternNames(d.id)) : [ st.declaration.id.name ])) m.exports.set(x, sc.vars.get(x));
      for (const sp of st.specifiers ?? []) {
        if (st.source) { const t = resolve(file, st.source.value); if (t && fs.existsSync(t)) { setupModule(t); m.exports.set(sp.exported.name, { from: t, name: sp.local.name }); } }
        else m.exports.set(sp.exported.name, sc.vars.get(sp.local.name));
      }
    }
    if (st.type === 'ExportAllDeclaration') { const t = resolve(file, st.source.value); if (t && fs.existsSync(t)) { setupModule(t); m.star.push(t); } }
    if (st.type === 'ExportDefaultDeclaration') { const d = st.declaration; m.exports.set('default', d.id ? sc.vars.get(d.id.name) : declare(sc, '*default*')); }
  }
};
const exportKey = (file, name, seen = new Set()) => {
  const m = modules.get(file);
  if (seen.has(file)) return null; seen.add(file);
  const e = m.exports.get(name);
  if (typeof e === 'string') return e;
  if (e) return exportKey(e.from, e.name, seen);
  for (const t of m.star) { const k = exportKey(t, name, seen); if (k) return k; }
  return null;
};
// a namespace import: an object site whose fields are the module's exports
const nsSites = new Map();
const linkImports = () => {
  for (const [ file, m ] of modules) {
    const sc = moduleScopes.get(file);
    for (const { st, target } of m.imports ?? []) for (const sp of st.specifiers) {
      const local = sc.vars.get(sp.local.name);
      if (sp.type === 'ImportNamespaceSpecifier') {
        let id = nsSites.get(target);
        if (!id) { id = String(++siteN); nsSites.set(target, id); sites.set(id, { kind: 'o', fn: 0, file: target, line: 0, fields: new Set(), ns: true }); }
        const t = modules.get(target);
        const names = new Set([ ...t.exports.keys() ]);
        for (const s of t.star) for (const k of modules.get(s).exports.keys()) names.add(k);
        for (const nm of names) { sites.get(id).fields.add(nm); const k = exportKey(target, nm); if (k) add(`f:${id}.${nm}`, get(k)); }
        add(local, S(`o:${id}`));
      } else {
        const k = exportKey(target, sp.type === 'ImportDefaultSpecifier' ? 'default' : (sp.imported.name ?? sp.imported.value));
        add(local, k ? get(k) : S(TOP));
      }
    }
  }
};

setupModule(entry);
let rounds = 0;
while (changed && rounds < 200) {
  changed = false; rounds++;
  linkImports();
  for (const [ file, m ] of modules) { curModule = m; curFn = 0; stmts(m.ast.body, moduleScopes.get(file)); }
}
// escaped sites' fields are unknown: recompute until stable
console.error(`${modules.size} modules, ${fns.size} functions, ${sites.size} sites, ${rounds} rounds, ${escaped.size} sites escaped`);

const fnName = id => { const f = fns.get(id); return f?.id?.name ?? `(anonymous ${id})`; };
const describe = s => [ ...s ].sort().join('|');
const report = [];
for (const [ id, site ] of sites) {
  if (site.ns) continue;
  const key = `${site.kind}:${id}`;
  const esc = escaped.has(key), added = shapeAdded.get(id), unk = unknownWrites.has(key);
  if (site.kind === 'a') report.push({ id, key, file: path.basename(site.file), line: site.line, fn: fnName(site.fn), esc, why: escapeWhy.get(key), unk, elems: describe(get(`e:${id}`)) });
  else report.push({ id, key, file: path.basename(site.file), line: site.line, fn: fnName(site.fn), esc, why: escapeWhy.get(key), unk, added: added ? [ ...added ] : [], fields: Object.fromEntries([ ...site.fields ].map(f => [ f, describe(get(`f:${id}.${f}`)) ])) });
}
fs.writeFileSync(process.env.OUT ?? 'infer.json', JSON.stringify(report, null, 1));
if (process.env.NODES_OUT) {
  const nodes = {};
  for (const [ k, s ] of nodeVals) nodes[k] = [ ...s ].sort().join('|');
  const siteOut = {};
  for (const [ id, site ] of sites) {
    const key = `${site.kind}:${id}`;
    siteOut[key] = { kind: site.kind, file: site.file, line: site.line, ns: !!site.ns, esc: escaped.has(key), unk: unknownWrites.has(key), dict: dicts.has(key), typed: typedSites.has(key),
      fields: site.fields ? [ ...site.fields ] : null, added: [ ...(shapeAdded.get(id) ?? []) ],
      fieldVals: site.fields ? Object.fromEntries([ ...site.fields, ...(shapeAdded.get(id) ?? []) ].map(f => [ f, [ ...get(`f:${id}.${f}`) ].sort().join('|') ])) : null,
      elems: site.kind === 'a' ? [ ...get(`e:${id}`) ].sort().join('|') : null };
  }
  fs.writeFileSync(process.env.NODES_OUT, JSON.stringify({ nodes, sites: siteOut }));
}
const want = (process.env.SHOW ?? '').split(',').filter(Boolean);
for (const r of report) if (want.some(w => r.fn === w)) console.log(JSON.stringify(r, null, 1));
