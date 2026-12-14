#!/usr/bin/env bun
/**
 * tools/extract-js.js
 * Rank functions/classes by *net* migration leverage (line reduction)
 * under a friction budget, evaluate closure-to-arg vs closure-to-state,
 * and generate migration scripts using move-function.js.
 *
 * Usage:
 *   bun tools/extract-js.js <file.js> [options]
 *
 * Options:
 *   --all                Show all declarations (no curation)
 *   --top-only           Only ast.body declarations
 *   --depth=N            Max nesting depth when scanning nested (default 2)
 *   --parent=NAME        Only nested declarations inside this parent
 *   --min=N / --max=N    Line span filter
 *   --grep=PATTERN       Name filter (substring or /regex/flags)
 *   --kind=fn|class      Only functions or classes
 *   --sort=net|lines|hardness|score|name
 *   --code               Print source for shown entries
 *   --json               Print JSON array
 *   --out=FILE           Write extracted code for shown entries
 *   --plan[=PCT]         Plan migration up to PCT% of extractable lines (default: first threshold, e.g. 25)
 *   --plan-out=FILE      Write generated move-function.js script to FILE
 *   --mover=PATH         Path to move-function.js in generated script (default: ./move-function.js)
 *   --no-color           Disable ANSI colors
 *   --thresholds=25,50,75
 */

import fs from 'fs';
import path from 'path';
import { parse } from '../../plot-cv/lib/meriyah.js';

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
let file = null;
let showAll = false;
let includeNested = true;
let maxDepth = 2;
let parentFilter = null;
let minLines = 0;
let maxLines = Infinity;
let grep = null;
let kind = null;
let sortBy = 'net';
let showCode = false;
let asJson = false;
let outFile = null;
let planPct = null;
let planOutFile = null;
let moverScript = './tools/move-function.js';
let useColor = process.stdout.isTTY !== false;
let thresholds = [25, 50, 75];

for (const a of argv) {
  if (a === '--all') showAll = true;
  else if (a === '--top-only') includeNested = false;
  else if (a === '--nested') includeNested = true;
  else if (a.startsWith('--depth=')) { maxDepth = parseInt(a.slice(8), 10); includeNested = true; }
  else if (a.startsWith('--parent=')) { parentFilter = a.slice(9); includeNested = true; }
  else if (a.startsWith('--min=')) minLines = parseInt(a.slice(6), 10);
  else if (a.startsWith('--max=')) maxLines = parseInt(a.slice(6), 10);
  else if (a.startsWith('--grep=')) grep = a.slice(7);
  else if (a.startsWith('--kind=')) kind = a.slice(7);
  else if (a.startsWith('--sort=')) sortBy = a.slice(7);
  else if (a.startsWith('--out=')) outFile = a.slice(6);
  else if (a === '--plan') planPct = thresholds[0] ?? 25;
  else if (a.startsWith('--plan=')) planPct = parseFloat(a.slice(7));
  else if (a.startsWith('--plan-out=')) { planOutFile = a.slice(11); if (planPct === null) planPct = thresholds[0] ?? 25; }
  else if (a.startsWith('--mover=')) moverScript = a.slice(8);
  else if (a.startsWith('--thresholds=')) thresholds = a.slice(13).split(',').map(Number).filter(Boolean);
  else if (a === '--code') showCode = true;
  else if (a === '--json') asJson = true;
  else if (a === '--no-color') useColor = false;
  else if (!a.startsWith('--') && !file) file = a;
}

if (!file) {
  console.error('Usage: extract-js.js <file.js> [--all] [--top-only] [--depth=N] [--parent=NAME] [--min=N] [--max=N] [--grep=PAT] [--kind=fn|class] [--sort=net|lines|hardness|score|name] [--code] [--json] [--out=FILE] [--plan[=PCT]] [--plan-out=FILE] [--mover=PATH] [--no-color] [--thresholds=25,50,75]');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------
const c = (code) => (s) => useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s);
const green  = c('32');
const yellow = c('33');
const red    = c('31');
const cyan   = c('36');
const dim    = c('2');
const bold   = c('1');

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------
const source = fs.readFileSync(file, 'utf8');
const totalLines = source.split('\n').length;

let ast;
try {
  ast = parse(source, {
    sourceType: 'module', module: true, next: true, ranges: true, loc: true,
  });
} catch (err) {
  console.error(`Parse error in ${file}: ${err.message}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Host globals
// ---------------------------------------------------------------------------
const HOST_GLOBALS = new Set([
  'console','process','globalThis','global','Math','JSON','Object','Array','String',
  'Number','Boolean','Symbol','BigInt','Date','RegExp','Error','TypeError','RangeError',
  'SyntaxError','ReferenceError','Promise','Set','Map','WeakSet','WeakMap','WeakRef',
  'Buffer','ArrayBuffer','DataView','Int8Array','Uint8Array','Int16Array','Uint16Array',
  'Int32Array','Uint32Array','Float32Array','Float64Array','BigInt64Array','BigUint64Array',
  'setTimeout','clearTimeout','setInterval','clearInterval','setImmediate','clearImmediate',
  'queueMicrotask','structuredClone','require','module','exports','__dirname','__filename',
  'undefined','NaN','Infinity','parseInt','parseFloat','isNaN','isFinite','encodeURI',
  'decodeURI','encodeURIComponent','decodeURIComponent','eval','Function','Reflect','Proxy',
  'Intl','Bun','Deno','fetch','Request','Response','Headers','URL','URLSearchParams',
  'TextEncoder','TextDecoder','AbortController','AbortSignal','ReadableStream',
  'WritableStream','TransformStream','Blob','File','FormData','atob','btoa','crypto',
  'performance','arguments','this','super','util','fs','deep','std',
]);

// ---------------------------------------------------------------------------
// Line helpers
// ---------------------------------------------------------------------------
function lineOf(offset) {
  let n = 1;
  for (let i = 0; i < offset && i < source.length; i++) if (source[i] === '\n') n++;
  return n;
}

function nodeSpan(node) {
  const startLine = node.loc?.start?.line ?? lineOf(node.start);
  const endLine = node.loc?.end?.line ?? lineOf(node.end);
  return { startLine, endLine, span: endLine - startLine + 1 };
}

function matchesGrep(name) {
  if (!grep) return true;
  if (grep.startsWith('/') && grep.lastIndexOf('/') > 0) {
    const last = grep.lastIndexOf('/');
    return new RegExp(grep.slice(1, last), grep.slice(last + 1)).test(name);
  }
  return name.includes(grep);
}

// ---------------------------------------------------------------------------
// AST walking
// ---------------------------------------------------------------------------
function walkAst(node, visit, parent = null, key = null) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const n of node) walkAst(n, visit, parent, key); return; }
  if (typeof node.type === 'string') visit(node, parent, key);
  for (const k of Object.keys(node)) {
    if (['start','end','range','loc','type'].includes(k)) continue;
    walkAst(node[k], visit, node, k);
  }
}

function collectPatternNames(pat, out = new Set()) {
  walkAst(pat, n => { if (n.type === 'Identifier') out.add(n.name); });
  return out;
}

function isReferencePosition(node, parent, key) {
  if (!parent) return true;
  if ((parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') &&
      key === 'property' && !parent.computed) return false;
  if ((parent.type === 'Property' || parent.type === 'MethodDefinition' ||
       parent.type === 'PropertyDefinition') && key === 'key' && !parent.computed) return false;
  if (parent.type === 'LabeledStatement' && key === 'label') return false;
  if ((parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') &&
      key === 'label') return false;
  if (parent.type === 'VariableDeclarator' && key === 'id') return false;
  if ((parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' ||
       parent.type === 'ClassDeclaration' || parent.type === 'ClassExpression') &&
      key === 'id') return false;
  if ((parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' ||
       parent.type === 'ArrowFunctionExpression') && key === 'params') return false;
  if (parent.type === 'CatchClause' && key === 'param') return false;
  if (['ImportSpecifier','ImportDefaultSpecifier','ImportNamespaceSpecifier',
       'ImportDeclaration'].includes(parent.type)) return false;
  return true;
}

function isWritePosition(node, parent, key) {
  if (!parent) return false;
  if (parent.type === 'AssignmentExpression' && key === 'left') return true;
  if (parent.type === 'UpdateExpression' && key === 'argument') return true;
  if (parent.type === 'ForInStatement' && key === 'left') return true;
  if (parent.type === 'ForOfStatement' && key === 'left') return true;
  return false;
}

function collectIdentifierUsage(rootNode) {
  const refs = new Set();
  const writes = new Set();
  function walk(node, parent, key) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const i of node) walk(i, parent, key); return; }
    if (node.type === 'Identifier') {
      if (isReferencePosition(node, parent, key)) {
        refs.add(node.name);
        if (isWritePosition(node, parent, key)) writes.add(node.name);
      }
      return;
    }
    for (const k of Object.keys(node)) {
      if (['start','end','range','loc','type'].includes(k)) continue;
      walk(node[k], node, k);
    }
  }
  walk(rootNode, null, null);
  return { refs, writes };
}

function collectLocals(fnNode) {
  const locals = new Set();
  if (fnNode.id?.name) locals.add(fnNode.id.name);
  for (const p of fnNode.params || []) collectPatternNames(p, locals);

  walkAst(fnNode.body, (v) => {
    switch (v.type) {
      case 'VariableDeclarator': collectPatternNames(v.id, locals); break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        if (v.id?.name) locals.add(v.id.name);
        for (const p of v.params || []) collectPatternNames(p, locals);
        break;
      case 'ClassDeclaration':
      case 'ClassExpression':
        if (v.id?.name) locals.add(v.id.name);
        break;
      case 'CatchClause':
        if (v.param) collectPatternNames(v.param, locals);
        break;
    }
  });
  return locals;
}

// ---------------------------------------------------------------------------
// Declaration info
// ---------------------------------------------------------------------------
function declInfo(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'FunctionDeclaration' && node.id?.name) {
    return { name: node.id.name, kind: 'fn', node, async: !!node.async, generator: !!node.generator };
  }
  if (node.type === 'ClassDeclaration' && node.id?.name) {
    return { name: node.id.name, kind: 'class', node };
  }
  if (node.type === 'VariableDeclaration') {
    const out = [];
    for (const d of node.declarations) {
      if (!d.id || d.id.type !== 'Identifier' || !d.init) continue;
      if (d.init.type === 'FunctionExpression' || d.init.type === 'ArrowFunctionExpression') {
        out.push({ name: d.id.name, kind: 'fn', node: d.init, declNode: d, async: !!d.init.async, generator: !!d.init.generator });
      } else if (d.init.type === 'ClassExpression') {
        out.push({ name: d.id.name, kind: 'class', node: d.init, declNode: d });
      }
    }
    return out.length ? out : null;
  }
  if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration') {
    const inner = declInfo(node.declaration);
    if (!inner) return null;
    if (Array.isArray(inner)) return inner.map(i => ({ ...i, exported: true, wrapNode: node }));
    return { ...inner, exported: true, wrapNode: node };
  }
  if (node.type === 'ExpressionStatement' && node.expression?.type === 'AssignmentExpression') {
    const left = node.expression.left, right = node.expression.right;
    const name = left?.type === 'Identifier' ? left.name
      : (left?.type === 'MemberExpression' && left.property?.name ? left.property.name : null);
    if (!name) return null;
    if (right?.type === 'FunctionExpression' || right?.type === 'ArrowFunctionExpression') {
      return { name, kind: 'fn', node: right, wrapNode: node, async: !!right.async, generator: !!right.generator };
    }
    if (right?.type === 'ClassExpression') {
      return { name, kind: 'class', node: right, wrapNode: node };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Collect declarations with ancestors
// ---------------------------------------------------------------------------
const allItems = [];

function collectFromBody(body, depth, parentFn, ancestorFns) {
  if (!Array.isArray(body)) return;
  for (const stmt of body) {
    const infos = declInfo(stmt);
    const list = Array.isArray(infos) ? infos : (infos ? [infos] : []);

    for (const info of list) {
      const rangeNode = info.wrapNode ?? info.node;
      const loc = nodeSpan(rangeNode);
      allItems.push({
        ...info,
        depth,
        parent: parentFn?.id?.name ?? null,
        ancestorFns,
        start: rangeNode.start,
        end: rangeNode.end,
        startLine: loc.startLine,
        endLine: loc.endLine,
        span: loc.span,
      });

      if (includeNested && depth < maxDepth) {
        recurseInto(info.node, depth + 1, info.node, [...ancestorFns, info.node]);
      }
    }
  }
}

function recurseInto(node, nextDepth, parentFn, ancestorFns) {
  if (!node) return;
  if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression') {
    collectFromBody(node.body?.body ?? [], nextDepth, parentFn, ancestorFns);
    return;
  }
  if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
    for (const el of node.body?.body || []) {
      if (el.type === 'MethodDefinition' && el.value?.body) {
        collectFromBody(el.value.body.body || [], nextDepth, parentFn, ancestorFns);
      }
    }
  }
}

collectFromBody(ast.body, 0, null, []);

// ---------------------------------------------------------------------------
// Top-level bound names + import tracking + call-site index
// ---------------------------------------------------------------------------
const topLevelBound = new Set();
const topLevelDeclNodes = new Map();
const importLocalNames = new Set();

for (const stmt of ast.body) {
  if (stmt.type === 'ImportDeclaration') {
    for (const s of stmt.specifiers) if (s.local?.name) importLocalNames.add(s.local.name);
  } else if (stmt.type === 'VariableDeclaration') {
    for (const d of stmt.declarations) {
      const names = collectPatternNames(d.id);
      for (const n of names) { topLevelBound.add(n); topLevelDeclNodes.set(n, stmt); }
    }
  } else if ((stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') && stmt.id?.name) {
    topLevelBound.add(stmt.id.name);
    topLevelDeclNodes.set(stmt.id.name, stmt);
  } else if (stmt.type === 'ExpressionStatement' && stmt.expression?.type === 'AssignmentExpression') {
    const left = stmt.expression.left;
    if (left?.type === 'Identifier') { topLevelBound.add(left.name); topLevelDeclNodes.set(left.name, stmt); }
  }
}
for (const stmt of ast.body) {
  if (stmt.type === 'VariableDeclaration') {
    for (const d of stmt.declarations) {
      if (d.init?.type === 'CallExpression' && d.init.callee?.name === 'require' &&
          typeof d.init.arguments?.[0]?.value === 'string') {
        if (d.id?.type === 'Identifier') importLocalNames.add(d.id.name);
        else if (d.id?.type === 'ObjectPattern') {
          for (const p of d.id.properties || []) if (p.value?.type === 'Identifier') importLocalNames.add(p.value.name);
        }
      }
    }
  }
}

// Collect call sites of functions in the file
const callSitesByName = new Map(); // fnName -> Array<{ callNode, enclosingFn }>
{
  const fnStack = [];
  function walkCalls(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) walkCalls(n); return; }
    const isFn = node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression';
    if (isFn) fnStack.push(node);

    if (node.type === 'CallExpression') {
      const calleeName = node.callee?.type === 'Identifier'
        ? node.callee.name
        : (node.callee?.type === 'MemberExpression' && !node.callee.computed && node.callee.property?.type === 'Identifier'
            ? node.callee.property.name
            : null);
      if (calleeName) {
        if (!callSitesByName.has(calleeName)) callSitesByName.set(calleeName, []);
        callSitesByName.get(calleeName).push({
          callNode: node,
          enclosingFn: fnStack[fnStack.length - 1] ?? null,
        });
      }
    }

    for (const k of Object.keys(node)) {
      if (['start','end','range','loc','type'].includes(k)) continue;
      walkCalls(node[k]);
    }
    if (isFn) fnStack.pop();
  }
  walkCalls(ast);
}

// Collect all writes in the file per identifier to detect mutable state
const fileWrites = new Set();
walkAst(ast, (node, parent, key) => {
  if (node.type === 'Identifier' && isReferencePosition(node, parent, key) && isWritePosition(node, parent, key)) {
    fileWrites.add(node.name);
  }
});

function countNestedSpans(item) {
  const inside = allItems.filter(o => o !== item &&
    o.start >= item.start && o.end <= item.end &&
    o.depth > item.depth);
  const nestedLines = inside.reduce((s, o) => s + o.span, 0);
  return { nestedCount: inside.length, nestedLines };
}

// ---------------------------------------------------------------------------
// Dependency & closure lifting analysis
// ---------------------------------------------------------------------------
function analyzeDeps(item) {
  const node = item.node;
  const locals = collectLocals(node);
  const { refs, writes } = collectIdentifierUsage(node);

  const imports = new Set();
  const globals = new Set();
  const closures = new Map(); // name -> { ancestor, declNode, kind, mutatedInFn, mutatedInFile, inScopeAtCalls, strategy, reason }
  const topDeps = new Set();

  const calls = callSitesByName.get(item.name) ?? [];

  for (const name of refs) {
    if (locals.has(name)) continue;
    if (importLocalNames.has(name)) { imports.add(name); continue; }

    let closureHit = null;
    for (let i = item.ancestorFns.length - 1; i >= 0; i--) {
      const anc = item.ancestorFns[i];
      const ancParams = new Set();
      for (const p of anc.params || []) collectPatternNames(p, ancParams);
      if (ancParams.has(name)) {
        closureHit = { ancestor: anc, declNode: null, kind: 'param' };
        break;
      }

      const bodyStmts = anc.body?.body ?? [];
      for (const stmt of bodyStmts) {
        if (stmt.start <= item.node.start && stmt.end >= item.node.end) continue;
        if (stmt === item.node) continue;
        const bound = new Set();
        if (stmt.type === 'VariableDeclaration') for (const d of stmt.declarations) collectPatternNames(d.id, bound);
        else if ((stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') && stmt.id?.name) bound.add(stmt.id.name);
        if (bound.has(name)) {
          closureHit = { ancestor: anc, declNode: stmt, kind: stmt.type === 'VariableDeclaration' ? 'var' : 'decl' };
          break;
        }
      }
      if (closureHit) break;
    }

    if (closureHit) {
      const mutatedInFn = writes.has(name);
      const mutatedInFile = fileWrites.has(name);
      // Check if `name` is declared/bound in an ancestor enclosing the call sites
      const inScopeAtCalls = calls.length > 0 && calls.every(cs => {
        if (!cs.enclosingFn) return false;
        const csLocals = collectLocals(cs.enclosingFn);
        if (csLocals.has(name)) return true;
        // Walk outer scopes of call site
        let cur = cs.enclosingFn;
        while (cur) {
          if (cur === closureHit.ancestor) return true;
          const pIdx = item.ancestorFns.indexOf(cur);
          cur = pIdx > 0 ? item.ancestorFns[pIdx - 1] : null;
        }
        return false;
      });

      // Reasoning for arg vs state:
      // - Lifting to an argument makes sense when the variable is read-only
      //   (not mutated in the fn or elsewhere as shared mutable state), the function
      //   has few closures (<=2), and call sites in the file can supply it in scope.
      // - Lifting to state makes sense when mutated/shared or when call sites lack it
      //   in scope (or too many closures would clutter parameters).
      let strategy = 'arg';
      let reason = 'read-only closure available at call sites -> clean parameter';

      if (mutatedInFn || mutatedInFile) {
        strategy = 'state';
        reason = mutatedInFn
          ? 'mutated inside function -> needs shared state export'
          : 'mutated outside function -> shared mutable state across scopes';
      } else if (!inScopeAtCalls) {
        strategy = 'state';
        reason = calls.length === 0
          ? 'no local call sites with var in scope -> export as state'
          : 'not in scope at all call sites -> export as state';
      } else if (refs.size > 0 && item.kind === 'fn' && (item.node.params?.length ?? 0) >= 4) {
        strategy = 'state';
        reason = 'function already has many parameters -> export as state';
      }

      closures.set(name, {
        ...closureHit,
        mutatedInFn,
        mutatedInFile,
        inScopeAtCalls,
        strategy,
        reason,
      });
      continue;
    }

    if (HOST_GLOBALS.has(name)) { globals.add(name); continue; }
    if (topLevelBound.has(name)) { topDeps.add(name); continue; }

    globals.add(name);
  }

  return { imports, globals, closures, topDeps };
}

function duplicationCost(item, deps) {
  let cost = 0;
  cost += deps.imports.size * 1;
  for (const name of deps.topDeps) {
    const node = topLevelDeclNodes.get(name);
    if (node) cost += nodeSpan(node).span;
    else cost += 5;
  }
  let stateClosures = 0;
  for (const [, info] of deps.closures) {
    if (info.strategy === 'state') stateClosures++;
  }
  cost += stateClosures * 1;
  return cost;
}

// ---------------------------------------------------------------------------
// Enrich all items with deps + leverage + friction + lift strategy
// ---------------------------------------------------------------------------
const enriched = [];

for (const it of allItems) {
  if (parentFilter && it.parent !== parentFilter) continue;
  if (kind === 'fn' && it.kind !== 'fn') continue;
  if (kind === 'class' && it.kind !== 'class') continue;
  if (!matchesGrep(it.name)) continue;
  if (it.span < minLines || it.span > maxLines) continue;

  const deps = analyzeDeps(it);
  const { nestedCount, nestedLines } = countNestedSpans(it);
  const dupCost = duplicationCost(it, deps);

  const argClosures = [...deps.closures.entries()].filter(([, c]) => c.strategy === 'arg').map(([k]) => k);
  const stateClosures = [...deps.closures.entries()].filter(([, c]) => c.strategy === 'state').map(([k]) => k);
  const hasAnyMutation = [...deps.closures.values()].some(c => c.mutatedInFn || c.mutatedInFile);

  // Lifting 1 read-only closure to an argument that yields a pure function
  // (no state closures, no top-level/import coupling) is rated very cheap.
  const liftsToPureFn =
    deps.closures.size === 1 &&
    argClosures.length === 1 &&
    !hasAnyMutation &&
    deps.topDeps.size === 0 &&
    deps.imports.size === 0;

  const leverage = it.span;
  const net = leverage - dupCost;

  let closureFriction = 0;
  if (liftsToPureFn) {
    closureFriction = 1; // very cheap: 1 closure lifted to argument yields a pure fn
  } else {
    for (const [, info] of deps.closures) {
      if (info.strategy === 'arg') {
        closureFriction += info.mutatedInFn ? 6 : 2.5;
      } else {
        closureFriction += 5;
      }
    }
    if (deps.closures.size >= 3) {
      closureFriction += (deps.closures.size - 2) * 3; // many closures are harder
    }
  }

  const friction =
    closureFriction +
    deps.imports.size * 2 +
    deps.topDeps.size * 2 +
    deps.globals.size * 0.5 +
    (nestedCount > 0 ? 10 + nestedCount * 2 : 0);

  const score = net / (1 + friction / 10);

  // Tier eligibility:
  // Tier 0 (<=25%):
  //   - 0 closures (top<=2, imp<=2, span>=20, nest<=2), OR
  //   - liftsToPureFn (1 closure -> pure arg, span>=15, nest<=1)
  // Tier 1 (<=50%):
  //   - few closures (<=2, mostly arg or <=1 state), top<=5, imp<=4, span>=25
  // Tier 2 (<=75%): everything else
  let maxTier = 2;
  const fewClosures = deps.closures.size <= 2 && stateClosures.length <= 1;
  if (
    (deps.closures.size === 0 && deps.topDeps.size <= 2 && deps.imports.size <= 2 && it.span >= 20 && nestedCount <= 2) ||
    (liftsToPureFn && it.span >= 15 && nestedCount <= 1)
  ) {
    maxTier = 0;
  } else if (fewClosures && deps.topDeps.size <= 5 && deps.imports.size <= 4 && it.span >= 25) {
    maxTier = 1;
  }

  const liftSummary =
    deps.closures.size === 0
      ? 'none'
      : [
          ...argClosures.map(n => `${n}->arg`),
          ...stateClosures.map(n => `${n}->state`),
        ].join(', ');

  enriched.push({
    ...it,
    deps,
    nestedCount,
    nestedLines,
    dupCost,
    leverage,
    net,
    friction,
    score,
    maxTier,
    liftsToPureFn,
    argClosures,
    stateClosures,
    liftSummary,
    importCount: deps.imports.size,
    globalCount: deps.globals.size,
    closureCount: deps.closures.size,
    topDepCount: deps.topDeps.size,
  });
}

// ---------------------------------------------------------------------------
// Curation: greedy pick under tier friction budgets until thresholds
// ---------------------------------------------------------------------------
const totalExtractable = enriched.reduce((s, it) => s + it.span, 0);

let shown = enriched;
let itemTier = new Map();

if (!showAll && thresholds.length > 0 && totalExtractable > 0) {
  const targetLines = thresholds.map(t => totalExtractable * t / 100);
  const chosen = new Set();
  const chosenList = [];
  let covered = 0;

  const spanCoveredBy = (it) => {
    let s = it.span;
    for (const c of chosenList) {
      if (c !== it && c.start >= it.start && c.end <= it.end) s -= c.span;
      else if (it.start >= c.start && it.end <= c.end) s = 0;
    }
    return Math.max(0, s);
  };

  for (let ti = 0; ti < thresholds.length; ti++) {
    const target = targetLines[ti];
    const budgetTier = ti;
    let progressed = true;

    while (covered < target && progressed) {
      progressed = false;

      const candidates = enriched.filter(it => {
        if (chosen.has(it)) return false;
        if (it.maxTier > budgetTier) return false;
        for (const c of chosenList) {
          if (it.start >= c.start && it.end <= c.end) return false;
        }
        return true;
      });

      if (candidates.length === 0) break;

      candidates.sort((a, b) => {
        if (b.net !== a.net) return b.net - a.net;
        return a.friction - b.friction;
      });

      const pick = candidates[0];
      if (!pick || pick.net <= 0) break;

      chosen.add(pick);
      chosenList.push(pick);
      covered += spanCoveredBy(pick);
      itemTier.set(pick, ti);
      progressed = true;
    }
  }

  shown = chosenList;
  shown.sort((a, b) => {
    const ta = itemTier.get(a), tb = itemTier.get(b);
    if (ta !== tb) return ta - tb;
    return b.net - a.net;
  });
}

if (showAll || sortBy !== 'net') {
  shown = [...enriched];
  shown.sort((a, b) => {
    if (sortBy === 'name') return a.name.localeCompare(b.name);
    if (sortBy === 'lines') return b.span - a.span;
    if (sortBy === 'hardness') return a.friction - b.friction;
    if (sortBy === 'score') return b.score - a.score;
    return b.net - a.net;
  });
  let acc = 0;
  const newTier = new Map();
  for (const it of shown) {
    acc += it.span;
    const pct = 100 * acc / totalExtractable;
    let t = 0;
    while (t < thresholds.length && pct > thresholds[t]) t++;
    newTier.set(it, t);
  }
  itemTier = newTier;
}

// ---------------------------------------------------------------------------
// Migration plan generator (e.g. until 25%)
// ---------------------------------------------------------------------------
function buildMigrationPlan(targetPercent) {
  if (totalExtractable <= 0) return { items: [], coveredLines: 0, targetLines: 0, pct: 0 };
  const targetLines = (totalExtractable * targetPercent) / 100;

  // Rank all items by score/easy-first while preferring non-overlapping items
  const ranked = [...enriched].sort((a, b) => {
    if (a.maxTier !== b.maxTier) return a.maxTier - b.maxTier;
    if (a.friction !== b.friction) return a.friction - b.friction;
    return b.net - a.net;
  });

  const selected = [];
  let coveredLines = 0;

  for (const it of ranked) {
    if (coveredLines >= targetLines) break;
    if (it.net <= 0) continue;
    const overlapsChosen = selected.some(s =>
      (it.start >= s.start && it.end <= s.end) || (s.start >= it.start && s.end <= it.end)
    );
    if (overlapsChosen) continue;

    selected.push(it);
    coveredLines += it.span;
  }

  const lines = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `# Migration plan for ${file} up to ${targetPercent}% of extractable lines`,
    `# Target: ${Math.ceil(targetLines)} / ${totalExtractable} lines | Selected: ${selected.length} items (${coveredLines} lines, ${(100 * coveredLines / totalExtractable).toFixed(1)}%)`,
    '',
  ];

  for (const it of selected) {
    const args = ['qjsm', moverScript, JSON.stringify(file), JSON.stringify(it.name)];
    if (it.argClosures.length > 0) {
      args.push(`--lift-arg=${JSON.stringify(`${it.name}:${it.argClosures.join(',')}`)}`);
    }
    if (it.stateClosures.length > 0) {
      args.push(`--lift-state=${JSON.stringify(`${it.name}:${it.stateClosures.join(',')}`)}`);
    }
    args.push('--move');

    const notes = [];
    if (it.liftsToPureFn) notes.push(`pure via arg (${it.argClosures[0]})`);
    else if (it.closureCount > 0) notes.push(`closures: ${it.liftSummary}`);
    else notes.push('no closures');
    notes.push(`${it.span}L, fric=${it.friction.toFixed(1)}`);

    lines.push(`# ${it.name} (${notes.join(' | ')})`);
    for (const [cName, cInfo] of it.deps.closures) {
      lines.push(`#   - ${cName}: ${cInfo.strategy} (${cInfo.reason})`);
    }
    lines.push(args.join(' '));
    lines.push('');
  }

  return {
    items: selected,
    coveredLines,
    targetLines,
    pct: (100 * coveredLines) / totalExtractable,
    script: lines.join('\n'),
  };
}

// ---------------------------------------------------------------------------
// JSON output
// ---------------------------------------------------------------------------
if (asJson) {
  console.log(JSON.stringify(shown.map(it => ({
    name: it.name,
    kind: it.kind,
    depth: it.depth,
    parent: it.parent,
    span: it.span,
    startLine: it.startLine,
    endLine: it.endLine,
    leverage: it.leverage,
    dupCost: it.dupCost,
    net: it.net,
    friction: Number(it.friction.toFixed(2)),
    score: Number(it.score.toFixed(2)),
    tier: itemTier.get(it),
    liftsToPureFn: it.liftsToPureFn,
    argClosures: it.argClosures,
    stateClosures: it.stateClosures,
    closureDetails: Object.fromEntries([...it.deps.closures.entries()].map(([k, v]) => [k, {
      strategy: v.strategy,
      mutatedInFn: v.mutatedInFn,
      mutatedInFile: v.mutatedInFile,
      inScopeAtCalls: v.inScopeAtCalls,
      reason: v.reason,
    }])),
    imports: [...it.deps.imports],
    globals: [...it.deps.globals],
    closures: [...it.deps.closures.keys()],
    topDeps: [...it.deps.topDeps],
    nestedCount: it.nestedCount,
  })), null, 2));
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Plan output
// ---------------------------------------------------------------------------
if (planPct !== null) {
  const plan = buildMigrationPlan(planPct);
  if (planOutFile) {
    fs.writeFileSync(planOutFile, plan.script, 'utf8');
    fs.chmodSync(planOutFile, 0o755);
    console.log(`\n${bold('Migration plan written to:')} ${planOutFile}`);
    console.log(`Target: ${planPct}% (${Math.ceil(plan.targetLines)}L) | Planned: ${plan.items.length} items (${plan.coveredLines}L / ${plan.pct.toFixed(1)}%)\n`);
  }
  console.log(plan.script);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Print table
// ---------------------------------------------------------------------------
console.log(`\n${bold('File:')} ${path.basename(file)}  ${dim(`(${totalLines} lines)`)}`);
console.log(`${bold('Declarations:')} ${allItems.length}  ${bold('Extractable:')} ${enriched.length}  ${bold('Total extractable lines:')} ${totalExtractable}`);
if (!showAll) {
  const shownLines = shown.reduce((s, it) => s + it.span, 0);
  console.log(`${bold('Shown:')} ${shown.length} (${(100 * shownLines / totalExtractable).toFixed(1)}% of extractable)`);
  console.log(dim(`Tiers: `) + green(`≤${thresholds[0]}% easy`) + dim(' → ') + yellow(`${thresholds[0]}–${thresholds[1] ?? ''}% medium`) + dim(' → ') + red(`${thresholds[1] ?? ''}–${thresholds[2] ?? ''}% hard`));
}
console.log('');

const nameW = Math.max(6, ...shown.map(it => it.name.length), 4);
const liftW = Math.max(10, ...shown.map(it => it.liftSummary.length));
const header =
  `${'#'.padStart(3)}  ` +
  `${'tier'.padStart(4)}  ` +
  `${'lines'.padStart(6)}  ` +
  `${'net'.padStart(6)}  ` +
  `${'fric'.padStart(5)}  ` +
  `${'imp'.padStart(3)}  ` +
  `${'clo'.padStart(3)}  ` +
  `${'top'.padStart(3)}  ` +
  `${'nest'.padStart(4)}  ` +
  `${'range'.padStart(11)}  ` +
  `${'name'.padEnd(nameW)}  ` +
  `${'closure lift'.padEnd(liftW)}`;
console.log(bold(header));
console.log(dim('-'.repeat(header.length)));

let idx = 1;
for (const it of shown) {
  const tier = itemTier.get(it) ?? 2;
  const color = tier === 0 ? green : tier === 1 ? yellow : red;
  const range = `${it.startLine}-${it.endLine}`;
  const tierLabel = tier === 0 ? 'T0' : tier === 1 ? 'T1' : 'T2';
  const pureTag = it.liftsToPureFn ? cyan(' [pure-arg]') : '';

  const row =
    `${String(idx++).padStart(3)}  ` +
    `${tierLabel.padStart(4)}  ` +
    `${String(it.span).padStart(6)}  ` +
    `${String(it.net).padStart(6)}  ` +
    `${String(it.friction.toFixed(1)).padStart(5)}  ` +
    `${String(it.importCount).padStart(3)}  ` +
    `${String(it.closureCount).padStart(3)}  ` +
    `${String(it.topDepCount).padStart(3)}  ` +
    `${String(it.nestedCount).padStart(4)}  ` +
    `${range.padStart(11)}  ` +
    `${it.name.padEnd(nameW)}  ` +
    `${it.liftSummary.padEnd(liftW)}`;
  console.log(color(row) + pureTag);
}

if (!showAll) {
  const t = { 0: 0, 1: 0, 2: 0 };
  for (const it of shown) t[itemTier.get(it) ?? 2] += it.span;
  console.log('');
  console.log(
    `${green(`● T0: ${shown.filter(i => itemTier.get(i) === 0).length} items / ${t[0]}L`)}  ` +
    `${yellow(`● T1: ${shown.filter(i => itemTier.get(i) === 1).length} items / ${t[1]}L`)}  ` +
    `${red(`● T2: ${shown.filter(i => itemTier.get(i) === 2).length} items / ${t[2]}L`)}`
  );
}

if (showCode) {
  console.log(`\n${bold('=== CODE ===')}\n`);
  for (const it of shown) {
    const tier = itemTier.get(it) ?? 2;
    const color = tier === 0 ? green : tier === 1 ? yellow : red;
    console.log(color(`// ===== ${it.kind} ${it.name} (${it.span}L, net=${it.net}, fric=${it.friction.toFixed(1)}, tier=${tier}) =====`));
    console.log(source.slice(it.start, it.end));
    console.log('');
  }
}

if (outFile) {
  const parts = [];
  for (const it of shown) {
    parts.push(`// ===== ${it.kind} ${it.name} (${it.span} lines) =====`);
    parts.push(source.slice(it.start, it.end));
    parts.push('');
  }
  fs.writeFileSync(outFile, parts.join('\n'), 'utf8');
  console.log(`\nWrote ${shown.length} blocks to ${outFile}`);
}
