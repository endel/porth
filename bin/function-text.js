// `F.toString()` gives F's source, where F is a function or class the module defines: a library that builds a
// worker from a function's text (three's DRACOLoader and KTX2Loader) needs it, and porffor keeps no source
import { acorn, bound, isFunction } from './classic.js';

const isCode = node => node && /^(Function|ArrowFunction|Class)(Expression|Declaration)$/.test(node.type);
const ownScope = /^(BlockStatement|ForStatement|ForInStatement|ForOfStatement|SwitchStatement|CatchClause|StaticBlock|ClassExpression)$/;

// 'A.B' for A.B: the name everything is found under, below what A is bound to
const pathOf = node => node.type === 'Identifier' ? node.name
  : node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' && pathOf(node.object) ? `${pathOf(node.object)}.${node.property.name}` : null;

const namesIn = pattern => bound(pattern, []);

export const embedSources = code => {
  if (!/\.toString\(\s*\)/.test(code)) return code;
  let tree;
  try {
    tree = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch {
    return code;
  }

  // a minified bundle uses each name for many things: what is stored and asked for is noted with its scope, and
  // looked up once every declaration is known. A scope maps a name to what its paths hold: a function's node, or
  // null for anything else and for more than one
  const stored = [], calls = [];
  const declare = (scope, name) => { if (!scope.names.has(name)) scope.names.set(name, new Map()); };
  const store = (scope, path, node) => { if (path) stored.push([ scope, path, isCode(node) ? node : null ]); };
  const walk = (node, scope) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') {
      if (node.id) { declare(scope, node.id.name); store(scope, node.id.name, node); }
    }
    if (isFunction(node)) {
      scope = { names: new Map(), up: scope, hoists: true };
      if (node.type === 'FunctionExpression' && node.id) { declare(scope, node.id.name); store(scope, node.id.name, node); }
      for (const name of node.params.flatMap(namesIn)) { declare(scope, name); store(scope, name, null); }
      for (const p of node.params) walk(p, scope);
      // the body's block is the function's own scope
      if (node.body.type === 'BlockStatement') for (const x of node.body.body) walk(x, scope); else walk(node.body, scope);
      return;
    }
    if (ownScope.test(node.type)) {
      scope = { names: new Map(), up: scope, hoists: node.type === 'StaticBlock' };
      if (node.type === 'ClassExpression' && node.id) { declare(scope, node.id.name); store(scope, node.id.name, node); }
      if (node.type === 'CatchClause') for (const name of namesIn(node.param)) { declare(scope, name); store(scope, name, null); }
    }
    switch (node.type) {
      case 'ImportDeclaration': for (const x of node.specifiers) { declare(scope, x.local.name); store(scope, x.local.name, null); } return;
      case 'VariableDeclaration': {
        let home = scope;
        if (node.kind === 'var') while (!home.hoists) home = home.up;
        for (const x of node.declarations) for (const name of namesIn(x.id)) {
          declare(home, name);
          if (x.id.type !== 'Identifier' || x.init) store(home, name, x.id.type === 'Identifier' ? x.init : null);
        }
        break;
      }
      case 'ForInStatement': case 'ForOfStatement': {
        const { left } = node;
        for (const name of left.type === 'VariableDeclaration' ? namesIn(left.declarations[0].id) : namesIn(left)) store(scope, name, null);
        if (left.type === 'MemberExpression') store(scope, pathOf(left), null);
        break;
      }
      case 'AssignmentExpression':
        if (node.left.type === 'MemberExpression') store(scope, pathOf(node.left), node.operator === '=' ? node.right : null);
          else for (const name of namesIn(node.left)) store(scope, name, node.operator === '=' && node.left.type === 'Identifier' ? node.right : null);
        break;
      case 'UpdateExpression': store(scope, pathOf(node.argument), null); break;
      case 'CallExpression':
        if (node.arguments.length === 0 && node.callee.type === 'MemberExpression' && !node.callee.computed && node.callee.property.name === 'toString' && pathOf(node.callee.object)) calls.push([ scope, node ]);
        break;
    }
    for (const key in node) {
      const value = node[key];
      if (Array.isArray(value)) for (const x of value) walk(x, scope);
        else if (value && typeof value === 'object') walk(value, scope);
    }
  };
  walk(tree, { names: new Map(), up: null, hoists: true });

  const held = (scope, path) => {
    const name = path.split('.', 1)[0];
    for (; scope; scope = scope.up) if (scope.names.has(name)) return scope.names.get(name);
    return null;
  };
  for (const [ scope, path, node ] of stored) {
    const paths = held(scope, path);
    paths?.set(path, paths.has(path) ? null : node);
  }
  let out = code;
  for (const [ scope, call ] of calls.sort((a, b) => b[1].start - a[1].start)) {
    const path = pathOf(call.callee.object), def = held(scope, path)?.get(path);
    if (def) out = out.slice(0, call.start) + JSON.stringify(code.slice(def.start, def.end)) + out.slice(call.end);
  }
  return out;
};
