/* reply-text: the action of a planner reply, written as keyword lines.
 *
 * ```js
 * textAction('```text\nREAD: file a.js 10-60\n```');
 * // { calls: [{ read: 'file', path: 'a.js', from: 10, to: 60 }] }
 * textAction('I am DONE: nothing');   // null
 * ```
 *
 *   returns  the object the JSON form gives, or { invalid } for a block that
 *            mixes kinds, or null without a keyword block
 */
const HEAD = /^(READ|TASK|REDO|DONE|PROBE|EXPLORE|ASK|PLAN|HANDOFF|AGENT):[ \t]*(.*)$|^(ACCEPT)[ \t]*$/;
const FIELD = /^[ \t]*(files|create|anchor|check|gate|notes|prompt):[ \t]*(.*)$/i;
const OPTION = /^[ \t]*(?:[-*][ \t]+)?(plan|handoff|none):[ \t]*(.*)$/i;
const FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*([\w-]*)[ \t]*$/;
const NOT_TEXT = /^(sh|bash|shell|diff|json|jsonc)$/i;

const unquote = s => s.trim().replace(/^`(.*)`$/, '$1');
const names = s => s.split(/[,\s]+/).map(unquote).filter(Boolean);

/* the fenced blocks as lists of lines */
function blocksOf(lines) {
  const out = [];

  for(let i = 0; i < lines.length; i++) {
    const m = FENCE.exec(lines[i]);

    if(!m) continue;

    let end = i + 1;

    while(end < lines.length && !lines[end].trim().startsWith(m[1])) end++;
    if(!NOT_TEXT.test(m[2])) out.push(lines.slice(i + 1, end));
    i = end;
  }
  return out;
}

/* the lines of the newest block that is an action: from its first keyword
   line, for a verdict block too */
function actionLines(reply) {
  const lines = String(reply ?? '').split('\n');

  for(const block of blocksOf(lines).reverse()) {
    const first = block.find(l => l.trim()) ?? '',
      at = block.findIndex(l => HEAD.test(l));

    if(at >= 0 && (HEAD.test(first) || /^VERDICT:/.test(first))) return block.slice(at);
  }

  const at = lines.findIndex(l => l.trim());

  return at >= 0 && HEAD.test(lines[at]) ? lines.slice(at) : null;
}

/* [keyword, rest of the line, the lines up to the next keyword]; a task's
   body keeps lines that only look like keywords */
function sections(lines) {
  const out = [];

  for(const line of lines) {
    const m = HEAD.exec(line),
      last = out.at(-1),
      inTask = last && (last.key === 'TASK' || last.key === 'REDO'),
      /* inside a task's notes only another task ends it */
      open = m && (!inTask || !last.body || m[1] === 'TASK' || m[1] === 'REDO');

    if(open) out.push({ key: m[1] ?? m[3], rest: (m[2] ?? '').trim(), lines: [], body: false });
    else if(last) {
      if(inTask && !FIELD.test(line) && line.trim()) last.body = true;
      if(inTask && /^[ \t]*(notes|prompt):/i.test(line)) last.body = true;
      last.lines.push(line);
    }
  }
  return out;
}

function taskOf({ rest, lines }) {
  const task = { goal: rest },
    notes = [];

  for(const line of lines) {
    const m = !notes.length && FIELD.exec(line),
      key = m && m[1].toLowerCase();

    if(!m) {
      if(notes.length || line.trim()) notes.push(line);
    } else if(key === 'files' || key === 'create') task[key] = [...(task[key] ?? []), ...names(m[2])];
    else if(key === 'anchor') (task.anchors ??= []).push(unquote(m[2]));
    else if(key === 'check' || key === 'gate') task.check = unquote(m[2]);
    else notes.push(m[2]);
  }

  const text = notes.join('\n').trim();

  if(text) task.notes = text;
  return task;
}

/* one READ: line as a call */
function callOf(rest) {
  const [, name = '', args = ''] = /^(\S+)\s*(.*)$/.exec(rest) ?? [],
    call = { read: name },
    arg = unquote(args);

  if(name === 'grep') {
    const m = /^(.*?)\s+in\s+(\S+)$/.exec(arg);

    return { ...call, pattern: unquote(m ? m[1] : arg), ...(m && { in: unquote(m[2]) }) };
  }
  if(name === 'condense') {
    const [, path = '', size, about] = /^(\S+)(?:\s+(\d+))?(?:\s+(.*))?$/.exec(arg) ?? [];

    return { ...call, path: unquote(path), ...(size && { size: Number(size) }), ...(about && { about }) };
  }
  if(name === 'list' || name === 'heads') return { ...call, in: unquote(arg.replace(/^in\s+/, '')) };

  const m = /^(\S+?)(?:[:\s]+(\d+)(?:\s*-\s*(\d+))?)?$/.exec(arg);

  if(!m) return { ...call, path: arg };
  return { ...call, path: unquote(m[1]), ...(m[2] && { from: Number(m[2]) }), ...(m[3] && { to: Number(m[3]) }) };
}

function askOf({ rest, lines }) {
  const options = lines.flatMap(l => {
    const m = OPTION.exec(l);

    if(!m) return [];

    const [label, ...goal] = m[2].split('|').map(s => s.trim());

    return [{ do: m[1].toLowerCase(), ...(label && { label }), ...(goal.length && { goal: goal.join('|') }) }];
  });

  return { read: 'ask', question: rest, options };
}

const textOf = ({ rest, lines }) => [rest, ...lines].join('\n').trim();

export function textAction(reply) {
  const lines = actionLines(reply);

  if(!lines) return null;

  const all = sections(lines),
    of = (...keys) => all.filter(s => keys.includes(s.key)),
    handoff = of('HANDOFF')[0],
    calls = [
      ...of('READ').map(s => callOf(s.rest)),
      ...of('ASK').map(askOf),
      ...of('AGENT').map(s => ({ read: 'agent', options: s.rest })),
      ...of('PLAN').map(s => ({ read: 'planner', goal: s.rest, context: s.lines.join('\n').trim() })),
    ],
    out = {};

  if(handoff) {
    const tasks = of('TASK').map(taskOf).map(t => ({ title: t.goal, prompt: [t.files && `Files: ${t.files.join(' ')}`, t.notes].filter(Boolean).join('\n\n'), check: t.check ?? '' }));

    calls.push({ read: 'handoff', name: handoff.rest, tasks });
  } else if(of('TASK').length) out.tasks = of('TASK').map(taskOf);

  if(calls.length) out.calls = calls;
  if(of('REDO').length) out.redo = taskOf(of('REDO')[0]);
  if(of('ACCEPT').length) out.accept = true;
  if(of('DONE').length) out.done = textOf(of('DONE')[0]);
  if(of('PROBE').length) {
    const t = taskOf(of('PROBE')[0]);

    out.probe = { goal: [t.goal, t.notes].filter(Boolean).join('\n'), files: t.files ?? [] };
  }
  if(of('EXPLORE').length) out.explore = { question: textOf(of('EXPLORE')[0]) };

  return out;
}
