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
 */

import fs from "fs";
import path from "path";
import { execSync, spawn } from "child_process";
import { fileURLToPath } from "url";
import { parse } from "../../plot-cv/lib/meriyah.js";

let scheduleRenderTui = null; /* set by runTui() */

/* ---------------------------------------------------------------------------
   CLI
   --------------------------------------------------------------------------- */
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
let smokeTestCmd = null;
let commitEach = false;
let commitMessageTpl = "migrate(%F): extract %N";
let requireCleanTree = false;
let noRollbackOnFailure = false;
let planDependencyOrder = true;
let showHelp = false;
let callerBiasThresh = 3;
let excludePatterns = [];
let onlyExisting = false;
const CATCHALL_FILES = new Set(["look", "util", "utils", "helpers", "misc", "common"]);
let semanticAllowAnchoredOverride = true;

/* semantic search (CodeRankEmbed via coderank-query.js) */
let useSemantic = false;
let semanticIndex = null;
let semanticScript = null;
let semanticModel = null;
let semanticThresh = 0.2;
let semanticTop = 5;
let semanticQjsm = "qjsm";
let semanticVerbose = true;
let semanticCache = new Map();
let semanticMargin = 0.1;
let noSemanticOverride = false;
let semanticNoAnchoredOverride = false;
let semanticStrongThresh = 0.5;
let semanticStrongMargin = 0.15;
let semanticAuto = false;
let noAutoSemantic = false;
let semanticVerboseExplicit = false;
/* ---------------------------------------------------------------------------
   TUI flag (add near other flag parsing)
   --------------------------------------------------------------------------- */
let tui = false;

for(const a of argv) {
  if(a === "--all") showAll = true;
  else if(a === "--help" || a === "-h") showHelp = true;
  else if(a === "--tui") tui = true;
  else if(a === "--existing") onlyExisting = true;
  else if(a === "--semantic-no-anchored-override") {
    semanticNoAnchoredOverride = true;
    semanticAllowAnchoredOverride = false;
    useSemantic = true;
  } else if(a === "--no-semantic") {
    noAutoSemantic = true;
  } else if(a.startsWith("--caller-bias=")) callerBiasThresh = parseInt(a.slice(14), 10);
  else if(a.startsWith("--exclude=")) excludePatterns.push(a.slice(10));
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
  else if(a.startsWith("--smoke-test=")) smokeTestCmd = a.slice(13);
  else if(a === "--commit") commitEach = true;
  else if(a.startsWith("--commit-msg=")) commitMessageTpl = a.slice(13);
  else if(a === "--require-clean") requireCleanTree = true;
  else if(a === "--no-rollback-on-fail") noRollbackOnFailure = true;
  else if(a === "--dep-order") planDependencyOrder = true;
  else if(a === "--no-dep-order") planDependencyOrder = false;
  else if(a === "--no-color") useColor = false;
  else if(a === "--semantic") useSemantic = true;
  else if(a.startsWith("--semantic-index=")) {
    semanticIndex = a.slice(17);
    useSemantic = true;
  } else if(a.startsWith("--semantic-script=")) {
    semanticScript = a.slice(18);
    useSemantic = true;
  } else if(a.startsWith("--semantic-model=")) {
    semanticModel = a.slice(17);
    useSemantic = true;
  } else if(a.startsWith("--semantic-thresh=")) {
    semanticThresh = parseFloat(a.slice(18));
    useSemantic = true;
  } else if(a.startsWith("--semantic-top=")) {
    semanticTop = parseInt(a.slice(15), 10) || 5;
    useSemantic = true;
  } else if(a.startsWith("--qjsm=")) {
    semanticQjsm = a.slice(8);
    useSemantic = true;
  } else if(a === "--no-semantic-verbose") semanticVerbose = false;
  else if(a === "--semantic-verbose") {
    semanticVerbose = true;
    semanticVerboseExplicit = true;
  } else if(a.startsWith("--semantic-margin=")) {
    semanticMargin = parseFloat(a.slice(18)) || 0.1;
    useSemantic = true;
  } else if(a === "--semantic-no-override") {
    noSemanticOverride = true;
    useSemantic = true;
  } else if(a.startsWith("--semantic-strong-thresh=")) {
    semanticStrongThresh = parseFloat(a.slice(24)) || 0.5;
    useSemantic = true;
  } else if(a.startsWith("--semantic-strong-margin=")) {
    semanticStrongMargin = parseFloat(a.slice(24)) || 0.15;
    useSemantic = true;
  } else if(!a.startsWith("--") && !file) file = a;
}

const HELP_TEXT = `extract-js.js — grade and plan migrations of functions/classes into lib/

Usage:
  bun tools/extract-js.js <file.js> [options]
  bun tools/extract-js.js --help

Selection & display
  --all                     Show all migratable declarations (no curation)
  --top-only                Only ast.body declarations
  --nested                  Include nested declarations (default)
  --depth=N                 Max nesting depth when scanning nested (default: 2)
  --parent=NAME             Only nested declarations inside this parent
  --min=N                   Minimum line span
  --max=N                   Maximum line span
  --grep=PATTERN            Name filter (substring or /regex/flags)
  --kind=fn|class           Only functions or classes
  --sort=KEY                Sort by: cost|gain|net|lines|hardness|score|name
                            (default: cost, cheapest first)
  --exclude=SPEC            Exclude matching items from display and plan.
                            SPEC forms:
                              parent:NAME   exclude children of NAME
                              NAME          exclude exact/substring name
                              /regex/flags  exclude by regex on item name
                            Repeatable.
  --cols=N                  Override detected terminal width
  --no-color                Disable ANSI colors

Destination classification
  --lib-dir=DIR             Library root for classification (default: lib)
  --thresh=N                Min classification score for existing file (default: 20)
  --caller-bias=N           Max callers for caller-majority destination bias
                            (default: 3; 0 disables caller bias)

Semantic destination refinement (CodeRankEmbed)
  Auto-detection: if <lib-dir>/.coderank-index.json or
  <project-root>/.coderank-index.json exists with valid files/dirs arrays,
  semantic mode is enabled automatically. Pass --no-semantic to disable
  even when an index is present.
  --no-semantic             Disable automatic semantic detection. Explicit
                            --semantic-* flags are also overridden by this flag.
  --semantic                Use CodeRankEmbed to refine destination fit.
                            Invokes coderank-query.js with --text-file holding
                            the function preamble comment + function body.
  --semantic-index=FILE     Path to .coderank-index.json
                            (default: <lib-dir>/.coderank-index.json)
  --semantic-script=FILE    Path to coderank-query.js
                            (default: ../../qjs-ort/examples/coderank-query.js)
  --semantic-model=DIR      CodeRankEmbed model directory
                            (default: ../../qjs-ort/models/sirasagi62--code-rank-embed-onnx)
  --semantic-thresh=N       Min cosine similarity to trust semantic match
                            (default: 0.20)
  --semantic-top=N          Number of candidates to request (default: 5)
  --qjsm=CMD                qjsm binary used to invoke query script (default: qjsm)
  --[no-]semantic-verbose   Log query launch and decision to stderr
  --semantic-margin=N       Required improvement over the current destination's
                            cosine to allow override (default: 0.10)
  --semantic-strong-thresh=N
                            Allow override even of anchored destinations when
                            top semantic match >= N (default: 0.50)
  --semantic-strong-margin=N
                            ...and beats current by >= N cosine (default: 0.15)
  --semantic-no-override    Only flag/annotate; never override static destination
  --semantic-no-anchored-override
                            Never override a destination chosen by an import/caller
                            anchor, even if it is a catch-all file (look/util/...)
  --semantic-allow-catchall-override
                            Allow semantic override of catch-all files (look, util,
                            helpers, misc, common) when semantic match is strong

Output
  --closures                Print detailed closure & similarity cluster breakdown
  --code                    Print source for shown entries
  --json                    Print JSON array (includes deps, dependents, planOrder)
  --out=FILE                Write extracted code for shown entries

Migration planning
  --plan[=PCT]              Plan migration up to PCT% of extractable lines
                            (default: first threshold, e.g. 25)
  --plan-out=FILE           Write generated migration script to FILE
  --existing                Plan only moves landing in existing lib/ files with
                            classification score >= --thresh (no new files).
  --mover=PATH              Path to move-function.js in generated script
                            (default: ./tools/move-function.js)
  --dep-order               Order plan by intra-file dependencies first (default: on)
  --no-dep-order            Disable dependency ordering (cost-only; may cause
                            circular imports)

Generated script behavior
  --smoke-test=CMD          Smoke test run after each migration. Placeholders:
                              %F source file, %N item name, %D dest path
  --commit                  Commit after each successful migration step
  --commit-msg=TPL          Commit message template. Placeholders:
                              %N name, %F source, %D dest label, %P dest path,
                              %L line range, %S span, %K cost, %G gain,
                              %C lift summary
                            (default: "migrate(%F): extract %N")
  --require-clean           Abort if working tree is dirty before a step
  --no-rollback-on-fail     Continue even if a smoke test fails
                            (default: rollback step & abort)
  --thresholds=25,50,75     Curation thresholds used by the table view

Closure lifting
  --lift-arg=NAME:A,B       (mover arg) Pass function-scoped closures as args
  --lift-helper=NAME:A,B    (mover arg) Inline or co-locate function-scoped
                            local helpers (arrow/fn); never exported as state
  --lift-state=NAME:A,B     (mover arg) Export mutable/shared closures as state

The generated plan script accepts a "rollback" argument to revert files and
commits made by that run.

Examples:
  bun tools/extract-js.js repl.js
  bun tools/extract-js.js repl.js --all --sort=gain --closures
  bun tools/extract-js.js repl.js --plan=25 --plan-out=./migration-plan.sh \\
      --smoke-test='node --check %F' --commit --require-clean
  bun tools/extract-js.js repl.js --plan=25 --semantic --semantic-thresh=0.25
`;

if(showHelp || argv.includes("--help") || argv.includes("-h")) {
  console.log(HELP_TEXT);
  process.exit(0);
}

if(!file) {
  console.error(
    "Usage: extract-js.js <file.js> [--all] [--top-only] [--depth=N] [--parent=NAME] [--exclude=SPEC] [--min=N] [--max=N] [--grep=PAT] [--kind=fn|class] [--sort=cost|gain|net|lines|hardness|score|name] [--cols=N] [--lib-dir=DIR] [--thresh=N] [--closures] [--code] [--json] [--out=FILE] [--plan[=PCT]] [--plan-out=FILE] [--existing] [--mover=PATH] [--smoke-test=CMD] [--commit] [--commit-msg=TPL] [--require-clean] [--no-rollback-on-fail] [--dep-order|--no-dep-order] [--no-color] [--thresholds=25,50,75] [--semantic] [--semantic-index=FILE] [--semantic-script=FILE] [--semantic-model=DIR] [--semantic-thresh=N] [--semantic-top=N] [--qjsm=CMD] [--semantic-margin=N] [--semantic-strong-thresh=N] [--semantic-strong-margin=N] [--semantic-no-override] [--semantic-no-anchored-override]",
  );
  process.exit(1);
}

/* ---------------------------------------------------------------------------
   Terminal width detection & strict line clamping
   --------------------------------------------------------------------------- */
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
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\]8;;.*?\x1b\\/g;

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

/* ---------------------------------------------------------------------------
   Colors & Segments (no green/yellow/red)
   --------------------------------------------------------------------------- */
const c = code => s => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const cyan = c("36");
const magenta = c("35");
const blue = c("94");
const slate = c("37");
const accent = c("93");
const dim = c("2");
const bold = c("1");
const orange = c("38;5;208"); /* yellow-orange (256-color) */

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

/* ---------------------------------------------------------------------------
   Parse
   --------------------------------------------------------------------------- */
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

/* ---------------------------------------------------------------------------
   Host globals & lib/ classifier
   --------------------------------------------------------------------------- */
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

/* ---------------------------------------------------------------------------
   Broaden new-file names: strip role suffixes and action prefixes,
   then merge same-dir proposals sharing a stem token into one broader file.
   --------------------------------------------------------------------------- */
const ROLE_SUFFIXES = [
  "-gui",
  "-ui",
  "-view",
  "-pane",
  "-widget",
  "-control",
  "-ctl",
  "-helper",
  "-helpers",
  "-util",
  "-utils",
  "-manager",
  "-mgr",
  "-controller",
  "-handler",
  "-hook",
  "-hooks",
  "-tool",
  "-tools",
  "-row",
  "-rows",
  "-item",
  "-items",
  "-list",
  "-entry",
  "-entries",
];

const ACTION_PREFIXES = [
  "render",
  "draw",
  "show",
  "display",
  "format",
  "parse",
  "build",
  "make",
  "create",
  "compute",
  "calculate",
  "handle",
  "process",
  "update",
  "refresh",
  "load",
  "save",
  "get",
  "set",
  "find",
  "read",
  "write",
  "open",
  "close",
  "init",
  "start",
  "stop",
  "run",
  "exec",
  "apply",
  "check",
];

const ACTION_SUFFIXES = ["Now", "All", "Safe", "Checked", "Fast", "Simple", "Lite", "Default"];

function stripCamelSuffix(name) {
  for(const s of ACTION_SUFFIXES) {
    if(name.endsWith(s) && name.length > s.length + 2) return name.slice(0, -s.length);
  }
  return name;
}

function coarsenNewFileRel(relPath, fnName) {
  const dir = path.dirname(relPath) === "." ? "" : path.dirname(relPath);
  const base = path.basename(relPath, ".js");

  let stem = base;

  for(const suf of ROLE_SUFFIXES) {
    if(stem.endsWith(suf) && stem.length > suf.length + 1) {
      stem = stem.slice(0, -suf.length);
      break;
    }
  }

  for(const pre of ACTION_PREFIXES) {
    if(stem.startsWith(pre + "-") && stem.length > pre.length + 2) {
      stem = stem.slice(pre.length + 1);
      break;
    }
  }

  const camelRaw = stripCamelSuffix(fnName || "");
  const roleCamel = /(GUI|Ui|UI|View|Pane|Widget|Helper|Util|Manager|Controller|Handler|Hooks?|Row|Rows|Item|Items|Entry|Entries|List|Tool|Tools)$/;
  if(roleCamel.test(camelRaw)) {
    const stripped = camelRaw.replace(roleCamel, "");
    if(stripped.length >= 3) {
      const parts = toKebab(stripped).split("-").filter(Boolean);
      if(parts.length >= 2) stem = parts.slice(-1)[0];
      else if(parts.length === 1) stem = parts[0];
    }
  }

  const stemParts = stem.split("-").filter(Boolean);
  while(stemParts.length > 1 && ACTION_PREFIXES.includes(stemParts[0])) stemParts.shift();
  while(stemParts.length > 1 && ROLE_SUFFIXES.includes("-" + stemParts[stemParts.length - 1])) stemParts.pop();
  stem = stemParts.join("-");

  const finalBase = (stem || base) + ".js";
  return dir ? `${dir}/${finalBase}` : finalBase;
}

function reconcileNewFileTargets(enriched) {
  const broadGroups = new Map();
  for(const it of enriched) {
    if(!it.classification.isNewFile) continue;
    const destRel = it.classification.label.replace(/^\+/, "");
    const dir = path.dirname(destRel);
    const base = path.basename(destRel, ".js");
    const firstTok = base.split("-")[0];
    if(!firstTok || firstTok.length < 2) continue;
    const key = `${dir}::${firstTok}`;
    if(!broadGroups.has(key)) broadGroups.set(key, []);
    broadGroups.get(key).push(it);
  }

  for(const [key, items] of broadGroups) {
    if(items.length < 2) continue;
    const [dir, firstTok] = key.split("::");
    const broadRel = dir === "." ? `${firstTok}.js` : `${dir}/${firstTok}.js`;
    const broadNoExt = broadRel.replace(/\.js$/, "");
    const existing = libIndex.find(e => e.rel === broadNoExt);

    if(existing) {
      logSemantic(`broad-merge ${key}: ${items.map(i => i.name).join(", ")} -> ${existing.rel} (ex)`);
      for(const it of items) {
        it.classification = {
          ...it.classification,
          destFile: existing.file,
          destDir: existing.dir || ".",
          isNewFile: false,
          label: `${existing.rel} (ex)`,
          reasons: [...(it.classification.reasons || []), `broad-merge:${existing.rel}`],
        };
        it.destLabel = it.classification.label;
      }
    } else {
      logSemantic(`broad-merge ${key}: ${items.map(i => i.name).join(", ")} -> +${broadRel}`);
      for(const it of items) {
        const currentRel = it.classification.label.replace(/^\+/, "");
        if(currentRel === broadRel) continue;
        const newPath = path.join(effectiveLibRoot, broadRel);
        it.classification = {
          ...it.classification,
          destFile: newPath,
          destDir: dir === "." ? "." : dir,
          label: `+${broadRel}`,
          reasons: [...(it.classification.reasons || []), `broad-merge:${broadRel}`],
        };
        it.destLabel = it.classification.label;
      }
    }
  }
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

function findAutoSemanticIndex(libRoot, projectFile) {
  const candidates = [
    path.join(libRoot, ".coderank-index.json"),
    path.join(path.dirname(path.resolve(projectFile)), "lib", ".coderank-index.json"),
    path.join(path.dirname(path.resolve(projectFile)), ".coderank-index.json"),
  ];
  for(const p of candidates) {
    try {
      if(!fs.existsSync(p)) continue;
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      if(j && (Array.isArray(j.files) || Array.isArray(j.dirs))) return p;
    } catch {}
  }
  return null;
}

const effectiveLibRoot = resolveLibRoot();
/* Determine if semantic mode should be auto-enabled */
const semanticIndexPath = findAutoSemanticIndex(effectiveLibRoot, file);
if(!noAutoSemantic && !useSemantic) {
  semanticAuto = !!semanticIndexPath;
}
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

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const explicitSemantic = useSemantic;
/* --no-semantic disables all semantic use, even with explicit flags (opt-out wins) */
if(noAutoSemantic) {
  useSemantic = false;
  semanticAuto = false;
}
if(!useSemantic && semanticAuto && semanticIndexPath) {
  useSemantic = true;
  semanticIndex = semanticIndexPath;
}
if(useSemantic) {
  if(!semanticIndex) semanticIndex = path.resolve(effectiveLibRoot, ".coderank-index.json");
  if(!semanticScript) semanticScript = path.resolve(scriptDir, "../../qjs-ort/examples/coderank-query.js");
  if(!semanticModel) semanticModel = path.resolve(scriptDir, "../../qjs-ort/models/sirasagi62--code-rank-embed-onnx");
}
if(useSemantic) {
  const semMode = semanticAuto ? "auto" : "explicit";
  const semMissing = !fs.existsSync(semanticIndex) || !fs.existsSync(semanticScript) || !fs.existsSync(semanticModel);
  if(semanticAuto && semMissing) {
    process.stderr.write("extract-js: semantic index found but model/query missing; continuing without semantic refinement\n");
    useSemantic = false;
    semanticAuto = false;
  } else if(semanticVerbose) {
    process.stderr.write(`[sem] index=${semanticIndex} auto=${semanticAuto ? "yes" : "no"} mode=${semMode}\n`);
  }
} else if(!noAutoSemantic && !explicitSemantic && !semanticIndexPath && semanticVerboseExplicit) {
  process.stderr.write("[sem] no .coderank-index.json found; staying static-only\n");
}

/* ---------------------------------------------------------------------------
   Line helpers
   --------------------------------------------------------------------------- */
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

function matchesExclude(it) {
  for(const pat of excludePatterns) {
    if(pat.startsWith("parent:")) {
      const p = pat.slice(7);
      if(it.parent === p) return true;
      if(it.ancestorFns?.some(fn => fn.id?.name === p)) return true;
    } else if(pat.startsWith("/") && pat.lastIndexOf("/") > 0) {
      const last = pat.lastIndexOf("/");
      if(new RegExp(pat.slice(1, last), pat.slice(last + 1)).test(it.name)) return true;
    } else {
      if(it.name === pat || it.name.includes(pat)) return true;
    }
  }
  return false;
}

/* ---------------------------------------------------------------------------
   AST walking
   --------------------------------------------------------------------------- */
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

/* ---------------------------------------------------------------------------
   Declaration info
   --------------------------------------------------------------------------- */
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

/* ---------------------------------------------------------------------------
   Collect declarations with ancestors
   --------------------------------------------------------------------------- */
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

const oneLineArrows = allItems.filter(it => it.isOneLineArrow);
const oneLineArrowsByName = new Map();
for(const arrow of oneLineArrows) {
  oneLineArrowsByName.set(arrow.rawName, arrow);
  oneLineArrowsByName.set(arrow.name, arrow);
}

function isMainLocalUnownedArrow(it) {
  if(it.kind !== "fn" || it.isOneLineArrow) return false;
  if(it.node?.type !== "ArrowFunctionExpression") return false;
  if(it.parent !== "main") return false;

  const mainNode = allItems.find(x => x.name === "main" && x.kind === "fn")?.node;
  if(!mainNode) return false;

  const isLocalVarInMain = (mainNode.body?.body ?? []).some(stmt => {
    if(stmt.type !== "VariableDeclaration") return false;
    return stmt.declarations.some(d => d.init && d.init.start <= it.start && d.init.end >= it.end);
  });
  if(!isLocalVarInMain) return false;

  const refName = it.rawName || it.name;
  const callers = callSitesByName.get(refName) ?? [];
  const usedByMainFn = callers.some(cs => {
    if(!cs.enclosingFn) return false;
    const isInsideMain = cs.enclosingFn.start >= mainNode.start && cs.enclosingFn.end <= mainNode.end;
    const isMainItself = cs.enclosingFn === mainNode;
    return isInsideMain && !isMainItself;
  });

  return !usedByMainFn;
}

const migratableItems = allItems.filter(it => !it.isOneLineArrow);

/* ---------------------------------------------------------------------------
   Top-level bound names + import tracking + call-site index
   --------------------------------------------------------------------------- */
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

// Map local imported name -> module specifier (e.g. "runCommand" -> "./lib/run-command.js")
const importOriginByLocal = new Map();
for(const stmt of ast.body) {
  if(stmt.type === "ImportDeclaration" && stmt.source?.value) {
    for(const s of stmt.specifiers) {
      if(s.local?.name) importOriginByLocal.set(s.local.name, stmt.source.value);
    }
  } else if(stmt.type === "VariableDeclaration") {
    for(const d of stmt.declarations) {
      if(d.init?.type === "CallExpression" && d.init.callee?.name === "require" && typeof d.init.arguments?.[0]?.value === "string") {
        const spec = d.init.arguments[0].value;
        if(d.id?.type === "Identifier") importOriginByLocal.set(d.id.name, spec);
        else if(d.id?.type === "ObjectPattern") {
          for(const p of d.id.properties || []) {
            if(p.value?.type === "Identifier") importOriginByLocal.set(p.value.name, spec);
          }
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

// Count total identifier references to each name across the file
const refCountByName = new Map();
walkAst(ast, (node, parent, key) => {
  if(node.type === "Identifier" && isReferencePosition(node, parent, key)) {
    refCountByName.set(node.name, (refCountByName.get(node.name) || 0) + 1);
  }
});

// Count references to `targetName` inside a specific AST subtree
function countRefsInNode(root, targetName) {
  let n = 0;
  walkAst(root, (node, parent, key) => {
    if(node.type === "Identifier" && node.name === targetName && isReferencePosition(node, parent, key)) n++;
  });
  return n;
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

function declScopeLabel(item, closureHit) {
  const Y = "\x1b[38;5;214m";
  const CY = "\x1b[36m";
  const D = "\x1b[2m";
  const R = "\x1b[0m";
  const reset = useColor ? R : "";
  const nameC = s => (useColor ? Y + s + R : s);
  const dimC = s => (useColor ? D + s + R : s);
  const cyanC = s => (useColor ? CY + s + R : s);

  const parts = [];

  const scopeNames = [];
  for(const anc of item.ancestorFns || []) {
    if(anc.type === "FunctionDeclaration") {
      scopeNames.push(cyanC("function") + " " + nameC(anc.id?.name ?? "(anon)"));
    } else if(anc.type === "FunctionExpression" || anc.type === "ArrowFunctionExpression") {
      const owner = anc.id?.name;
      scopeNames.push(cyanC("function") + " " + nameC(owner ?? "(anonymous)"));
    } else if(anc.type === "ClassDeclaration" || anc.type === "ClassExpression") {
      scopeNames.push(cyanC("class") + " " + nameC(anc.id?.name ?? "(anon)"));
    }
  }
  if(scopeNames.length) {
    parts.push(scopeNames.join(dimC(" › ")));
  }

  const declNode = closureHit.declNode ?? closureHit.ancestor;
  const lineNo = declNode?.loc?.start?.line ?? (declNode?.start != null ? lineOf(declNode.start) : null);
  if(lineNo) parts.push(fileLinkLabel(path.basename(file), lineNo));
  return parts.join(dimC(" · "));
}

function fileLinkLabel(base, line) {
  // Visible text: repl.js:4017
  const label = `${base}:${line}`;
  if(!useColor) return label;
  // OSC 8 hyperlink: \x1b]8;;URL\x1b\\LABEL\x1b]8;;\x1b\\
  // Underline the label so it reads as a link (4 = underline, 24 = no underline)
  const abs = path.resolve(file);
  const url = `file://${abs}#L${line}`;
  return `\x1b]8;;${url}\x1b\\\x1b[4m${label}\x1b[24m\x1b]8;;\x1b\\`;
}
/* ---------------------------------------------------------------------------
   Semantic destination refinement via CodeRankEmbed (coderank-query.js)
   --------------------------------------------------------------------------- */
function logSemantic(...args) {
  if(!useSemantic || !semanticVerbose) return;
  if(tui && !semanticVerboseExplicit) return;
  const prefix = useColor ? "\x1b[35m[sem]\x1b[0m" : "[sem]";
  console.error(`${prefix} ${args.join(" ")}`);
}

function extractPreambleComment(startOffset) {
  const lineStart = source.lastIndexOf("\n", Math.max(0, startOffset - 1)) + 1;
  if(lineStart <= 0) return "";

  let cursor = source.lastIndexOf("\n", lineStart - 2);
  if(cursor < 0) return "";

  const collected = [];
  while(cursor >= 0) {
    const nextNl = source.indexOf("\n", cursor + 1);
    const lineEnd = nextNl < 0 ? source.length : nextNl;
    const line = source.slice(cursor + 1, lineEnd);
    const trimmed = line.trim();

    if(trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*") || trimmed.startsWith("*/")) {
      collected.unshift(line);
      if(cursor === 0) break;
      cursor = source.lastIndexOf("\n", cursor - 1);
    } else {
      break;
    }
  }

  while(collected.length && collected[0].trim() === "") collected.shift();
  return collected.join("\n");
}

function extractFunctionCard(item) {
  const preamble = extractPreambleComment(item.start);
  const body = source.slice(item.start, item.end);
  return [preamble, body].filter(Boolean).join("\n");
}

/* Async version of querySemantic using child_process.spawn so the TUI stays responsive. */
function querySemanticAsync(item) {
  const cacheKey = `${item.name}:${item.start}:${item.end}`;
  if(semanticCache.has(cacheKey)) return Promise.resolve(semanticCache.get(cacheKey));

  const card = extractFunctionCard(item);
  const tmp = path.join(process.cwd(), `.semantic-card-${process.pid}-${item.start}.txt`);

  logSemantic(`launch (async): ${semanticQjsm} ${semanticScript} ${semanticIndex} --text-file=${tmp}`);

  return new Promise(resolve => {
    try {
      fs.writeFileSync(tmp, card, "utf8");
    } catch(err) {
      logSemantic(`async write failed: ${err.message}`);
      return resolve(null);
    }

    const args = [semanticScript, semanticIndex, `--text-file=${tmp}`, `--model=${semanticModel}`, `--top=${semanticTop}`];

    const child = spawn(semanticQjsm, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let errOut = "";

    child.stdout.on("data", d => {
      out += d.toString("utf8");
    });
    child.stderr.on("data", d => {
      errOut += d.toString("utf8");
    });

    child.on("error", err => {
      try {
        fs.unlinkSync(tmp);
      } catch {}
      logSemantic(`async query failed: ${err.message}`);
      semanticCache.set(cacheKey, null);
      resolve(null);
    });

    child.on("close", code => {
      try {
        fs.unlinkSync(tmp);
      } catch {}
      if(code !== 0) {
        logSemantic(`async query exit ${code}: ${errOut.split("\n")[0]}`);
        semanticCache.set(cacheKey, null);
        return resolve(null);
      }
      const rows = [];
      for(const line of out.split("\n")) {
        const m = line.match(/^\s*([0-9.]+)\s+\[(file|dir)\]\s+(.+)$/);
        if(m) rows.push({ sim: parseFloat(m[1]), kind: m[2], path: m[3].trim() });
      }
      const result = rows.length ? rows : null;
      semanticCache.set(cacheKey, result);
      resolve(result);
    });
  });
}

function applySemanticClassification(item) {
  const rows = querySemantic(item);
  if(!rows || !rows.length) {
    logSemantic(`decision ${item.name}: no semantic candidates (kept static ${item.destLabel})`);
    return;
  }
  applySemanticRows(item, rows);
}

function applySemanticRows(item, rows) {
  const staticDest = item.classification.destFile;
  const staticIsNew = item.classification.isNewFile;
  const staticReasons = item.classification.reasons || [];

  if(!rows || !rows.length) {
    logSemantic(`decision ${item.name}: no semantic candidates (kept static ${item.destLabel})`);
    return;
  }

  const normRoot = effectiveLibRoot.replace(/\/+$/, "");
  const currentRel = staticDest.startsWith(normRoot + "/") ? staticDest.slice(normRoot.length + 1).replace(/\.js$/, "") : staticDest.replace(/\.js$/, "");
  const currentBase = path.basename(currentRel);

  const isCatchall = CATCHALL_FILES.has(currentBase.toLowerCase());

  const anchoredReasons = staticReasons.filter(r => r.startsWith("import-origin:") || r.startsWith("imp-file:") || r.startsWith("imp-dir:"));
  const callerBiased = !!item.classification.bias;
  const coarseHit = staticReasons.some(r => r.startsWith("coarse-hit:"));

  const hardAnchored = callerBiased || coarseHit || (anchoredReasons.length > 0 && !isCatchall);

  const currentHit = rows.find(
    r => r.kind === "file" && (r.path === currentRel + ".js" || r.path === currentRel || r.path === path.basename(currentRel) + ".js" || r.path === path.basename(currentRel)),
  );

  const currentSim = currentHit ? currentHit.sim : 0;
  const topHit = rows.find(r => r.kind === "file") || rows[0];

  /* Strong semantic override: allow even for hard anchors when semantics are decisive */
  const strongSemanticOverride =
    !noSemanticOverride &&
    !staticIsNew &&
    topHit &&
    topHit.sim >= semanticStrongThresh &&
    topHit.sim >= currentSim + semanticStrongMargin &&
    !callerBiased &&
    !coarseHit &&
    !semanticNoAnchoredOverride;

  /* Standard override */
  const notHardAnchored = semanticNoAnchoredOverride ? false : !hardAnchored || (semanticAllowAnchoredOverride && isCatchall);
  const standardOverride =
    !noSemanticOverride && !staticIsNew && notHardAnchored && (!currentHit || currentSim < semanticThresh) && topHit && topHit.sim >= semanticThresh && topHit.sim >= currentSim + semanticMargin;

  const canOverride = strongSemanticOverride || standardOverride;
  const overrideKind = strongSemanticOverride ? "strong" : standardOverride ? "standard" : "none";

  logSemantic(
    `compare ${item.name}: static dest=${currentRel}` +
      ` (${currentHit ? `sim=${currentSim.toFixed(4)}` : "not in candidates"})` +
      `, new=${staticIsNew ? "yes" : "no"}` +
      `, anchored=${anchoredReasons.length ? "yes" : "no"}` +
      `, catchall=${isCatchall ? "yes" : "no"}` +
      `, hardAnchored=${hardAnchored ? "yes" : "no"}` +
      `, threshold=${semanticThresh.toFixed(2)}, margin=${semanticMargin.toFixed(2)}` +
      `, strongThresh=${semanticStrongThresh.toFixed(2)}, strongMargin=${semanticStrongMargin.toFixed(2)}` +
      `, best=${topHit.path} (${topHit.sim.toFixed(4)}), canOverride=${canOverride ? overrideKind : "no"}`,
  );

  if(canOverride) {
    const targetRel = topHit.path.replace(/\.js$/, "");
    const targetAbs = path.join(normRoot, targetRel + ".js");

    if(fs.existsSync(targetAbs)) {
      logSemantic(`override ${item.name} [${overrideKind}]: ${currentRel} -> ${targetRel}` + ` (top ${topHit.sim.toFixed(4)} vs current ${currentSim.toFixed(4)})`);
      item.classification = {
        ...item.classification,
        destFile: targetAbs,
        destDir: path.dirname(targetAbs),
        isNewFile: false,
        label: `${targetRel} (sem)`,
        semantic: {
          sim: topHit.sim,
          currentSim,
          top: rows.slice(0, 3),
          overriddenFrom: currentRel,
          threshold: semanticThresh,
          margin: semanticMargin,
          kind: overrideKind,
        },
      };
      item.destLabel = item.classification.label;
      return;
    }
  }

  const flagged = currentSim < semanticThresh && !staticIsNew;
  logSemantic(`keep ${item.name}: ${currentRel}` + ` (${staticIsNew ? "new file" : flagged ? "LOW" : "ok"} sim=${currentSim.toFixed(4)})`);

  item.classification = {
    ...item.classification,
    semantic: {
      sim: currentSim,
      flagged,
      top: rows.slice(0, 3),
      threshold: semanticThresh,
      margin: semanticMargin,
    },
  };
}

/* ---------------------------------------------------------------------------
   Lazy semantic classification (TUI on-demand) — serialized queue
   --------------------------------------------------------------------------- */
const semanticApplied = new Set();
const semanticStatus = new Map(); /* item -> "pending" | "queued" | "running" | "done" | "error" | "off" */

/* Serial queue for semantic queries: only one qjsm process runs at a time */
const semanticQueue = [];
let semanticQueueRunning = false;

function semanticStatusOf(item) {
  if(!useSemantic) return "off";
  if(semanticStatus.has(item)) return semanticStatus.get(item);
  return "pending";
}

async function drainSemanticQueue() {
  if(semanticQueueRunning) return;
  semanticQueueRunning = true;

  while(semanticQueue.length > 0) {
    const item = semanticQueue.shift();
    if(!item || semanticApplied.has(item)) continue;

    semanticApplied.add(item);
    semanticStatus.set(item, "running");
    scheduleRenderTui?.();

    try {
      const rows = await querySemanticAsync(item);
      applySemanticRows(item, rows);
      semanticStatus.set(item, "done");
    } catch(err) {
      semanticStatus.set(item, "error");
      logSemantic(`lazy semantic failed for ${item.name}: ${err.message?.split("\n")[0] ?? err}`);
    }
    scheduleRenderTui?.();
  }

  semanticQueueRunning = false;
}

function ensureSemanticForItem(item) {
  if(!useSemantic) return;
  if(semanticApplied.has(item)) return;
  if(semanticStatus.get(item) === "running" || semanticStatus.get(item) === "queued") return;

  semanticStatus.set(item, "queued");
  semanticQueue.push(item);
  scheduleRenderTui?.();

  /* Kick the drain loop; it returns immediately if already running */
  drainSemanticQueue();
}

/* ---------------------------------------------------------------------------
   Classification into lib/
   --------------------------------------------------------------------------- */
function classifyDestination(item, deps) {
  const fnTokens = new Set(tokenize(item.name));
  walkAst(item.node, n => {
    if(!n || typeof n !== "object") return;
    if(n.type === "Identifier" && n.name) for(const t of tokenize(n.name)) fnTokens.add(t);
    if(n.type === "Literal" && typeof n.value === "string") for(const t of tokenize(n.value)) fnTokens.add(t);
  });

  const fnImports = new Map();
  for(const stmt of ast.body) {
    if(stmt.type !== "ImportDeclaration" || !stmt.source?.value) continue;
    for(const s of stmt.specifiers) {
      const local = s.local?.name;
      if(!local) continue;
      if(!(deps.imports.has(local) || deps.topDeps.has(local) || fnTokens.has(local))) continue;
      const spec = stmt.source.value;
      const cleaned = spec.replace(/^\.\.?\//, "").replace(/\.js$/, "");
      fnImports.set(cleaned, spec);
    }
  }

  const importAnchoredEntries = (() => {
    if(fnImports.size === 0) return [];
    const hits = [];
    for(const entry of libIndex) {
      if(CATCHALL_FILES.has(entry.base.toLowerCase())) continue;
      for(const [impRel, spec] of fnImports) {
        const inDir = entry.dir && (impRel === entry.dir || impRel.startsWith(entry.dir + "/") || entry.dir.endsWith(impRel));
        const inFile = entry.rel === impRel || entry.base === path.basename(impRel);
        if(inDir || inFile) {
          hits.push({ entry, score: inFile ? 60 : 35, reason: `import-origin:${spec}` });
        }
      }
    }
    return hits;
  })();

  const scored = libIndex
    .map(entry => {
      let score = 0;
      const reasons = [];
      if(entry.names.includes(item.rawName || item.name)) {
        score += 100;
        reasons.push("exact export");
      }
      for(const [impRel, spec] of fnImports) {
        const inDir = entry.dir && (impRel === entry.dir || impRel.startsWith(entry.dir + "/") || entry.dir.endsWith(impRel));
        const inFile = entry.rel === impRel || entry.base === path.basename(impRel);
        if(inFile) {
          score += 60;
          reasons.push(`imp-file:${spec}`);
        } else if(inDir) {
          score += 35;
          reasons.push(`imp-dir:${spec}`);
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

  let best = null;
  if(importAnchoredEntries.length) {
    importAnchoredEntries.sort((a, b) => b.score - a.score);
    const top = importAnchoredEntries[0].entry;
    best = { ...top, score: Math.max(top.score ?? 0, importAnchoredEntries[0].score), reasons: [importAnchoredEntries[0].reason] };
  } else {
    best = scored[0];
  }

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

  let chosenDir = "";
  if(importAnchoredEntries.length) {
    chosenDir = importAnchoredEntries[0].entry.dir || "";
  } else if(best?.dir) {
    chosenDir = best.dir;
  }
  if(!chosenDir && libIndex.length > 0) {
    const withDir = libIndex.find(e => e.dir);
    chosenDir = withDir ? withDir.dir : "";
  }

  const kebab = `${toKebab(item.rawName || item.name)}.js`;
  const rawRel = chosenDir ? `${chosenDir}/${kebab}` : kebab;
  const coarseRel = coarsenNewFileRel(rawRel, item.rawName || item.name);
  const existingCoarse = libIndex.find(e => e.rel === coarseRel.replace(/\.js$/, ""));

  if(existingCoarse) {
    return {
      destFile: existingCoarse.file,
      destDir: existingCoarse.dir || ".",
      isNewFile: false,
      score: best?.score ?? 0,
      reasons: [...(best?.reasons ?? []), `coarse-hit:${coarseRel}`],
      label: `${existingCoarse.rel} (ex)`,
    };
  }

  const newFile = path.join(effectiveLibRoot, coarseRel);
  return {
    destFile: newFile,
    destDir: path.dirname(coarseRel) === "." ? "." : path.dirname(coarseRel),
    isNewFile: true,
    score: best?.score ?? 0,
    reasons: best?.reasons ?? [],
    label: `+${coarseRel}`,
  };
}

/* ---------------------------------------------------------------------------
   Caller-based destination bias
   --------------------------------------------------------------------------- */
function computeCallerVotes(item, enrichedByName, enrichedByNode) {
  const calls = callSitesByName.get(item.rawName || item.name) ?? [];
  const votes = new Map();
  const details = new Map();
  const sourceAbs = path.resolve(file);

  for(const cs of calls) {
    const callerItem = cs.enclosingFn ? enrichedByNode.get(cs.enclosingFn) : null;
    const dest = callerItem ? callerItem.classification.destFile : sourceAbs;
    votes.set(dest, (votes.get(dest) || 0) + 1);
    if(!details.has(dest)) details.set(dest, new Set());
    details.get(dest).add(callerItem ? callerItem.name : "<top-level>");
  }

  return { votes, details, callerCount: calls.length };
}

function pickCallerDestination(item, enrichedByName, enrichedByNode) {
  const { votes, details, callerCount } = computeCallerVotes(item, enrichedByName, enrichedByNode);

  if(callerCount === 0 || callerCount > callerBiasThresh) return null;

  let bestDest = null;
  let bestCount = 0;
  for(const [dest, count] of votes) {
    if(count > bestCount) {
      bestCount = count;
      bestDest = dest;
    }
  }

  const sourceAbs = path.resolve(file);
  if(!bestDest || bestDest === sourceAbs) return null;
  if(bestCount < 2) return null;
  if(bestCount <= (votes.get(sourceAbs) || 0)) return null;

  const callerNames = [...(details.get(bestDest) || [])];
  return {
    destFile: bestDest,
    callerCount,
    voteCount: bestCount,
    totalVotes: callerCount,
    callerNames,
  };
}

/* ---------------------------------------------------------------------------
   Dependency & closure lifting analysis
   --------------------------------------------------------------------------- */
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
      if(arrowObj && arrowObj.node !== item.node) referencedOneliners.add(arrowObj);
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

      const declNode = closureHit.declNode;
      const isFunctionScoped = closureHit.ancestor && closureHit.ancestor.type !== "Program";

      const localFunctionBinding = (() => {
        if(!declNode) return null;
        if(declNode.type === "VariableDeclaration") {
          for(const d of declNode.declarations) {
            const names = collectPatternNames(d.id);
            if(!names.has(name)) continue;
            if(d.init && (d.init.type === "ArrowFunctionExpression" || d.init.type === "FunctionExpression")) return { kind: "var-fn", reassigned: false };
          }
          return null;
        }
        if(declNode.type === "FunctionDeclaration") {
          if(declNode.id?.name === name) return { kind: "fn-decl", reassigned: false };
        }
        return null;
      })();

      const isLocalFunction = !!(localFunctionBinding && isFunctionScoped);
      const isReassigned = mutatedInFn || mutatedInFile;

      let strategy = "arg";
      let reason = "read-only closure available at call sites -> clean parameter";

      if(isLocalFunction && !isReassigned) {
        strategy = "helper";
        reason = "function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)";
      } else if(isLocalFunction && isReassigned) {
        strategy = "state";
        reason = "function-scoped local helper is reassigned -> export let (mutable binding)";
      } else if(mutatedInFn || mutatedInFile) {
        strategy = "state";
        reason = mutatedInFn ? "mutated inside function -> needs shared state export" : "mutated outside function -> shared mutable state across scopes";
      } else if(!inScopeAtCalls) {
        strategy = "state";
        reason = calls.length === 0 ? "no local call sites with var in scope -> export as state" : "not in scope at all call sites -> export as state";

        const isParamOfImmediateAncestor = closureHit.kind === "param" && closureHit.ancestor && closureHit.ancestor === item.ancestorFns[item.ancestorFns.length - 1];
        if(isParamOfImmediateAncestor && !isReassigned) {
          strategy = "arg";
          reason = "enclosing function parameter -> pass as arg";
        }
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
        declScope: declScopeLabel(item, closureHit),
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
  for(const [, info] of deps.closures) if(info.strategy === "state") stateClosures++;
  cost += stateClosures * 1;
  return cost;
}

/* ---------------------------------------------------------------------------
   Enrich migratable items
   --------------------------------------------------------------------------- */
const enriched = [];

for(const it of migratableItems) {
  if(isMainLocalUnownedArrow(it)) continue;
  if(parentFilter && it.parent !== parentFilter) continue;
  if(kind === "fn" && it.kind !== "fn") continue;
  if(kind === "class" && it.kind !== "class") continue;
  if(!matchesGrep(it.name)) continue;
  if(matchesExclude(it)) continue;
  if(it.span < minLines || it.span > maxLines) continue;

  const deps = analyzeDeps(it);
  const { nestedCount, nestedLines } = countNestedSpans(it);
  const dupCost = duplicationCost(it, deps);
  const classification = classifyDestination(it, deps);

  const argClosures = [...deps.closures.entries()].filter(([, c]) => c.strategy === "arg").map(([k]) => k);
  const stateClosures = [...deps.closures.entries()].filter(([, c]) => c.strategy === "state").map(([k]) => k);
  const helperClosures = [...deps.closures.entries()].filter(([, c]) => c.strategy === "helper").map(([k]) => k);
  const hasAnyMutation = [...deps.closures.values()].some(c => c.mutatedInFn || c.mutatedInFile);

  const liftsToPureFn = deps.closures.size === 1 && argClosures.length === 1 && !hasAnyMutation && deps.topDeps.size === 0 && deps.imports.size === 0;

  const leverage = it.span;
  const net = leverage - dupCost;

  let closureFriction = 0;
  if(liftsToPureFn) {
    closureFriction = 1;
  } else {
    for(const [, info] of deps.closures) {
      if(info.strategy === "arg") closureFriction += info.mutatedInFn ? 6 : 2.5;
      else if(info.strategy === "helper") closureFriction += 1.5;
      else closureFriction += 5;
    }
    if(deps.closures.size >= 3) closureFriction += (deps.closures.size - 2) * 3;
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

  const liftSummary = deps.closures.size === 0 ? "none" : [...argClosures.map(n => `${n}->arg`), ...helperClosures.map(n => `${n}->helper`), ...stateClosures.map(n => `${n}->state`)].join(", ");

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
    helperClosures,
    stateClosures,
    liftSummary,
    classification,
    destLabel: classification.label,
    importCount: deps.imports.size,
    globalCount: deps.globals.size,
    closureCount: deps.closures.size,
    topDepCount: deps.topDeps.size,
  };

  const isEntrypoint = it.name === "main" || it.rawName === "main" || (it.kind === "fn" && it.parent === null && /^main$|^run$|^cli$/.test(it.rawName || ""));
  itemObj.isEntrypoint = isEntrypoint;

  itemObj.segment = classifySegment(itemObj);
  enriched.push(itemObj);
}

for(const it of enriched) {
  it.hasNestedMigratableChildren = enriched.some(o => o !== it && o.start >= it.start && o.end <= it.end && o.depth > it.depth);
}

/* ---------------------------------------------------------------------------
   Second-pass destination bias from callers
   --------------------------------------------------------------------------- */
const enrichedByName = new Map();
const enrichedByNode = new Map();
for(const it of enriched) {
  enrichedByName.set(it.name, it);
  if(it.rawName) enrichedByName.set(it.rawName, it);
  enrichedByNode.set(it.node, it);
  if(it.wrapNode) enrichedByNode.set(it.wrapNode, it);
}

const MAX_BIAS_ROUNDS = 3;
let biasChanges = 0;

for(let round = 0; round < MAX_BIAS_ROUNDS; round++) {
  let changed = 0;
  for(const it of enriched) {
    const pick = pickCallerDestination(it, enrichedByName, enrichedByNode);
    if(!pick) continue;
    if(pick.destFile === it.classification.destFile) continue;

    if(it.classification.reasons?.some(r => r.startsWith("import-origin:") || r.startsWith("imp-file:") || r.startsWith("imp-dir:"))) continue;

    const currentIsNew = it.classification.isNewFile;
    const callerIsExisting = libIndex.some(e => path.resolve(e.file) === path.resolve(pick.destFile));
    const alreadyTargeted = enriched.some(o => o !== it && o.classification.destFile === pick.destFile);

    if(!currentIsNew && !callerIsExisting && !alreadyTargeted) continue;

    const relLib = (() => {
      const normRoot = effectiveLibRoot.replace(/\/+$/, "");
      const p = pick.destFile;
      const rel = p.startsWith(normRoot + "/") ? p.slice(normRoot.length + 1).replace(/\.js$/, "") : p;
      return rel;
    })();
    const newLabel = callerIsExisting ? `${relLib} (ex)` : `+${relLib}.js`;

    it.classification = {
      ...it.classification,
      destFile: pick.destFile,
      destDir: path.dirname(pick.destFile),
      isNewFile: !callerIsExisting,
      label: newLabel,
      bias: {
        reason: `caller majority (${pick.voteCount}/${pick.totalVotes})`,
        callers: pick.callerNames,
      },
    };
    it.destLabel = newLabel;
    it.cost = Math.max(0.5, it.cost + (callerIsExisting ? -4 : 4));
    changed++;
  }
  biasChanges += changed;
  if(changed === 0) break;
}

/* ---------------------------------------------------------------------------
   Semantic refinement pass (after caller bias)
   --------------------------------------------------------------------------- */
if(useSemantic) {
  if(!fs.existsSync(semanticIndex)) {
    console.error(`semantic: index not found: ${semanticIndex}`);
    process.exit(1);
  }
  if(!fs.existsSync(semanticScript)) {
    console.error(`semantic: query script not found: ${semanticScript}`);
    process.exit(1);
  }
  if(!fs.existsSync(semanticModel)) {
    console.error(`semantic: model dir not found: ${semanticModel}`);
    process.exit(1);
  }
  logSemantic(`index=${semanticIndex}`);
  logSemantic(`script=${semanticScript}`);
  logSemantic(`model=${semanticModel}`);
  logSemantic(`thresh=${semanticThresh} top=${semanticTop} margin=${semanticMargin} strongThresh=${semanticStrongThresh} strongMargin=${semanticStrongMargin} qjsm=${semanticQjsm}`);
  if(!tui) {
    for(const it of enriched) applySemanticClassification(it);
  }
}

/* Merge same-dir new-file proposals sharing a stem token into one broader file */
reconcileNewFileTargets(enriched);

/* ---------------------------------------------------------------------------
   Intra-file dependency graph between migratable items
   --------------------------------------------------------------------------- */
const itemByName = new Map();
const itemByRawName = new Map();
for(const it of enriched) {
  itemByName.set(it.name, it);
  if(it.rawName) itemByRawName.set(it.rawName, it);
}

function directDepsOf(item) {
  const out = new Set();
  for(const name of item.deps.topDeps) {
    const target = itemByRawName.get(name) ?? itemByName.get(name);
    if(target && target !== item) out.add(target);
  }
  return out;
}

const depsGraph = new Map();
for(const it of enriched) depsGraph.set(it, directDepsOf(it));

function findCycle(items) {
  const WHITE = 0,
    GRAY = 1,
    BLACK = 2;
  const color = new Map(items.map(i => [i, WHITE]));
  const stack = [];
  let cycle = null;

  function dfs(u) {
    color.set(u, GRAY);
    stack.push(u);
    for(const v of depsGraph.get(u) ?? []) {
      if(!color.has(v)) continue;
      if(color.get(v) === GRAY) {
        const idx = stack.indexOf(v);
        cycle = stack.slice(idx).concat([v]);
        return true;
      }
      if(color.get(v) === WHITE && dfs(v)) return true;
    }
    stack.pop();
    color.set(u, BLACK);
    return false;
  }

  for(const it of items) if(color.get(it) === WHITE && dfs(it)) break;
  return cycle;
}

function topoOrder(items) {
  const inDeg = new Map();
  const dependents = new Map();
  for(const it of items) {
    inDeg.set(it, 0);
    dependents.set(it, new Set());
  }
  for(const it of items) {
    for(const dep of depsGraph.get(it) ?? []) {
      if(!inDeg.has(dep)) continue;
      inDeg.set(it, inDeg.get(it) + 1);
      dependents.get(dep).add(it);
    }
  }

  const ready = [];
  for(const it of items) if(inDeg.get(it) === 0) ready.push(it);
  const sortReady = () => ready.sort((a, b) => a.cost - b.cost || b.net - a.net);
  sortReady();

  const out = [];
  while(ready.length) {
    const it = ready.shift();
    out.push(it);
    for(const dep of dependents.get(it) ?? []) {
      inDeg.set(dep, inDeg.get(dep) - 1);
      if(inDeg.get(dep) === 0) ready.push(dep);
    }
    sortReady();
  }

  const leftover = items.filter(i => !out.includes(i)).sort((a, b) => a.cost - b.cost);
  return { order: out, leftover };
}

function dependentsOf(item) {
  const out = [];
  for(const [k, deps] of depsGraph) if(deps.has(item)) out.push(k);
  return out;
}

/* ---------------------------------------------------------------------------
   Group similar functions by shared closure vars & shared destination
   --------------------------------------------------------------------------- */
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
      for(const peer of closureToItems.get(cName) ?? []) if(peer.name !== it.name) sharedClosurePeers.add(peer);
    }
    const sameDestPeers = enriched.filter(o => o.name !== it.name && o.classification.destFile === it.classification.destFile);

    const groupMembers = [it, ...sharedClosurePeers];
    if(groupMembers.length >= 2) {
      for(const m of groupMembers) visited.add(m.name);
      const commonClosures = [...new Set(groupMembers.flatMap(m => [...m.deps.closures.keys()]))];
      similarityClusters.push({
        key: commonClosures.slice(0, 3).join("+") || it.destLabel,
        members: groupMembers.map(m => m.name),
        closures: commonClosures,
        dest: it.destLabel,
        type: "shared-closure",
      });
    } else if(sameDestPeers.length >= 1) {
      const destGroup = [it, ...sameDestPeers];
      for(const m of destGroup) visited.add(m.name);
      similarityClusters.push({
        key: it.destLabel,
        members: destGroup.map(m => m.name),
        closures: [],
        dest: it.destLabel,
        type: "shared-dest",
      });
    }
  }
}

const clusterByMember = new Map();
for(const cl of similarityClusters) for(const m of cl.members) if(!clusterByMember.has(m)) clusterByMember.set(m, cl.key);
for(const it of enriched) it.clusterKey = clusterByMember.get(it.name) ?? "-";

/* ---------------------------------------------------------------------------
   Curation & sorting
   --------------------------------------------------------------------------- */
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

const usedOneliners = [];
{
  const shownByName = new Set(shown.map(s => s.name));
  for(const arrow of oneLineArrows) {
    const users = [];
    for(const s of shown) {
      if(!shownByName.has(s.name)) continue;
      const usesArrow = [...s.deps.referencedOneliners].some(a => a === arrow);
      if(usesArrow && !users.includes(s.name)) users.push(s.name);
    }
    if(users.length >= 1) usedOneliners.push({ arrow, users });
  }
}

const shownIndex = new Map();
shown.forEach((it, i) => shownIndex.set(it, i + 1));

for(const it of shown) {
  const depsInPlan = [...(depsGraph.get(it) ?? [])]
    .map(d => ({ d, idx: shownIndex.get(d) }))
    .filter(x => x.idx != null)
    .sort((a, b) => b.idx - a.idx);

  if(depsInPlan.length === 0) {
    it.chainRef = null;
  } else {
    const latest = depsInPlan[0];
    it.chainRef = {
      idx: latest.idx,
      immediate: latest.idx === shownIndex.get(it) - 1,
      all: depsInPlan.map(x => x.idx),
    };
  }
}

/* ---------------------------------------------------------------------------
   Migration plan generator
   --------------------------------------------------------------------------- */
function buildMigrationPlan(targetPercent) {
  if(totalExtractable <= 0) return { items: [], coveredLines: 0, targetLines: 0, pct: 0 };
  const targetLines = (totalExtractable * targetPercent) / 100;

  const eligible = enriched.filter(it => {
    if(it.hasNestedMigratableChildren) return false;
    if(it.isEntrypoint || it.name === "main" || it.rawName === "main") return false;
    if(onlyExisting) {
      if(it.classification.isNewFile) return false;
      if((it.classification.score ?? 0) < classThresh) return false;
    }
    return true;
  });

  let orderedItems;
  let cyclicItems = [];
  if(planDependencyOrder) {
    const topo = topoOrder(eligible);
    orderedItems = topo.order;
    cyclicItems = topo.leftover;
  } else {
    orderedItems = [...eligible].sort((a, b) => a.cost - b.cost || b.net - a.net);
  }

  const selected = [];
  const selectedSet = new Set();
  let coveredLines = 0;

  for(const it of orderedItems) {
    if(coveredLines >= targetLines) break;
    if(it.net <= 0) continue;
    if(it.hasNestedMigratableChildren) continue;
    if(it.isEntrypoint || it.name === "main" || it.rawName === "main") continue;

    const overlapsChosen = selected.some(s => (it.start >= s.start && it.end <= s.end) || (s.start >= it.start && s.end <= it.end));
    if(overlapsChosen) continue;

    selected.push(it);
    selectedSet.add(it);
    coveredLines += it.span;
  }

  if(planDependencyOrder && cyclicItems.length > 0) {
    for(const it of cyclicItems) {
      if(coveredLines >= targetLines) break;
      if(selectedSet.has(it)) continue;
      if(it.net <= 0) continue;
      if(it.hasNestedMigratableChildren) continue;
      if(it.isEntrypoint || it.name === "main" || it.rawName === "main") continue;

      selected.push(it);
      selectedSet.add(it);
      coveredLines += it.span;
    }
  }

  const smokeTemplate = smokeTestCmd ?? "";
  const stepCount = selected.length;

  const lines = [
    "#!/bin/sh",
    "set -eu",
    "",
    `# Migration plan for ${file} up to ${targetPercent}% of extractable lines (cheapest first, dependency-ordered)`,
    `# Target: ${Math.ceil(targetLines)} / ${totalExtractable} lines | Selected: ${selected.length} items (${coveredLines} lines, ${((100 * coveredLines) / totalExtractable).toFixed(1)}%)`,
    `# Usage: $0 [rollback]`,
    "",
  ];

  if(planDependencyOrder) {
    const cyc = findCycle(selected);
    if(cyc && cyc.length) {
      lines.push(`# WARNING: dependency cycle detected in selected items:`);
      lines.push(`#   ${cyc.map(i => i.name).join(" -> ")}`);
      lines.push(`# Cycle members cannot be migrated independently; expect to move them together.`);
      lines.push("");
    }
  }

  lines.push('SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"');
  lines.push('STATE_DIR="$SCRIPT_DIR/.migration-state"');
  lines.push('STATE_FILE="$STATE_DIR/state.env"');
  lines.push('BACKUP_DIR="$STATE_DIR/backups"');
  lines.push(`SRC_FILE=${JSON.stringify(file)}`);
  lines.push("");

  lines.push(`shquote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }`);
  lines.push(`escape_sed() { printf '%s' "$1" | sed 's/[&|\\\\]/\\\\&/g'; }`);
  lines.push("");

  lines.push(`log()  { printf "\\033[36m[migrate]\\033[0m %s\\n" "$*"; }`);
  lines.push(`warn() { printf "\\033[33m[migrate]\\033[0m %s\\n" "$*" >&2; }`);
  lines.push(`fail() { printf "\\033[31m[migrate]\\033[0m %s\\n" "$*" >&2; exit 1; }`);
  lines.push("");

  lines.push(`init_state() {`);
  lines.push(`  if [ -f "$STATE_FILE" ]; then`);
  lines.push(`    . "$STATE_FILE"`);
  lines.push(`    log "Resuming migration (base=\${BASE_COMMIT:-none}, step=\${STEP_DONE:-0}/\${TOTAL_STEPS:-?})"`);
  lines.push(`    return 0`);
  lines.push(`  fi`);
  lines.push(`  mkdir -p "$BACKUP_DIR"`);
  lines.push(`  BASE_COMMIT="$(git rev-parse HEAD 2>/dev/null || echo none)"`);
  lines.push(`  STEP_DONE=0`);
  lines.push(`  MADE_COMMITS=0`);
  lines.push(`  TOTAL_STEPS=${stepCount}`);
  lines.push(`  printf 'BASE_COMMIT=%s\\nSTEP_DONE=%s\\nMADE_COMMITS=%s\\nTOTAL_STEPS=%s\\n' "$(shquote "$BASE_COMMIT")" "$STEP_DONE" "$MADE_COMMITS" "$TOTAL_STEPS" > "$STATE_FILE"`);
  lines.push(`  log "Init state: base=$BASE_COMMIT, steps=$TOTAL_STEPS"`);
  lines.push(`}`);
  lines.push("");

  lines.push(`save_state() {`);
  lines.push(`  printf 'BASE_COMMIT=%s\\nSTEP_DONE=%s\\nMADE_COMMITS=%s\\nTOTAL_STEPS=%s\\n' "$(shquote "$BASE_COMMIT")" "$STEP_DONE" "$MADE_COMMITS" "$TOTAL_STEPS" > "$STATE_FILE"`);
  lines.push(`}`);
  lines.push("");

  lines.push(`backup_file() {`);
  lines.push(`  local f="$1" slot="$2"`);
  lines.push(`  local dest="$BACKUP_DIR/step-\${slot}-\$(echo "$f" | tr '/' '_')"`);
  lines.push(`  mkdir -p "$(dirname "$dest")"`);
  lines.push(`  [ -f "$f" ] && cp -p "$f" "$dest" || true`);
  lines.push(`}`);
  lines.push("");

  lines.push(`restore_backup() {`);
  lines.push(`  local f="$1" slot="$2"`);
  lines.push(`  local src="$BACKUP_DIR/step-\${slot}-\$(echo "$f" | tr '/' '_')"`);
  lines.push(`  if [ -f "$src" ]; then cp -p "$src" "$f"; return 0; fi`);
  lines.push(`  return 1`);
  lines.push(`}`);
  lines.push("");

  lines.push(`run_smoke() {`);
  lines.push(`  local file="$1" name="$2" dest="$3"`);
  lines.push(`  local cmd=${JSON.stringify(smokeTemplate)}`);
  lines.push(`  if [ -z "$cmd" ]; then log "smoke: (disabled)"; return 0; fi`);
  lines.push(`  cmd=$(printf '%s' "$cmd" | sed -e "s|%F|$(escape_sed "$file")|g" -e "s|%N|$(escape_sed "$name")|g" -e "s|%D|$(escape_sed "$dest")|g")`);
  lines.push(`  log "smoke: $cmd"`);
  lines.push(`  if ! eval "$cmd"; then`);
  lines.push(`    warn "smoke test FAILED for $name"`);
  lines.push(`    return 1`);
  lines.push(`  fi`);
  lines.push(`  return 0`);
  lines.push(`}`);
  lines.push("");

  lines.push(`rollback() {`);
  lines.push(`  if [ ! -f "$STATE_FILE" ]; then`);
  lines.push(`    fail "no state file at $STATE_FILE; nothing to roll back"`);
  lines.push(`  fi`);
  lines.push(`  . "$STATE_FILE"`);
  lines.push(`  log "Rolling back \${STEP_DONE:-0} step(s) (base=\${BASE_COMMIT:-none}, commits=\${MADE_COMMITS:-0})"`);
  if(commitEach) {
    lines.push(`  if [ "\${MADE_COMMITS:-0}" -gt 0 ]; then`);
    lines.push(`    log "Resetting git history past \${MADE_COMMITS} commit(s)"`);
    lines.push(`    git reset --hard "\${BASE_COMMIT}" >/dev/null 2>&1 || git reset --soft HEAD~\${MADE_COMMITS} >/dev/null 2>&1 || true`);
    lines.push(`  fi`);
  }
  lines.push(`  s=1`);
  lines.push(`  while [ "$s" -le "\${STEP_DONE:-0}" ]; do`);
  lines.push(`    restore_backup "$SRC_FILE" "$s" || true`);
  lines.push(`    s=$((s + 1))`);
  lines.push(`  done`);
  lines.push(`  rm -f "$STATE_FILE"`);
  lines.push(`  log "Rollback complete."`);
  lines.push(`  if [ -n "$(git status --porcelain 2>/dev/null || true)" ]; then`);
  lines.push(`    warn "working tree is dirty after rollback; review with: git status"`);
  lines.push(`  fi`);
  lines.push(`}`);
  lines.push("");

  lines.push(`case "\${1:-}" in`);
  lines.push(`  rollback)`);
  lines.push(`    rollback`);
  lines.push(`    exit 0`);
  lines.push(`    ;;`);
  lines.push(`  "")`);
  lines.push(`    init_state`);
  lines.push(`    ;;`);
  lines.push(`  *)`);
  lines.push(`    echo "Usage: $0 [rollback]" >&2`);
  lines.push(`    exit 2`);
  lines.push(`    ;;`);
  lines.push(`esac`);
  lines.push("");
  lines.push(`log "Starting migration plan (${stepCount} steps)"`);
  lines.push("");

  selected.forEach((it, i) => {
    const slot = i + 1;
    const shq = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
    const args = ["qjsm", shq(moverScript), shq(file), shq(it.name)];
    if(it.argClosures.length > 0) args.push(`--lift-arg=${shq(`${it.name}:${it.argClosures.join(",")}`)}`);
    if(it.helperClosures?.length > 0) args.push(`--lift-helper=${shq(`${it.name}:${it.helperClosures.join(",")}`)}`);
    if(it.stateClosures.length > 0) args.push(`--lift-state=${shq(`${it.name}:${it.stateClosures.join(",")}`)}`);
    args.push("--move");

    lines.push(`# ---- step ${slot}/${stepCount}: ${it.name} ----`);
    lines.push(`#   source: ${file}:${it.startLine}-${it.endLine} (${it.span}L, ${it.kind})`);
    lines.push(`#   dest:   ${it.classification.isNewFile ? "[NEW] " : ""}${it.destLabel}${it.classification.isNewFile ? " (new file)" : " (existing lib file)"}`);
    lines.push(`#   why:    cost=${it.cost.toFixed(1)} gain=${it.gain.toFixed(2)} net=${it.net}${it.classification.bias ? ` | bias: ${it.classification.bias.reason}` : ""}`);

    if(it.classification.semantic) {
      const sm = it.classification.semantic;
      if(sm.overriddenFrom) {
        lines.push(`#   semantic: ${sm.sim.toFixed(3)} (overridden from ${sm.overriddenFrom}; kind=${sm.kind ?? "standard"}; thresh=${sm.threshold})`);
      } else if(sm.flagged) {
        lines.push(`#   semantic: ${sm.sim.toFixed(3)} (LOW — review; thresh=${sm.threshold}; top: ${sm.top.map(t => `${t.path}:${t.sim.toFixed(2)}`).join(", ")})`);
      } else {
        lines.push(`#   semantic: ${sm.sim.toFixed(3)} (thresh=${sm.threshold})`);
      }
      if(sm.top?.length) lines.push(`#   semantic-top: ${sm.top.map(t => `${t.path}=${t.sim.toFixed(4)}`).join(", ")}`);
    }

    lines.push(
      `#   lift:   ${it.liftsToPureFn ? `pure via arg (${it.argClosures[0]})` : it.closureCount ? it.liftSummary : "none"}${it.deps.imports.size ? ` | imports: ${[...it.deps.imports].join(",")}` : ""}${it.deps.topDeps.size ? ` | top-deps: ${[...it.deps.topDeps].join(",")}` : ""}`,
    );

    if(planDependencyOrder) {
      const deps = [...(depsGraph.get(it) ?? [])];
      const moved = deps.filter(d => selectedSet.has(d)).map(d => d.name);
      const left = deps.filter(d => !selectedSet.has(d)).map(d => d.name);
      if(moved.length) lines.push(`#   deps (moved earlier in this plan): ${moved.join(", ")}`);
      if(left.length) lines.push(`#   ! dep stays in source: ${left.join(", ")} (mover must keep/rewrite import)`);
    }

    for(const [cName, cInfo] of it.deps.closures) lines.push(`#   - ${cName}: ${cInfo.strategy} (${cInfo.reason})`);

    lines.push(`if [ "\${STEP_DONE:-0}" -lt ${slot} ]; then`);
    lines.push(`  log "Step ${slot}/${stepCount}: ${it.name} -> ${it.destLabel}"`);
    lines.push(`  backup_file "$SRC_FILE" ${slot}`);
    lines.push(`  backup_file ${shq(it.classification.destFile)} ${slot} || true`);
    if(requireCleanTree) {
      lines.push(`  if [ -n "$(git status --porcelain 2>/dev/null || true)" ]; then`);
      lines.push(`    fail "working tree not clean before step ${slot}; commit or stash first (or drop --require-clean)"`);
      lines.push(`  fi`);
    }
    lines.push(`  ${args.join(" ")}`);
    if(commitEach) {
      lines.push(`  git add -- "$SRC_FILE" ${shq(it.classification.destFile)} 2>/dev/null || git add -A`);

      const destKind = it.classification.isNewFile ? "new" : "existing";
      const destPath = it.classification.destFile;
      const srcLines = `${it.startLine}-${it.endLine}`;
      const subject = `migrate: ${it.name}  ${path.basename(file)} -> ${it.destLabel}`;

      const bodyParts = [];
      bodyParts.push(`Moved: ${it.name} (${it.span}L, cost ${it.cost.toFixed(1)}, gain ${it.gain.toFixed(2)})`);
      bodyParts.push(`  from ${path.basename(file)}:${srcLines}`);
      bodyParts.push(`  to   ${destPath} (${destKind})`);
      if(it.classification.semantic) {
        const sm = it.classification.semantic;
        const semLine = sm.overriddenFrom ? `semantic ${sm.sim.toFixed(3)} (overridden from ${sm.overriddenFrom})` : `semantic ${sm.sim.toFixed(3)}${sm.flagged ? " (LOW)" : ""}`;
        bodyParts.push(`  ${semLine}`);
      }
      bodyParts.push("");
      if(it.closureCount === 0) {
        bodyParts.push(`Lifted along: none`);
      } else {
        bodyParts.push(`Lifted along:`);
        for(const [cName, cInfo] of it.deps.closures) bodyParts.push(`  - ${cName} (${cInfo.strategy}): ${cInfo.reason}`);
      }
      if(it.deps.imports.size > 0) {
        bodyParts.push("");
        bodyParts.push(`Imports touched: ${[...it.deps.imports].join(", ")}`);
      }
      if(it.deps.topDeps.size > 0) bodyParts.push(`Top-level deps: ${[...it.deps.topDeps].join(", ")}`);

      const bodyText = bodyParts.join("\n");

      lines.push(`  commit_msg_subject=${shq(subject)}`);
      lines.push(`  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'`);
      lines.push(bodyText);
      lines.push(`__COMMIT_MSG_EOF__`);
      lines.push(`  )`);
      lines.push(`  if git diff --cached --quiet 2>/dev/null; then`);
      lines.push(`    warn "nothing to commit for step ${slot}"`);
      lines.push(`  else`);
      lines.push(`    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null`);
      lines.push(`    MADE_COMMITS=$((MADE_COMMITS+1))`);
      lines.push(`  fi`);
    }
    lines.push(`  if ! run_smoke "$SRC_FILE" ${shq(it.name)} ${shq(it.classification.destFile)}; then`);
    if(noRollbackOnFailure) {
      lines.push(`    warn "smoke failed for step ${slot} (continuing due to --no-rollback-on-fail)"`);
    } else {
      lines.push(`    warn "rolling back step ${slot}..."`);
      lines.push(`    restore_backup "$SRC_FILE" ${slot} || true`);
      lines.push(`    restore_backup ${shq(it.classification.destFile)} ${slot} || true`);
      if(commitEach) {
        lines.push(`    if [ "\${MADE_COMMITS:-0}" -gt 0 ]; then`);
        lines.push(`      git reset --soft HEAD~1 >/dev/null 2>&1 || true`);
        lines.push(`      git checkout -- "$SRC_FILE" 2>/dev/null || true`);
        lines.push(`      MADE_COMMITS=$((MADE_COMMITS-1))`);
        lines.push(`    fi`);
      }
      lines.push(`    save_state`);
      lines.push(`    fail "smoke test failed at step ${slot} (${it.name}); aborted"`);
    }
    lines.push(`  fi`);
    lines.push(`  STEP_DONE=${slot}`);
    lines.push(`  save_state`);
    lines.push(`fi`);
    lines.push("");
  });

  lines.push(`log "Migration complete: $STEP_DONE/${stepCount} steps, ${coveredLines} lines"`);
  if(commitEach) {
    lines.push(`log "Commits made: $MADE_COMMITS (rollback with: $0 rollback)"`);
  } else {
    lines.push(`log "Rollback with: $0 rollback"`);
  }
  lines.push("");

  return {
    items: selected,
    coveredLines,
    targetLines,
    pct: (100 * coveredLines) / totalExtractable,
    script: lines.join("\n"),
  };
}

/* ---------------------------------------------------------------------------
   Human-readable plan summary
   --------------------------------------------------------------------------- */
function renderPlanSummary(plan) {
  const total = plan.items.length;
  outLine("");
  outLine(bold(`Migration plan: ${path.basename(file)} -> ${planPct}% target`));
  if(useSemantic) {
    outLine(`${bold("Semantic:")} index=${semanticIndex} script=${semanticScript} thresh=${semanticThresh} top=${semanticTop}`);
  }
  outLine(
    `${bold("Target:")} ${planPct}% (${Math.ceil(plan.targetLines)}L of ${totalExtractable}L extractable)  ` + `${bold("Selected:")} ${total} items / ${plan.coveredLines}L (${plan.pct.toFixed(1)}%)`,
  );
  outLine(dim("Each step below is executed in order by the generated script."));
  outLine("");

  plan.items.forEach((it, i) => {
    const slot = i + 1;
    const src = `${path.basename(file)}:${it.startLine}-${it.endLine}`;

    outLine(bold(`[${slot}/${total}] `) + accent(it.name) + dim(`  (${it.kind}, ${it.span}L)`) + dim("  ") + src);

    outLine(
      `    ${bold("dest:")} ${it.destLabel}` +
        (it.classification.isNewFile ? ` ${accent("[NEW]")}` : "") +
        `  ${dim("|")}  ${bold("cost:")} ${it.cost.toFixed(1)}` +
        `  ${dim("|")}  ${bold("gain:")} ${it.gain.toFixed(2)}` +
        `  ${dim("|")}  ${bold("net:")} ${it.net}`,
    );

    const reasons = [];
    if(it.classification.bias) {
      reasons.push(`caller majority ${it.classification.bias.reason} [${it.classification.bias.callers.slice(0, 3).join(", ")}${it.classification.bias.callers.length > 3 ? "…" : ""}]`);
    }
    if(it.classification.reasons?.length) reasons.push(`lib-fit: ${it.classification.reasons.slice(0, 3).join(", ")}`);
    if(it.classification.isNewFile) reasons.push("new file");
    else reasons.push("existing lib file");
    outLine(`    ${bold("why:")} ${reasons.join(" · ")}`);

    if(it.classification.semantic) {
      const sm = it.classification.semantic;
      const tag = sm.overriddenFrom ? accent("overridden") : sm.flagged ? accent("LOW") : dim("ok");
      outLine(`    ${bold("semantic:")} ${sm.sim.toFixed(3)} (${tag})  ${dim(sm.top.map(t => `${t.path} ${t.sim.toFixed(2)}`).join(" · "))}`);
    }

    const lifted = [];
    if(it.liftsToPureFn) {
      lifted.push(`pure via arg (${it.argClosures[0]})`);
    } else if(it.closureCount > 0) {
      for(const [cName, cInfo] of it.deps.closures) lifted.push(`${cName} -> ${cInfo.strategy} (${cInfo.reason})`);
    }
    if(it.nestedCount > 0) lifted.push(`${it.nestedCount} nested decl(s) inside`);
    if(it.deps.imports.size > 0) lifted.push(`imports: ${[...it.deps.imports].join(", ")}`);
    if(it.deps.topDeps.size > 0) lifted.push(`top-deps: ${[...it.deps.topDeps].join(", ")}`);

    if(lifted.length) outLine(`    ${bold("lifted along:")} ${lifted.join(" · ")}`);
    else outLine(`    ${bold("lifted along:")} ${dim("none")}`);

    if(planDependencyOrder) {
      const deps = [...(depsGraph.get(it) ?? [])];
      const moved = deps.filter(d => plan.items.includes(d)).map(d => `${d.name}`);
      const left = deps.filter(d => !plan.items.includes(d)).map(d => `${d.name}`);
      if(moved.length) outLine(`    ${bold("deps moved earlier:")} ${moved.join(", ")}`);
      if(left.length) outLine(`    ${bold("deps stay in source:")} ${left.join(", ")}`);
    }

    for(const [cName, cInfo] of it.deps.closures) outLine(`      - ${cName}: ${cInfo.strategy} — ${cInfo.reason}`);
    outLine("");
  });

  if(planDependencyOrder) {
    const cyc = findCycle(plan.items);
    if(cyc && cyc.length) {
      outLine(accent(`WARNING: dependency cycle in selected items: ${cyc.map(i => i.name).join(" -> ")}`));
      outLine(dim("Cycle members cannot be migrated independently; move them together."));
      outLine("");
    }
  }
}

/* ---------------------------------------------------------------------------
   JSON output
   --------------------------------------------------------------------------- */
if(asJson && !tui) {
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
          semantic: it.classification.semantic ?? null,
          liftsToPureFn: it.liftsToPureFn,
          argClosures: it.argClosures,
          helperClosures: it.helperClosures,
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
          dependsOn: [...(depsGraph.get(it) ?? [])].map(d => d.name),
          dependents: dependentsOf(it).map(d => d.name),
        })),
        planOrder: (planDependencyOrder ? topoOrder(enriched).order : [...enriched].sort((a, b) => a.cost - b.cost)).map(i => i.name),
        cyclicItems: planDependencyOrder ? topoOrder(enriched).leftover.map(i => i.name) : [],
        usedOneLineArrows: usedOneliners.map(({ arrow, users }) => ({
          name: arrow.name,
          line: arrow.startLine,
          usedBy: users,
        })),
        semanticMode: noAutoSemantic ? "disabled" : useSemantic ? (semanticAuto ? "auto" : "explicit") : "static",
        semanticIndex: useSemantic ? semanticIndex : null,
      },
      null,
      2,
    ),
  );

  process.exitCode = 0;
}

/* ---------------------------------------------------------------------------
   TUI: interactive source browser
   --------------------------------------------------------------------------- */
async function runTui() {
  /* ---- Terminal setup ----------------------------------------------------- */
  const stdin = process.stdin;
  const stdout = process.stdout;

  if(!stdin.isTTY || !stdout.isTTY) {
    console.error("--tui requires an interactive terminal (TTY)");
    process.exit(1);
  }

  const ENTER_ALT = "\x1b[?1049h";
  const LEAVE_ALT = "\x1b[?1049l";
  const HIDE_CUR = "\x1b[?25l";
  const SHOW_CUR = "\x1b[?25h";
  const ENABLE_MOUSE = "\x1b[?1000h\x1b[?1006h";
  const DISABLE_MOUSE = "\x1b[?1006l\x1b[?1000l";
  const CLEAR = "\x1b[2J\x1b[H";

  stdout.write(ENTER_ALT + HIDE_CUR + ENABLE_MOUSE + CLEAR);

  /* Restore terminal on any exit path */
  let restored = false;
  const restore = () => {
    if(restored) return;
    restored = true;
    try {
      stdout.write(DISABLE_MOUSE + SHOW_CUR + LEAVE_ALT);
    } catch {}
    try {
      stdin.setRawMode(false);
    } catch {}
    scheduleRenderTui = null;
    stdin.pause();
  };
  process.on("exit", restore);
  process.on("SIGINT", () => {
    restore();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    restore();
    process.exit(0);
  });

  stdin.setRawMode(true);
  stdin.resume();

  /* ---- State -------------------------------------------------------------- */
  const state = {
    cursor: 0,
    scrollTop: 0,
    selected: new Set(),
    popover: null /* no longer used as a gate; kept for compat */,
    popoverItem: null,
    focus: "source" /* "source" | pane name ("closures","globals","imports","semantic","deps") */,
    paneScroll: {} /* { [paneName]: number } */,
    openPanes: null /* null => all panes; or a Set/array of names to show */,
    message: "",
    messageUntil: 0,
    jumpStack: [],
    search: "" /* live search pattern typed by letters */,
    searchActive: false /* true once user types a printable char */,
  };

  /* ---- Dimensions --------------------------------------------------------- */
  const dims = () => ({
    cols: stdout.columns || 80,
    rows: stdout.rows || 24,
  });

  /* Layout: header (2) + main viewport + footer (2) + status (1) */
  const HEADER_ROWS = 2;
  const FOOTER_ROWS = 2;
  const STATUS_ROWS = 1;
  const viewportRows = () => Math.max(4, dims().rows - HEADER_ROWS - FOOTER_ROWS - STATUS_ROWS);

  /* ---- Navigable items ----------------------------------------------------
     Each item is a migratable declaration (function/class/method) with
     start/end offsets. Sort by start offset for natural source order. */
  const enrichedByStart = new Map();
  for(const e of enriched) enrichedByStart.set(`${e.start}:${e.end}`, e);

  const navigableItems = [...allItems]
    .filter(it => it.kind === "fn" || it.kind === "class")
    .sort((a, b) => a.start - b.start)
    .map(it => {
      const match = enrichedByStart.get(`${it.start}:${it.end}`);
      if(match) return match;

      return {
        ...it,
        deps: {
          imports: new Set(),
          globals: new Set(),
          closures: new Map(),
          topDeps: new Set(),
          referencedOneliners: new Set(),
        },
        classification: {
          isNewFile: false,
          destFile: "",
          destDir: "",
          label: "(unclassified)",
          reasons: [],
        },
        liftSummary: "none",
        closureCount: 0,
        topDepCount: 0,
        importCount: 0,
        globalCount: 0,
      };
    });

  /* Map offset -> item (innermost containing item) */
  function itemAtOffset(offset) {
    let best = null;
    for(const it of navigableItems) {
      if(offset >= it.start && offset < it.end) {
        if(!best || it.end - it.start < best.end - best.start) best = it;
      }
    }
    return best;
  }

  /* Map line -> item, preferring the cursor item so its whole body highlights as one */
  function itemAtLine(line) {
    const cur = navigableItems[state.cursor];
    if(cur && line >= cur.startLine && line <= cur.endLine) return cur;
    return itemAtOffset(lineToOffset(line));
  }

  /* Find the innermost navigable (top-level) function/class containing the
     given line. Used for breadcrumb display and context awareness. */
  function topLevelItemAtLine(line) {
    let best = null;
    for(const it of navigableItems) {
      if(line >= it.startLine && line <= it.endLine) {
        best = it; /* navigableItems is sorted by start; later hits are more specific if nested at depth 0 */
      } else if(it.startLine > line) {
        break;
      }
    }
    return best;
  }

  /* Pick the line that represents what the user is currently looking at:
     prefer the cursor item's start, else the first visible line in the viewport. */
  function currentContextLine() {
    const cur = navigableItems[state.cursor];
    if(cur && cur.startLine >= state.scrollTop + 1 && cur.startLine <= state.scrollTop + viewportRows()) {
      return cur.startLine;
    }
    return state.scrollTop + 1;
  }

  /* Precompute line starts for fast line<->offset */
  const lineStarts = [0];
  for(let i = 0; i < source.length; i++) {
    if(source[i] === "\n") lineStarts.push(i + 1);
  }
  const totalLines = lineStarts.length;

  function offsetToLine(offset) {
    /* binary search */
    let lo = 0,
      hi = lineStarts.length - 1;
    while(lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if(lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1; /* 1-based */
  }

  function lineToOffset(line) {
    const idx = Math.max(0, Math.min(lineStarts.length - 1, line - 1));
    return lineStarts[idx];
  }

  function sourceLine(line) {
    const start = lineStarts[line - 1] ?? source.length;
    const end = line < lineStarts.length ? lineStarts[line] - 1 : source.length;
    return source.slice(start, Math.max(start, end));
  }

  /* ---- Visual helpers ----------------------------------------------------- */
  const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\]8;;.*?\x1b\\/g;
  const visLen = s => [...s.replace(ANSI_RE, "")].length;

  function truncTo(s, w) {
    if(w <= 0) return "";
    if(visLen(s) <= w) return s;
    let out = "",
      vis = 0,
      i = 0;
    while(i < s.length && vis < w - 1) {
      if(s[i] === "\x1b") {
        const mSgr = s.slice(i).match(/^\x1b\[[0-9;?]*[ -/]*[@-~]/);
        if(mSgr) {
          out += mSgr[0];
          i += mSgr[0].length;
          continue;
        }
        const mOsc = s.slice(i).match(/^\x1b\]8;;.*?\x1b\\/);
        if(mOsc) {
          out += mOsc[0];
          i += mOsc[0].length;
          continue;
        }
      }
      const ch = [...s.slice(i)][0];
      out += ch;
      i += ch.length;
      vis++;
    }
    return out + "\x1b[0m…\x1b[0m";
  }

  function padTo(s, w) {
    if(w <= 0) return "";
    const len = visLen(s);
    if(len >= w) return truncTo(s, w);
    return s + " ".repeat(w - len);
  }

  const C = {
    reset: "\x1b[0m",
    bold: "\x1b[1m",
    dim: "\x1b[2m",
    rev: "\x1b[7m",
    cyan: "\x1b[36m",
    magenta: "\x1b[35m",
    blue: "\x1b[94m",
    yellow: "\x1b[93m",
    red: "\x1b[31m",
    green: "\x1b[32m",
    orange: "\x1b[38;5;208m",
    yellowOrange: "\x1b[38;5;214m" /* 256-color yellow-orange */,
    bgSel: "\x1b[48;5;236m",
    bgCursor: "\x1b[48;5;24m",
    bgPop: "\x1b[48;5;235m",
  };

  /* ---- Renderer ----------------------------------------------------------- */
  let renderScheduled = false;
  function scheduleRender() {
    if(renderScheduled) return;
    renderScheduled = true;
    setImmediate(() => {
      renderScheduled = false;
      render();
    });
  }
  scheduleRenderTui = scheduleRender;
  function render() {
    const { cols, rows } = dims();
    const vRows = viewportRows();
    const out = [];

    out.push("\x1b[H"); /* home */

    /* ---- Header (2 rows) ---- */
    const list = activeList();
    if(state.cursor >= list.length) state.cursor = Math.max(0, list.length - 1);
    const curItem = list[state.cursor] ?? navigableItems[state.cursor];
    const selCount = state.selected.size;
    const title = ` extract-js TUI  ${path.basename(file)}  `;
    const semDone = [...state.selected].filter(i => semanticStatus.get(i) === "done").length;
    const semTotal = state.selected.size;
    const semRunning = [...state.selected].filter(i => semanticStatus.get(i) === "running").length;
    const semQueued = [...state.selected].filter(i => semanticStatus.get(i) === "queued").length;
    const semPending = [...state.selected].filter(i => {
      const st = semanticStatusOf(i);
      return st === "pending";
    }).length;
    const semInfo = useSemantic
      ? semTotal
        ? `  sem: ${semDone}/${semTotal}` + (semRunning ? ` ▶${semRunning}` : "") + (semQueued ? ` ⏳${semQueued}` : "") + (semPending ? ` ·${semPending}` : "")
        : "  sem: lazy"
      : "  sem: off";

    const ctxLine = curItem && curItem.startLine >= state.scrollTop + 1 && curItem.startLine <= state.scrollTop + viewportRows() ? curItem.startLine : state.scrollTop + 1;
    const inner = itemAtOffset(lineToOffset(ctxLine));
    const outer = (() => {
      let best = null;
      for(const it of navigableItems) {
        if(ctxLine >= it.startLine && ctxLine <= it.endLine) best = it;
        else if(it.startLine > ctxLine) break;
      }
      return best;
    })();

    const NAME = C.yellowOrange ?? C.yellow;
    let breadcrumb;
    if(inner && outer && inner !== outer) {
      breadcrumb = NAME + outer.name + C.reset + C.cyan + " ╰─▶ " + inner.kind + " " + C.reset + NAME + inner.name + C.reset + C.cyan + "()" + C.reset;
    } else if(outer) {
      breadcrumb = C.cyan + outer.kind + " " + C.reset + NAME + outer.name + C.reset + C.cyan + "()" + C.reset;
    } else {
      breadcrumb = C.cyan + "(top-level)" + C.reset;
    }

    const declCount = state.search ? `${list.length}/${navigableItems.length}` : `${list.length}`;
    const rightStats = `${declCount} decls · ${selCount} selected${semInfo}`;
    const leftW = Math.max(10, cols - visLen(rightStats) - 2);
    const bcText = " " + breadcrumb;
    const bcShown = truncTo(bcText, leftW);
    const padCount = Math.max(0, leftW - visLen(bcShown));
    const line2 = bcShown + " ".repeat(padCount) + C.dim + rightStats + " " + C.reset;

    out.push(C.bold + C.cyan + padTo(title, cols) + C.reset); /* header line 1 */
    out.push(line2); /* header line 2 */

    /* ---- Main area: source (left) + stacked panes (right) ---- */
    const panes = panesToShow();
    const popW = panes.length ? Math.min(48, Math.floor(cols * 0.44)) : 0;
    const srcW = cols - popW;

    /* Distribute vRows across panes. Each pane needs >= 2 rows (1 header + 1 body). */
    const maxVisiblePanes = Math.max(1, Math.floor(vRows / 2));
    const visiblePanes = panes.slice(0, maxVisiblePanes);
    const baseH = visiblePanes.length ? Math.floor(vRows / visiblePanes.length) : 0;
    const remainder = visiblePanes.length ? vRows - baseH * visiblePanes.length : 0;

    /* Pre-render panes: first `remainder` panes get one extra row */
    const paneBuffers = visiblePanes.map((name, i) => {
      const h = baseH + (i < remainder ? 1 : 0);
      return renderPane(name, curItem, h, popW - 1, state.focus === name);
    });

    /* Map global viewport row `r` -> pane + local row */
    const paneRowMap = [];
    for(let p = 0; p < paneBuffers.length; p++) {
      for(let k = 0; k < paneBuffers[p].length; k++) paneRowMap.push({ p, k });
    }
    /* If somehow short (no panes), fill with blanks */
    while(paneRowMap.length < vRows) paneRowMap.push(null);

    /* Clamp scroll */
    state.scrollTop = Math.max(0, Math.min(state.scrollTop, totalLines - 1));

    for(let r = 0; r < vRows; r++) {
      const lineNo = state.scrollTop + r + 1;
      let text = "";
      if(lineNo <= totalLines) {
        const raw = sourceLine(lineNo);

        let item = null;
        const cur = curItem;
        if(cur && lineNo >= cur.startLine && lineNo <= cur.endLine) {
          item = cur;
        } else if(state.selected.size > 0) {
          let bestSel = null;
          for(const s of state.selected) {
            if(lineNo >= s.startLine && lineNo <= s.endLine) {
              if(!bestSel || s.endLine - s.startLine > bestSel.endLine - bestSel.startLine) bestSel = s;
            }
          }
          item = bestSel ?? itemAtOffset(lineToOffset(lineNo));
        } else {
          item = itemAtOffset(lineToOffset(lineNo));
        }

        const isSel = !!(item && state.selected.has(item));
        const isCur = !!(item && item === curItem);
        const st = item ? semanticStatusOf(item) : "off";
        const semMark = !item ? " " : !state.selected.has(item) && st === "pending" ? " " : st === "done" ? "◆" : st === "error" ? "⚠" : st === "running" ? "…" : st === "off" ? " " : "·";
        const gutter = `${String(lineNo).padStart(5)} ${isSel ? "●" : isCur ? "▶" : " "}${semMark} `;

        let body;
        if(isCur) {
          body = C.bgCursor + raw + C.reset;
        } else if(isSel) {
          body = C.bgSel + raw + C.reset;
        } else {
          body = raw;
        }
        body = body.replace(/\t/g, "  ");
        text = C.dim + gutter + C.reset + body;
      } else {
        text = C.dim + "~" + C.reset;
      }

      let rowStr = padTo(truncTo(text, srcW), srcW);

      if(popW) {
        const map = paneRowMap[r];
        if(map) {
          rowStr += C.reset + " " + paneBuffers[map.p][map.k];
        } else {
          rowStr += " ".repeat(popW);
        }
      }
      out.push(rowStr);
    }

    /* ---- Footer (2 rows): selection + key hints ---- */
    const selNames = [...state.selected]
      .map(i => i.name)
      .slice(0, 6)
      .join(", ");
    const selLine = selCount ? ` selected: ${selNames}${selCount > 6 ? ` …+${selCount - 6}` : ""}` : " selection: (none — Space to toggle)";
    out.push(C.yellow + padTo(selLine, cols) + C.reset);

    if(state.searchActive || state.search.length > 0) {
      out.push(C.cyan + padTo(` / ${state.search}▏  (Esc clear · Enter keep)`, cols) + C.reset);
    } else {
      const hint =
        state.focus !== "source"
          ? ` ↑↓/PgUp/PgDn scroll "${state.focus}" pane · Tab cycle panes · Esc back to source `
          : " type to search · ↑↓ move · Space toggle · Ctrl+S/Alt+S select · Enter call · Tab into panes · Ctrl-C quit ";
      out.push(C.dim + padTo(hint, cols) + C.reset);
    }

    /* ---- Status row ---- */
    const now = Date.now();
    const msg = now < state.messageUntil ? state.message : "";
    out.push(C.green + padTo(" " + msg, cols) + C.reset);

    stdout.write(out.join(""));
  }

  function paneLines(name, it) {
    const deps = it.deps ?? { closures: new Map(), globals: new Set(), imports: new Set(), topDeps: new Set() };
    const classification = it.classification ?? {};
    const lines = [];
    const B = C.bold,
      R = C.reset,
      D = C.dim,
      CY = C.cyan,
      Y = C.yellow;

    const pushSection = title => {
      if(lines.length) lines.push("");
      lines.push(B + title + R);
    };

    if(name === "closures") {
      pushSection(`Closures (${deps.closures.size})`);
      for(const [n, info] of deps.closures) {
        lines.push(`  ${CY}${n}${R} ${D}-> ${info.strategy}${R}`);
        if(info.declScope) lines.push(`    ${D}at: ${R}${info.declScope}`);
        lines.push(`    ${D}${info.reason}${R}`);
      }
    } else if(name === "globals") {
      pushSection(`Globals (${deps.globals.size})`);
      for(const g of deps.globals) lines.push(`  ${g}`);
    } else if(name === "imports") {
      pushSection(`Imports (${deps.imports.size})`);
      const byOrigin = new Map();
      for(const i of deps.imports) {
        const from = importOriginByLocal.get(i) ?? "(unknown)";
        if(!byOrigin.has(from)) byOrigin.set(from, []);
        byOrigin.get(from).push(i);
      }
      const groups = [...byOrigin.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
      for(const [from, names] of groups) {
        lines.push(`  ${D}${from}${R} ${CY}${names.join(", ")}${R}`);
      }
      pushSection(`Top deps (${deps.topDeps.size})`);
      for(const t of deps.topDeps) {
        const total = refCountByName.get(t) ?? 0;
        const inside = countRefsInNode(it.node, t);
        const others = Math.max(0, total - inside);
        lines.push(`  ${t}  ${D}(${others} other reference${others === 1 ? "" : "s"})${R}`);
      }
    } else if(name === "semantic") {
      const sem = classification.semantic;
      pushSection(`Semantic match`);
      if(!useSemantic) {
        lines.push(D + "  semantic mode is off" + R);
      } else if(!sem) {
        lines.push(D + `  status: ${semanticStatusOf(it)}` + R);
        lines.push(D + "  press alt+m to run now" + R);
      } else {
        const st = semanticStatusOf(it);
        lines.push(`  status: ${st}`);
        if(st === "running" && typeof sem.sim !== "number") {
          lines.push(D + "  querying…" + R);
        } else {
          const simStr = typeof sem.sim === "number" ? sem.sim.toFixed(4) : "—";
          const curStr = typeof sem.currentSim === "number" ? sem.currentSim.toFixed(4) : "—";
          const thrStr = typeof sem.threshold === "number" ? sem.threshold : semanticThresh;
          lines.push(`  sim: ${simStr} (thresh=${thrStr})`);
          lines.push(`  current: ${curStr}`);
        }
        if(sem.flagged) lines.push(Y + "  LOW — review destination" + R);
        if(sem.overriddenFrom) lines.push(Y + `  overridden from ${sem.overriddenFrom}` + R);
        if(sem.kind) lines.push(`  kind: ${sem.kind}`);
        if(sem.top?.length) {
          lines.push(B + "  top candidates" + R);
          for(const t of sem.top) lines.push(`    ${t.kind === "file" ? "file" : "dir "} ${t.path}  ${t.sim.toFixed(4)}`);
        }
      }
    } else if(name === "deps") {
      pushSection(`Depends on`);
      for(const d of depsGraph.get(it) ?? []) lines.push(`  ${CY}${d.name}${R}`);
      pushSection(`Dependents`);
      for(const d of dependentsOf(it)) lines.push(`  ${CY}${d.name}${R}`);
      const sem = it.classification.semantic;
      pushSection(`Semantic`);
      if(!useSemantic) lines.push(D + "  (disabled)" + R);
      else if(!sem) lines.push(D + `  ${semanticStatusOf(it)}…` + R);
      else {
        const st = semanticStatusOf(it);
        const simStr = typeof sem.sim === "number" ? sem.sim.toFixed(3) : "—";
        const top = sem.top?.map(t => `${t.path} ${t.sim.toFixed(2)}`).join(", ") ?? "";
        lines.push(`  status: ${st}`);
        lines.push(`  sim=${simStr}` + (sem.flagged ? Y + " LOW" + R : ""));
        if(sem.overriddenFrom) lines.push(Y + `  overridden from ${sem.overriddenFrom} (${sem.kind ?? "standard"})` + R);
        if(top) lines.push(D + `  top: ${top}` + R);
      }
    }
    return lines;
  }

  /* Render one pane into exactly `height` rows, width `width`, with its own scroll. */
  function renderPane(name, it, height, width, focused) {
    const out = [];
    if(height <= 0 || width <= 0) return out;

    const all = it ? paneLines(name, it) : [C.dim + "(no item)" + C.reset];
    const total = all.length;
    const headerH = 1;
    const spacerH = 1;
    const bodyH = Math.max(0, height - headerH - spacerH);

    const maxScroll = Math.max(0, total - bodyH);
    const scroll = Math.min(paneScrollOf(name), maxScroll);
    setPaneScroll(name, scroll);

    const scrollInfo = total > bodyH ? ` ${scroll + 1}-${Math.min(total, scroll + bodyH)}/${total}` : ` ${total}`;
    const headRaw = ` ${name}${scrollInfo} `;
    const headText = padTo(truncTo(headRaw, width), width);
    const headStyle = focused ? C.bgCursor + C.bold : C.bold + C.cyan;
    out.push(headStyle + headText + C.reset);

    // blank row between pane header and first body section
    out.push(" ".repeat(width));

    for(let r = 0; r < bodyH; r++) {
      const idx = scroll + r;
      const line = idx < total ? all[idx] : "";
      out.push(padTo(truncTo(line, width), width));
    }

    while(out.length < height) out.push(" ".repeat(width));
    return out.slice(0, height);
  }

  /* ---- Actions ------------------------------------------------------------ */
  function flash(msg) {
    state.message = msg;
    state.messageUntil = Date.now() + 2500;
    scheduleRender();
  }

  function moveCursor(delta) {
    const list = activeList();
    if(list.length === 0) return;
    state.cursor = Math.max(0, Math.min(list.length - 1, state.cursor + delta));
    const it = list[state.cursor];
    ensureVisible(it);
    if(state.popover) state.popoverItem = it;
    scheduleRender();
  }

  function scrollFine(delta) {
    state.scrollTop = Math.max(0, Math.min(totalLines - 1, state.scrollTop + delta));
    scheduleRender();
  }

  function ensureVisible(it) {
    if(!it) return;
    const vRows = viewportRows();

    /* Include immediately preceding preamble comment lines (//, /*, *, blank) */
    let preambleStart = it.startLine;
    while(preambleStart > 1) {
      const prev = sourceLine(preambleStart - 1).trim();
      if(prev === "" || prev.startsWith("//") || prev.startsWith("*") || prev.startsWith("/*") || prev.startsWith("*/")) {
        preambleStart--;
      } else {
        break;
      }
    }
    /* Drop leading blank lines so we hug the comment */
    while(preambleStart < it.startLine && sourceLine(preambleStart).trim() === "") {
      preambleStart++;
    }

    /* Block height from preamble comment through end of declaration */
    const blockStart = preambleStart;
    const blockEnd = it.endLine;
    const blockHeight = blockEnd - blockStart + 1;

    if(blockHeight >= vRows) {
      /* Declaration taller than viewport: align preamble/start at top */
      state.scrollTop = Math.max(0, blockStart - 1);
      return;
    }

    /* Ensure preamble/start isn't above the viewport top */
    if(blockStart < state.scrollTop + 1) {
      state.scrollTop = Math.max(0, blockStart - 1);
    }

    /* Ensure the ENTIRE declaration up to endLine fits inside the viewport.
       When it doesn't, align the bottom of the declaration with the bottom edge
       of the viewport (so the previous function body is scrolled off the top). */
    const visibleBottomLine = state.scrollTop + vRows;
    if(blockEnd > visibleBottomLine) {
      state.scrollTop = Math.max(0, blockEnd - vRows);
    }

    /* Clamp to file bounds */
    state.scrollTop = Math.max(0, Math.min(state.scrollTop, Math.max(0, totalLines - vRows)));
  }

  function toggleSelect() {
    const list = activeList();
    const it = list[state.cursor];
    if(!it) return;
    if(state.selected.has(it)) state.selected.delete(it);
    else state.selected.add(it);
    flash(state.selected.has(it) ? `selected ${it.name}` : `deselected ${it.name}`);
    queueSemanticForSelected();
  }

  function jumpToItem(item, push = true) {
    const list = activeList();
    if(!item) return;
    const idx = list.indexOf(item);
    if(idx >= 0) {
      if(push) state.jumpStack.push({ cursor: state.cursor, scrollTop: state.scrollTop });
      state.cursor = idx;
      state.popoverItem = item;
      ensureVisible(item);
      scheduleRender();
    }
  }

  /* Jump to the call site of the current item's first caller, or cycle callers */
  function jumpToCaller() {
    const list = activeList();
    const it = list[state.cursor];
    if(!it) return;
    const calls = callSitesByName.get(it.rawName || it.name) ?? [];
    if(calls.length === 0) {
      flash(`no call sites for ${it.name}`);
      return;
    }
    /* cycle through call sites */
    state._callIdx = ((state._callIdx ?? -1) + 1) % calls.length;
    const cs = calls[state._callIdx];
    const line = offsetToLine(cs.callNode.start);
    state.jumpStack.push({ cursor: state.cursor, scrollTop: state.scrollTop });
    state.scrollTop = Math.max(0, line - 3);
    const enclosing = cs.enclosingFn ? itemAtOffset(cs.enclosingFn.start) : null;
    if(enclosing) {
      const idx = activeList().indexOf(enclosing);
      state.cursor = idx >= 0 ? idx : list.indexOf(enclosing);
      ensureVisible(enclosing);
    } else {
      /* top-level call site: put the call line a few rows from the top */
      state.scrollTop = Math.max(0, line - 3);
    }
    flash(`call site ${state._callIdx + 1}/${calls.length} at line ${line}`);
    scheduleRender();
  }

  function jumpBack() {
    const prev = state.jumpStack.pop();
    if(!prev) return;
    state.cursor = prev.cursor;
    state.scrollTop = prev.scrollTop;
    scheduleRender();
  }

  function openPopover(kind) {
    const it = navigableItems[state.cursor];
    if(!it) return;
    if(state.popover === kind && state.popoverItem === it) {
      state.popover = null;
      state.popoverItem = null;
      state.focus = "source";
    } else {
      state.popover = kind;
      state.popoverItem = it;
      state.popoverScroll = 0;
      state.focus = "popover";
    }
    scheduleRender();
  }

  function closePopover() {
    state.popover = null;
    state.popoverItem = null;
    state.focus = "source";
    scheduleRender();
  }

  const ALL_PANES = ["closures", "imports", "semantic", "deps"];

  function panesToShow() {
    if(Array.isArray(state.openPanes)) return state.openPanes;
    if(state.openPanes instanceof Set) return [...state.openPanes];
    return ALL_PANES;
  }
  function paneScrollOf(name) {
    return state.paneScroll[name] ?? 0;
  }
  function setPaneScroll(name, v) {
    state.paneScroll[name] = Math.max(0, v);
  }
  /* Return the pane name under a 0-based terminal cell (col,row), or null. */
  function paneAtCell(col, row) {
    const panes = panesToShow();
    if(panes.length === 0) return null;
    const { cols } = dims();
    const vRows = viewportRows();
    const popW = Math.min(48, Math.floor(cols * 0.44));
    const srcW = cols - popW;
    if(col < srcW) return null;
    if(row < HEADER_ROWS || row >= HEADER_ROWS + vRows) return null;

    const maxVisiblePanes = Math.max(1, Math.floor(vRows / 2));
    const visiblePanes = panes.slice(0, maxVisiblePanes);
    const baseH = Math.floor(vRows / visiblePanes.length);
    const remainder = vRows - baseH * visiblePanes.length;

    const vRow = row - HEADER_ROWS;
    let acc = 0;
    for(let i = 0; i < visiblePanes.length; i++) {
      const h = baseH + (i < remainder ? 1 : 0);
      if(vRow < acc + h) return visiblePanes[i];
      acc += h;
    }
    return null;
  }

  /* Scroll a pane by delta; clamps internally via renderPane's setPaneScroll. */
  function scrollPaneBy(name, delta) {
    const cur = paneScrollOf(name);
    const next = Math.max(0, cur + delta);
    if(next !== cur) {
      setPaneScroll(name, next);
      scheduleRender();
    }
  }
  function queueSemanticForSelected() {
    if(!useSemantic) return;
    const targets =
      state.selected.size > 0
        ? [...state.selected]
        : (() => {
            const it = activeList()[state.cursor];
            return it ? [it] : [];
          })();
    for(const it of targets) {
      semanticApplied.delete(it);
      semanticStatus.delete(it);
      ensureSemanticForItem(it);
    }
  }

  /* ---- Input handling ----------------------------------------------------- */
  function handleKey(buf) {
    const s = buf.toString("utf8");

    /* Mouse SGR: \x1b[<b;x;yM or m */
    if(s.startsWith("\x1b[<")) {
      const m = s.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
      if(m) {
        const btn = parseInt(m[1], 10);
        const col = parseInt(m[2], 10) - 1;
        const row = parseInt(m[3], 10) - 1;
        handleMouse(btn, col, row, m[4] === "M");
        return;
      }
    }
    /* Shift+Arrow (xterm: CSI 1;2A/B, rxvt: ESC [ a/b) */
    if(s === "\x1b[1;2A" || s === "\x1b[a") {
      moveCursor(-1);
      return;
    } /* Shift+Up: coarse step (prev decl) */
    if(s === "\x1b[1;2B" || s === "\x1b[b") {
      moveCursor(1);
      return;
    } /* Shift+Down: coarse step (next decl) */

    /* Alt+Arrow (xterm: CSI 1;3A/B, or ESC ESC [ A/B) */
    if(s === "\x1b[1;3A" || s === "\x1b\x1b[A") {
      if(state.focus === "popover") {
        state.popoverScroll = Math.max(0, state.popoverScroll - 1);
        scheduleRender();
      } else scrollFine(-1);
      return;
    }
    if(s === "\x1b[1;3B" || s === "\x1b\x1b[B") {
      if(state.focus === "popover") {
        state.popoverScroll++;
        scheduleRender();
      } else scrollFine(1);
      return;
    }

    /* Escape sequences */
    if(s === "\x1b[A" || s === "\x1bOA") {
      if(state.focus === "popover") {
        state.popoverScroll = Math.max(0, state.popoverScroll - 1);
        scheduleRender();
      } else moveCursor(-1);
      return;
    }
    if(s === "\x1b[B" || s === "\x1bOB") {
      if(state.focus === "popover") {
        state.popoverScroll++;
        scheduleRender();
      } else moveCursor(1);
      return;
    }
    if(s === "\x1b[5~") {
      state.scrollTop = Math.max(0, state.scrollTop - viewportRows());
      scheduleRender();
      return;
    }
    if(s === "\x1b[6~") {
      state.scrollTop = Math.min(totalLines - 1, state.scrollTop + viewportRows());
      scheduleRender();
      return;
    }
    if(s === "\x1b[H" || s === "\x1b[1~") {
      state.scrollTop = 0;
      scheduleRender();
      return;
    }
    if(s === "\x1b[F" || s === "\x1b[4~") {
      state.scrollTop = Math.max(0, totalLines - viewportRows());
      scheduleRender();
      return;
    }

    /* Popover shortcuts on Ctrl+letter or Alt+digit (letters are search input) */
    if(s === "\x03") {
      restore();
      process.exit(0);
    }

    /* Tab / Shift-Tab cycles focus */
    if(s === "\t" || s === "\x1b[Z") {
      const shift = s === "\x1b[Z";
      const order = ["source", ...panesToShow()];
      const i = order.indexOf(state.focus);
      state.focus = order[(i + (shift ? -1 : 1) + order.length) % order.length];
      scheduleRender();
      return;
    }
    /* Scroll focused pane */
    if((s === "\x1b[5~" || s === "\x1b[6~" || s === "\x1b[A" || s === "\x1b[B") && state.focus !== "source") {
      const step = s === "\x1b[5~" || s === "\x1b[6~" ? Math.max(1, viewportRows() - 2) : 1;
      const dir = s === "\x1b[A" || s === "\x1b[5~" ? -1 : 1;
      setPaneScroll(state.focus, paneScrollOf(state.focus) + dir * step);
      scheduleRender();
      return;
    }
    if(s === " ") {
      if(state.focus === "source") toggleSelect();
      return;
    }
    if(s === "\x7f" || s === "\b") {
      if(state.search.length > 0) {
        updateSearch(state.search.slice(0, -1), "del");
      }
      return;
    }

    if(s === "\x1b") {
      if(state.popover) {
        closePopover();
      } else if(state.search.length > 0) {
        updateSearch("", "del");
      }
      return;
    }
    if(s === "\r") {
      if(state.searchActive) {
        state.searchActive = false;
        scheduleRender();
      } else if(state.focus === "source") {
        jumpToCaller();
      }
      return;
    }

    /* Modifier chords for actions (letters are reserved for the search bar) */
    if(s === "\x13" || s === "\x1bs") {
      const list = activeList();

      /* Ctrl+S / Alt+S: select current item */
      if(list[state.cursor]) {
        state.selected.add(list[state.cursor]);
        flash(`selected ${list[state.cursor].name}`);
        queueSemanticForSelected();
      }
      return;
    }
    if(s === "\x1bm") {
      const list = activeList();
      if(list[state.cursor]) {
        const it = list[state.cursor];
        semanticApplied.delete(it);
        semanticStatus.delete(it);
        if(!state.selected.has(it)) state.selected.add(it);
        queueSemanticForSelected(); // <-- undefined
      }
      return;
    }
    if(s === "\x1b1") {
      openPopover("closures");
      return;
    }
    if(s === "\x1b2") {
      openPopover("globals");
      return;
    }
    if(s === "\x1b3") {
      openPopover("imports");
      return;
    }
    if(s === "\x1b4") {
      openPopover("deps");
      return;
    }
    if(s === "\x1b5") {
      openPopover("semantic");
      return;
    }
    if(s === "\x1bb") {
      jumpBack();
      return;
    }

    /* Printable characters feed the live search pattern (when not in a popover) */
    if(state.focus === "source" && s.length === 1) {
      const code = s.charCodeAt(0);
      if(code >= 0x20 && code < 0x7f && s !== " ") {
        updateSearch(state.search + s, "add");
        return;
      }
    }

    /* Single chars */
    switch (s) {
      case "\x03": /* Ctrl-C */
      case "q":
        restore();
        process.exit(0);
        break;
      case " " /* Space: toggle select */:
        if(state.focus === "source") toggleSelect();
        break;
      case "\r" /* Enter: jump to call site */:
        if(state.focus === "source") jumpToCaller();
        break;
      case "\t" /* Tab: toggle popover focus */:
        if(state.popover) state.focus = state.focus === "source" ? "popover" : "source";
        scheduleRender();
        break;
      case "\x1b" /* Esc: close popover */:
        if(state.popover) closePopover();

        break;
    }
    scheduleRender();
  }

  function handleMouse(btn, col, row, press) {
    if(!press) return;

    /* Wheel: scroll side pane if cursor is over it, else source */
    if(btn === 64 || btn === 65) {
      const delta = btn === 64 ? -3 : 3;
      const paneName = paneAtCell(col, row);
      if(paneName) {
        scrollPaneBy(paneName, delta);
        return;
      }
      state.scrollTop = Math.max(0, Math.min(totalLines - 1, state.scrollTop + delta));
      scheduleRender();
      return;
    }

    if(btn !== 0) return;

    /* Left click over a side pane focuses it */
    const clickedPane = paneAtCell(col, row);
    if(clickedPane) {
      state.focus = clickedPane;
      scheduleRender();
      return;
    }

    /* Row in source viewport? */
    const mainRow = row - HEADER_ROWS;
    if(mainRow < 0 || mainRow >= viewportRows()) return;
    const lineNo = state.scrollTop + mainRow + 1;
    const item = itemAtLine(lineNo);
    if(item) {
      const list = activeList();
      const idx = list.indexOf(item);
      if(idx >= 0) {
        state.cursor = idx;
        state.popoverItem = item;
        scheduleRender();
      }
    }
  }
  let semanticQueue = Promise.resolve();

  function queueSemanticForItems(items) {
    if(!useSemantic) return;
    for(const it of items) {
      if(semanticApplied.has(it)) continue;
      ensureSemanticForItem(it);
    }
  }

  /* Filter navigable items by state.search (case-insensitive substring match) */
  function filterNavigable() {
    const q = state.search.trim().toLowerCase();
    if(!q) return navigableItems;
    return navigableItems.filter(it => it.name.toLowerCase().includes(q) || (it.rawName || "").toLowerCase().includes(q));
  }

  function activeList() {
    const q = state.search;
    if(!q) return navigableItems;

    // Regex form: /pattern/flags
    if(q.startsWith("/") && q.lastIndexOf("/") > 0) {
      const last = q.lastIndexOf("/");
      try {
        const re = new RegExp(q.slice(1, last), q.slice(last + 1));
        return navigableItems.filter(it => re.test(it.name) || re.test(it.rawName || ""));
      } catch {
        return navigableItems;
      }
    }

    // Glob/wildcard form: * -> .*, ? -> .
    if(q.includes("*") || q.includes("?")) {
      const escaped = q
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/\?/g, ".");
      const re = new RegExp(escaped, "i");
      return navigableItems.filter(it => {
        // Build candidate strings: full name, raw name, parent + raw name
        const cands = [
          it.name,
          it.rawName || "",
          it.className ? `${it.className}.${it.rawName || ""}` : "",
          it.parent ? `${it.parent}.${it.rawName || ""}` : "",
          it.parent && it.rawName ? `${it.parent}.${it.rawName}` : "",
        ];
        return cands.some(c => c && re.test(c));
      });
    }

    // Plain substring (case-insensitive)
    const needle = q.toLowerCase();
    return navigableItems.filter(it => {
      const cands = [it.name, it.rawName || "", it.parent ? `${it.parent}.${it.rawName || ""}` : ""];
      return cands.some(c => c && c.toLowerCase().includes(needle));
    });
  }

  /* Update state.search and position the cursor:
     - growing the query ("add") jumps to the first match of the narrowed list
     - shrinking the query ("del") keeps the currently highlighted item if it is
       still present in the widened list; otherwise falls back to the first match */
  function updateSearch(newQuery, mode) {
    const prevItem = activeList()[state.cursor];

    state.search = newQuery;
    state.searchActive = newQuery.length > 0;

    const list = activeList();

    if(list.length === 0) {
      state.cursor = 0;
      scheduleRender();
      return;
    }

    if(mode === "add") {
      /* Narrowed: move to the first matched function */
      state.cursor = 0;
    } else {
      /* Widened (or same length): keep the previously highlighted item if still in list */
      const keptIdx = prevItem ? list.indexOf(prevItem) : -1;
      state.cursor = keptIdx >= 0 ? keptIdx : 0;
    }

    const cur = list[state.cursor];
    if(cur) {
      ensureVisible(cur);
      if(state.popover) state.popoverItem = cur;
    }
    scheduleRender();
  }

  /* Buffer raw input chunks (escape sequences may arrive split) */
  let inputBuf = "";
  let escTimer = null;

  /* ---- Input loop with SGR mouse consumption ------------------------------ */
  let pendingEsc = "";
  const SGR_MOUSE_RE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;

  (async () => {
    for await(const chunk of stdin) {
      let s = pendingEsc + chunk.toString("utf8");
      pendingEsc = "";

      // hold incomplete trailing ESC
      const lastEsc = s.lastIndexOf("\x1b");
      if(lastEsc !== -1) {
        const tail = s.slice(lastEsc);
        if(/^\x1b$/.test(tail) || /^\x1b\[$/.test(tail) || /^\x1b\[\d*$/.test(tail) || /^\x1b\[<\d*(;\d*)*$/.test(tail)) {
          pendingEsc = tail;
          s = s.slice(0, lastEsc);
        }
      }

      // consume SGR mouse
      s = s.replace(SGR_MOUSE_RE, (_, b, x, y, kind) => {
        const button = parseInt(b, 10),
          col = parseInt(x, 10),
          row = parseInt(y, 10);
        if(kind === "M" && (button & 3) === 0 && !(button & 32)) handleMouseClick(col, row);
        else if(kind === "M" && button & 64) handleMouseWheel(col, row, (button & 3) === 0 ? -1 : 1);
        return "";
      });

      s = s.replace(/\x1b\[M[\s\S]{3}/g, "");
      if(!s) continue;

      // CSI + single keys
      let i = 0;
      while(i < s.length) {
        if(s[i] === "\x1b" && s[i + 1] === "[") {
          let j = i + 2;
          while(j < s.length && !(s.charCodeAt(j) >= 0x40 && s.charCodeAt(j) <= 0x7e)) j++;
          if(j < s.length) j++;
          handleKey(s.slice(i, j));
          i = j;
        } else if(s[i] === "\x1b" && s[i + 1] && s[i + 1] !== "[") {
          handleKey(s.slice(i, i + 2));
          i += 2;
        } else {
          handleKey(s[i]);
          i++;
        }
      }
    }
  })().catch(err => {
    restore();
    console.error(err);
    process.exit(1);
  });

  stdout.on("resize", () => scheduleRender());

  /* ---- Initial render ----------------------------------------------------- */
  if(navigableItems.length > 0) {
    state.cursor = 0;
    state.scrollTop = Math.max(0, navigableItems[0].startLine - 1);
  }
  render();

  /* Keep alive */
  await new Promise(() => {});
}

/* ---------------------------------------------------------------------------
   TUI mode: interactive browser (runs instead of table/plan/json/out)
   --------------------------------------------------------------------------- */
console.log("tui", tui);

if(tui) {
  await runTui().catch(err => {
    console.error(err);
    process.exit(1);
  });
  process.exit(0);
}

/* ---------------------------------------------------------------------------
   Plan output
   --------------------------------------------------------------------------- */
if(planPct !== null && !tui) {
  const plan = buildMigrationPlan(planPct);

  if(!asJson) {
    renderPlanSummary(plan);
  }

  if(planOutFile) {
    fs.writeFileSync(planOutFile, plan.script, "utf8");
    fs.chmodSync(planOutFile, 0o755);
    console.log(`\n${bold("Migration plan written to:")} ${planOutFile}`);
    console.log(`Target: ${planPct}% (${Math.ceil(plan.targetLines)}L) | Planned: ${plan.items.length} items (${plan.coveredLines}L / ${plan.pct.toFixed(1)}%)\n`);
  }
  process.exit(0);
}

/* ---------------------------------------------------------------------------
   Print table
   --------------------------------------------------------------------------- */
const closureUserCount = enriched.filter(i => i.closureCount > 0).length;
const existingDestCount = enriched.filter(i => !i.classification.isNewFile).length;
const newDestCount = enriched.filter(i => i.classification.isNewFile).length;

outLine(`\n${bold("File:")} ${path.basename(file)}  ${dim(`(${totalLines}L, ${termCols} cols)`)}`);
outLine(
  `${bold("Migratable:")} ${enriched.length}  ${bold("Lines:")} ${totalExtractable}  ${bold("Closures:")} ${closureUserCount}  ${bold("Existing lib:")} ${existingDestCount}  ${bold("Sort:")} ${sortBy}`,
);
outLine(`${bold("New dests:")} ${newDestCount} (marked [NEW] in table)`);
if(useSemantic) {
  outLine(`${bold("Semantic:")} index=${semanticIndex} thresh=${semanticThresh} top=${semanticTop}`);
}
if(!showAll) {
  const shownLines = shown.reduce((s, it) => s + it.span, 0);
  outLine(`${bold("Shown:")} ${shown.length} (${((100 * shownLines) / Math.max(1, totalExtractable)).toFixed(1)}%)`);
}
outLine(dim("Seg: ") + cyan("S0 cheap+ex-lib") + dim(" · ") + magenta("S1 low-cost") + dim(" · ") + blue("S2 mod") + dim(" · ") + dim(slate("S3 heavy")));
outLine(dim("Marks: [NEW] new file/dir · ⚑ caller-bias · ◆ semantic override · ⚠ semantic LOW"));
outLine("");

const W_IDX = 4;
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
  const baseColor = segmentColor(it.segment);
  const range = `${it.startLine}-${it.endLine}`;
  const segLabel = `S${it.segment}`;

  let idxCell;
  let rowColor = baseColor;
  if(it.chainRef) {
    const glyph = it.chainRef.immediate ? "↳" : "⤷";
    idxCell = `${glyph}${it.chainRef.idx}`;
    rowColor = s => dim(baseColor(s));
  } else {
    idxCell = String(idx);
  }
  idx++;

  let destMark = "";
  if(it.classification.isNewFile) destMark += " [NEW]";
  if(it.classification.bias) destMark += " ⚑";
  if(it.classification.semantic) {
    destMark += it.classification.semantic.overriddenFrom ? " ◆" : it.classification.semantic.flagged ? " ⚠" : "";
  }

  const rowText = formatTableRow({
    idx: idxCell,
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
    dest: `${it.destLabel}${destMark}`,
  });

  outLine(rowColor(rowText));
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
