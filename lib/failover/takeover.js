/**
 * takeover: when does a model found by the async exploration deserve to take
 * over a running task, and what did it answer when it was handed the task.
 *
 * ```js
 * betterReason({ strength: { cand: 2, cur: 5 }, probeMs: 900, currentMs: 6000 });   // 'stronger (tier 2, running tier 5)'
 * stepText(result);                                                                  // 'read_file({"path":"lib/tui/tui.js"})'
 * ```
 *
 * Better is a stronger tier (0 strongest, 9 unknown), or the same tier and at
 * least twice as fast as the running model's last reply, which itself took
 * 4 s or more. A tier of 9 on both sides is no information, only speed counts.
 */

import { failoverAllowed, mayFailover } from './failover-mask.js';
import { buildHandoff, HANDOFF_MODEL } from './handoff.js';
import { TOOLS } from '../agent/tool-requests.js';
import { toolAllowed } from '../agent/modes.js';
import { emit } from '../events.js';
import { modelStrength } from '../gateway/rating.js';
import { fgHex } from '../tui/rawcolor.js';
import { card } from '../look.js';
import { dim } from '../ansi.js';
import { ACCENT, ARROWS, ERROR, OK, SLATE, SPENT, WARN } from '../palette.js';
import { oneLine } from '../tui/abbreviate.js';
import { runtime } from '../session/runtime.js';
import { bold, inKeyScope, strengthColor, tierOf } from '../gateway/state.js';
import { makeClient } from '../clients/make-client.js';
import { updateCtxWindow } from '../commands/gateway.js';
import { isEmptyReply, describeEmpty } from '../clients/empty-reply.js';

/** @returns {string|null} why the candidate is better, null when it is not */
export function betterReason({ strength: { cand, cur }, probeMs, currentMs }) {
  if(cand < cur) return `stronger (tier ${cand}, running tier ${cur})`;
  if(cand === cur && probeMs > 0 && currentMs >= 4000 && probeMs * 2 <= currentMs)
    return `${(currentMs / probeMs).toFixed(1)}x faster (${(probeMs / 1000).toFixed(1)}s against ${(currentMs / 1000).toFixed(1)}s)`;
  return null;
}

/** what the candidate did with the handed-over task, one line; null when it did nothing usable */
export function stepText(r) {
  const call = r?.toolCalls?.[0];
  if(call) return `${call.name}(${JSON.stringify(call.args ?? {}).slice(0, 80)})`;

  const text = String(r?.content ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length >= 20 ? text.slice(0, 100) : null;
}

/* what a tool loop waits on before its next request, the sub-agents' loops too; null: no candidate is being assessed */
export const holdAtStep = () => runtime.takeover?.gate ?? null;

export async function considerTakeover(id, r) {
  const { agent, availability, client, control, opts, repl, takeover, tui } = runtime;
  if(opts.noTakeover || !failoverAllowed(opts) || !mayFailover(opts, id) || takeover.busy || !r.ok || !r.toolOk || !repl || !inKeyScope(id)) return;

  const last = agent.stats.last();
  const current = last && !last.error ? (last.routedVia ?? last.model ?? opts.model) : opts.model;
  if(!current || id === current || id === opts.model || (takeover.declined.get(id) ?? 0) > Date.now()) return;

  const strengthOf = n => modelStrength(n, availability?.byModel.get(n)?.intelligence).tier;
  const why = betterReason({ strength: { cand: strengthOf(id), cur: strengthOf(current) }, probeMs: r.latencyMs ?? Math.round(r.ms / 3), currentMs: last?.ms ?? 0 });
  if(!why) return;

  if(!repl.busy)
    return void console.log(
      card("🔎", `probe: ${bold(fgHex(strengthColor(tierOf(id)), id))} looks better than ${current} ${dim(`(${why})`)} - ${fgHex(ARROWS, `/model ${id}`)} switches`, [], ACCENT),
    );

  takeover.busy = true;
  let release;
  takeover.gate = new Promise(res => (release = res));
  const cand = makeClient(id);

  try {
    console.log(
      card(
        "🚀",
        `takeover: ${bold(id)} looks better than ${current}`,
        [
          `${dim("why")}  ${fgHex(WARN, why)}`,
          `${fgHex(strengthColor(tierOf(current)), current)} and its sub-agents pause at their next step`,
          `${fgHex(strengthColor(tierOf(id)), id)} gets a handoff of the task and does its next step`,
        ],
        ACCENT,
      ),
    );

    const h = await buildHandoff(agent.messages.slice(), agent.baseMessageCount, {
      keepTurns: opts.handoffTurns ?? 3,
      model: opts.handoffModel ?? HANDOFF_MODEL,
      host: opts.host,
      port: opts.port,
      reason: "handoff",
    }).catch(() => null);
    const ctx = h?.messages ?? agent.messages.slice();

    let step = null;
    let failure = "it did not answer";
    const timer = setTimeout(() => cand.abort(), 60000);

    try {
      const reply = await cand.chat(
        [
          ...ctx,
          {
            role: "user",
            content:
              "[takeover check] You are asked to take over this task. Do your next step now: call the tool you need, or say in one short paragraph what you do next. Nothing is run, this only checks that you can pick the task up.",
          },
        ],
        { tools: TOOLS.filter(t => toolAllowed(opts.mode, t.name)) },
      );
      step = stepText(reply);
      if(!step) failure = isEmptyReply(reply) ? describeEmpty(reply) : "its answer was off the task";
    } catch(e) {
      failure = String(e.message).split("\n")[0].slice(0, 100);
    } finally {
      clearTimeout(timer);
    }

    if(!step) {
      takeover.declined.set(id, Date.now() + 30 * 60_000);
      emit("takeover", `${id} could not pick the task up (${failure}); ${current} goes on`, "warn");
      return void console.log(
        card("❌", `takeover: ${bold(id)} could not pick the task up`, [`${dim("why")}  ${fgHex(ERROR, failure)}`, `${current} goes on, ${id} is not proposed again for 30 min`], SPENT),
      );
    }

    emit("takeover", `${id} picked the task up (${why}): ${step.slice(0, 80)}`, "good");
    console.log(card("✅", `takeover: ${bold(id)} picked the task up`, [`${dim("first step")}  ${fgHex(ARROWS, oneLine(step, 100))}`, `${dim("reason")}      ${fgHex(WARN, why)}`], OK));
    const k = await repl.choose(`Switch to ${id}? ${why}; it picked the task up with ${step.slice(0, 60)}`, [`Yes, ${id} takes over`, `No, ${current} goes on`]);

    if(k !== 0) {
      takeover.declined.set(id, Date.now() + 30 * 60_000);
      emit("takeover", `declined: ${current} goes on, ${id} is not proposed again for 30 min`);
      return void console.log(card("↩️", `takeover declined: ${bold(current)} goes on`, [`${id} is not proposed again for 30 min`], SLATE));
    }

    opts.model = id;
    client.model = id;
    repl.setPromptName?.(id);
    control?.update({ model: id });
    await updateCtxWindow?.();
    tui?.drawStatus();
    console.log(card("🎉", `takeover: ${bold(id)} continues the task`, ["the conversation is kept", `${dim("model")}  ${fgHex(strengthColor(tierOf(id)), id)}`], OK));
  } finally {
    cand.destroy();
    takeover.busy = false;
    takeover.gate = null;
    release();
  }
}
