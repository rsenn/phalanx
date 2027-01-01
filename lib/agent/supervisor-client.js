/**
 * supervisor-client: a second model that monitors the worker without tool calls.
 *
 * One short observation per round; the model may answer NONE / NUDGE: <text> / INTERRUPT: <reason>.
 * It is never given `tools` and never receives the full conversation - only the observation text.
 * A failure (timeout, throw, malformed reply) always degrades to `{ action: 'none' }`.
 */
import { clearTimeout, setTimeout } from 'quickjs:os';
import { subAgentClientPlan, bridgeSubClient } from './delegate-tools.js';
import { supervisorPrompt, parseDecision } from './supervisor.js';
import { critiquePrompt, parseChange } from './critique.js';
import { isEmptyReply, describeEmpty } from '../clients/empty-reply.js';
import { userMessage } from '../data/message.js';

/* a client of its own for one role of a tandem: local ollama, gemini or gateway/openai */
export async function roleClient(model, opts, { timeoutMs = 20000, numCtx = opts.numCtx ?? 8192 } = {}) {
  const plan = subAgentClientPlan(opts, model, false);
  const subOpts = { ...opts, ...plan.over, model: plan.model };

  if(plan.kind === "bridge") return bridgeSubClient(plan.model, opts);
  if(plan.kind === "ollama") {
    const { OllamaClient } = await import("../clients/ollama-client.js");
    return new OllamaClient({ ...subOpts, host: plan.host, port: plan.port, numCtx, timeoutSecs: Math.max(1, Math.ceil(timeoutMs / 1000)) });
  }
  if(plan.kind === "gemini") {
    const { GeminiClient } = await import("../clients/gemini-client.js");
    return new GeminiClient(subOpts);
  }
  const { OpenAIClient } = await import("../clients/openai-client.js");
  return new OpenAIClient(subOpts);
}

/**
 * makeSupervisor: build one no-tool client for the supervisor model.
 *
 *   object o                       the options
 *   string o.model                 the supervisor model name
 *   object o.opts                 the run's options (provider, host, port, ...)
 *   number o.maxCalls              per-run call budget for the supervisor, default 4
 *   number o.timeoutMs             per-call timeout, default 20000
 *   object o.client                inject a fake client for tests (no network)
 *
 *   returns  { model, calls: 0, maxCalls, async onRound(obs) }
 */
export function makeSupervisor({ model, opts, maxCalls = 4, timeoutMs = 20000, client: injected }) {
  let client = injected;
  const getClient = async () => (client ??= await roleClient(model, opts, { timeoutMs }));

  return {
    model,
    calls: 0,
    maxCalls,
    /* one free-form question, '' on a failure or after timeoutMs: the worker is never held longer */
    async ask(prompt, ms = timeoutMs) {
      let timer;
      this.lastError = "";
      try {
        const c = await getClient();
        const late = new Promise((resolve, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${Math.round(ms / 1000)} s`)), ms)));
        const out = await Promise.race([c.chat([userMessage(prompt)], { think: false }), late]);
        if(isEmptyReply(out)) this.lastError = describeEmpty(out);
        return String(out?.content ?? "");
      } catch(e) {
        this.lastError = String(e?.message ?? e);
        return "";
      } finally {
        clearTimeout(timer);
      }
    },
    /* the end-of-prompt critique: one call of its own (not counted in maxCalls), '' on any failure */
    async critique(row) {
      try {
        const c = await getClient();
        const out = await c.chat([userMessage(critiquePrompt(row))], { think: false });
        return parseChange(out?.content ?? "");
      } catch {
        return "";
      }
    },
    /* never throw, never leak a tool call: the reply is always parsed into a decision */
    async onRound(obs) {
      if(this.calls >= this.maxCalls) return { action: "none" };
      this.calls++;
      try {
        const c = await getClient();
        const out = await c.chat(
          [userMessage(supervisorPrompt(obs))],
          { think: false }, /* no tools; the supervisor never gets a `tools` field */
        );
        return parseDecision(out?.content ?? "");
      } catch {
        return { action: "none" };
      }
    },
  };
}
