/* review-reply: the reviewer's verdict, written as structured text.
 *
 * ```js
 * parseVerdict('VERDICT: approved\nCOMMIT:\nzip: sort names');
 * // { approved: true, message: 'zip: sort names', summary: '', gaps: [] }
 * ```
 *
 * a gap is `## GAP n: title`, then `severity:`, `files:`, `check:` and what
 * to change; null for a reply without a VERDICT line
 */
const VERDICT = /^[ \t]*(?:#+[ \t]*|\*\*)?VERDICT:[ \t*]*(not[ \t]+approved|approved)\b/i;
const GAP = /^[ \t]*(?:#+[ \t]*)?GAP[ \t]+\d+[ \t]*:[ \t]*(.*)$/;
const FIELD = /^[ \t]*(severity|files|check):[ \t]*(.*)$/i;
const COMMIT = /^[ \t]*COMMIT:[ \t]*(.*)$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;

/* the lines from VERDICT to the end of the block that holds it */
function verdictLines(reply) {
  const lines = String(reply ?? '').split('\n'),
    at = lines.findIndex(l => VERDICT.test(l));

  if(at < 0) return null;

  const fence = lines.slice(0, at).findLast(l => l.trim())?.match(FENCE)?.[1],
    end = fence ? lines.findIndex((l, i) => i > at && l.trim().startsWith(fence)) : -1;

  return lines.slice(at, end < 0 ? lines.length : end);
}

function gapOf(title, lines) {
  const field = {},
    body = [];

  for(const line of lines) {
    const m = !body.length && FIELD.exec(line);

    if(m) field[m[1].toLowerCase()] = m[2].trim();
    else if(body.length || line.trim()) body.push(line);
  }

  const text = body.join('\n').trim(),
    files = field.files ? `Files: ${field.files}` : '';

  return {
    title: title.trim(),
    prompt: [files, text].filter(Boolean).join('\n\n'),
    check: (field.check ?? '').replace(/^`(.*)`$/, '$1'),
    severity: /^minor\b/i.test(field.severity ?? '') ? 'minor' : 'must',
  };
}

/* the message ends where lines for the harness begin */
const beforeCalls = lines => {
  const at = lines.findIndex(l => /^(ASK|AGENT):/.test(l));

  return at < 0 ? lines : lines.slice(0, at);
};

export function parseVerdict(reply) {
  const lines = verdictLines(reply);

  if(!lines) return null;

  const approved = !/^not/i.test(VERDICT.exec(lines[0])[1]),
    commit = lines.findIndex(l => COMMIT.test(l)),
    review = lines.slice(1, commit < 0 ? lines.length : commit),
    starts = review.flatMap((l, i) => (GAP.test(l) ? [i] : []));

  return {
    approved,
    message: commit < 0 ? '' : [COMMIT.exec(lines[commit])[1], ...beforeCalls(lines.slice(commit + 1))].join('\n').trim(),
    summary: review.slice(0, starts[0] ?? review.length).join('\n').trim(),
    gaps: starts.map((at, n) => gapOf(GAP.exec(review[at])[1], review.slice(at + 1, starts[n + 1] ?? review.length))),
  };
}

const DOES = ['plan', 'handoff', 'none'];

/* the reviewer's `ask` call as { question, options: [{ label, do, goal }] }.
 *
 * an option may be just 'plan', 'handoff' or 'none'; null without a
 * question and two usable options
 */
export function followUp(call) {
  const question = String(call?.question ?? '').trim(),
    options = [call?.options ?? []]
      .flat()
      .map(o => (typeof o === 'string' ? { do: o } : (o ?? {})))
      .filter(o => DOES.includes(o.do))
      .map(o => ({ label: String(o.label ?? o.do).trim(), do: o.do, goal: String(o.goal ?? '').trim() }));

  return question && options.length > 1 ? { question, options } : null;
}

const CALLS = {
  plan: 'PLAN: what to reach\nwhat the round has to know: what was found, which files, what to leave alone, the checks',
  handoff: 'HANDOFF: short-name\nTASK: title\ncheck: command\nnotes: what to change, in which files, and why',
};

/* the message that tells the reviewer the user's choice; kind: plan|handoff */
export const prepareText = ({ label, do: kind, goal }) =>
  [
    `${label}${goal ? `: ${goal}` : ''}`,
    '',
    kind === 'plan'
      ? 'You then go on as the planner in this chat: the goal and context say all the round is about.'
      : 'The main model carries out your tasks in order. It has not read this chat: each prompt stands on its own.',
    'Look at the project first if you need to (READ: file, grep, outline, list). Then answer with one ```text block:',
    '```text',
    CALLS[kind],
    '```',
  ].join('\n');

/* the reviewer's hand-over call -> { goal } or { name, tasks }, else null */
export function handOver(call, kind) {
  if(kind === 'plan') {
    const goal = String(call?.goal ?? '').trim(),
      context = [call?.context ?? []].flat().join('\n').trim();

    return goal ? { goal: context ? `${goal}\n\n${context}` : goal } : null;
  }

  /* the name becomes a directory: nothing that leaves handoff/ */
  const name = String(call?.name ?? '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

  return [call?.tasks ?? []].flat().length ? { name, tasks: [call.tasks].flat() } : null;
}
