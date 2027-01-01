/* rolling: a reviewer that follows the main model lap by lap; what a lap
 * tells it, how its verdict is read and what may follow without asking
 *
 * ```js
 * const text = lapMessage(3, report);                  // '» Lap 3\n\n…'
 * const v = parseLap('LAP 3: stop\nsame grep again');  // { lap: 3, verb: 'stop', … }
 * decide(v, { sent: 3, pending: 0 });                  // { do: 'stop', text: … }
 * ```
 */
export const VERBS = ['ok', 'note', 'nudge', 'stop', 'clear', 'takeover'];

/* told with the first lap */
export const ROLLING_RULES = `You follow this work lap by lap. Start each answer with one line:
LAP <number>: ok|note|nudge|stop|clear|takeover
and put what you have to say below it.

- ok: on track. note: for the user only.
- nudge: one short instruction, sent to the agent.
- stop: the work is hopeless, wastes tokens or is useless.
- clear: its context must go. takeover: you plan it instead. The user decides
  on both; say what is done, what is wrong and what stays in the working tree.`;

/* one lap's report; the rules go with the first */
export const lapMessage = (lap, report, { first = lap === 1 } = {}) => [`» Lap ${lap}`, first && ROLLING_RULES, report].filter(Boolean).join('\n\n');

const VERDICT = /^[\s>*#`-]*LAP\s+(\d+)\s*:\**\s*(ok|note|nudge|stop|clear|takeover)\b[*.:` \t—-]*(.*)$/gim;

/* the newest verdict line of a reply and what stands below it.
 *
 *   returns  { lap, verb, text }, null without a verdict line
 */
export function parseLap(reply) {
  const text = String(reply ?? ''),
    m = [...text.matchAll(VERDICT)].at(-1);

  if(!m) return null;

  const below = text.slice(m.index + m[0].length).replace(/^```\s*$/gm, '');

  return { lap: Number(m[1]), verb: m[2].toLowerCase(), text: [m[3], below].map(s => s.trim()).filter(Boolean).join('\n') };
}

/* what follows a verdict.
 *
 *   object  verdict  parseLap(), or null
 *   number  sent     the newest lap sent
 *   number  pending  reports waiting to be sent
 *
 *   returns  { do: 'none'|'show'|'nudge'|'stop'|'ask-clear'|'ask-takeover',
 *            text, why }; why says what held an action back
 */
export function decide(verdict, { sent, pending = 0 }) {
  if(!verdict) return { do: 'show' };

  const { lap, verb, text } = verdict,
    only = why => ({ do: 'show', text, why });

  if(verb === 'ok') return { do: 'none' };
  if(verb === 'note') return { do: 'show', text };
  if(verb === 'nudge') return text ? { do: 'nudge', text } : only('a nudge without an instruction');

  /* the model went on meanwhile: the reviewer judges the newer laps first */
  if(lap !== sent || pending) return only(`${verb} judged lap ${lap}, newer work is there`);
  if(verb === 'stop') return { do: 'stop', text };

  return text ? { do: `ask-${verb}`, text } : only(`${verb} without a handoff`);
}

const CLEARED = "A first attempt was cleared. The reviewer's handoff:";

/* the prompt a cleared main model starts again with; an earlier handoff of
 * the same task is left out
 */
export const reprompt = (task, handoff) => `${task.split(CLEARED)[0].trim()}\n\n${CLEARED}\n${handoff.trim()}`;

/* prompts that only keep a task going */
const NOT_A_TASK = /^\s*(\[monitor |\(|(continue|go on)\W*$)/i;

/* the newest prompt in `messages` that states a task, '' without one */
export const taskPrompt = messages => String(messages.findLast(m => m.request && !NOT_A_TASK.test(String(m.request)))?.request ?? '');

/* what one lap tells: the turns, the check state and the diff of the files
 * they wrote, each file's diff whole or named only
 *
 *   string  report  turnReport(), '' for a lap with nothing to tell
 *   string  checks  checkLabel(), '' when unknown
 *   string  patch   `git diff` of the written files
 *   number  max     characters of diff
 *
 *   returns  the text, '' without a report
 */
export function lapBody({ report, checks = '', patch = '', max = 8000 }) {
  if(!report) return '';

  const shown = [],
    left = [];
  let room = max;

  for(const part of patch.split(/^(?=diff --git )/m).filter(s => s.trim())) {
    if(part.length <= room) {
      shown.push(part.trim());
      room -= part.length;
    } else left.push(/^diff --git a\/(\S+)/.exec(part)?.[1] ?? '?');
  }

  return [
    report,
    checks && `CHECKS: ${checks}`,
    shown.length && `DIFF of what this lap wrote, against HEAD:\n\`\`\`diff\n${shown.join('\n')}\n\`\`\``,
    left.length && `diffs too big to send: ${left.join(', ')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/* numbers the laps of one reviewer and does what its verdicts allow.
 *
 * ```js
 * const r = createRolling({ id: 'agent-1', ui });
 * const text = r.lap(body);                      // '» Lap 1\n\n…'
 * const line = r.judge(reply, { pending: 0 });   // '[monitor agent-1] …' or ''
 * ```
 *
 *   object  ui  ok(lap), advice(text), held(why), stop(text), task(),
 *               async ask(verb, handoff) -> yes?, restart(verb, prompt),
 *               failed(error)
 */
export function createRolling({ id, ui }) {
  let lap = 0,
    told = false, /* a reply came: the rules have arrived */
    asking = false;

  /* clear or takeover: only with the user's yes */
  async function approve(verb, handoff) {
    const task = ui.task();

    if(!task) return ui.held(`${verb}: the transcript holds no task to start again with`);
    asking = true;
    try {
      if(await ui.ask(verb, handoff)) ui.restart(verb, reprompt(task, handoff));
    } catch(e) {
      ui.failed(e);
    } finally {
      asking = false;
    }
  }

  return {
    lap: body => (body ? lapMessage(++lap, body, { first: !told }) : ''),
    /* `pending`: reports waiting to be sent; returns the nudge to send */
    judge(reply, { pending = 0 } = {}) {
      told = true;

      const d = decide(parseLap(reply), { sent: lap, pending });

      if(d.do === 'none') return ui.ok(lap), '';
      ui.advice(reply);
      if(d.why) ui.held(d.why);
      if(d.do === 'nudge') return `[monitor ${id}] ${d.text.replace(/\s*\n\s*/g, ' ')}`;
      if(d.do === 'stop') ui.stop(d.text);
      if(d.do.startsWith('ask-') && !asking) approve(d.do.slice(4), d.text);
      return '';
    },
  };
}
