/**
 * architect-client: a third model that watches the worker's performance report
 * and may order a reset or a refinement. Like the supervisor it is given NO
 * tools and never sees the full conversation - only an aggregated report.
 *
 * The architect's prompt is line-shift-proof: it plans against
 * file:class:member identifiers (stable) rather than file:line numbers, so a
 * re-feed never goes stale. A failure (timeout, throw, malformed reply, budget
 * spent) always degrades to { action: 'none' } - it can never break the worker.
 */
import { subAgentClientPlan, bridgeSubClient } from './delegate-tools.js';
import { userMessage } from '../data/message.js';

/** system prompt for the architect (exported for tests / reuse). */
export function architectPrompt(report) {
  const r = report ?? {};
  return [
    "You are the Architect. Analyze this performance report and output exactly one line:",
    "NONE, RESET: <new-system-prompt>, or REFINE: <summary>.",
    "Do not use tools. Plan against file:class:member identifiers, never file:line numbers.",
    "",
    `task: ${r.taskId ?? "?"}`,
    `success: ${r.success ?? "?"}`,
    `tokenBurn: ${r.tokenBurn ?? 0}`,
    `nudgeCount: ${r.nudgeCount ?? 0}`,
    `interruptCount: ${r.interruptCount ?? 0}`,
    `anchorsUsed: ${r.anchorsUsed ?? 0}`,
    `elapsedMs: ${r.elapsedMs ?? 0}`,
  ].join("\n");
}

/** parse a single-line reply into an architect decision (never throws). */
export function parseArchitectDecision(reply) {
  const s = String(reply ?? "").trim();
  if(/^RESET:/i.test(s)) return { action: "reset", newSystemPrompt: s.replace(/^RESET:\s*/i, "").trim() };
  if(/^REFINE:/i.test(s)) return { action: "refine", summary: s.replace(/^REFINE:\s*/i, "").trim() };
  return { action: "none" };
}

/** prompt asking the architect for the next bounded task in a series. */
export function nextTaskPrompt(summary, report) {
  const s = summary ?? "";
  return [
    "You are the Architect. The worker just completed a bounded task.",
    "Decide the next single bounded task, or reply NONE if the work is complete.",
    "Output exactly one line: NONE, or the next bounded task as a plain instruction.",
    "Do not use tools. Plan against file:class:member identifiers, never file:line numbers.",
    "",
    `last summary: ${s}`,
    report ? `report: ${JSON.stringify(report)}` : "",
  ].join("\n");
}

/** parse nextTask reply: a plain line is the next task, NONE/nothing means done. */
export function parseNextTask(reply) {
  const s = String(reply ?? "").trim();
  if(!s || /^NONE$/i.test(s)) return { action: "none" };
  return s;
}

/**
 * makeArchitect: build one no-tool client for the architect model.
 *
 *   object o                       the options
 *   string o.model                 the architect model name
 *   object o.opts                  the run's options (provider, host, port, ...)
 *   number o.maxCalls              per-run call budget, default 10
 *   number o.timeoutMs             per-call timeout, default 30000
 *   number o.contextWindow         large context window for the model, default 32768
 *   object o.client                inject a fake client for tests (no network)
 *
 *   returns  { model, calls: 0, maxCalls, async analyze(report) }
 */
export function makeArchitect({ model, opts, maxCalls = 10, timeoutMs = 30000, contextWindow = 32768, client: injected }) {
  let client = injected;
  const plan = subAgentClientPlan(opts, model, false);
  const subOpts = { ...opts, ...plan.over, model: plan.model };

  async function getClient() {
    if(client) return client;
    if(plan.kind === "bridge") client = await bridgeSubClient(plan.model, opts);
    else if(plan.kind === "ollama") {
      const { OllamaClient } = await import("../clients/ollama-client.js");
      client = new OllamaClient({ ...subOpts, host: plan.host, port: plan.port, numCtx: contextWindow, timeoutSecs: Math.max(1, Math.ceil(timeoutMs / 1000)) });
    } else if(plan.kind === "gemini") {
      const { GeminiClient } = await import("../clients/gemini-client.js");
      client = new GeminiClient(subOpts);
    } else {
      const { OpenAIClient } = await import("../clients/openai-client.js");
      client = new OpenAIClient(subOpts);
    }
    return client;
  }

  return {
    model,
    calls: 0,
    maxCalls,
    /* never throw: the reply is always parsed into an architect decision. */
    async analyze(report) {
      if(this.calls >= this.maxCalls) return { action: "none" };
      this.calls++;
      try {
        const c = await getClient();
        const out = await c.chat(
          [userMessage(architectPrompt(report))],
          { think: false }, /* no tools; the architect never gets a `tools` field */
        );
        return parseArchitectDecision(out?.content ?? "");
      } catch {
        return { action: "none" };
      }
    },
    /* lockstep: ask the architect for the next bounded task after a completion.
       Returns a task string, or { action: 'none' } when the work is done. */
    async nextTask(summary, report) {
      if(this.calls >= this.maxCalls) return { action: "none" };
      this.calls++;
      try {
        const c = await getClient();
        const out = await c.chat(
          [userMessage(nextTaskPrompt(summary, report))],
          { think: false },
        );
        return parseNextTask(out?.content ?? "");
      } catch {
        return { action: "none" };
      }
    },
  };
}
