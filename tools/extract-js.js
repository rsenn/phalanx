#!/usr/bin/env bun
/**
 * tools/extract-js.js
 * Grade migratable functions/classes by migration cost (invasiveness +
 * destination fit), display cheapest/least-invasive first by default, exclude
 * 1-line arrow helpers from migration rows, list 1-line arrow helpers used
 * by 1+ listed migratable functions at the end, and generate migration scripts.
 *
 * Usage:
 *   bun tools/extract-js.js <file.js> [options]
 *
 * Options:
 *   --all                Show all migratable declarations (no curation)
 *   --top-only           Only ast.body declarations
 *   --depth=N            Max nesting depth when scanning nested (default 2)
 *   --parent=NAME        Only nested declarations inside this parent
 *   --min=N / --max=N    Line span filter
 *   --grep=PATTERN       Name filter (substring or /regex/flags)
 *   --kind=fn|class      Only functions or classes
 *   --sort=cost|gain|net|lines|hardness|score|name  (default: cost, cheapest first)
 *   --cols=N             Override detected terminal width
 *   --lib-dir=DIR        Library root for classification (default: lib)
 *   --thresh=N           Min classification score for existing file (default: 20)
 *   --closures           Print detailed closure & similarity cluster breakdown
 *   --code               Print source for shown entries
 *   --json               Print JSON array
 *   --out=FILE           Write extracted code for shown entries
 *   --plan[=PCT]         Plan migration up to PCT% of extractable lines (default: first threshold, e.g. 25)
 *   --plan-out=FILE      Write generated move-function.js script to FILE
 *   --mover=PATH         Path to move-function.js in generated script (default: ./tools/move-function.js)
 *   --no-color           Disable ANSI colors
 *   --thresholds=25,50,75
 */

import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { parse } from "../../plot-cv/lib/meriyah.js";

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
let sortBy = "cost";
let colsOverride = null;
let libRoot = "lib";
let classThresh = 20;
let showClosures = false;
let showCode = false;
let asJson = false;
let outFile = null;
let planPct = null;
let planOutFile = null;
let moverScript = "./tools/move-function.js";
let useColor = process.stdout.isTTY !== false;
let thresholds = [25, 50, 75];

for(const a of argv) {
  if(a === "--all") showAll = true;
  else if(a === "--top-only") includeNested = false;
  else if(a === "--nested") includeNested = true;
  else if(a.startsWith("--depth=")) {
    maxDepth = parseInt(a.slice(8), 10);
    includeNested = true;
  } else if(a.startsWith("--parent=")) {
    parentFilter = a.slice(9);
    includeNested = true;
  } else if(a.startsWith("--min=")) minLines = parseInt(a.slice(6), 10);
  else if(a.startsWith("--max=")) maxLines = parseInt(a.slice(6), 10);
  else if(a.startsWith("--grep=")) grep = a.slice(7);
  else if(a.startsWith("--kind=")) kind = a.slice(7);
  else if(a.startsWith("--sort=")) sortBy = a.slice(7);
  else if(a.startsWith("--cols=")) colsOverride = parseInt(a.slice(7), 10);
  else if(a.startsWith("--lib-dir=")) libRoot = a.slice(10);
  else if(a.startsWith("--thresh=")) classThresh = parseInt(a.slice(9), 10);
  else if(a === "--closures") showClosures = true;
  else if(a.startsWith("--out=")) outFile = a.slice(6);
  else if(a === "--plan") planPct = thresholds[0] ?? 25;
  else if(a.startsWith("--plan=")) planPct = parseFloat(a.slice(7));
  else if(a.startsWith("--plan-out=")) {
    planOutFile = a.slice(11);
    if(planPct === null) planPct = thresholds[0] ?? 25;
  } else if(a.startsWith("--mover=")) moverScript = a.slice(8);
  else if(a.startsWith("--thresholds=")) thresholds = a.slice(13).split(",").map(Number).filter(Boolean);
  else if(a === "--code") showCode = true;
  else if(a === "--json") asJson = true;
  else if(a === "--no-color") useColor = false;
  else if(!a.startsWith("--") && !file) file = a;
}

if(!file) {
  console.error(
    "Usage: extract-js.js <file.js> [--all] [--top-only] [--depth=N] [--parent=NAME] [--min=N] [--max=N] [--grep=PAT] [--kind=fn|class] [--sort=cost|gain|net|lines|hardness|score|name] [--cols=N] [--lib-dir=DIR] [--thresh=N] [--closures] [--code] [--json] [--out=FILE] [--plan[=PCT]] [--plan-out=FILE] [--mover=PATH] [--no-color] [--thresholds=25,50,75]",
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Terminal width detection & strict line clamping
// ---------------------------------------------------------------------------
function detectTermWidth() {
  if(Number.isFinite(colsOverride) && colsOverride >= 20) return colsOverride;
  if(process.stdout.columns && process.stdout.columns >= 20) return process.stdout.columns;
  const envCols = parseInt(process.env.COLUMNS || "", 10);
  if(Number.isFinite(envCols) && envCols >= 20) return envCols;
  try {
    const out = execSync("tput cols", { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" }).trim();
    const n = parseInt(out, 10);
    if(Number.isFinite(n) && n >= 20) return n;
  } catch {}
  return 100;
}

const termCols = detectTermWidth();
const ANSI_RE = /\x1b\[[0-9;]*m/g;

function visibleLen(str) {
  return [...str.replace(ANSI_RE, "")].length;
}

function clampLine(str, maxW = termCols) {
  if(maxW <= 0) return "";
  if(visibleLen(str) <= maxW) return str;

  const limit = Math.max(0, maxW - 1);
  let out = "";
  let vis = 0;
  let i = 0;

  while(i < str.length && vis < limit) {
    if(str[i] === "\x1b") {
      const m = str.slice(i).match(/^\x1b\[[0-9;]*m/);
      if(m) {
        out += m[0];
        i += m[0].length;
        continue;
      }
    }
    const ch = [...str.slice(i)][0];
    out += ch;
    i += ch.length;
    vis++;
  }

  if(useColor && out.includes("\x1b[")) {
    out += "\x1b[0m";
  }
  return out + (maxW >= 1 ? "…" : "");
}

function padOrTrunc(str, width) {
  const s = String(str);
  const chars = [...s];
  if(chars.length <= width) return s.padEnd(width);
  if(width <= 1) return "…".slice(0, width);
  return chars.slice(0, width - 1).join("") + "…";
}

function outLine(str = "") {
  console.log(clampLine(str, termCols));
}

// ---------------------------------------------------------------------------
// Colors & Segments (no green/yellow/red)
// ---------------------------------------------------------------------------
const c = code => s => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const cyan = c("36");
const magenta = c("35");
const blue = c("94");
const slate = c("37");
const accent = c("93");
const dim = c("2");
const bold = c("1");

function segmentColor(seg) {
  if(seg === 0) return cyan;
  if(seg === 1) return magenta;
  if(seg === 2) return blue;
  return s => dim(slate(s));
}

function classifySegment(it) {
  if(it.net > 0 && !it.classification.isNewFile && it.cost <= 8) return 0;
  if(it.net > 0 && it.cost <= 22) return 1;
  if(it.net > 0 && it.cost <= 50) return 2;
  return 3;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------
const source = fs.readFileSync(file, "utf8");
const totalLines = source.split("\n").length;

let ast;
try {
  ast = parse(source, {
    sourceType: "module",
    module: true,
    next: true,
    ranges: true,
    loc: true,
  });
} catch(err) {
  console.error(`Parse error in ${file}: ${err.message}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Host globals & lib/ classifier
// ---------------------------------------------------------------------------
const HOST_GLOBALS = new Set([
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
  "Promise",
  "Set",
  "Map",
  "WeakSet",
  "WeakMap",
  "WeakRef",
  "Buffer",
  "ArrayBuffer",
  "DataView",
  "Int8Array",
  "Uint8Array",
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
  "eval",
  "Function",
  "Reflect",
  "Proxy",
  "Intl",
  "Bun",
  "Deno",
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

function toKebab(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/[_\s]+/g, "-")
    .toLowerCase();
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

function extractExportsAndImports(libFile) {
  let libAst;
  try {
    libAst = parse(fs.readFileSync(libFile, "utf8"), {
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
  walkAst(libAst.body, n => {
    if(!n || typeof n !== "object") return;
    if(n.type === "ImportDeclaration" && n.source?.value) imports.add(n.source.value);
    if(n.type === "CallExpression" && n.callee?.name === "require" && typeof n.arguments?.[0]?.value === "string") imports.add(n.arguments[0].value);
    if(n.type === "ExportNamedDeclaration" && n.declaration) {
      const d = n.declaration;
      if(d.id?.name) names.add(d.id.name);
      for(const dec of d.declarations || []) if(dec.id?.type === "Identifier") names.add(dec.id.name);
    }
    if(n.type === "ExportDefaultDeclaration" && n.declaration?.id?.name) names.add(n.declaration.id.name);
    if(n.type === "FunctionDeclaration" && n.id?.name) names.add(n.id.name);
  });
  return { names: [...names], imports: [...imports] };
}

function resolveLibRoot() {
  if(fs.existsSync(libRoot)) return libRoot;
  const candidate = path.resolve(path.dirname(file), "..", libRoot);
  if(fs.existsSync(candidate)) return candidate;
  return libRoot;
}

const effectiveLibRoot = resolveLibRoot();
const libFiles = walkJs(effectiveLibRoot);
const libIndex = libFiles.map(lf => {
  const normRoot = effectiveLibRoot.replace(/\/+$/, "");
  const rel = lf.startsWith(normRoot + "/") ? lf.slice(normRoot.length + 1).replace(/\.js$/, "") : lf.replace(/^lib\//, "").replace(/\.js$/, "");
  const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
  const base = rel.split("/").pop();
  const { names, imports } = extractExportsAndImports(lf);
  return {
    file: lf,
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
// Line helpers
// ---------------------------------------------------------------------------
function lineOf(offset) {
  let n = 1;
  for(let i = 0; i < offset && i < source.length; i++) if(source[i] === "\n") n++;
  return n;
}

function nodeSpan(node) {
  const startLine = node.loc?.start?.line ?? lineOf(node.start);
  const endLine = node.loc?.end?.line ?? lineOf(node.end);
  return { startLine, endLine, span: endLine - startLine + 1 };
}

function matchesGrep(name) {
  if(!grep) return true;
  if(grep.startsWith("/") && grep.lastIndexOf("/") > 0) {
    const last = grep.lastIndexOf("/");
    return new RegExp(grep.slice(1, last), grep.slice(last + 1)).test(name);
  }
  return name.includes(grep);
}

// ---------------------------------------------------------------------------
// AST walking
// ---------------------------------------------------------------------------
function walkAst(node, visit, parent = null, key = null) {
  if(!node || typeof node !== "object") return;
  if(Array.isArray(node)) {
    for(const n of node) walkAst(n, visit, parent, key);
    return;
  }
  if(typeof node.type === "string") visit(node, parent, key);
  for(const k of Object.keys(node)) {
    if(["start", "end", "range", "loc", "type"].includes(k)) continue;
    walkAst(node[k], visit, node, k);
  }
}

function collectPatternNames(pat, out = new Set()) {
  walkAst(pat, n => {
    if(n.type === "Identifier") out.add(n.name);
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
  for(const p of fnNode.params || []) collectPatternNames(p, locals);

  walkAst(fnNode.body, v => {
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

function memberKeyName(keyNode) {
  if(!keyNode) return null;
  if(keyNode.type === "Identifier") return keyNode.name;
  if(keyNode.type === "Literal" || keyNode.type === "StringLiteral") return String(keyNode.value);
  return null;
}

// ---------------------------------------------------------------------------
// Declaration info (supports <class>.<property-name> for class methods)
// ---------------------------------------------------------------------------
function declInfo(node, className = null) {
  if(!node || typeof node !== "object") return null;
  if(node.type === "FunctionDeclaration" && node.id?.name) {
    const fnName = className ? `${className}.${node.id.name}` : node.id.name;
    return { name: fnName, rawName: node.id.name, className, kind: "fn", node, async: !!node.async, generator: !!node.generator };
  }
  if(node.type === "ClassDeclaration" && node.id?.name) {
    return { name: node.id.name, rawName: node.id.name, className: null, kind: "class", node };
  }
  if((node.type === "MethodDefinition" || node.type === "PropertyDefinition") && className) {
    const prop = memberKeyName(node.key);
    const val = node.value;
    if(prop && val && (val.type === "FunctionExpression" || val.type === "ArrowFunctionExpression")) {
      return {
        name: `${className}.${prop}`,
        rawName: prop,
        className,
        kind: "fn",
        node: val,
        wrapNode: node,
        async: !!val.async,
        generator: !!val.generator,
      };
    }
    return null;
  }
  if(node.type === "VariableDeclaration") {
    const out = [];
    for(const d of node.declarations) {
      if(!d.id || d.id.type !== "Identifier" || !d.init) continue;
      const fnName = className ? `${className}.${d.id.name}` : d.id.name;
      if(d.init.type === "FunctionExpression" || d.init.type === "ArrowFunctionExpression") {
        out.push({ name: fnName, rawName: d.id.name, className, kind: "fn", node: d.init, declNode: d, async: !!d.init.async, generator: !!d.init.generator });
      } else if(d.init.type === "ClassExpression") {
        out.push({ name: fnName, rawName: d.id.name, className, kind: "class", node: d.init, declNode: d });
      }
    }
    return out.length ? out : null;
  }
  if(node.type === "ExportNamedDeclaration" || node.type === "ExportDefaultDeclaration") {
    const inner = declInfo(node.declaration, className);
    if(!inner) return null;
    if(Array.isArray(inner)) return inner.map(i => ({ ...i, exported: true, wrapNode: node }));
    return { ...inner, exported: true, wrapNode: node };
  }
  if(node.type === "ExpressionStatement" && node.expression?.type === "AssignmentExpression") {
    const left = node.expression.left,
      right = node.expression.right;
    const raw = left?.type === "Identifier" ? left.name : left?.type === "MemberExpression" && left.property?.name ? left.property.name : null;
    if(!raw) return null;
    const fnName = className ? `${className}.${raw}` : raw;
    if(right?.type === "FunctionExpression" || right?.type === "ArrowFunctionExpression") {
      return { name: fnName, rawName: raw, className, kind: "fn", node: right, wrapNode: node, async: !!right.async, generator: !!right.generator };
    }
    if(right?.type === "ClassExpression") {
      return { name: fnName, rawName: raw, className, kind: "class", node: right, wrapNode: node };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Collect declarations with ancestors
// ---------------------------------------------------------------------------
const allItems = [];

function collectFromBody(body, depth, parentFn, ancestorFns, currentClass = null) {
  if(!Array.isArray(body)) return;
  for(const stmt of body) {
    const infos = declInfo(stmt, currentClass);
    const list = Array.isArray(infos) ? infos : infos ? [infos] : [];

    for(const info of list) {
      const rangeNode = info.wrapNode ?? info.node;
      const loc = nodeSpan(rangeNode);
      const isOneLineArrow = info.kind === "fn" && info.node?.type === "ArrowFunctionExpression" && loc.span === 1;

      allItems.push({
        ...info,
        depth,
        parent: parentFn?.id?.name ?? currentClass ?? null,
        ancestorFns,
        start: rangeNode.start,
        end: rangeNode.end,
        startLine: loc.startLine,
        endLine: loc.endLine,
        span: loc.span,
        isOneLineArrow,
      });

      if(includeNested && depth < maxDepth) {
        const nextClass = info.kind === "class" ? info.rawName : currentClass;
        recurseInto(info.node, depth + 1, info.node, [...ancestorFns, info.node], nextClass);
      }
    }
  }
}

function recurseInto(node, nextDepth, parentFn, ancestorFns, currentClass) {
  if(!node) return;
  if(node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") {
    collectFromBody(node.body?.body ?? [], nextDepth, parentFn, ancestorFns, currentClass);
    return;
  }
  if(node.type === "ClassDeclaration" || node.type === "ClassExpression") {
    const clsName = node.id?.name ?? currentClass;
    for(const el of node.body?.body || []) {
      const mInfo = declInfo(el, clsName);
      if(mInfo) {
        const rangeNode = mInfo.wrapNode ?? mInfo.node;
        const loc = nodeSpan(rangeNode);
        const isOneLineArrow = mInfo.kind === "fn" && mInfo.node?.type === "ArrowFunctionExpression" && loc.span === 1;
        allItems.push({
          ...mInfo,
          depth: nextDepth,
          parent: clsName,
          ancestorFns,
          start: rangeNode.start,
          end: rangeNode.end,
          startLine: loc.startLine,
          endLine: loc.endLine,
          span: loc.span,
          isOneLineArrow,
        });
        if(includeNested && nextDepth < maxDepth && el.value?.body?.body) {
          collectFromBody(el.value.body.body, nextDepth + 1, el.value, [...ancestorFns, el.value], clsName);
        }
      } else if(el.type === "MethodDefinition" && el.value?.body) {
        collectFromBody(el.value.body.body || [], nextDepth, parentFn, ancestorFns, clsName);
      }
    }
  }
}

collectFromBody(ast.body, 0, null, [], null);

// One-line arrow helpers (kept separate; not listed as migratable functions)
const oneLineArrows = allItems.filter(it => it.isOneLineArrow);
const oneLineArrowsByName = new Map();
for(const arrow of oneLineArrows) {
  oneLineArrowsByName.set(arrow.rawName, arrow);
  oneLineArrowsByName.set(arrow.name, arrow);
}

// Migratable candidates exclude 1-line arrow functions
const migratableItems = allItems.filter(it => !it.isOneLineArrow);

// ---------------------------------------------------------------------------
// Top-level bound names + import tracking + call-site index
// ---------------------------------------------------------------------------
const topLevelBound = new Set();
const topLevelDeclNodes = new Map();
const importLocalNames = new Set();

for(const stmt of ast.body) {
  if(stmt.type === "ImportDeclaration") {
    for(const s of stmt.specifiers) if(s.local?.name) importLocalNames.add(s.local.name);
  } else if(stmt.type === "VariableDeclaration") {
    for(const d of stmt.declarations) {
      const names = collectPatternNames(d.id);
      for(const n of names) {
        topLevelBound.add(n);
        topLevelDeclNodes.set(n, stmt);
      }
    }
  } else if((stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") && stmt.id?.name) {
    topLevelBound.add(stmt.id.name);
    topLevelDeclNodes.set(stmt.id.name, stmt);
  } else if(stmt.type === "ExpressionStatement" && stmt.expression?.type === "AssignmentExpression") {
    const left = stmt.expression.left;
    if(left?.type === "Identifier") {
      topLevelBound.add(left.name);
      topLevelDeclNodes.set(left.name, stmt);
    }
  }
}
for(const stmt of ast.body) {
  if(stmt.type === "VariableDeclaration") {
    for(const d of stmt.declarations) {
      if(d.init?.type === "CallExpression" && d.init.callee?.name === "require" && typeof d.init.arguments?.[0]?.value === "string") {
        if(d.id?.type === "Identifier") importLocalNames.add(d.id.name);
        else if(d.id?.type === "ObjectPattern") {
          for(const p of d.id.properties || []) if(p.value?.type === "Identifier") importLocalNames.add(p.value.name);
        }
      }
    }
  }
}

const callSitesByName = new Map();
{
  const fnStack = [];
  function walkCalls(node) {
    if(!node || typeof node !== "object") return;
    if(Array.isArray(node)) {
      for(const n of node) walkCalls(n);
      return;
    }
    const isFn = node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression";
    if(isFn) fnStack.push(node);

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
      walkCalls(node[k]);
    }
    if(isFn) fnStack.pop();
  }
  walkCalls(ast);
}

const fileWrites = new Set();
walkAst(ast, (node, parent, key) => {
  if(node.type === "Identifier" && isReferencePosition(node, parent, key) && isWritePosition(node, parent, key)) {
    fileWrites.add(node.name);
  }
});

function countNestedSpans(item) {
  const inside = migratableItems.filter(o => o !== item && o.start >= item.start && o.end <= item.end && o.depth > item.depth);
  const nestedLines = inside.reduce((s, o) => s + o.span, 0);
  return { nestedCount: inside.length, nestedLines };
}

// ---------------------------------------------------------------------------
// Classification into lib/ (existing file or new file in existing folder)
// ---------------------------------------------------------------------------
function classifyDestination(item, deps) {
  const fnTokens = new Set(tokenize(item.name));
  walkAst(item.node, n => {
    if(!n || typeof n !== "object") return;
    if(n.type === "Identifier" && n.name) for(const t of tokenize(n.name)) fnTokens.add(t);
    if(n.type === "Literal" && typeof n.value === "string") for(const t of tokenize(n.value)) fnTokens.add(t);
  });

  const fnImports = new Set();
  for(const stmt of ast.body) {
    if(stmt.type === "ImportDeclaration" && stmt.source?.value) {
      for(const s of stmt.specifiers) {
        if(s.local?.name && (deps.imports.has(s.local.name) || deps.topDeps.has(s.local.name) || fnTokens.has(s.local.name))) {
          fnImports.add(stmt.source.value);
        }
      }
    }
  }

  const scored = libIndex
    .map(entry => {
      let score = 0;
      const reasons = [];
      if(entry.names.includes(item.rawName || item.name)) {
        score += 100;
        reasons.push("exact export");
      }
      for(const imp of fnImports) {
        const cleaned = imp.replace(/^\.\.?\//, "");
        if((entry.dir && cleaned.includes(entry.dir)) || (entry.base && cleaned.includes(entry.base))) {
          score += 12;
          reasons.push(`imp:${imp}`);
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
        reasons.push(`exp:${expHits.join(",")}`);
      }
      return { ...entry, score, reasons };
    })
    .sort((a, b) => b.score - a.score);

  const best = scored[0];
  if(best && best.score >= classThresh) {
    return {
      destFile: best.file,
      destDir: best.dir || ".",
      isNewFile: false,
      score: best.score,
      reasons: best.reasons,
      label: `${best.rel || best.file} (ex)`,
    };
  }

  let chosenDir = best?.dir || "";
  if(!chosenDir && libIndex.length > 0) {
    const withDir = libIndex.find(e => e.dir);
    chosenDir = withDir ? withDir.dir : "";
  }
  const kebab = `${toKebab(item.rawName || item.name)}.js`;
  const newFile = chosenDir ? path.join(effectiveLibRoot, chosenDir, kebab) : path.join(effectiveLibRoot, kebab);
  const newRel = chosenDir ? `${chosenDir}/${kebab}` : kebab;

  return {
    destFile: newFile,
    destDir: chosenDir || ".",
    isNewFile: true,
    score: best?.score ?? 0,
    reasons: best?.reasons ?? [],
    label: `+${newRel}`,
  };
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
  const closures = new Map();
  const topDeps = new Set();
  const referencedOneliners = new Set();

  for(const refName of refs) {
    if(oneLineArrowsByName.has(refName)) {
      const arrowObj = oneLineArrowsByName.get(refName);
      if(arrowObj && arrowObj.node !== item.node) {
        referencedOneliners.add(arrowObj);
      }
    }
  }

  const calls = callSitesByName.get(item.rawName || item.name) ?? [];

  for(const name of refs) {
    if(locals.has(name)) continue;
    if(importLocalNames.has(name)) {
      imports.add(name);
      continue;
    }

    let closureHit = null;
    for(let i = item.ancestorFns.length - 1; i >= 0; i--) {
      const anc = item.ancestorFns[i];
      const ancParams = new Set();
      for(const p of anc.params || []) collectPatternNames(p, ancParams);
      if(ancParams.has(name)) {
        closureHit = { ancestor: anc, declNode: null, kind: "param" };
        break;
      }

      const bodyStmts = anc.body?.body ?? [];
      for(const stmt of bodyStmts) {
        if(stmt.start <= item.node.start && stmt.end >= item.node.end) continue;
        if(stmt === item.node) continue;
        const bound = new Set();
        if(stmt.type === "VariableDeclaration") for(const d of stmt.declarations) collectPatternNames(d.id, bound);
        else if((stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") && stmt.id?.name) bound.add(stmt.id.name);
        if(bound.has(name)) {
          closureHit = { ancestor: anc, declNode: stmt, kind: stmt.type === "VariableDeclaration" ? "var" : "decl" };
          break;
        }
      }
      if(closureHit) break;
    }

    if(closureHit) {
      const mutatedInFn = writes.has(name);
      const mutatedInFile = fileWrites.has(name);
      const inScopeAtCalls =
        calls.length > 0 &&
        calls.every(cs => {
          if(!cs.enclosingFn) return false;
          const csLocals = collectLocals(cs.enclosingFn);
          if(csLocals.has(name)) return true;
          let cur = cs.enclosingFn;
          while(cur) {
            if(cur === closureHit.ancestor) return true;
            const pIdx = item.ancestorFns.indexOf(cur);
            cur = pIdx > 0 ? item.ancestorFns[pIdx - 1] : null;
          }
          return false;
        });

      let strategy = "arg";
      let reason = "read-only closure available at call sites -> clean parameter";

      if(mutatedInFn || mutatedInFile) {
        strategy = "state";
        reason = mutatedInFn ? "mutated inside function -> needs shared state export" : "mutated outside function -> shared mutable state across scopes";
      } else if(!inScopeAtCalls) {
        strategy = "state";
        reason = calls.length === 0 ? "no local call sites with var in scope -> export as state" : "not in scope at all call sites -> export as state";
      } else if(refs.size > 0 && item.kind === "fn" && (item.node.params?.length ?? 0) >= 4) {
        strategy = "state";
        reason = "function already has many parameters -> export as state";
      }

      closures.set(name, {
        ...closureHit,
        isOneLineArrow: oneLineArrowsByName.has(name),
        mutatedInFn,
        mutatedInFile,
        inScopeAtCalls,
        strategy,
        reason,
      });
      continue;
    }

    if(HOST_GLOBALS.has(name)) {
      globals.add(name);
      continue;
    }
    if(topLevelBound.has(name)) {
      topDeps.add(name);
      continue;
    }

    globals.add(name);
  }

  return { imports, globals, closures, topDeps, referencedOneliners };
}

function duplicationCost(item, deps) {
  let cost = 0;
  cost += deps.imports.size * 1;
  for(const name of deps.topDeps) {
    const node = topLevelDeclNodes.get(name);
    if(node) cost += nodeSpan(node).span;
    else cost += 5;
  }
  let stateClosures = 0;
  for(const [, info] of deps.closures) {
    if(info.strategy === "state") stateClosures++;
  }
  cost += stateClosures * 1;
  return cost;
}

// ---------------------------------------------------------------------------
// Enrich migratable items (excluding 1-line arrow functions)
// ---------------------------------------------------------------------------
const enriched = [];

for(const it of migratableItems) {
  if(parentFilter && it.parent !== parentFilter) continue;
  if(kind === "fn" && it.kind !== "fn") continue;
  if(kind === "class" && it.kind !== "class") continue;
  if(!matchesGrep(it.name)) continue;
  if(it.span < minLines || it.span > maxLines) continue;

  const deps = analyzeDeps(it);
  const { nestedCount, nestedLines } = countNestedSpans(it);
  const dupCost = duplicationCost(it, deps);
  const classification = classifyDestination(it, deps);

  const argClosures = [...deps.closures.entries()].filter(([, c]) => c.strategy === "arg").map(([k]) => k);
  const stateClosures = [...deps.closures.entries()].filter(([, c]) => c.strategy === "state").map(([k]) => k);
  const hasAnyMutation = [...deps.closures.values()].some(c => c.mutatedInFn || c.mutatedInFile);

  const liftsToPureFn = deps.closures.size === 1 && argClosures.length === 1 && !hasAnyMutation && deps.topDeps.size === 0 && deps.imports.size === 0;

  const leverage = it.span;
  const net = leverage - dupCost;

  let closureFriction = 0;
  if(liftsToPureFn) {
    closureFriction = 1;
  } else {
    for(const [, info] of deps.closures) {
      if(info.strategy === "arg") {
        closureFriction += info.mutatedInFn ? 6 : 2.5;
      } else {
        closureFriction += 5;
      }
    }
    if(deps.closures.size >= 3) {
      closureFriction += (deps.closures.size - 2) * 3;
    }
  }

  const friction = closureFriction + deps.imports.size * 2 + deps.topDeps.size * 2 + deps.globals.size * 0.5 + (nestedCount > 0 ? 10 + nestedCount * 2 : 0);

  const existingDestDelta = classification.isNewFile ? 10 : -15;
  const callSiteCount = callSitesByName.get(it.rawName || it.name)?.length ?? 0;
  const argEditCost = argClosures.length * Math.max(1, callSiteCount) * 1.5;
  const netReductionCredit = net > 0 ? Math.min(12, net * 0.25) : 0;

  const cost = Math.max(0.5, friction + argEditCost + existingDestDelta - netReductionCredit);

  const effectiveFriction = Math.max(0.5, friction);
  const gain = net / effectiveFriction;
  const score = net / (1 + friction / 10);

  const liftSummary = deps.closures.size === 0 ? "none" : [...argClosures.map(n => `${n}->arg`), ...stateClosures.map(n => `${n}->state`)].join(", ");

  const itemObj = {
    ...it,
    deps,
    nestedCount,
    nestedLines,
    dupCost,
    leverage,
    net,
    friction,
    cost,
    gain,
    score,
    liftsToPureFn,
    argClosures,
    stateClosures,
    liftSummary,
    classification,
    destLabel: classification.label,
    importCount: deps.imports.size,
    globalCount: deps.globals.size,
    closureCount: deps.closures.size,
    topDepCount: deps.topDeps.size,
  };
  itemObj.segment = classifySegment(itemObj);
  enriched.push(itemObj);
}

// ---------------------------------------------------------------------------
// Group similar functions by shared closure vars & shared destination
// ---------------------------------------------------------------------------
const closureToItems = new Map();
for(const it of enriched) {
  for(const cName of it.deps.closures.keys()) {
    if(!closureToItems.has(cName)) closureToItems.set(cName, []);
    closureToItems.get(cName).push(it);
  }
}

const similarityClusters = [];
{
  const visited = new Set();
  for(const it of enriched) {
    if(visited.has(it.name)) continue;
    const sharedClosurePeers = new Set();
    for(const cName of it.deps.closures.keys()) {
      for(const peer of closureToItems.get(cName) ?? []) {
        if(peer.name !== it.name) sharedClosurePeers.add(peer);
      }
    }
    const sameDestPeers = enriched.filter(o => o.name !== it.name && o.classification.destFile === it.classification.destFile);

    const groupMembers = [it, ...sharedClosurePeers];
    if(groupMembers.length >= 2) {
      for(const m of groupMembers) visited.add(m.name);
      const commonClosures = [...new Set(groupMembers.flatMap(m => [...m.deps.closures.keys()]))];
      similarityClusters.push({
        key: commonClosures.slice(0, 3).join("+") || it.classification.destLabel,
        members: groupMembers.map(m => m.name),
        closures: commonClosures,
        dest: it.classification.destLabel,
        type: "shared-closure",
      });
    } else if(sameDestPeers.length >= 1) {
      const destGroup = [it, ...sameDestPeers];
      for(const m of destGroup) visited.add(m.name);
      similarityClusters.push({
        key: it.classification.destLabel,
        members: destGroup.map(m => m.name),
        closures: [],
        dest: it.classification.destLabel,
        type: "shared-dest",
      });
    }
  }
}

const clusterByMember = new Map();
for(const cl of similarityClusters) {
  for(const m of cl.members) {
    if(!clusterByMember.has(m)) clusterByMember.set(m, cl.key);
  }
}
for(const it of enriched) {
  it.clusterKey = clusterByMember.get(it.name) ?? "-";
}

// ---------------------------------------------------------------------------
// Curation & sorting (default: sort by cost ascending = cheapest first)
// ---------------------------------------------------------------------------
const totalExtractable = enriched.reduce((s, it) => s + it.span, 0);

let shown = [...enriched];

const comparator = (a, b) => {
  if(sortBy === "name") return a.name.localeCompare(b.name);
  if(sortBy === "lines") return b.span - a.span;
  if(sortBy === "hardness") return a.friction - b.friction;
  if(sortBy === "score") return b.score - a.score;
  if(sortBy === "net") return b.net - a.net || a.cost - b.cost;
  if(sortBy === "gain") return b.gain - a.gain || a.cost - b.cost;
  return a.cost - b.cost || b.net - a.net;
};

shown.sort(comparator);

if(!showAll && thresholds.length > 0 && totalExtractable > 0) {
  const maxPct = thresholds[thresholds.length - 1];
  const maxTargetLines = (totalExtractable * maxPct) / 100;
  const curated = [];
  let acc = 0;
  for(const it of shown) {
    if(acc >= maxTargetLines && curated.length > 0) break;
    curated.push(it);
    acc += it.span;
  }
  shown = curated;
}

// Determine which 1-line arrow helpers are used inside the *listed* (shown) migratable functions
const usedOneliners = []; // { arrow, users: string[] }
{
  const shownByName = new Set(shown.map(s => s.name));
  for(const arrow of oneLineArrows) {
    const users = [];
    for(const s of shown) {
      if(!shownByName.has(s.name)) continue;
      const usesArrow = [...s.deps.referencedOneliners].some(a => a === arrow);
      if(usesArrow && !users.includes(s.name)) {
        users.push(s.name);
      }
    }
    if(users.length >= 1) {
      usedOneliners.push({ arrow, users });
    }
  }
}

// ---------------------------------------------------------------------------
// Migration plan generator (e.g. until 25%, cheapest first)
// ---------------------------------------------------------------------------
function buildMigrationPlan(targetPercent) {
  if(totalExtractable <= 0) return { items: [], coveredLines: 0, targetLines: 0, pct: 0 };
  const targetLines = (totalExtractable * targetPercent) / 100;

  const ranked = [...enriched].sort((a, b) => a.cost - b.cost || b.net - a.net);

  const selected = [];
  let coveredLines = 0;

  for(const it of ranked) {
    if(coveredLines >= targetLines) break;
    if(it.net <= 0) continue;
    const overlapsChosen = selected.some(s => (it.start >= s.start && it.end <= s.end) || (s.start >= it.start && s.end <= it.end));
    if(overlapsChosen) continue;

    selected.push(it);
    coveredLines += it.span;
  }

  const lines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    `# Migration plan for ${file} up to ${targetPercent}% of extractable lines (cheapest first)`,
    `# Target: ${Math.ceil(targetLines)} / ${totalExtractable} lines | Selected: ${selected.length} items (${coveredLines} lines, ${((100 * coveredLines) / totalExtractable).toFixed(1)}%)`,
    "",
  ];

  for(const it of selected) {
    const args = ["qjsm", moverScript, JSON.stringify(file), JSON.stringify(it.name)];
    if(it.argClosures.length > 0) {
      args.push(`--lift-arg=${JSON.stringify(`${it.name}:${it.argClosures.join(",")}`)}`);
    }
    if(it.stateClosures.length > 0) {
      args.push(`--lift-state=${JSON.stringify(`${it.name}:${it.stateClosures.join(",")}`)}`);
    }
    args.push("--move");

    const notes = [];
    notes.push(`cost=${it.cost.toFixed(1)}`);
    notes.push(`dest=${it.destLabel}`);
    if(it.liftsToPureFn) notes.push(`pure via arg (${it.argClosures[0]})`);
    else if(it.closureCount > 0) notes.push(`closures: ${it.liftSummary}`);
    else notes.push("no closures");
    notes.push(`${it.span}L, gain=${it.gain.toFixed(2)}`);

    lines.push(`# ${it.name} (${notes.join(" | ")})`);
    for(const [cName, cInfo] of it.deps.closures) {
      lines.push(`#   - ${cName}: ${cInfo.strategy} (${cInfo.reason})`);
    }
    lines.push(args.join(" "));
    lines.push("");
  }

  return {
    items: selected,
    coveredLines,
    targetLines,
    pct: (100 * coveredLines) / totalExtractable,
    script: lines.join("\n"),
  };
}

// ---------------------------------------------------------------------------
// JSON output
// ---------------------------------------------------------------------------
if(asJson) {
  console.log(
    JSON.stringify(
      {
        items: shown.map(it => ({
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
          cost: Number(it.cost.toFixed(2)),
          gain: Number(it.gain.toFixed(2)),
          score: Number(it.score.toFixed(2)),
          segment: it.segment,
          cluster: it.clusterKey,
          destination: it.classification,
          liftsToPureFn: it.liftsToPureFn,
          argClosures: it.argClosures,
          stateClosures: it.stateClosures,
          closureDetails: Object.fromEntries(
            [...it.deps.closures.entries()].map(([k, v]) => [
              k,
              {
                strategy: v.strategy,
                mutatedInFn: v.mutatedInFn,
                mutatedInFile: v.mutatedInFile,
                inScopeAtCalls: v.inScopeAtCalls,
                reason: v.reason,
              },
            ]),
          ),
          imports: [...it.deps.imports],
          globals: [...it.deps.globals],
          closures: [...it.deps.closures.keys()],
          topDeps: [...it.deps.topDeps],
          nestedCount: it.nestedCount,
        })),
        usedOneLineArrows: usedOneliners.map(({ arrow, users }) => ({
          name: arrow.name,
          line: arrow.startLine,
          usedBy: users,
        })),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Plan output
// ---------------------------------------------------------------------------
if(planPct !== null) {
  const plan = buildMigrationPlan(planPct);
  if(planOutFile) {
    fs.writeFileSync(planOutFile, plan.script, "utf8");
    fs.chmodSync(planOutFile, 0o755);
    console.log(`\n${bold("Migration plan written to:")} ${planOutFile}`);
    console.log(`Target: ${planPct}% (${Math.ceil(plan.targetLines)}L) | Planned: ${plan.items.length} items (${plan.coveredLines}L / ${plan.pct.toFixed(1)}%)\n`);
  }
  console.log(plan.script);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Print table (responsive to terminal width, never wrapping)
// ---------------------------------------------------------------------------
const closureUserCount = enriched.filter(i => i.closureCount > 0).length;
const existingDestCount = enriched.filter(i => !i.classification.isNewFile).length;

outLine(`\n${bold("File:")} ${path.basename(file)}  ${dim(`(${totalLines}L, ${termCols} cols)`)}`);
outLine(
  `${bold("Migratable:")} ${enriched.length}  ${bold("Lines:")} ${totalExtractable}  ${bold("Closures:")} ${closureUserCount}  ${bold("Existing lib:")} ${existingDestCount}  ${bold("Sort:")} ${sortBy}`,
);
if(!showAll) {
  const shownLines = shown.reduce((s, it) => s + it.span, 0);
  outLine(`${bold("Shown:")} ${shown.length} (${((100 * shownLines) / Math.max(1, totalExtractable)).toFixed(1)}%)`);
}
outLine(dim("Seg: ") + cyan("S0 cheap+ex-lib") + dim(" · ") + magenta("S1 low-cost") + dim(" · ") + blue("S2 mod") + dim(" · ") + dim(slate("S3 heavy")));
outLine("");

const W_IDX = 3;
const W_SEG = 3;
const W_LINES = 5;
const W_NET = 5;
const W_COST = 5;
const W_GAIN = 6;
const W_CLO = 3;
const W_TOP = 3;
const W_NEST = 4;
const W_RANGE = 11;
const GAP = 2;

const fixedWidth = W_IDX + GAP + W_SEG + GAP + W_LINES + GAP + W_NET + GAP + W_COST + GAP + W_GAIN + GAP + W_CLO + GAP + W_TOP + GAP + W_NEST + GAP + W_RANGE + GAP;

const availTail = Math.max(16, termCols - fixedWidth);
const maxNameIdeal = Math.max(6, ...shown.map(it => [...it.name].length));
const maxLiftIdeal = Math.max(4, ...shown.map(it => [...it.liftSummary].length));
const maxDestIdeal = Math.max(4, ...shown.map(it => [...it.destLabel].length));

let nameW;
let liftW;
let destW;

if(availTail >= maxNameIdeal + maxLiftIdeal + maxDestIdeal + GAP * 2) {
  nameW = maxNameIdeal;
  liftW = maxLiftIdeal;
  destW = maxDestIdeal;
} else if(availTail >= 36) {
  nameW = Math.max(10, Math.min(maxNameIdeal, Math.floor(availTail * 0.36)));
  liftW = Math.max(6, Math.min(maxLiftIdeal, Math.floor(availTail * 0.26)));
  destW = Math.max(8, availTail - nameW - liftW - GAP * 2);
} else if(availTail >= 22) {
  nameW = Math.max(8, Math.floor(availTail * 0.55));
  liftW = Math.max(4, availTail - nameW - GAP);
  destW = 0;
} else {
  nameW = Math.max(6, availTail);
  liftW = 0;
  destW = 0;
}

function formatTableRow(cells) {
  const parts = [
    String(cells.idx).padStart(W_IDX),
    String(cells.seg).padStart(W_SEG),
    String(cells.lines).padStart(W_LINES),
    String(cells.net).padStart(W_NET),
    String(cells.cost).padStart(W_COST),
    String(cells.gain).padStart(W_GAIN),
    String(cells.clo).padStart(W_CLO),
    String(cells.top).padStart(W_TOP),
    String(cells.nest).padStart(W_NEST),
    String(cells.range).padStart(W_RANGE),
    padOrTrunc(cells.name, nameW),
  ];
  if(liftW > 0) parts.push(padOrTrunc(cells.lift, liftW));
  if(destW > 0) parts.push(padOrTrunc(cells.dest, destW));
  return clampLine(parts.join(" ".repeat(GAP)), termCols);
}

const headerText = formatTableRow({
  idx: "#",
  seg: "seg",
  lines: "lines",
  net: "net",
  cost: "cost",
  gain: "gain",
  clo: "clo",
  top: "top",
  nest: "nest",
  range: "range",
  name: "name",
  lift: "lift",
  dest: "dest",
});

outLine(bold(headerText));
outLine(dim("─".repeat(Math.max(1, Math.min(termCols, visibleLen(headerText))))));

let idx = 1;
for(const it of shown) {
  const color = segmentColor(it.segment);
  const range = `${it.startLine}-${it.endLine}`;
  const segLabel = `S${it.segment}`;

  const rowText = formatTableRow({
    idx: idx++,
    seg: segLabel,
    lines: it.span,
    net: it.net,
    cost: it.cost.toFixed(1),
    gain: it.gain.toFixed(1),
    clo: it.closureCount,
    top: it.topDepCount,
    nest: it.nestedCount,
    range,
    name: it.name,
    lift: it.liftSummary,
    dest: it.destLabel,
  });

  outLine(color(rowText));
}

if(showClosures && similarityClusters.length > 0) {
  outLine("");
  outLine(bold("=== Similar Function Groups ==="));
  for(const cl of similarityClusters.slice(0, 12)) {
    const kindTag = cl.type === "shared-closure" ? "closure" : "dest";
    outLine(`  [${kindTag}:${cl.key}] (${cl.members.length}): ${cl.members.join(", ")}`);
  }
}

const sCounts = { 0: 0, 1: 0, 2: 0, 3: 0 };
const sLines = { 0: 0, 1: 0, 2: 0, 3: 0 };
for(const it of shown) {
  sCounts[it.segment]++;
  sLines[it.segment] += it.span;
}
outLine("");
outLine(
  `${cyan(`■ S0:${sCounts[0]}/${sLines[0]}L`)}  ` +
    `${magenta(`■ S1:${sCounts[1]}/${sLines[1]}L`)}  ` +
    `${blue(`■ S2:${sCounts[2]}/${sLines[2]}L`)}  ` +
    `${dim(slate(`■ S3:${sCounts[3]}/${sLines[3]}L`))}`,
);

// 1-line arrow helpers used within listed migratable functions
if(usedOneliners.length > 0) {
  outLine("");
  outLine(bold("=== 1-Line Arrow Helpers Used by Listed Functions ==="));
  for(const { arrow, users } of usedOneliners) {
    outLine(`${accent(arrow.name)} :${arrow.startLine}`);
    outLine(`  ${dim("used by:")} ${users.join(", ")}`);
  }
}

if(showCode) {
  outLine(`\n${bold("=== CODE ===")}\n`);
  for(const it of shown) {
    const color = segmentColor(it.segment);
    outLine(color(`// ===== ${it.kind} ${it.name} (${it.span}L, net=${it.net}, cost=${it.cost.toFixed(1)}, gain=${it.gain.toFixed(1)}, S${it.segment}) =====`));
    for(const srcLine of source.slice(it.start, it.end).split("\n")) {
      outLine(srcLine);
    }
    outLine("");
  }
}

if(outFile) {
  const parts = [];
  for(const it of shown) {
    parts.push(`// ===== ${it.kind} ${it.name} (${it.span} lines) =====`);
    parts.push(source.slice(it.start, it.end));
    parts.push("");
  }
  fs.writeFileSync(outFile, parts.join("\n"), "utf8");
  outLine(`\nWrote ${shown.length} blocks to ${outFile}`);
}
