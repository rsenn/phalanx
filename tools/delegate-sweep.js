#!/usr/bin/env qjsm
/**
 * delegate-sweep.js - Standalone local Ollama model sweep tool
 *
 * Runs a bounded probe ("Kidney & Heart" stress test) against each local
 * Ollama model across target directories, scores them, and updates Delegates.
 *
 * Usage (standalone):
 *   qjsm tools/delegate-sweep.js --root . --dirs lib/agent,lib/clients --question "Find all spawn_agent usages" --models "qwen2.5-coder,llama3.1:8b" --host localhost --port 11434 --num-ctx 16384 --timeout 60 --max-turns 5 --pin summary
 *
 * Usage (imported for /delegate-sweep):
 *   import { runDelegateSweep } from './tools/delegate-sweep.js';
 *   const results = await runDelegateSweep({ host, port, targets, question, delegates, numCtx, timeoutSecs, maxTurns, onProgress });
 */

import { exit, getenv, getenviron, loadFile, open as fopen, popen, out as stdout, err as stderr } from "std";
import { getcwd, realpath, stat, S_IFDIR } from "quickjs:os";
import { rmSync } from "fs";
import { OllamaClient } from "../lib/clients/ollama-client.js";
import { executeTool } from "../lib/agent/tool-requests.js";
import { TOOLS } from "../lib/agent/tool-schemas.js";
import { resetJournal } from "../lib/agent/file-edit.js";
import { Delegates, KINDS, stateFile as delegatesStateFile } from "../lib/agent/delegates.js";
import { configDir } from "../lib/config.js";
import { expandHome } from "../lib/paths.js";

const removeFile = path => rmSync(path, { force: true });

/* ========================================================================
   Ollama Model Discovery (HTTP /api/tags)
   ======================================================================== */

const EMBED_PATTERNS = [/^embed/i, /^nomic-embed/i, /^bge/i, /^mxbai-embed/i, /^all-minilm/i, /^e5/i, /^gte/i, /^instructor/i, /-embed$/i];

/** Query Ollama /api/tags via HTTP (no shell, no popen) */
async function fetchOllamaTags(host = "localhost", port = 11434) {
  const url = `http://${host}:${port}/api/tags`;
  const { fetch } = await import("fetch.js");
  const resp = await fetch(url, { method: "GET" });
  if(!resp.ok) {
    throw new Error(`Ollama /api/tags failed: ${resp.status} ${resp.statusText}`);
  }
  const data = await resp.json();
  return (data.models ?? []).map(m => m.name).filter(Boolean);
}

/** Filter out embedding-only models */
function filterEmbeddingModels(models) {
  return models.filter(name => !EMBED_PATTERNS.some(p => p.test(name)));
}

/** Get local Ollama models via /api/tags (preferred) or fallback to `ollama list` */
async function discoverLocalModels(host, port, explicitModels) {
  if(explicitModels && explicitModels.length) {
    return explicitModels;
  }

  // Try HTTP /api/tags first
  try {
    const models = await fetchOllamaTags(host, port);
    const filtered = filterEmbeddingModels(models);
    if(filtered.length) return filtered;
  } catch(e) {
    // Fall through to ollama list
  }

  // Fallback: popen ollama list
  const pipe = popen("ollama list", "r");
  if(!pipe) return [];
  const out = pipe.readAsString();
  pipe.close();
  const models = out
    .split("\n")
    .slice(1)
    .map(l => l.split(/\s+/)[0])
    .filter(Boolean);
  return filterEmbeddingModels(models);
}

/* ========================================================================
   Bounded Probe Execution
   ======================================================================== */

const PROBE_SYSTEM_PROMPT = `You are a code inspector running a bounded probe. Your job is to answer a specific question about a codebase by using tools efficiently.

RULES:
1. Use grep FIRST with narrow regexes to find relevant files.
2. Then use read_file with start/end line ranges ONLY on the specific hits.
3. Maximum 4 tool calls total per directory.
4. Output MUST be exactly ONE paragraph (max 4 sentences, max 500 chars) starting with:
   <dir>: YES | NO | PARTIAL — <exact finding with file paths, or why absent>
5. NO preamble, NO full file dumps, NO multi-kilobyte essays.
6. If the answer is NO, state what you searched for and that it was not found.
7. If PARTIAL, explain what was found and what is missing.`;

function buildProbePrompt(question, targetDir) {
  return `Target directory: ${targetDir}

Question: ${question}

Answer in the required format: <dir>: YES | NO | PARTIAL — <finding>`;
}

/** Run a single probe against one model on one directory */
async function runProbe(modelName, host, port, targetDir, question, numCtx, timeoutSecs, maxTurns, onProgress) {
  const client = new OllamaClient({
    host,
    port,
    model: modelName,
    numCtx,
    temperature: 0.1,
    timeoutSecs,
    think: false,
  });

  const messages = [
    { role: "system", content: PROBE_SYSTEM_PROMPT },
    { role: "user", content: buildProbePrompt(question, targetDir) },
  ];

  const tools = TOOLS.filter(t => ["list_directory", "read_file", "grep"].includes(t.name));

  const opts = {
    root: targetDir,
    maxRounds: maxTurns,
    maxStale: 2,
    omitTools: ["spawn_agent", "restart_harness", "edit_file", "write_file", "insert_above", "run_command", "for_each", "ask_user"],
    mode: "plan", // read-only
    noTools: false,
    temperature: 0.1,
    numCtx,
    think: false,
  };

  const t0 = Date.now();
  let reply = "";
  let toolCalls = 0;
  let ok = true;
  let error = null;
  let finishReason = null;

  try {
    // Simple tool loop (bounded)
    for(let round = 0; round < maxTurns; round++) {
      const result = await client.chat(messages, { tools, toolChoice: "auto" });
      finishReason = result.finish ?? "unknown";

      if(result.toolCalls?.length) {
        toolCalls += result.toolCalls.length;
        messages.push({ role: "assistant", content: result.content ?? "", toolCalls: result.toolCalls });

        for(const tc of result.toolCalls) {
          const output = await executeTool(tc.name, tc.args, targetDir);
          messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
        }
      } else {
        reply = result.content ?? "";
        break;
      }
    }

    // Check for truncation/length failure
    if(finishReason === "length") {
      ok = false;
      error = "context window full (done_reason === length)";
    }

    if(!reply.trim()) {
      ok = false;
      error = error || "empty reply";
    }

    // Validate format compliance
    const formatOk = validateOutputFormat(reply, targetDir);
    if(!formatOk) {
      ok = false;
      error = (error ? error + "; " : "") + "format violation";
    }
  } catch(e) {
    ok = false;
    error = e.message;
  } finally {
    client.destroy();
  }

  const ms = Date.now() - t0;
  const grounded = checkGrounding(reply, targetDir);

  return {
    model: modelName,
    targetDir,
    ok,
    ms,
    toolCalls,
    reply: reply.trim(),
    error,
    finishReason,
    formatOk: validateOutputFormat(reply, targetDir),
    grounded,
  };
}

function validateOutputFormat(reply, targetDir) {
  if(!reply || !reply.trim()) return false;
  const line = reply.trim().split("\n")[0];
  // Must start with "<dir>: YES|NO|PARTIAL — "
  const prefix = `${targetDir}: `;
  if(!line.startsWith(prefix)) return false;
  const after = line.slice(prefix.length);
  if(!/^(YES|NO|PARTIAL)\s*[—-]/.test(after)) return false;
  // Max 500 chars
  if(line.length > 500) return false;
  // Max 4 sentences (rough check)
  const sentences = line.split(/[.!?]+/).filter(s => s.trim().length > 0);
  if(sentences.length > 4) return false;
  return true;
}

function checkGrounding(reply, targetDir) {
  // Simple check: does the reply mention actual files/paths that could exist?
  // For YES/PARTIAL, should cite file paths
  if(!reply) return false;
  const line = reply.trim().split("\n")[0];
  if(line.includes("NO —")) return true; // Valid NO doesn't need paths
  // Look for file-like paths
  const hasPaths = /\.\w+|\/\w+/.test(line);
  return hasPaths;
}

/* ========================================================================
   Scoring & Delegates Integration
   ======================================================================== */

function scoreProbeResult(result) {
  let score = 0;
  const breakdown = {};

  // Completion (0-40)
  if(result.ok) {
    score += 40;
    breakdown.completion = 40;
  } else {
    breakdown.completion = 0;
  }

  // Format compliance (0-30)
  if(result.formatOk) {
    score += 30;
    breakdown.format = 30;
  } else {
    breakdown.format = 0;
  }

  // Grounding (0-20)
  if(result.grounded) {
    score += 20;
    breakdown.grounding = 20;
  } else {
    breakdown.grounding = 0;
  }

  // Speed (0-10) - inverse of latency, capped
  const speedScore = Math.max(0, 10 - Math.floor(result.ms / 5000));
  score += speedScore;
  breakdown.speed = speedScore;

  // Tool efficiency (bonus up to 10) - fewer calls is better
  const efficiencyScore = Math.max(0, 10 - result.toolCalls * 2);
  score += efficiencyScore;
  breakdown.efficiency = efficiencyScore;

  return { score, breakdown };
}

function updateDelegates(delegates, modelId, kind, result, probeCount) {
  const { score, breakdown } = scoreProbeResult(result);
  const passed = result.ok && result.formatOk && result.grounded;

  // Record the run
  delegates.record(modelId, kind, { ok: passed, ms: result.ms });

  // Vote based on pass + format compliance
  if(passed) {
    delegates.vote(modelId, kind, +1);
  } else {
    delegates.vote(modelId, kind, -1);
  }

  return { score, breakdown, passed };
}

/* ========================================================================
   Main Exported Runner
   ======================================================================== */

/**
 * @typedef {Object} SweepOptions
 * @property {string} host - Ollama host
 * @property {number} port - Ollama port
 * @property {string[]} targets - Target directories (relative to root)
 * @property {string} question - Extraction question
 * @property {Delegates} delegates - Delegates instance
 * @property {number} [numCtx=16384] - Context window
 * @property {number} [timeoutSecs=60] - Per-request timeout
 * @property {number} [maxTurns=5] - Max tool rounds per probe
 * @property {Function} [onProgress] - Progress callback (model, targetDir, current, total)
 * @property {string[]} [models] - Explicit model list (skip discovery)
 * @property {string} [root='.'] - Project root
 * @property {string} [kind='summary'] - Delegate kind to score for
 */

/**
 * Run the delegate sweep
 * @param {SweepOptions} opts
 * @returns {Promise<Object>} Results with leaderboard
 */
export async function runDelegateSweep(opts) {
  const {
    host = "localhost",
    port = 11434,
    targets,
    question,
    delegates,
    numCtx = 16384,
    timeoutSecs = 60,
    maxTurns = 5,
    onProgress = () => {},
    models: explicitModels,
    root = ".",
    kind = "summary",
  } = opts;

  if(!targets?.length) throw new Error("targets (dirs) required");
  if(!question) throw new Error("question required");
  if(!delegates) throw new Error("delegates instance required");

  // Discover models
  const models = await discoverLocalModels(host, port, explicitModels);
  if(!models.length) {
    throw new Error("No local Ollama models found (and no --models provided)");
  }

  console.log(`\n🔍 Delegate Sweep: ${models.length} models × ${targets.length} targets`);
  console.log(`   Question: ${question}`);
  console.log(`   Targets: ${targets.join(", ")}`);
  console.log(`   Kind: ${kind}, numCtx: ${numCtx}, timeout: ${timeoutSecs}s, maxTurns: ${maxTurns}\n`);

  const allResults = [];
  let probeIndex = 0;
  const totalProbes = models.length * targets.length;

  // Run probes
  for(const model of models) {
    for(const targetDir of targets) {
      probeIndex++;
      const fullTarget = targetDir.startsWith("/") ? targetDir : `${root}/${targetDir}`;
      onProgress(model, targetDir, probeIndex, totalProbes);

      console.log(`  [${probeIndex}/${totalProbes}] ${model} → ${targetDir} ...`);
      const result = await runProbe(model, host, port, fullTarget, question, numCtx, timeoutSecs, maxTurns, onProgress);
      allResults.push(result);

      const status = result.ok ? "✓" : "✗";
      const fmt = result.formatOk ? "" : " (format!)";
      const grd = result.grounded ? "" : " (ungrounded!)";
      console.log(`    ${status} ${result.ms}ms, ${result.toolCalls} tools${fmt}${grd}`);
      if(result.error) console.log(`    error: ${result.error}`);
      if(result.reply) console.log(`    → ${result.reply.slice(0, 120)}${result.reply.length > 120 ? "..." : ""}`);
    }
  }

  // Score and update delegates
  const modelScores = new Map();
  for(const result of allResults) {
    const key = result.model;
    if(!modelScores.has(key)) modelScores.set(key, { results: [], totalScore: 0, passed: 0, total: 0, totalMs: 0, totalTools: 0 });
    const m = modelScores.get(key);
    m.results.push(result);
    const { score, breakdown, passed } = updateDelegates(delegates, key, kind, result, targets.length);
    m.totalScore += score;
    m.total += 1;
    m.passed += passed ? 1 : 0;
    m.totalMs += result.ms;
    m.totalTools += result.toolCalls;
  }

  // Build leaderboard
  const leaderboard = [...modelScores.entries()]
    .map(([model, data]) => ({
      model,
      avgScore: Math.round(data.totalScore / data.total),
      passRate: `${data.passed}/${data.total}`,
      avgMs: Math.round(data.totalMs / data.total),
      avgTools: Math.round(data.totalTools / data.total),
      delegatesScore: delegates.score(model, kind),
      delegatesRank: null, // filled after sort
    }))
    .sort((a, b) => b.avgScore - a.avgScore || a.avgMs - b.avgMs);

  leaderboard.forEach((entry, i) => (entry.delegatesRank = i + 1));

  // Print leaderboard
  console.log("\n📊 LEADERBOARD");
  console.log("═══════════════════════════════════════════════════════════════");
  console.log("Rank  Model                        Score  Pass  AvgMs  AvgTools  Delegates");
  console.log("───────────────────────────────────────────────────────────────");
  for(const entry of leaderboard) {
    const name = entry.model.padEnd(28);
    console.log(
      `${String(entry.delegatesRank).padStart(4)}  ${name} ${String(entry.avgScore).padStart(5)}  ${entry.passRate.padStart(5)}  ${String(entry.avgMs).padStart(5)}ms  ${String(entry.avgTools).padStart(8)}  ${entry.delegatesScore.toFixed(2)}`,
    );
  }
  console.log("═══════════════════════════════════════════════════════════════\n");

  return {
    models,
    targets,
    question,
    kind,
    results: allResults,
    leaderboard,
    delegates: delegates.data,
  };
}

/* ========================================================================
   CLI Entrypoint Guard
   ======================================================================== */

function parseArgs(argv) {
  const opts = {
    root: ".",
    dirs: [],
    question: "",
    models: [],
    host: "localhost",
    port: 11434,
    numCtx: 16384,
    timeout: 60,
    maxTurns: 5,
    kind: "summary",
    pin: false,
    help: false,
  };

  for(let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if(arg === "--root") opts.root = argv[++i];
    else if(arg === "--dirs")
      opts.dirs = argv[++i]
        .split(",")
        .map(d => d.trim())
        .filter(Boolean);
    else if(arg === "--question") opts.question = argv[++i];
    else if(arg === "--models")
      opts.models = argv[++i]
        .split(",")
        .map(m => m.trim())
        .filter(Boolean);
    else if(arg === "--host") opts.host = argv[++i];
    else if(arg === "--port") opts.port = +argv[++i];
    else if(arg === "--num-ctx") opts.numCtx = +argv[++i];
    else if(arg === "--timeout") opts.timeout = +argv[++i];
    else if(arg === "--max-turns") opts.maxTurns = +argv[++i];
    else if(arg === "--kind") opts.kind = argv[++i];
    else if(arg === "--pin") opts.pin = true;
    else if(arg === "--help" || arg === "-h") opts.help = true;
  }

  return opts;
}

function printUsage() {
  console.log(`
Usage: qjsm tools/delegate-sweep.js [OPTIONS]

Bounded local Ollama model sweep ("Kidney & Heart" stress test).

Options:
  --root DIR           Project root (default: .)
  --dirs DIRS          Comma-separated target directories under --root (required)
  --question TEXT      Extraction question for probes (required)
  --models LIST        Comma-separated explicit model names (skip discovery)
  --host HOST          Ollama host (default: localhost)
  --port PORT          Ollama port (default: 11434)
  --num-ctx N          Context window tokens (default: 16384)
  --timeout SECS       Per-request timeout (default: 60)
  --max-turns N        Max tool rounds per probe (default: 5)
  --kind KIND          Delegate kind: docs|build|summary|repetitive|other (default: summary)
  --pin                Pin winning model for this kind in Delegates
  --help, -h           Show this help

Examples:
  qjsm tools/delegate-sweep.js --root . --dirs lib/agent,lib/clients --question "Find all spawn_agent usages"
  qjsm tools/delegate-sweep.js --dirs src,tests --question "Where is the auth middleware?" --models "qwen2.5-coder,llama3.1:8b" --pin
`);
}

// Check if running as main script (QuickJS: import.meta.main)
const isMain = import.meta.main;

if(isMain) {
  const args = parseArgs(scriptArgs.slice(1));

  if(args.help || !args.dirs.length || !args.question) {
    printUsage();
    exit(args.help ? 0 : 1);
  }

  // Validate kind
  if(!KINDS.includes(args.kind)) {
    console.error(`error: --kind must be one of ${KINDS.join(", ")}, got "${args.kind}"`);
    exit(1);
  }

  // Load delegates
  const delegates = new Delegates();

  // Run sweep
  runDelegateSweep({
    host: args.host,
    port: args.port,
    targets: args.dirs,
    question: args.question,
    delegates,
    numCtx: args.numCtx,
    timeoutSecs: args.timeout,
    maxTurns: args.maxTurns,
    models: args.models.length ? args.models : undefined,
    root: args.root,
    kind: args.kind,
    onProgress: (model, target, current, total) => {
      // Progress callback
    },
  })
    .then(result => {
      // Optionally pin the winner
      if(args.pin && result.leaderboard.length) {
        const winner = result.leaderboard[0];
        delegates.pin(args.kind, `${args.host}:${winner.model}`); // provider:model format
        console.log(`\n📌 Pinned ${winner.model} for ${args.kind} in Delegates`);
      }
      console.log("✅ Sweep complete");
      exit(0);
    })
    .catch(err => {
      console.error(`\n❌ Sweep failed: ${err.message}`);
      console.error(err.stack);
      exit(1);
    });
}
