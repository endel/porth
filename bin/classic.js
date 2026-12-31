// A page's classic <script>s, which porth bundles as modules: what a browser gives them that a module does not. Their
// top-level declarations are the window's (globalThis's), a name assigned without one is too (sloppy mode), and they
// see no module system: a UMD bundle takes its browser path, assigning its global, not module.exports.
import { createRequire } from 'node:module';

// acorn, as sval has it
const require = createRequire(createRequire(import.meta.url).resolve('sval'));
export const acorn = require('acorn');

// a module system's names: the window has none of them, and a module bundler must not see them free
const moduleNames = new Set([ 'module', 'exports', 'require', 'define' ]);
const skippedKeys = new Set([ 'type', 'start', 'end', 'loc', 'range', 'raw' ]);

/** The names a pattern (a declaration's or a parameter's) binds. */
export const bound = (pattern, out) => {
  if (pattern === null) return out;
  switch (pattern.type) {
    case 'Identifier': out.push(pattern.name); break;
    case 'ObjectPattern': for (const p of pattern.properties) bound(p.type === 'RestElement' ? p.argument : p.value, out); break;
    case 'ArrayPattern': for (const e of pattern.elements) if (e) bound(e, out); break;
    case 'RestElement': bound(pattern.argument, out); break;
    case 'AssignmentPattern': bound(pattern.left, out); break;
  }
  return out;
};

export const isFunction = node => node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression';

/** The names var-declared in a function's body (or the program's), not in functions inside it. */
const hoisted = (node, out) => {
  if (node === null || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const x of node) hoisted(x, out);
    return out;
  }
  if (isFunction(node) || node.type === 'ClassBody') return out;
  if (node.type === 'VariableDeclaration' && node.kind === 'var') for (const d of node.declarations) bound(d.id, out);
  for (const key in node) if (!skippedKeys.has(key) && typeof node[key] === 'object') hoisted(node[key], out);
  return out;
};

/** The names a block's own statements declare with let, const, class or function. */
const lexical = statements => {
  const out = [];
  for (const s of statements) {
    if (s.type === 'VariableDeclaration' && s.kind !== 'var') for (const d of s.declarations) bound(d.id, out);
    else if ((s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') && s.id) out.push(s.id.name);
  }
  return out;
};

/**
 * A classic script's code as a module that behaves as the script did: undefined when it does not parse as a script
 * (left to the bundler to report).
 */
export const classicScript = code => {
  let program;
  try {
    program = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
  } catch {
    return undefined;
  }
  const edits = [];
  const edit = (start, end, text) => edits.push({ start, end, text });
  // scopes: sets of names, innermost last. The program's own declarations are in none: they are the window's
  const scopes = [];
  const declared = name => {
    for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(name)) return true;
    return false;
  };
  const global = name => `globalThis.${name}`;

  // a write's target: free names become the window's
  const target = node => {
    if (node.type === 'Identifier') {
      if (!declared(node.name)) edit(node.start, node.end, global(node.name));
      return;
    }
    if (node.type === 'ObjectPattern') {
      for (const p of node.properties) {
        if (p.type === 'RestElement') target(p.argument);
        else if (p.shorthand && p.value.type === 'Identifier') {
          if (!declared(p.value.name)) edit(p.start, p.end, `${p.key.name}: ${global(p.value.name)}`);
        } else if (p.shorthand && p.value.type === 'AssignmentPattern') {
          if (!declared(p.value.left.name)) edit(p.value.left.start, p.value.left.end, `${p.key.name}: ${global(p.value.left.name)}`);
          visit(p.value.right);
        } else {
          if (p.computed) visit(p.key);
          target(p.value);
        }
      }
      return;
    }
    if (node.type === 'ArrayPattern') {
      for (const e of node.elements) if (e) target(e);
      return;
    }
    if (node.type === 'RestElement') return target(node.argument);
    if (node.type === 'AssignmentPattern') {
      target(node.left);
      visit(node.right);
      return;
    }
    visit(node);
  };

  // a var (or a top-level let or const) that declares the window's names: an assignment to them instead
  const globalDeclaration = (node, statement) => {
    edit(node.start, node.start + node.kind.length, statement ? ';' : '');
    for (const d of node.declarations) {
      if (d.init === null) {
        // declared, not assigned: it exists, keeping a value it has
        const names = bound(d.id, []);
        edit(d.id.start, d.id.end, names.length ? `(${names.map(n => `(${JSON.stringify(n)} in globalThis || (${global(n)} = void 0))`).join(', ')})` : 'void 0');
        continue;
      }
      if (d.id.type !== 'Identifier') {
        edit(d.id.start, d.id.start, '(');
        target(d.id);
        visit(d.init);
        edit(d.init.end, d.init.end, ')');
      } else {
        edit(d.id.start, d.id.end, global(d.id.name));
        visit(d.init);
      }
    }
  };

  const visitFunction = node => {
    functionDepth++;
    const scope = new Set([ 'arguments' ]);
    if (node.type === 'FunctionExpression' && node.id) scope.add(node.id.name);
    for (const p of node.params) for (const n of bound(p, [])) scope.add(n);
    if (node.body.type === 'BlockStatement') {
      for (const n of hoisted(node.body.body, [])) scope.add(n);
      for (const n of lexical(node.body.body)) scope.add(n);
    }
    scopes.push(scope);
    for (const p of node.params) visitPattern(p);
    if (node.body.type === 'BlockStatement') for (const s of node.body.body) visit(s);
      else visit(node.body);
    scopes.pop();
    functionDepth--;
  };
  // a declaration's pattern: only its default values are code
  const visitPattern = p => {
    if (!p) return;
    if (p.type === 'AssignmentPattern') {
      visitPattern(p.left);
      visit(p.right);
    } else if (p.type === 'ObjectPattern') for (const q of p.properties) {
      if (q.type === 'RestElement') visitPattern(q.argument);
      else {
        if (q.computed) visit(q.key);
        visitPattern(q.value);
      }
    } else if (p.type === 'ArrayPattern') for (const e of p.elements) visitPattern(e);
    else if (p.type === 'RestElement') visitPattern(p.argument);
  };

  // whether `this` here is the window's: not in a function other than an arrow, nor in a class
  let thisDepth = 0, functionDepth = 0;
  const inFunctions = () => functionDepth > 0;

  const visit = node => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const x of node) visit(x);
      return;
    }
    switch (node.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression': {
        thisDepth++;
        visitFunction(node);
        thisDepth--;
        return;
      }
      case 'ArrowFunctionExpression':
        visitFunction(node);
        return;
      case 'ClassDeclaration':
      case 'ClassExpression': {
        if (node.superClass) visit(node.superClass);
        thisDepth++;
        scopes.push(new Set(node.id ? [ node.id.name ] : []));
        for (const m of node.body.body) {
          if (m.computed) visit(m.key);
          if (m.value) visit(m.value);
          if (m.type === 'StaticBlock') visit(m.body);
        }
        scopes.pop();
        thisDepth--;
        return;
      }
      case 'ThisExpression':
        if (thisDepth === 0) edit(node.start, node.end, 'globalThis');
        return;
      case 'Identifier':
        // a read: only a module system's names are given another meaning
        if (moduleNames.has(node.name) && !declared(node.name)) edit(node.start, node.end, global(node.name));
        return;
      case 'MemberExpression':
        visit(node.object);
        if (node.computed) visit(node.property);
        return;
      case 'Property':
        if (node.computed) visit(node.key);
        if (node.shorthand && node.value.type === 'Identifier' && moduleNames.has(node.value.name) && !declared(node.value.name)) {
          edit(node.start, node.end, `${node.key.name}: ${global(node.value.name)}`);
          return;
        }
        visit(node.value);
        return;
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (node.computed) visit(node.key);
        visit(node.value);
        return;
      case 'LabeledStatement':
        visit(node.body);
        return;
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
        return;
      case 'AssignmentExpression':
        // porffor keeps a global's binding and globalThis's property one only through a plain assignment: x += v is
        // written globalThis.x = globalThis.x + (v)
        if (node.operator !== '=' && node.left.type === 'Identifier' && !declared(node.left.name)) {
          const name = node.left.name, at = code.indexOf(node.operator, node.left.end);
          edit(node.left.start, node.left.end, global(name));
          edit(at, at + node.operator.length, `= ${global(name)} ${node.operator.slice(0, -1)} (`);
          visit(node.right);
          edit(node.right.end, node.right.end, ')');
          return;
        }
        target(node.left);
        visit(node.right);
        return;
      case 'UpdateExpression':
        if (node.argument.type === 'Identifier' && !declared(node.argument.name)) {
          // as a plain assignment (see above); x++ is the value before it
          const name = node.argument.name, step = node.operator === '++' ? '+ 1' : '- 1';
          const set = `(${global(name)} = +${global(name)} ${step})`;
          edit(node.start, node.end, node.prefix ? set : `(${set} ${node.operator === '++' ? '- 1' : '+ 1'})`);
          return;
        }
        target(node.argument);
        return;
      case 'VariableDeclaration': {
        if (node.kind === 'var' && !inFunctions()) {
          globalDeclaration(node, statementPosition.has(node));
          return;
        }
        for (const d of node.declarations) {
          visitPattern(d.id);
          visit(d.init);
        }
        return;
      }
      case 'BlockStatement':
      case 'StaticBlock': {
        scopes.push(new Set(lexical(node.body)));
        for (const s of node.body) visit(s);
        scopes.pop();
        return;
      }
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': {
        const head = node.type === 'ForStatement' ? node.init : node.left;
        const own = head && head.type === 'VariableDeclaration' && head.kind !== 'var' ? bound(head.declarations[0].id, []) : [];
        scopes.push(new Set(own));
        if (node.type === 'ForStatement') {
          visit(node.init);
          visit(node.test);
          visit(node.update);
        } else {
          if (head.type === 'VariableDeclaration' && head.kind === 'var' && !inFunctions()) {
            // for (var k in o): the window's k is what is assigned
            edit(head.start, head.declarations[0].id.start, '');
            target(head.declarations[0].id);
          } else if (head.type === 'VariableDeclaration') visit(head);
          else target(head);
          visit(node.right);
        }
        visit(node.body);
        scopes.pop();
        return;
      }
      case 'SwitchStatement': {
        visit(node.discriminant);
        scopes.push(new Set(lexical(node.cases.flatMap(c => c.consequent))));
        for (const c of node.cases) {
          visit(c.test);
          visit(c.consequent);
        }
        scopes.pop();
        return;
      }
      case 'CatchClause': {
        scopes.push(new Set(node.param ? bound(node.param, []) : []));
        visitPattern(node.param);
        visit(node.body);
        scopes.pop();
        return;
      }
    }
    for (const key in node) if (!skippedKeys.has(key) && typeof node[key] === 'object') visit(node[key]);
  };

  // declarations in a list of statements: the assignments they become start with a ; (the line before may not end
  // with one). Not an if's or a loop's single statement, nor a loop's head
  const statementPosition = new Set();
  const markStatements = node => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const x of node) {
        if (x && x.type === 'VariableDeclaration') statementPosition.add(x);
        markStatements(x);
      }
      return;
    }
    for (const key in node) if (!skippedKeys.has(key) && typeof node[key] === 'object') markStatements(node[key]);
  };
  markStatements(program.body);

  // the program's statements: top-level let, const and class are the window's too (shared with the page's other
  // scripts, as a browser's global scope shares them); functions are mirrored there, hoisted as they are
  const mirrored = [];
  for (const s of program.body) {
    if (s.type === 'FunctionDeclaration') {
      mirrored.push(s.id.name);
      visit(s);
    } else if (s.type === 'VariableDeclaration' && s.kind !== 'var') {
      globalDeclaration(s, true);
    } else if (s.type === 'ClassDeclaration') {
      edit(s.start, s.start, `;${global(s.id.name)} = `);
      visit(s);
      edit(s.end, s.end, ';');
    } else visit(s);
  }

  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '', at = 0;
  for (const e of edits) {
    if (e.start < at) continue;
    out += code.slice(at, e.start) + e.text;
    at = e.end;
  }
  out += code.slice(at);
  const prologue = mirrored.map(n => `${global(n)} = ${n};`).join(' ');
  // a hashbang stays first
  const bang = out.startsWith('#!') ? out.indexOf('\n') + 1 : 0;
  return out.slice(0, bang) + prologue + (prologue ? '\n' : '') + out.slice(bang);
};
