/* set by main(): compacts a conversation when it nears the window (or at once with force) */

import { summaryClient, asSummarizer } from './summary-model.js';
import { buildHandoff, HANDOFF_MODEL, cutAtToolBoundary } from './handoff.js';
import { fmtNum } from '../session/usage-stats.js';
import { waveNote } from '../look.js';
import { stepLog } from '../tui/session-ui.js';
import { runtime } from '../session/runtime.js';
import { shouldCompact, usedTokens } from './compact-trigger.js';
import { estimateTokens, totalChars } from '../agent/state.js';
import { isSystem, isUser } from '../data/message.js';

export let compactHook = null;

export function setCompactHook(v) {
  compactHook = v;
  return v;
}

/* a bounded receipt of one compaction: when/why/who, how much was cut, before/after counts, and a capped summary excerpt.
 *
 *   object  { force, h (buildHandoff result), beforeChars, beforeMsgs, afterMsgs, afterChars }
 */
export function compactReceipt({ force, h, beforeChars, beforeMsgs, afterMsgs, afterChars }) {
  /* the summary is the note user message; strip the marker so the receipt shows it, capped at 400 chars */
  const noteMsg = h?.messages?.find(m => isUser(m) && /\[(compacted|handoff)\]/.test(String(m.content ?? '')));
  const excerpt = noteMsg ? String(noteMsg.content).replace(/^\[[^\]]*\]\([^)]*\)(?:\s*[:\n]| - )?/s, '').slice(0, 400) : '';
  return {
    when: new Date().toISOString(),
    reason: force ? 'force' : 'window',
    by: h?.by,
    cut: h?.cut ?? 0,
    before: { messages: beforeMsgs, chars: beforeChars },
    after: { messages: afterMsgs, chars: afterChars },
    excerpt,
  };
}
export async function compactNow(msgs, { force = false, keepTurns, model: named } = {}) {
  const { agent, ctxWindowNow, opts, saveSession, statsRef } = runtime;
  if(agent.compacting) return;

  /* the main conversation also has the model's own count of the last request */
  const used = usedTokens({ estimate: estimateTokens(msgs), lastPrompt: msgs === agent.messages ? statsRef?.last()?.usage?.prompt : 0 });
  if(!force) {
    if(!shouldCompact({ used, window: ctxWindowNow, compactAt: opts.compactAt })) return;
    if(agent.compactedAt.has(msgs) && totalChars(msgs) < agent.compactedAt.get(msgs) + 20000) return;
  }

  agent.compacting = true;
  let own = null;
  try {
    const base = msgs === agent.messages ? agent.baseMessageCount : isSystem(msgs[0]) ? 1 : 0;
    const before = totalChars(msgs);
    let model = named ?? opts.summarizeModel ?? opts.handoffModel ?? HANDOFF_MODEL;
    const hopts = { model, host: opts.host, port: opts.port, reason: "compact", clipAlone: false };
    /* an optional gateway summarizer: when a client (or a model name) is configured the summary
       goes through that client instead of local Ollama (opts.summarizeClient / opts.summarizeModel); a named model is its own provider's */
    if(!named && opts.summarizeClient) hopts.client = opts.summarizeClient;
    if(named) {
      const t = await summaryClient(named, opts);
      model = hopts.model = t.model;
      if((own = t.client)) hopts.client = asSummarizer(own);
    }
    let keep = keepTurns ?? opts.handoffTurns ?? 3;
    const steps = opts.quiet ? { onStep() {}, close() {} } : stepLog("compact");
    let h;
    try {
      /* the one summarizing call is the step; the bar follows the chars to condense */
      steps.onStep({ type: "begin", text: `compacting: ~${fmtNum(used)} tokens${ctxWindowNow ? ` of ${fmtNum(ctxWindowNow)}` : ""}, summarizing older turns with ${model}`, weight: before });
      h = await buildHandoff(msgs, base, { ...hopts, keepTurns: keep });

      /* with fewer user turns than `keep` nothing is older than the kept tail, so nothing is summarized and the
         conversation stays as big (and as stale) as it was: keep fewer turns until something is summarized */
      while((!h || !h.cut) && keep > 1) h = await buildHandoff(msgs, base, { ...hopts, keepTurns: --keep });

      /* a single kept turn that still outgrows the window: cut inside the turn at a tool-result
         boundary (a message with role 'tool') instead of dropping whole turns; at least one
         assistant+tool pair survives */
      if(h && h.kept && ctxWindowNow) {
        const tailAt = h.messages.length - h.kept;
        const tail = h.messages.slice(tailAt);
        const budget = Math.max(600 * 4, Math.round(ctxWindowNow * 4));
        const cutTail = cutAtToolBoundary(tail, budget);
        if(cutTail.length < tail.length) h.messages.splice(tailAt, tail.length, ...cutTail);
      }
    } finally {
      steps.close();
    }

    if(!h) {
      if(force) console.log(waveNote("nothing to compact"));
      return;
    }

    const count = msgs.length;
    msgs.splice(0, msgs.length, ...h.messages);
    agent.compactedAt.set(msgs, totalChars(msgs));
    agent.lastCompact = compactReceipt({ force, h, beforeChars: before, beforeMsgs: count, afterMsgs: msgs.length, afterChars: totalChars(msgs) });
    if(msgs === agent.messages) saveSession();
    console.log(waveNote(`compacted: ${fmtNum(before)} -> ${fmtNum(totalChars(msgs))} chars, ${count} -> ${msgs.length} messages, ${h.cut} older ones summarized by ${h.by}, the last turns kept`));
  } finally {
    own?.destroy?.();
    agent.compacting = false;
  }
}
