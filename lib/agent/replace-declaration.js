/**
 * replace-declaration: rewrite one JavaScript declaration, found by name
 * (doc/34_REPLACE-DECLARATION.md).
 *
 * ```js
 * replaceDeclaration({ path: 'lib/a.js', name: 'Agent.resend', text }, root)
 * // "replaced Agent.resend in lib/a.js: 4 line(s) by 6\nnow (lines ..."
 * ```
 *
 *   string  path  file relative to root, .js .mjs .cjs
 *   string  name  "name" or "Class.method"
 *   string  text  the whole new declaration
 *
 *   returns  the result line with the changed lines, or "error: ..."
 */
import { loadFile } from 'std';
import { S_IFREG } from 'quickjs:os';
import { fileMode } from '../match.js';
import { writablePath, pathError, writeFile, snippet } from './file-edit.js';
import { forgetReads } from './tool-read.js';

/* installed by qjs-modules, else the checkout beside this one */
const PARSERS = ['/usr/local/bin/lib/meriyah.js', new URL('../../../qjs-modules/utilities/lib/meriyah.js', import.meta.url).pathname];
let parser = null;

export async function loadParser(paths = PARSERS) {
  for(const p of paths) {
    if(parser) break;
    parser = await import(p).catch(() => null);
  }

  return parser;
}

/* loaded ahead: writeProblem() asks before an approval and cannot wait */
loadParser();

const parse = source => parser.parseModule(source, { next: true, ranges: true });

const keyName = k => (k?.type === 'PrivateIdentifier' ? `#${k.name}` : (k?.name ?? k?.value));

/* [{ name, start, end, shared }] of the top level and of class members */
export function declarationsOf(ast) {
  const found = [];
  const add = (name, node, shared = false) => name !== undefined && found.push({ name: String(name), start: node.start, end: node.end, shared });

  for(const outer of ast.body) {
    const node = outer.type.startsWith('Export') ? (outer.declaration ?? outer) : outer;

    if(node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') add(node.id?.name ?? 'default', outer);

    if(node.type === 'VariableDeclaration') for(const d of node.declarations) add(d.id.name, outer, node.declarations.length > 1);

    if(node.type === 'ClassDeclaration') for(const m of node.body.body) add(m.key && `${node.id?.name ?? 'default'}.${keyName(m.key)}`, m);
  }

  return found;
}

/* where the comment that touches the line above `at` starts, else `at` */
function commentStart(source, at) {
  const head = source.slice(0, at).replace(/[ \t]*$/, '');
  if(!head.endsWith('\n')) return at;

  const above = head.slice(0, -1);
  const block = above.match(/(?:^|\n)([ \t]*\/\*(?:(?!\*\/)[\s\S])*\*\/[ \t]*)$/);
  if(block) return above.length - block[1].length;

  const lines = above.match(/(?:(?:^|\n)[ \t]*\/\/[^\n]*)+$/);
  return lines ? above.length - lines[0].replace(/^\n/, '').length : at;
}

const lineOf = (source, at) => source.slice(0, at).split('\n').length;

/* the edit worked out without writing it: an error string, or
   { full, content, after, start, old } */
export function planDeclaration({ path, name, text }, root) {
  const full = writablePath(path, root);
  if(!full) return pathError(path);
  if(typeof name !== 'string' || !name) return 'error: name is required: a function, class, const, or Class.method';
  if(typeof text !== 'string' || !text.trim()) return 'error: text is required: the whole new declaration';
  if(!/\.[cm]?js$/.test(path)) return `error: ${path}: replace_declaration reads .js, .mjs and .cjs only; use edit_file`;
  if(fileMode(full) !== S_IFREG) return `error: ${path} not found`;
  if(!parser) return 'error: no JavaScript parser (qjs-modules is not installed); use edit_file';

  const content = loadFile(full);
  let all;

  try {
    all = declarationsOf(parse(content));
  } catch(e) {
    return `error: ${path} does not parse (${e.message}); use edit_file`;
  }

  const hits = all.filter(d => d.name === name);

  if(!hits.length) return `error: ${path} declares no "${name}". It has: ${all.map(d => d.name).join(', ') || '(nothing)'}`;
  if(hits.length > 1) return `error: "${name}" is declared ${hits.length} times in ${path} (lines ${hits.map(d => lineOf(content, d.start)).join(', ')}); use edit_file`;
  if(hits[0].shared) return `error: "${name}" shares its statement with other names; use edit_file`;

  const { start, end } = hits[0];
  const from = /^\s*\/[/*]/.test(text) ? commentStart(content, start) : start;
  const lineStart = content.lastIndexOf('\n', from - 1) + 1;
  const before = content.slice(lineStart, from);
  const indent = /^\s*$/.test(before) ? before : '';

  let body = text.replace(/^\n+|\s+$/g, '');
  if(indent && !/^[ \t]/.test(body) && !body.includes('`')) body = body.split('\n').map(l => l && indent + l).join('\n');
  else if(indent && !/^[ \t]/.test(body)) body = indent + body;

  const cut = indent ? lineStart : from;
  const after = content.slice(0, cut) + body + content.slice(end);

  try {
    parse(after);
  } catch(e) {
    return `error: with this text ${path} would not parse (${e.message}); nothing was changed`;
  }

  return { full, content, after, start: cut, old: content.slice(cut, end), text: body };
}

export function replaceDeclaration(args, root) {
  const plan = planDeclaration(args, root);
  if(typeof plan === 'string') return plan;

  const { path, name } = args;
  if(plan.after === plan.content) return `error: ${name} already reads like that; nothing was changed`;
  if(!writeFile(plan.full, plan.after)) return `error: cannot write ${path}`;
  forgetReads(plan.full);

  const count = s => s.split('\n').length;

  return `replaced ${name} in ${path}: ${count(plan.old)} line(s) by ${count(plan.text)}\n${snippet(plan.after, lineOf(plan.content, plan.start), count(plan.text))}`;
}
