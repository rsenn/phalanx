/**
 * check-scopes: finds names used outside the scope that declares them (`rest` used in a function whose neighbour
 * declares `rest`). check-names.cjs is flat and misses these; this one resolves every identifier through its real scope
 * chain: imports, var (function scope), let/const/class/function (block scope), parameters, catch, for heads.
 *
 *   node --expose-internals check-scopes.cjs repl.js $(find lib -name '*.js') ctl.js
 *
 * Prints `file:line: name`, exit status 1 when any. Globals are those of node plus the qjs ones.
 */
const acorn = require('internal/deps/acorn/acorn/dist/acorn');
const fs = require('fs');

const GL = new Set([...Object.getOwnPropertyNames(globalThis), 'scriptArgs', 'std', 'os', 'print', 'console', 'globalThis', 'arguments', 'undefined', 'Bun', 'Deno']);

class Scope {
  constructor(parent, fn = false) { this.parent = parent; this.fn = fn; this.names = new Set(); }
  has(n) { for(let s = this; s; s = s.parent) if(s.names.has(n)) return true; return false; }
  fnScope() { let s = this; while(!s.fn) s = s.parent; return s; }
}

/* binding names of a declaration pattern; default values and computed keys are references, visited by the caller */
function bind(p, set) {
  if(!p) return;
  switch (p.type) {
    case 'Identifier': set.add(p.name); break;
    case 'ObjectPattern': for(const q of p.properties) bind(q.type === 'RestElement' ? q.argument : q.value, set); break;
    case 'ArrayPattern': for(const q of p.elements) bind(q, set); break;
    case 'AssignmentPattern': bind(p.left, set); break;
    case 'RestElement': bind(p.argument, set); break;
  }
}

/* var names declared anywhere below a function body (not inside nested functions) */
function hoistVars(n, set) {
  if(!n || typeof n.type !== 'string') return;
  if(/Function/.test(n.type) || n.type === 'ClassBody') return;
  if(n.type === 'VariableDeclaration' && n.kind === 'var') for(const d of n.declarations) bind(d.id, set);
  for(const k in n) {
    const v = n[k];
    if(Array.isArray(v)) v.forEach(c => hoistVars(c, set));
    else if(v && typeof v.type === 'string') hoistVars(v, set);
  }
}

/* let/const/class/function names declared directly in a statement list */
function declareBlock(stmts, set) {
  for(let s of stmts) {
    if((s.type === 'ExportNamedDeclaration' || s.type === 'ExportDefaultDeclaration') && s.declaration) s = s.declaration;
    if(s.type === 'VariableDeclaration' && s.kind !== 'var') for(const d of s.declarations) bind(d.id, set);
    else if((s.type === 'ClassDeclaration' || s.type === 'FunctionDeclaration') && s.id) set.add(s.id.name);
    else if(s.type === 'ImportDeclaration') for(const sp of s.specifiers) set.add(sp.local.name);
  }
}

let bad = 0;

function check(file) {
  const src = fs.readFileSync(file, 'utf8').replace(/^#!.*/, '');
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, locations: true }); } catch(e) { console.log(`${file}: parse error ${e.message}`); bad++; return; }

  // a file that runs in the page names its globals in a `global a, b` block comment
  const own = new Set(/\/\* global ([^*]+)\*\//.exec(src)?.[1].split(',').map(s => s.trim()));

  const ref = (n, scope) => {
    if(scope.has(n.name) || GL.has(n.name) || own.has(n.name)) return;
    console.log(`${file}:${n.loc.start.line}: ${n.name}`);
    bad++;
  };

  /* patterns: only defaults, computed keys and member targets are references */
  const pattern = (p, scope) => {
    if(!p) return;
    switch (p.type) {
      case 'Identifier': break;
      case 'ObjectPattern': for(const q of p.properties) { if(q.type === 'RestElement') pattern(q.argument, scope); else { if(q.computed) visit(q.key, scope); pattern(q.value, scope); } } break;
      case 'ArrayPattern': p.elements.forEach(q => pattern(q, scope)); break;
      case 'AssignmentPattern': pattern(p.left, scope); visit(p.right, scope); break;
      case 'RestElement': pattern(p.argument, scope); break;
      default: visit(p, scope);
    }
  };

  const fnBody = (n, scope) => {
    const s = new Scope(scope, true);
    if(n.type === 'FunctionExpression' && n.id) s.names.add(n.id.name);
    if(n.type !== 'ArrowFunctionExpression') s.names.add('arguments');
    n.params.forEach(p => bind(p, s.names));
    n.params.forEach(p => pattern(p, s));
    if(n.body.type === 'BlockStatement') {
      hoistVars(n.body, s.names);
      declareBlock(n.body.body, s.names);
      n.body.body.forEach(c => visit(c, s));
    } else visit(n.body, s);
  };

  const visit = (n, scope) => {
    if(!n || typeof n.type !== 'string') return;
    switch (n.type) {
      case 'Identifier': return ref(n, scope);
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': return fnBody(n, scope);
      case 'ClassDeclaration': case 'ClassExpression': {
        const s = new Scope(scope);
        if(n.id) s.names.add(n.id.name);
        visit(n.superClass, s);
        for(const m of n.body.body) {
          if(m.computed) visit(m.key, s);
          if(m.type === 'StaticBlock') { const b = new Scope(s, true); hoistVars(m, b.names); declareBlock(m.body, b.names); m.body.forEach(c => visit(c, b)); } else visit(m.value, s);
        }
        return;
      }
      case 'BlockStatement': { const s = new Scope(scope); declareBlock(n.body, s.names); return n.body.forEach(c => visit(c, s)); }
      case 'SwitchStatement': { visit(n.discriminant, scope); const s = new Scope(scope); n.cases.forEach(c => declareBlock(c.consequent, s.names)); return n.cases.forEach(c => { visit(c.test, s); c.consequent.forEach(x => visit(x, s)); }); }
      case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': {
        const s = new Scope(scope);
        const head = n.init ?? n.left;
        if(head?.type === 'VariableDeclaration' && head.kind !== 'var') for(const d of head.declarations) bind(d.id, s.names);
        for(const k of ['init', 'test', 'update', 'left', 'right', 'body']) {
          if(!n[k]) continue;
          if(n[k].type === 'VariableDeclaration') n[k].declarations.forEach(d => { pattern(d.id, s); visit(d.init, s); });
          else if(k === 'left') pattern(n[k], s);
          else visit(n[k], s);
        }
        return;
      }
      case 'CatchClause': { const s = new Scope(scope); bind(n.param, s.names); pattern(n.param, s); return visit(n.body, s); }
      case 'VariableDeclaration': return n.declarations.forEach(d => { pattern(d.id, scope); visit(d.init, scope); });
      case 'MemberExpression': visit(n.object, scope); if(n.computed) visit(n.property, scope); return;
      case 'Property': if(n.computed) visit(n.key, scope); return n.value.type === 'AssignmentPattern' || /Pattern/.test(n.value.type) ? pattern(n.value, scope) : visit(n.value, scope);
      case 'LabeledStatement': return visit(n.body, scope);
      case 'BreakStatement': case 'ContinueStatement': return;
      case 'ImportDeclaration': case 'ExportAllDeclaration': return;
      case 'ExportSpecifier': return visit(n.local, scope);
      case 'ExportNamedDeclaration': if(n.declaration) visit(n.declaration, scope); else if(!n.source) n.specifiers.forEach(sp => visit(sp, scope)); return;
      case 'MetaProperty': return;
      case 'AssignmentExpression': if(n.left.type === 'Identifier') ref(n.left, scope); else pattern(n.left, scope); return visit(n.right, scope);
      case 'ObjectPattern': case 'ArrayPattern': return pattern(n, scope);
    }
    for(const k in n) {
      if(k === 'type' || k === 'loc') continue;
      const v = n[k];
      if(Array.isArray(v)) v.forEach(c => visit(c, scope));
      else if(v && typeof v.type === 'string') visit(v, scope);
    }
  };

  const top = new Scope(null, true);
  hoistVars(ast, top.names);
  declareBlock(ast.body, top.names);
  ast.body.forEach(c => visit(c, top));
}

for(const f of process.argv.slice(2)) check(f);
console.log(bad, 'out-of-scope names');
process.exit(bad ? 1 : 0);
