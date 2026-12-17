#!/usr/bin/env bun
/**
 * check-expose.js: every name in main's expose() table is declared where the
 * table can see it (top level of repl.js, or directly in main's body).
 *
 *   bun tools/check-expose.js [repl.js]     exit 1 and a list when one is not
 *
 * A name that only lives in a nested function reads fine until someone calls
 * it, then throws ReferenceError: the move tool exposes by name only.
 */
import fs from 'fs';
import { parse } from './lib/parse.js';
import { collectPatternNames } from './lib/ast.js';

const file = process.argv[2] ?? 'repl.js';
const ast = parse(fs.readFileSync(file, 'utf8'), { module: true, next: true, ranges: false, loc: false });

const declared = body => {
  const out = new Set();
  for(const n of body) {
    const d = n.type === 'ExportNamedDeclaration' ? n.declaration ?? n : n;
    if(d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') out.add(d.id.name);
    else if(d.type === 'VariableDeclaration') for(const v of d.declarations) collectPatternNames(v.id, out);
    else if(d.type === 'ImportDeclaration') for(const s of d.specifiers) out.add(s.local.name);
  }
  return out;
};

const top = declared(ast.body);
const main = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'main');
const inMain = declared(main.body.body);
const visible = new Set([...top, ...inMain]);

let call = null;
for(const n of main.body.body) {
  if(n.type === 'ExpressionStatement' && n.expression.type === 'CallExpression' && n.expression.callee.name === 'expose') call = n.expression;
}
if(!call) { console.error('no expose({...}) call directly in main'); process.exit(2); }
const bad = [];
for(const p of call.arguments[0].properties) {
  const name = p.key.name ?? p.key.value;
  const fn = p.value.elements?.[0];
  /* the getter body must read an identifier of that name */
  const id = fn?.body?.type === 'Identifier' ? fn.body.name : null;
  if(!id || !visible.has(id)) bad.push(`${name} -> ${id ?? '?'}`);
}
if(bad.length) { console.log(`${bad.length} expose entries read a name that is not in scope:\n${bad.join('\n')}`); process.exit(1); }
console.log('check-expose: ok');
