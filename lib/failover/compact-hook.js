/* set by main(): compacts a conversation when it nears the window (or at once with force) */

import { buildHandoff, HANDOFF_MODEL } from './handoff.js';
import { fmtNum } from '../session/usage-stats.js';
import { waveNote } from '../look.js';
import { stepLog } from '../tui/session-ui.js';
import { runtime } from '../session/runtime.js';
import { estimateTokens, totalChars } from '../agent/state.js';

export let compactHook = null;

export function setCompactHook(v) {
  compactHook = v;
  return v;
}

export async function compactNow(msgs, { force = false, keepTurns } = {}) {
  const { agent, ctxWindowNow, opts, saveSession } = runtime;
  if(agent.compacting) return;

  const used = estimateTokens(msgs);
  if(!force) {
    if(!ctxWindowNow || !opts.compactAt || used < (ctxWindowNow * opts.compactAt) / 100) return;
    if(agent.compactedAt.has(msgs) && totalChars(msgs) < agent.compactedAt.get(msgs) + 20000) return;
  }

  agent.compacting = true;
  try {
    const base = msgs === agent.messages ? agent.baseMessageCount : msgs[0]?.role === "system" ? 1 : 0;
    const before = totalChars(msgs);
    const model = opts.handoffModel ?? HANDOFF_MODEL;
    const hopts = { model, host: opts.host, port: opts.port, reason: "compact", clipAlone: false };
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
    if(msgs === agent.messages) saveSession();
    console.log(waveNote(`compacted: ${fmtNum(before)} -> ${fmtNum(totalChars(msgs))} chars, ${count} -> ${msgs.length} messages, ${h.cut} older ones summarized by ${h.by}, the last turns kept`));
  } finally {
    agent.compacting = false;
  }
}
