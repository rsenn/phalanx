/**
 * supervisor: the pure observation + decision parser for a tandem monitor model.
 *
 * No I/O, no client, no runtime here - only pure functions so they can be unit-tested.
 * The task-24 client (lib/agent/supervisor-client.js) sends supervisorPrompt(obs) and parses
 * the reply with parseDecision; the tool-loop hook (lib/agent/tool-loop.js) builds an
 * observation each round and hands it to the supervisor's onRound.
 */

/** clip any value to a string of at most `n` chars ('' for null/undefined) */
const clip = (v, n) => String(v ?? "").slice(0, n);

/**
 * observation: the fixed-shape, JSON-able view of one round given to a supervisor.
 *
 *   object o                        the raw round facts
 *   number o.round                  which round (0-based)
 *   number o.maxRounds              the current round cap
 *   string o.tool                   the tool that ran, or ''
 *   string o.args                   its args (JSON), clipped
 *   number o.resultChars            length of the tool result text
 *   boolean o.resultError           whether the result was an error / declined
 *   boolean o.wrote                 whether a file was written this round
 *   number o.nudges                 how many nudges were already sent
 *   string o.gateTripped            the stop-gate that tripped, or ''
 *   string o.request                the user's request, clipped
 *
 *   object opts                     (optional) options
 *   number opts.clip                clip length for every string, default 240
 *
 *   returns  the fixed-shape object above, every string clipped
 */
export function observation(o, { clip: clipLen = 240 } = {}) {
  return {
    round: o.round,
    maxRounds: o.maxRounds,
    tool: clip(o.tool, clipLen),
    args: clip(o.args, clipLen),
    resultChars: o.resultChars,
    resultError: o.resultError === true,
    wrote: o.wrote === true,
    nudges: o.nudges,
    gateTripped: clip(o.gateTripped, clipLen),
    request: clip(o.request, clipLen),
  };
}

/**
 * parseDecision: parse the supervisor's free-text reply as a single decision line.
 *
 *   'NONE'                    -> { action: 'none', text: '' }
 *   'NUDGE: <text>'           -> { action: 'nudge', text }     (text clipped to 600)
 *   'INTERRUPT: <reason>'     -> { action: 'interrupt', text } (clipped to 200)
 *   anything else             -> { action: 'none', text: '', unread: true } (prose never becomes a nudge)
 */
export function parseDecision(text) {
  const line = String(text ?? "").trim().split(/\r?\n/)[0] ?? "";
  if (/^NUDGE:\s*/i.test(line)) return { action: "nudge", text: line.replace(/^NUDGE:\s*/i, "").trim().slice(0, 600) };
  if (/^AMEND:\s*/i.test(line)) return { action: "amend", text: line.replace(/^AMEND:\s*/i, "").trim().slice(0, 600) };
  if (/^INTERRUPT:\s*/i.test(line)) return { action: "interrupt", text: line.replace(/^INTERRUPT:\s*/i, "").trim().slice(0, 200) };
  if (/^TASK_COMPLETE:\s*/i.test(line)) return { action: "task_complete", text: line.replace(/^TASK_COMPLETE:\s*/i, "").trim().slice(0, 600) };
  if (/^NONE$/i.test(line)) return { action: "none", text: "" };
  return { action: "none", text: "", unread: true };
}

/**
 * supervisorPrompt: the short text sent to the supervisor model for one observation.
 * The supervisor has no tools and must answer on one line: NONE / NUDGE: <text> / INTERRUPT: <reason>.
 */
export function supervisorPrompt(obs) {
  return `You are a supervisor watching another model do a task. You have none of your own: you only observe one small snapshot of a round and reply.

Round observation:
${JSON.stringify(obs, null, 2)}

Reply on exactly one line, in plain text, with one of:
NONE
NUDGE: <one short instruction>
INTERRUPT: <short reason>

Do not write a plan, do not ask to run anything.`;
}

/* one entry per thing the worker did, oldest first; the oldest are dropped
 * once all of them pass WATCHED characters
 */
const WATCHED = 8000;

function watched(rounds) {
  const out = rounds.flatMap(r => [
    ...(r.reasoning ? [`WORKER THINKS: ${clip(r.reasoning, 1500)}`] : []),
    ...(r.text ? [`WORKER SAYS: ${clip(r.text, 1500)}`] : []),
    ...(r.calls ?? []).map(c => `CALL ${c.name} ${clip(JSON.stringify(c.args ?? {}), 200)}\n  -> ${clip(c.result, 400)}`),
  ]);
  let size = out.join('\n').length;

  while(out.length > 1 && size > WATCHED) size -= out.shift().length + 1;
  return out;
}

/* what the reviewer of a running worker is asked: the task, the last round
 * and why it is being asked. every value is clipped.
 */
export function watchPrompt({ spec, request, trigger, lastSteer, amendments = [], round, maxRounds, rounds = [], tokens } = {}) {
  return [
    "You review a worker model while it does a task. Only the worker has tools. Steer it early: wrong file, guessed API, rereading, scope creep, a claim no result backs, stopping before the task is done.",
    spec ? `TASK: ${clip(spec.goal, 600)}\nFILES: ${clip((spec.files ?? []).join(", "), 400)}\nDONE WHEN: ${clip(spec.gate || "the change is reviewed", 200)}` : `TASK: ${clip(request, 800)}`,
    ...(amendments.length ? [`AMENDED: ${clip(amendments.join("; "), 600)}`] : []),
    ...(round === undefined ? [] : [`ROUND ${round + 1} of ${maxRounds}, ${tokens ?? 0} tokens used`]),
    ...watched(rounds),
    ...(lastSteer ? [`YOUR LAST STEER: ${clip(lastSteer, 200)}`] : []),
    ...(trigger ? [`ATTENTION: ${trigger}`] : []),
    "Reply on exactly one line: NONE, or NUDGE: <what to do now>, or AMEND: <change to the task itself>, or INTERRUPT: <why to stop this run>.",
  ].join("\n");
}
