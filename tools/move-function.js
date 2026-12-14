#!/usr/bin/env bun
/**
 * move-function.js
 * Extract / move top-level OR nested functions (and classes) plus dependency
 * closures into lib/<domain>/<module>.js files.
 *
 * Supports per-function combinations of:
 *   - "lifting to argument" (`arg`): adds closure var(s) as parameter(s) to the
 *     moved function and appends argument(s) at call sites in the source file.
 *   - "lifting to state export" (`state`): promotes closure variable declaration(s)
 *     to module scope (`export const/let ...`), removes them from the enclosing
 *     scope, and imports them back into the source file.
 *
 * Also migrates leading comments attached to moved functions/classes (skipping
 * the "// --- Moved from ... ---" header when such a comment is present) and
 * merges imports cleanly at the top of existing destination files.
 *
 * Usage:
 *   bun move-function.js <source.js> <fn1> [fn2 ...] [options]
 *
 * Options:
 *   --move                Remove moved declarations from source
 *   --dry                 Print plan + generated code, no writes
 *   --force               Allow low-confidence destination
 *   --thresh=N            Min classification score (default 20)
 *   --no-deps             Skip top-level dependency closure
 *   --keep-outer          Do not lift closure vars (just report)
 *   --no-promote-closure  Disable automatic closure lifting
 *   --lift-arg=SPEC       Force arg lifting: "fn:a,b" or "a,b" (repeatable)
 *   --lift-state=SPEC     Force state export lifting: "fn:a,b" or "a,b" (repeatable)
 *   --shared-state=FILE   Put promoted state vars into this file
 */

import fs from "fs";
import path from "path";
import { parse } from "../../plot-cv/lib/meriyah.js";

const deep = process.argv0.startsWith("qjsm") ? await import("deep") : await import("../../qjs-modules/lib/deep.js");

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const positional = [];
let doMove = false;
let dryRun = false;
let force = false;
let noDeps = false;
let keepOuter = false;
let promoteClosure = true;
let sharedStateFile = null;
let threshold = 20;

// Map<fnName | '*', Set<varName>>
const forcedArgVars = new Map();
const forcedStateVars = new Map();

function addSpec(map, raw) {
  for(const part of raw
    .split(",")
    .map(s => s.trim())
    .filter(Boolean)) {
    const colon = part.indexOf(":");
    if(colon > 0) {
      const fnKey = part.slice(0, colon).trim();
      const vars = part
        .slice(colon + 1)
        .split(/[;|]/)
        .map(s => s.trim())
        .filter(Boolean);
      if(!map.has(fnKey)) map.set(fnKey, new Set());
      for(const v of vars) map.get(fnKey).add(v);
    } else {
      if(!map.has("*")) map.set("*", new Set());
      map.get("*").add(part);
    }
  }
}

for(const a of argv) {
  if(a === "--move") doMove = true;
  else if(a === "--dry") dryRun = true;
  else if(a === "--force") force = true;
  else if(a === "--no-deps") noDeps = true;
  else if(a === "--keep-outer") keepOuter = true;
  else if(a === "--no-promote-closure") promoteClosure = false;
  else if(a.startsWith("--lift-arg=")) addSpec(forcedArgVars, a.slice(11));
  else if(a.startsWith("--lift-state=")) addSpec(forcedStateVars, a.slice(13));
  else if(a.startsWith("--shared-state=")) sharedStateFile = a.slice(15);
  else if(a.startsWith("--thresh=")) threshold = parseInt(a.slice(9), 10);
  else positional.push(a);
}

const sourceFile = positional[0];
const funcNames = positional.slice(1);

if(!sourceFile || funcNames.length === 0) {
  console.error(
    "Usage: move-function.js <source.js> <fn1> [fn2 ...] [--move] [--dry] [--force] [--thresh=N] [--no-deps] [--keep-outer] [--no-promote-closure] [--lift-arg=fn:x,y] [--lift-state=fn:z] [--shared-state=FILE]",
  );
  process.exit(1);
}

function getForcedStrategy(fnName, varName) {
  if(forcedArgVars.get(fnName)?.has(varName) || forcedArgVars.get("*")?.has(varName)) return "arg";
  if(forcedStateVars.get(fnName)?.has(varName) || forcedStateVars.get("*")?.has(varName)) return "state";
  return null;
}

// ---------------------------------------------------------------------------
// Globals & lib index
// ---------------------------------------------------------------------------
const GLOBALS = new Set([
  "console",
  "process",
  "globalThis",
  "global",
  "Math",
  "JSON",
  "Object",
  "Array",
  "String",
  "Number",
  "Boolean",
  "Symbol",
  "BigInt",
  "Date",
  "RegExp",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
  "Promise",
  "Set",
  "Map",
  "WeakSet",
  "WeakMap",
  "WeakRef",
  "FinalizationRegistry",
  "Buffer",
  "ArrayBuffer",
  "SharedArrayBuffer",
  "DataView",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "setImmediate",
  "clearImmediate",
  "queueMicrotask",
  "structuredClone",
  "require",
  "module",
  "exports",
  "__dirname",
  "__filename",
  "undefined",
  "NaN",
  "Infinity",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURI",
  "decodeURI",
  "encodeURIComponent",
  "decodeURIComponent",
  "escape",
  "unescape",
  "eval",
  "Function",
  "Reflect",
  "Proxy",
  "Intl",
  "Bun",
  "Deno",
  "window",
  "document",
  "navigator",
  "fetch",
  "Request",
  "Response",
  "Headers",
  "URL",
  "URLSearchParams",
  "TextEncoder",
  "TextDecoder",
  "AbortController",
  "AbortSignal",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "Blob",
  "File",
  "FormData",
  "atob",
  "btoa",
  "crypto",
  "performance",
  "arguments",
  "this",
  "super",
  "util",
  "fs",
  "deep",
  "std",
]);

const STOPWORDS = new Set([
  "get",
  "set",
  "run",
  "do",
  "make",
  "new",
  "is",
  "has",
  "to",
  "from",
  "of",
  "the",
  "and",
  "for",
  "with",
  "into",
  "out",
  "on",
  "in",
  "by",
  "js",
  "id",
  "data",
  "value",
  "node",
  "item",
  "items",
  "list",
  "map",
  "obj",
  "object",
  "array",
  "str",
  "fn",
  "func",
]);

function tokenize(str) {
  if(!str) return [];
  return str
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_\-./]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter(w => w.length > 1 && !STOPWORDS.has(w));
}

function walkJs(dir, out = []) {
  if(!fs.existsSync(dir)) return out;
  for(const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if(e.isDirectory()) walkJs(p, out);
    else if(e.name.endsWith(".js")) out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// AST helpers
// ---------------------------------------------------------------------------
function collectPatternNames(pat, out = new Set()) {
  if(!pat || typeof pat !== "object") return out;
  deep.forEach(pat, v => {
    if(v && v.type === "Identifier") out.add(v.name);
  });
  return out;
}

function isReferencePosition(node, parent, key) {
  if(!parent) return true;
  if((parent.type === "MemberExpression" || parent.type === "OptionalMemberExpression") && key === "property" && !parent.computed) return false;
  if((parent.type === "Property" || parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") && key === "key" && !parent.computed) return false;
  if(parent.type === "LabeledStatement" && key === "label") return false;
  if((parent.type === "BreakStatement" || parent.type === "ContinueStatement") && key === "label") return false;
  if(parent.type === "VariableDeclarator" && key === "id") return false;
  if((parent.type === "FunctionDeclaration" || parent.type === "FunctionExpression" || parent.type === "ClassDeclaration" || parent.type === "ClassExpression") && key === "id") return false;
  if((parent.type === "FunctionDeclaration" || parent.type === "FunctionExpression" || parent.type === "ArrowFunctionExpression") && key === "params") return false;
  if(parent.type === "CatchClause" && key === "param") return false;
  if(["ImportSpecifier", "ImportDefaultSpecifier", "ImportNamespaceSpecifier", "ImportDeclaration"].includes(parent.type)) return false;
  return true;
}

function isWritePosition(node, parent, key) {
  if(!parent) return false;
  if(parent.type === "AssignmentExpression" && key === "left") return true;
  if(parent.type === "UpdateExpression" && key === "argument") return true;
  if(parent.type === "ForInStatement" && key === "left") return true;
  if(parent.type === "ForOfStatement" && key === "left") return true;
  return false;
}

function collectIdentifierUsage(rootNode) {
  const refs = new Set();
  const writes = new Set();
  function walk(node, parent, key) {
    if(!node || typeof node !== "object") return;
    if(Array.isArray(node)) {
      for(const i of node) walk(i, parent, key);
      return;
    }
    if(node.type === "Identifier") {
      if(isReferencePosition(node, parent, key)) {
        refs.add(node.name);
        if(isWritePosition(node, parent, key)) writes.add(node.name);
      }
      return;
    }
    for(const k of Object.keys(node)) {
      if(["start", "end", "range", "loc", "type"].includes(k)) continue;
      walk(node[k], node, k);
    }
  }
  walk(rootNode, null, null);
  return { refs, writes };
}

function collectLocals(fnNode) {
  const locals = new Set();
  if(fnNode.id?.name) locals.add(fnNode.id.name);
  if(fnNode.params) for(const p of fnNode.params) collectPatternNames(p, locals);
  deep.forEach(fnNode.body, v => {
    if(!v || typeof v !== "object") return;
    switch (v.type) {
      case "VariableDeclarator":
        collectPatternNames(v.id, locals);
        break;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        if(v.id?.name) locals.add(v.id.name);
        for(const p of v.params || []) collectPatternNames(p, locals);
        break;
      case "ClassDeclaration":
      case "ClassExpression":
        if(v.id?.name) locals.add(v.id.name);
        break;
      case "CatchClause":
        if(v.param) collectPatternNames(v.param, locals);
        break;
    }
  });
  return locals;
}

function getTopLevelBoundNames(node) {
  const bound = new Set();
  if(!node) return bound;
  switch (node.type) {
    case "VariableDeclaration":
      for(const d of node.declarations) collectPatternNames(d.id, bound);
      break;
    case "FunctionDeclaration":
    case "ClassDeclaration":
      if(node.id?.name) bound.add(node.id.name);
      break;
    case "ImportDeclaration":
      for(const s of node.specifiers) if(s.local?.name) bound.add(s.local.name);
      break;
  }
  return bound;
}

// ---------------------------------------------------------------------------
// Index lib/
// ---------------------------------------------------------------------------
function extractExportsAndImports(file) {
  let ast;
  try {
    ast = parse(fs.readFileSync(file, "utf8"), {
      sourceType: "module",
      module: true,
      next: true,
      ranges: true,
    });
  } catch {
    return { names: [], imports: [] };
  }

  const names = new Set();
  const imports = new Set();
  deep.forEach(ast.body, n => {
    if(!n || typeof n !== "object") return;
    if(n.type === "ImportDeclaration" && n.source?.value) imports.add(n.source.value);
    if(n.type === "CallExpression" && n.callee?.name === "require" && typeof n.arguments?.[0]?.value === "string") imports.add(n.arguments[0].value);
    if(n.type === "ExportNamedDeclaration" && n.declaration) {
      const d = n.declaration;
      if(d.id?.name) names.add(d.id.name);
      for(const dec of d.declarations || []) if(dec.id?.type === "Identifier") names.add(dec.id.name);
    }
    if(n.type === "ExportDefaultDeclaration" && n.declaration?.id?.name) names.add(n.declaration.id.name);
    if(n.type === "ExpressionStatement" && n.expression?.type === "AssignmentExpression") {
      const left = n.expression.left,
        right = n.expression.right;
      if(left?.object?.name === "module" && left.property?.name === "exports") {
        if(right?.type === "ObjectExpression")
          for(const p of right.properties)
            if(p.key?.name) names.add(p.key.name);
            else if(right?.id?.name) names.add(right.id.name);
      } else if(left?.object?.name === "exports" && left.property?.name) names.add(left.property.name);
    }
    if(n.type === "FunctionDeclaration" && n.id?.name) names.add(n.id.name);
  });
  return { names: [...names], imports: [...imports] };
}

const LIB_ROOT = "lib";
const libFiles = walkJs(LIB_ROOT);
const libIndex = libFiles.map(file => {
  const rel = file.replace(/^lib\//, "").replace(/\.js$/, "");
  const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
  const base = rel.split("/").pop();
  const { names, imports } = extractExportsAndImports(file);
  return {
    file,
    rel,
    dir,
    base,
    names,
    imports,
    dirTokens: new Set(tokenize(dir.split("/").join(" "))),
    fileTokens: new Set(tokenize(base)),
    exportTokens: new Set(names.flatMap(tokenize)),
  };
});

// ---------------------------------------------------------------------------
// Parse source
// ---------------------------------------------------------------------------
const source = fs.readFileSync(sourceFile, "utf8");
const ast = parse(source, {
  sourceType: "module",
  module: true,
  next: true,
  ranges: true,
  loc: true,
});

// ---------------------------------------------------------------------------
// Leading comment extraction for declarations
// ---------------------------------------------------------------------------
function isSectionDividerComment(lineText) {
  const trimmed = lineText.trim();
  // Ignore pure divider bars like // ----- or // ===== or // --- Section ---
  return /^\/\/\s*[-=]{3,}/.test(trimmed);
}

/**
 * Find the start offset (and text) of any leading comment attached to `nodeStart`.
 * Handles JSDoc / multi-line `/* ... * /` comments and contiguous `// ...` lines
 * immediately above the declaration (with at most 0 blank lines between).
 */
function extractLeadingComment(text, nodeStart) {
  // Find start of the line where nodeStart resides
  const lineStart = text.lastIndexOf("\n", nodeStart - 1) + 1;
  const indentPrefix = text.slice(lineStart, nodeStart);
  if(indentPrefix.trim().length > 0) {
    // Another token precedes nodeStart on the same line
    return { start: nodeStart, text: "", hasComment: false };
  }

  let cursor = lineStart;
  let commentStart = lineStart;
  let foundAny = false;

  while(cursor > 0) {
    const prevLineEnd = cursor - 1; // points to '\n'
    const prevLineStart = text.lastIndexOf("\n", prevLineEnd - 1) + 1;
    const rawLine = text.slice(prevLineStart, prevLineEnd);
    const trimmed = rawLine.trim();

    if(trimmed === "") {
      break;
    }

    if(trimmed.startsWith("//")) {
      if(isSectionDividerComment(trimmed)) break;
      commentStart = prevLineStart;
      cursor = prevLineStart;
      foundAny = true;
      continue;
    }

    if(trimmed.endsWith("*/")) {
      const openIdx = text.lastIndexOf("/*", prevLineEnd);
      if(openIdx < 0) break;
      const openLineStart = text.lastIndexOf("\n", openIdx - 1) + 1;
      const beforeOpen = text.slice(openLineStart, openIdx);
      if(beforeOpen.trim().length > 0) break;
      commentStart = openLineStart;
      cursor = openLineStart;
      foundAny = true;
      // Only attach one block comment directly above the declaration
      break;
    }

    break;
  }

  if(!foundAny) {
    return { start: nodeStart, text: "", hasComment: false };
  }

  const rawBlock = text.slice(commentStart, lineStart);
  // Dedent common leading whitespace so nested function comments align cleanly at module level
  const rawLines = rawBlock.split("\n");
  const nonEmpty = rawLines.filter(l => l.trim().length > 0);
  const minIndent = nonEmpty.reduce((min, l) => {
    const m = l.match(/^[ \t]*/)[0].length;
    return Math.min(min, m);
  }, Infinity);
  const dedented = Number.isFinite(minIndent) && minIndent > 0 ? rawLines.map(l => l.slice(Math.min(minIndent, l.length))).join("\n") : rawBlock;

  return {
    start: commentStart,
    text: dedented.trimEnd(),
    hasComment: dedented.trim().length > 0,
  };
}

// ---------------------------------------------------------------------------
// Index all declarations + call sites + file writes
// ---------------------------------------------------------------------------
const allDecls = new Map();

function registerDeclaration(node, wrapNode, kind, parentFn, ancestorFns) {
  if(!node || typeof node !== "object") return;
  if((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id?.name) {
    allDecls.set(node.id.name, { node, wrapNode, kind: node.type === "ClassDeclaration" ? "class" : "fn", parentFn, ancestorFns, depth: ancestorFns.length });
  } else if(node.type === "VariableDeclaration") {
    for(const d of node.declarations) {
      if(!d.id || d.id.type !== "Identifier" || !d.init) continue;
      if(d.init.type === "FunctionExpression" || d.init.type === "ArrowFunctionExpression") {
        allDecls.set(d.id.name, { node: d.init, wrapNode: node, kind: "fn", parentFn, ancestorFns, depth: ancestorFns.length });
      } else if(d.init.type === "ClassExpression") {
        allDecls.set(d.id.name, { node: d.init, wrapNode: node, kind: "class", parentFn, ancestorFns, depth: ancestorFns.length });
      }
    }
  }
}

function walkBodyForDecls(body, parentFn, ancestorFns) {
  if(!Array.isArray(body)) return;
  for(const stmt of body) {
    let inner = stmt,
      wrapNode = stmt;
    if(stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration") inner = stmt.declaration;

    if(inner) registerDeclaration(inner, wrapNode, null, parentFn, ancestorFns);

    if(inner?.type === "FunctionDeclaration" && inner.body) {
      walkBodyForDecls(inner.body.body, inner, [...ancestorFns, inner]);
    } else if(inner?.type === "VariableDeclaration") {
      for(const d of inner.declarations) {
        const init = d.init;
        if(!init) continue;
        if((init.type === "FunctionExpression" || init.type === "ArrowFunctionExpression") && init.body) {
          walkBodyForDecls(init.body.body, init, [...ancestorFns, init]);
        } else if(init.type === "ClassExpression" && init.body) {
          for(const el of init.body.body || []) if(el.type === "MethodDefinition" && el.value?.body) walkBodyForDecls(el.value.body.body, el.value, [...ancestorFns, el.value]);
        }
      }
    } else if(inner?.type === "ClassDeclaration" && inner.body) {
      for(const el of inner.body.body || []) if(el.type === "MethodDefinition" && el.value?.body) walkBodyForDecls(el.value.body.body, el.value, [...ancestorFns, el.value]);
    } else if(inner?.type === "ExpressionStatement") {
      const expr = inner.expression;
      if(expr?.type === "AssignmentExpression") {
        const right = expr.right;
        if((right?.type === "FunctionExpression" || right?.type === "ArrowFunctionExpression") && right.body) {
          walkBodyForDecls(right.body.body, right, [...ancestorFns, right]);
        } else if(right?.type === "ClassExpression" && right.body) {
          for(const el of right.body.body || []) if(el.type === "MethodDefinition" && el.value?.body) walkBodyForDecls(el.value.body.body, el.value, [...ancestorFns, el.value]);
        }
      }
    }
  }
}

walkBodyForDecls(ast.body, null, []);

const callSitesByName = new Map();
const fileWrites = new Set();
{
  const fnStack = [];
  function walkSource(node, parent, key) {
    if(!node || typeof node !== "object") return;
    if(Array.isArray(node)) {
      for(const n of node) walkSource(n, parent, key);
      return;
    }
    const isFn = node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression";
    if(isFn) fnStack.push(node);

    if(node.type === "Identifier" && isReferencePosition(node, parent, key) && isWritePosition(node, parent, key)) {
      fileWrites.add(node.name);
    }

    if(node.type === "CallExpression") {
      const calleeName =
        node.callee?.type === "Identifier"
          ? node.callee.name
          : node.callee?.type === "MemberExpression" && !node.callee.computed && node.callee.property?.type === "Identifier"
            ? node.callee.property.name
            : null;
      if(calleeName) {
        if(!callSitesByName.has(calleeName)) callSitesByName.set(calleeName, []);
        callSitesByName.get(calleeName).push({
          callNode: node,
          enclosingFn: fnStack[fnStack.length - 1] ?? null,
        });
      }
    }

    for(const k of Object.keys(node)) {
      if(["start", "end", "range", "loc", "type"].includes(k)) continue;
      walkSource(node[k], node, k);
    }
    if(isFn) fnStack.pop();
  }
  walkSource(ast, null, null);
}

const topLevelNames = new Set();
for(const stmt of ast.body) for(const b of getTopLevelBoundNames(stmt)) topLevelNames.add(b);

// ---------------------------------------------------------------------------
// Closure analysis with per-var lift strategy ('arg' | 'state')
// ---------------------------------------------------------------------------
function findClosureVars(funcName, declInfo) {
  const { node: targetNode, ancestorFns } = declInfo;
  const locals = collectLocals(targetNode);
  const { refs, writes } = collectIdentifierUsage(targetNode);
  const closure = new Map();
  const calls = callSitesByName.get(funcName) ?? [];

  for(const name of refs) {
    if(locals.has(name) || GLOBALS.has(name)) continue;
    if(allDecls.has(name) || topLevelNames.has(name)) continue;

    for(let i = ancestorFns.length - 1; i >= 0; i--) {
      const anc = ancestorFns[i];
      const paramNames = new Set();
      for(const p of anc.params || []) collectPatternNames(p, paramNames);
      if(paramNames.has(name)) {
        const forced = getForcedStrategy(funcName, name);
        const strategy = forced ?? "arg";
        closure.set(name, {
          ancestor: anc,
          declNode: null,
          kind: "param",
          mutatedInFn: writes.has(name),
          mutatedInFile: fileWrites.has(name),
          strategy,
          forced: !!forced,
        });
        break;
      }

      const bodyStmts = anc.body?.body || [];
      let foundDecl = null;
      for(const stmt of bodyStmts) {
        if(stmt === targetNode || (stmt.start <= targetNode.start && stmt.end >= targetNode.end)) continue;
        const bound = getTopLevelBoundNames(stmt);
        if(bound.has(name)) {
          foundDecl = stmt;
          break;
        }
      }
      if(foundDecl) {
        const mutatedInFn = writes.has(name);
        const mutatedInFile = fileWrites.has(name);
        const inScopeAtCalls =
          calls.length > 0 &&
          calls.every(cs => {
            if(!cs.enclosingFn) return false;
            let cur = cs.enclosingFn;
            while(cur) {
              if(cur === anc) return true;
              const pIdx = ancestorFns.indexOf(cur);
              cur = pIdx > 0 ? ancestorFns[pIdx - 1] : null;
            }
            return false;
          });

        const forced = getForcedStrategy(funcName, name);
        let strategy = forced;
        if(!strategy) {
          if(!mutatedInFn && !mutatedInFile && inScopeAtCalls) strategy = "arg";
          else strategy = "state";
        }

        closure.set(name, {
          ancestor: anc,
          declNode: foundDecl,
          kind: foundDecl.type === "VariableDeclaration" ? "var" : "decl",
          mutatedInFn,
          mutatedInFile,
          inScopeAtCalls,
          strategy,
          forced: !!forced,
        });
        break;
      }
    }
  }
  return closure;
}

// ---------------------------------------------------------------------------
// Dependency resolution (top-level)
// ---------------------------------------------------------------------------
function resolveDependencies(declInfo) {
  const { node: targetNode } = declInfo;
  const locals = collectLocals(targetNode);
  const { refs } = collectIdentifierUsage(targetNode);
  const freeVars = new Set();
  for(const r of refs) if(!locals.has(r) && !GLOBALS.has(r)) freeVars.add(r);

  const collectedDecls = [],
    collectedImports = [],
    collectedNames = new Set();
  let changed = true;
  while(changed) {
    changed = false;
    for(const stmt of ast.body) {
      if(stmt === targetNode) continue;
      const bound = getTopLevelBoundNames(stmt);
      if(bound.size === 0) continue;
      let hit = false;
      for(const b of bound)
        if(freeVars.has(b) && !collectedNames.has(b)) {
          hit = true;
          break;
        }
      if(!hit) continue;

      if(stmt.type === "ImportDeclaration") {
        if(!collectedImports.includes(stmt)) collectedImports.push(stmt);
      } else {
        if(!collectedDecls.includes(stmt)) collectedDecls.push(stmt);
      }
      for(const b of bound) collectedNames.add(b);

      const nodeLocals = new Set(bound);
      deep.forEach(stmt, v => {
        if(!v || typeof v !== "object") return;
        if(v.type === "VariableDeclarator") collectPatternNames(v.id, nodeLocals);
        if((v.type === "FunctionDeclaration" || v.type === "FunctionExpression" || v.type === "ArrowFunctionExpression") && v.params) {
          for(const p of v.params) collectPatternNames(p, nodeLocals);
        }
      });

      const { refs: nodeRefs } = collectIdentifierUsage(stmt);
      for(const r of nodeRefs) {
        if(!nodeLocals.has(r) && !GLOBALS.has(r) && !collectedNames.has(r)) {
          if(!freeVars.has(r)) {
            freeVars.add(r);
            changed = true;
          }
        }
      }
    }
  }

  const unresolved = [...freeVars].filter(n => !collectedNames.has(n) && !GLOBALS.has(n));
  return { imports: collectedImports, decls: collectedDecls, names: collectedNames, unresolved };
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------
function classifyFunction(funcName, targetNode, deps) {
  const fnTokens = new Set(tokenize(funcName));
  deep.forEach(targetNode, n => {
    if(!n || typeof n !== "object") return;
    if(n.type === "Identifier" && n.name) for(const t of tokenize(n.name)) fnTokens.add(t);
    if(n.type === "Literal" && typeof n.value === "string") for(const t of tokenize(n.value)) fnTokens.add(t);
  });

  const fnImports = new Set();
  for(const stmt of ast.body) {
    if(stmt.type === "ImportDeclaration" && stmt.source?.value) {
      for(const s of stmt.specifiers) {
        if(s.local?.name && (deps.names.has(s.local.name) || fnTokens.has(s.local.name))) {
          fnImports.add(stmt.source.value);
        }
      }
    }
  }
  for(const imp of deps.imports) if(imp.source?.value) fnImports.add(imp.source.value);

  const scored = libIndex.map(entry => {
    let score = 0;
    const reasons = [];
    if(entry.names.includes(funcName)) {
      score += 100;
      reasons.push("exact export match");
    }
    for(const imp of fnImports) {
      const cleaned = imp.replace(/^\.\.?\//, "");
      if(cleaned.includes(entry.dir) || cleaned.includes(entry.base)) {
        score += 12;
        reasons.push(`import ${imp}`);
      }
    }
    const dirHits = [...fnTokens].filter(t => entry.dirTokens.has(t));
    if(dirHits.length) {
      score += dirHits.length * 4;
      reasons.push(`dir:${dirHits.join(",")}`);
    }
    const fileHits = [...fnTokens].filter(t => entry.fileTokens.has(t));
    if(fileHits.length) {
      score += fileHits.length * 5;
      reasons.push(`file:${fileHits.join(",")}`);
    }
    const expHits = [...fnTokens].filter(t => entry.exportTokens.has(t));
    if(expHits.length) {
      score += expHits.length * 2;
      reasons.push(`exports:${expHits.join(",")}`);
    }
    return { ...entry, score, reasons };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

// ---------------------------------------------------------------------------
// Function & call-site text helpers for lifting to argument
// ---------------------------------------------------------------------------
function collectPatternNamesFromParams(params) {
  const names = new Set();
  for(const p of params) collectPatternNames(p, names);
  return names;
}

function appendParamsToFnText(fnCode, fnNode, extraParams) {
  const existingParams = collectPatternNamesFromParams(fnNode.params || []);
  const toAdd = extraParams.filter(p => !existingParams.has(p));
  if(toAdd.length === 0) return fnCode;

  if(fnNode.type === "ArrowFunctionExpression") {
    const params = fnNode.params || [];
    if(params.length === 1 && params[0].type === "Identifier" && source[params[0].start - 1] !== "(") {
      const p0Start = params[0].start - fnNode.start;
      const p0End = params[0].end - fnNode.start;
      const origParam = fnCode.slice(p0Start, p0End);
      return fnCode.slice(0, p0Start) + `(${origParam}, ${toAdd.join(", ")})` + fnCode.slice(p0End);
    }
  }

  const relStart = fnNode.start;
  let closeParenIdx = -1;
  if(fnNode.params && fnNode.params.length > 0) {
    const lastParam = fnNode.params[fnNode.params.length - 1];
    closeParenIdx = source.indexOf(")", lastParam.end) - relStart;
  } else {
    closeParenIdx = source.indexOf(")", fnNode.start) - relStart;
  }
  if(closeParenIdx < 0) return fnCode;

  const hasExisting = (fnNode.params?.length ?? 0) > 0;
  const insertion = (hasExisting ? ", " : "") + toAdd.join(", ");
  return fnCode.slice(0, closeParenIdx) + insertion + fnCode.slice(closeParenIdx);
}

function buildMovedFunctionSnippet(plan) {
  const argVars = plan.argVars;
  const fnNode = plan.decl.node;
  const wrapNode = plan.decl.wrapNode;

  let wrapCode = source.slice(wrapNode.start, wrapNode.end);
  if(argVars.length > 0) {
    const fnSlice = source.slice(fnNode.start, fnNode.end);
    const updatedFnSlice = appendParamsToFnText(fnSlice, fnNode, argVars);
    const fnOffsetStart = fnNode.start - wrapNode.start;
    const fnOffsetEnd = fnNode.end - wrapNode.start;
    wrapCode = wrapCode.slice(0, fnOffsetStart) + updatedFnSlice + wrapCode.slice(fnOffsetEnd);
  }

  if(plan.comment.hasComment) {
    return `${plan.comment.text}\n${wrapCode}`;
  }
  return wrapCode;
}

function getCallSiteArgEdits(funcName, argVars) {
  if(argVars.length === 0) return [];
  const calls = callSitesByName.get(funcName) ?? [];
  const edits = [];

  for(const { callNode } of calls) {
    const args = callNode.arguments ?? [];
    if(args.length > 0) {
      const lastArg = args[args.length - 1];
      edits.push({
        start: lastArg.end,
        end: lastArg.end,
        text: `, ${argVars.join(", ")}`,
      });
    } else {
      const closeIdx = source.lastIndexOf(")", callNode.end - 1);
      if(closeIdx >= callNode.start) {
        edits.push({
          start: closeIdx,
          end: closeIdx,
          text: argVars.join(", "),
        });
      }
    }
  }
  return edits;
}

function applyEdits(text, edits) {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  for(const e of sorted) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  }
  return out;
}

function toRelativeImport(fromFile, toFile) {
  let rel = path.relative(path.dirname(fromFile), toFile);
  rel = rel.replace(/\\/g, "/");
  if(!rel.startsWith(".")) rel = "./" + rel;
  return rel;
}

function makeExportedDeclaration(code) {
  if(/^\s*export\s/.test(code)) return code;
  let out = code.trimEnd();
  if(!out.endsWith(";")) out += ";";
  if(/^\s*(const|let|var)\b/.test(out)) return "export " + out;
  if(/^\s*(function|class)\b/.test(out)) return "export " + out;
  return out;
}

// ---------------------------------------------------------------------------
// Top-of-file import parsing & merging
// ---------------------------------------------------------------------------
function formatImportStatement(entry) {
  const parts = [];
  if(entry.defaultName) parts.push(entry.defaultName);
  if(entry.namespaceName) parts.push(`* as ${entry.namespaceName}`);
  if(entry.named.size > 0) {
    const specs = [...entry.named.entries()].map(([imported, local]) => (imported === local ? imported : `${imported} as ${local}`));
    parts.push(`{ ${specs.join(", ")} }`);
  }
  if(parts.length === 0) {
    return `import '${entry.source}';`;
  }
  return `import ${parts.join(", ")} from '${entry.source}';`;
}

/**
 * Parse an ImportDeclaration AST node into a normalized descriptor:
 * { source, defaultName, namespaceName, named: Map<importedName, localName> }
 */
function parseImportDeclNode(stmt) {
  const entry = {
    source: stmt.source.value,
    defaultName: null,
    namespaceName: null,
    named: new Map(),
  };
  for(const spec of stmt.specifiers || []) {
    if(spec.type === "ImportDefaultSpecifier") {
      entry.defaultName = spec.local.name;
    } else if(spec.type === "ImportNamespaceSpecifier") {
      entry.namespaceName = spec.local.name;
    } else if(spec.type === "ImportSpecifier") {
      const imported = spec.imported?.name ?? spec.imported?.value ?? spec.local.name;
      entry.named.set(imported, spec.local.name);
    }
  }
  return entry;
}

/**
 * Resolve an import specifier to an absolute path relative to the importing file.
 */
function resolveImportPath(fromFile, spec) {
  if(!spec || !spec.startsWith(".")) return null;
  return path.resolve(path.dirname(fromFile), spec);
}

/**
 * Merge `newImportNodes` (AST ImportDeclaration nodes) and `extraNamedImports`
 * (Array<{ source, names: string[] }>) with any existing ImportDeclarations
 * in `fileText`, placing all imports cleanly at the top of the file.
 *
 * If `destFile` is provided, any incoming import that resolves to `destFile`
 * itself is dropped (prevents self-imports when moving functions).
 */
function mergeImportsAtTop(fileText, newImportNodes = [], extraNamedImports = [], destFile = null) {
  if(newImportNodes.length === 0 && extraNamedImports.length === 0) {
    return fileText;
  }

  const destResolved = destFile ? path.resolve(destFile) : null;

  let shebang = "";
  let bodyText = fileText;
  if(bodyText.startsWith("#!")) {
    const nl = bodyText.indexOf("\n");
    if(nl >= 0) {
      shebang = bodyText.slice(0, nl + 1);
      bodyText = bodyText.slice(nl + 1);
    } else {
      shebang = bodyText + "\n";
      bodyText = "";
    }
  }

  let parsedBody = null;
  try {
    parsedBody = parse(bodyText, { sourceType: "module", module: true, next: true, ranges: true });
  } catch {}

  const existingImportStmts = [];
  if(parsedBody) {
    for(const stmt of parsedBody.body) {
      if(stmt.type === "ImportDeclaration") {
        existingImportStmts.push(stmt);
      }
    }
  }

  const orderedSources = [];
  const bySource = new Map();

  const ensureSource = src => {
    if(!bySource.has(src)) {
      orderedSources.push(src);
      bySource.set(src, { source: src, defaultName: null, namespaceName: null, named: new Map() });
    }
    return bySource.get(src);
  };

  const mergeEntry = incoming => {
    const target = ensureSource(incoming.source);
    if(incoming.defaultName && !target.defaultName) {
      target.defaultName = incoming.defaultName;
    }
    if(incoming.namespaceName && !target.namespaceName) {
      target.namespaceName = incoming.namespaceName;
    }
    for(const [impName, locName] of incoming.named) {
      if(!target.named.has(impName)) {
        target.named.set(impName, locName);
      }
    }
  };

  for(const stmt of existingImportStmts) {
    mergeEntry(parseImportDeclNode(stmt));
  }
  for(const stmt of newImportNodes) {
    if(destResolved && stmt.source?.value) {
      const resolved = resolveImportPath(destFile, stmt.source.value);
      if(resolved && path.resolve(resolved) === destResolved) continue;
    }
    mergeEntry(parseImportDeclNode(stmt));
  }
  for(const extra of extraNamedImports) {
    if(destResolved && extra.source) {
      const resolved = resolveImportPath(destFile, extra.source);
      if(resolved && path.resolve(resolved) === destResolved) continue;
    }
    const target = ensureSource(extra.source);
    for(const sym of extra.names) {
      if(!target.named.has(sym)) target.named.set(sym, sym);
    }
  }
  // Remove old ImportDeclarations wherever they appeared in bodyText
  let strippedBody = bodyText;
  if(existingImportStmts.length > 0) {
    const delEdits = existingImportStmts.map(stmt => {
      let end = stmt.end;
      while(end < bodyText.length && (bodyText[end] === "\n" || bodyText[end] === "\r")) end++;
      return { start: stmt.start, end, text: "" };
    });
    strippedBody = applyEdits(bodyText, delEdits);
  }

  strippedBody = strippedBody.replace(/^\s*\n+/, "");

  // --- NEW: split off a leading comment prologue so imports go AFTER it ---
  let prologue = "";
  const prologueMatch = strippedBody.match(/^(?:\s*\/\*[\s\S]*?\*\/\s*|\s*(?:\/\/[^\n]*\n)+)/);
  if(prologueMatch) {
    prologue = prologueMatch[0];
    strippedBody = strippedBody.slice(prologue.length);
    // Trim the blank lines that separated prologue from the body
    strippedBody = strippedBody.replace(/^\s*\n+/, "");
  }
  // ---------------------------------------------------------------------

  const mergedBlock = orderedSources.map(src => formatImportStatement(bySource.get(src))).join("\n");

  if(!mergedBlock) {
    // Nothing to insert; just reassemble
    const body = strippedBody ? `${prologue}${strippedBody}` : prologue;
    return `${shebang}${body}`;
  }

  if(!strippedBody) {
    // No body: prologue (if any) then imports
    return `${shebang}${prologue ? prologue.trimEnd() + "\n\n" : ""}${mergedBlock}\n`;
  }

  // Reassemble: shebang → prologue → imports → body
  const prologuePart = prologue ? prologue.trimEnd() + "\n\n" : "";
  return `${shebang}${prologuePart}${mergedBlock}\n\n${strippedBody}`;
}

// ---------------------------------------------------------------------------
// Plan extraction
// ---------------------------------------------------------------------------
const plans = [];
const blocked = [];

for(const funcName of funcNames) {
  const decl = allDecls.get(funcName);
  if(!decl) {
    blocked.push({ funcName, reason: `function/class "${funcName}" not found` });
    continue;
  }

  const deps = noDeps ? { imports: [], decls: [], names: new Set(), unresolved: [] } : resolveDependencies(decl);
  const closure = !keepOuter && (promoteClosure || forcedArgVars.size > 0 || forcedStateVars.size > 0) && decl.ancestorFns.length > 0 ? findClosureVars(funcName, decl) : new Map();

  const candidates = classifyFunction(funcName, decl.node, deps);
  const best = candidates[0];

  if(!best || best.score < threshold) {
    if(!force || !best) {
      const suggestionDir = best ? `lib/${best.dir || "misc"}` : "lib/misc";
      const suggestion = `${suggestionDir}/${funcName.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}.js`;
      blocked.push({ funcName, reason: `no confident lib/ match (best score ${best?.score ?? 0} < ${threshold})`, suggestion, top: candidates.slice(0, 3) });
      continue;
    }
  }

  const argVars = [...closure.entries()].filter(([, c]) => c.strategy === "arg").map(([k]) => k);
  const stateVars = [...closure.entries()].filter(([, c]) => c.strategy === "state").map(([k]) => k);
  const comment = extractLeadingComment(source, decl.wrapNode.start);

  plans.push({
    funcName,
    decl,
    deps,
    closure,
    argVars,
    stateVars,
    comment,
    destination: best.file,
    score: best.score,
    reasons: best.reasons,
  });
}

if(blocked.length > 0) {
  console.error("\n=== ABORTED: unresolved destination(s) ===\n");
  for(const b of blocked) {
    console.error(`  ${b.funcName}: ${b.reason}`);
    if(b.suggestion) console.error(`    Suggested new file: ${b.suggestion}`);
    if(b.top) for(const t of b.top) if (t.score > 0) console.error(`    candidate ${String(t.score).padStart(3)}  ${t.file}  [${t.reasons.slice(0, 3).join("; ")}]`);
  }
  console.error("\nRe-run with --force or create the suggested file first.");
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Plan report
// ---------------------------------------------------------------------------
console.log(`\n=== Plan: ${sourceFile} → lib/ ===\n`);
for(const p of plans) {
  const parent = p.decl.parentFn?.id?.name ?? null;
  console.log(`  ${p.funcName}  (depth ${p.decl.depth}${parent ? `, inside ${parent}` : ""})`);
  console.log(`    → ${p.destination}  (score ${p.score})`);
  console.log(`    deps: ${p.deps.imports.length} imports, ${p.deps.decls.length} decls${p.comment.hasComment ? ", +leading comment" : ""}`);
  if(p.reasons.length) console.log(`    why:  ${p.reasons.slice(0, 4).join("; ")}`);
  if(p.deps.unresolved.length) console.log(`    unresolved: ${p.deps.unresolved.join(", ")}`);
  if(p.argVars.length > 0) {
    const calls = callSitesByName.get(p.funcName) ?? [];
    console.log(`    lift-arg:   ${p.argVars.join(", ")} (updates ${calls.length} call site(s) in ${sourceFile})`);
  }
  if(p.stateVars.length > 0) {
    console.log(`    lift-state: ${p.stateVars.join(", ")} (promotes to exported state${sharedStateFile ? ` in ${sharedStateFile}` : ` in ${p.destination}`})`);
  }
}

if(dryRun) {
  for(const p of plans) {
    console.log(`\n--- ${p.funcName} → ${p.destination} ---\n`);
    const parts = [];
    for(const imp of p.deps.imports) parts.push(source.slice(imp.start, imp.end));
    for(const d of p.deps.decls) parts.push(source.slice(d.start, d.end));
    for(const vName of p.stateVars) {
      const info = p.closure.get(vName);
      if(info?.declNode) parts.push(makeExportedDeclaration(source.slice(info.declNode.start, info.declNode.end)));
    }
    parts.push(buildMovedFunctionSnippet(p));
    console.log(parts.join("\n\n") + "\n");
  }
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Emit destination files & state exports (merging imports at the top)
// ---------------------------------------------------------------------------
const byDest = new Map();
for(const p of plans) {
  if(!byDest.has(p.destination)) byDest.set(p.destination, []);
  byDest.get(p.destination).push(p);
}

const statePromotions = new Map(); // varName -> { destFile, declNode }
const sharedStateChunks = [];

for(const [dest, group] of byDest) {
  const existing = fs.existsSync(dest) ? fs.readFileSync(dest, "utf8") : "";
  const existingNames = new Set();
  if(existing) {
    try {
      const dAst = parse(existing, { sourceType: "module", module: true, next: true });
      deep.forEach(dAst.body, n => {
        if(n?.type === "FunctionDeclaration" && n.id?.name) existingNames.add(n.id.name);
        if(n?.type === "ExportNamedDeclaration" && n.declaration?.id?.name) existingNames.add(n.declaration.id.name);
      });
    } catch {}
  }

  const chunks = [];
  const importNodes = [];

  const destResolved = path.resolve(dest);
  for(const p of group) {
    for(const imp of p.deps.imports) {
      if(imp.source?.value) {
        const resolved = resolveImportPath(sourceFile, imp.source.value);
        if(resolved && path.resolve(resolved) === destResolved) continue;
      }
      if(!importNodes.includes(imp)) importNodes.push(imp);
    }
  }

  for(const p of group) {
    for(const d of p.deps.decls) {
      const dComment = extractLeadingComment(source, d.start);
      const rawCode = source.slice(d.start, d.end);
      const code = dComment.hasComment ? `${dComment.text}\n${rawCode}` : rawCode;
      if(!existing.includes(rawCode) && !chunks.includes(code)) chunks.push(code);
    }
  }

  let promotedHereCount = 0;
  for(const p of group) {
    for(const vName of p.stateVars) {
      const info = p.closure.get(vName);
      if(!info?.declNode) continue;
      const vComment = extractLeadingComment(source, info.declNode.start);
      const rawCode = source.slice(info.declNode.start, info.declNode.end);
      const exportDecl = makeExportedDeclaration(rawCode);
      const exportCode = vComment.hasComment ? `${vComment.text}\n${exportDecl}` : exportDecl;
      const targetStateFile = sharedStateFile || dest;

      if(sharedStateFile) {
        if(!sharedStateChunks.includes(exportCode)) sharedStateChunks.push(exportCode);
      } else if(!existing.includes(rawCode) && !chunks.includes(exportCode)) {
        chunks.push(exportCode);
      }

      statePromotions.set(vName, { destFile: targetStateFile, declNode: info.declNode });
      promotedHereCount++;
    }
  }

  // --- moved-function chunks -------------------------------------------------
  // If the function already carries its own leading comment, emit it as-is
  // (no "Moved from" header). Otherwise prefix a single header line that also
  // documents any lifted closure vars / args.
  for(const p of group) {
    if(existingNames.has(p.funcName)) {
      console.warn(`  ! ${dest} already defines ${p.funcName} — skipping`);
      continue;
    }

    const snippet = buildMovedFunctionSnippet(p);

    if(p.comment.hasComment) {
      // Function has its own comment: do NOT add "Moved from" header.
      chunks.push(snippet);
    } else {
      const notes = [];
      if(p.argVars.length > 0) notes.push(`lifted to args: ${p.argVars.join(", ")}`);
      if(p.stateVars.length > 0) notes.push(`lifted to state: ${p.stateVars.join(", ")}`);
      const noteStr = notes.length ? ` (${notes.join("; ")})` : "";
      const header = `// Moved from ${path.basename(sourceFile)}${noteStr}`;
      chunks.push(`${header}\n${snippet}`);
    }
  }

  let updatedDest = existing;
  if(chunks.length > 0) {
    let separator;
    if(!existing) {
      // Fresh file: if the first thing we're writing is a comment (either the
      // function's own comment or a "Moved from" header), don't add an extra
      // auto-extract banner.
      separator = "";
    } else {
      separator = "\n\n";
    }
    updatedDest = existing.trimEnd() + separator + chunks.join("\n\n") + "\n";
  }

  updatedDest = mergeImportsAtTop(updatedDest, importNodes, [], dest);

  fs.writeFileSync(dest, updatedDest, "utf8");
  console.log(`Wrote ${dest}  (+${group.length} decls, +${promotedHereCount} state vars)`);
}

if(sharedStateFile && sharedStateChunks.length > 0) {
  const existingState = fs.existsSync(sharedStateFile) ? fs.readFileSync(sharedStateFile, "utf8") : "";
  const hasComment = sharedStateChunks.some(c => /^(\/\/|\/\*)/.test(c.trim()));
  const stateHeader = !existingState
    ? hasComment
      ? ""
      : `// Shared state extracted from ${path.basename(sourceFile)}\n\n`
    : hasComment
      ? "\n\n"
      : `\n\n// --- Shared state from ${path.basename(sourceFile)} ---\n\n`;
  const nextStateContent = existingState.trimEnd() + stateHeader + sharedStateChunks.join("\n\n") + "\n";
  fs.writeFileSync(sharedStateFile, nextStateContent, "utf8");
  console.log(`Wrote ${sharedStateFile}  (+${sharedStateChunks.length} exported state vars)`);
}

// ---------------------------------------------------------------------------
// Update source file via offset edits (call sites + removals + merged top imports)
// ---------------------------------------------------------------------------
const edits = [];
const seenNodes = new Set();
const movedFuncsInSource = [];

for(const p of plans) {
  if(p.argVars.length > 0) {
    edits.push(...getCallSiteArgEdits(p.funcName, p.argVars));
  }

  if(doMove) {
    const node = p.decl.wrapNode || p.decl.node;
    if(!seenNodes.has(node)) {
      seenNodes.add(node);
      const start = p.comment.hasComment ? p.comment.start : node.start;
      let end = node.end;
      while(end < source.length && (source[end] === "\n" || source[end] === "\r")) end++;
      edits.push({ start, end, text: "" });
    }
    movedFuncsInSource.push(p);
  }

  for(const vName of p.stateVars) {
    const info = p.closure.get(vName);
    if(info?.declNode && !seenNodes.has(info.declNode)) {
      seenNodes.add(info.declNode);
      const vComment = extractLeadingComment(source, info.declNode.start);
      const start = vComment.hasComment ? vComment.start : info.declNode.start;
      let end = info.declNode.end;
      while(end < source.length && (source[end] === "\n" || source[end] === "\r")) end++;
      edits.push({ start, end, text: "" });
    }
  }
}

const needSourceUpdate = edits.length > 0 || statePromotions.size > 0;

if(needSourceUpdate) {
  let updated = applyEdits(source, edits);

  const importGroups = new Map(); // relPath -> Set<importedName>
  const addImport = (targetFile, symName) => {
    const rel = toRelativeImport(sourceFile, targetFile);
    if(!importGroups.has(rel)) importGroups.set(rel, new Set());
    importGroups.get(rel).add(symName);
  };

  for(const [vName, info] of statePromotions) {
    addImport(info.destFile, vName);
  }
  if(doMove) {
    for(const p of movedFuncsInSource) {
      const hasCalls = (callSitesByName.get(p.funcName)?.length ?? 0) > 0;
      if(hasCalls) addImport(p.destination, p.funcName);
    }
  }

  if(importGroups.size > 0) {
    const extraImports = [...importGroups.entries()].map(([src, syms]) => ({
      source: src,
      names: [...syms],
    }));
    updated = mergeImportsAtTop(updated, [], extraImports, sourceFile);
  }

  fs.writeFileSync(sourceFile, updated, "utf8");
  console.log(`Updated ${sourceFile}  (${edits.length} edits, +${importGroups.size} import group(s))`);
} else {
  console.log("(source unchanged; use --move to remove declarations)");
}
