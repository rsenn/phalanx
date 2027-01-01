/**
 * report: the turns of a conversation as data, and that data as markdown (doc/26_REPORT.md).
 *
 * ```js
 * const report = buildReport(agent.messages, { last: 2, rows: readTurns({ session }), session });
 * console.log(renderReport(report, { full: false }));
 * ```
 *
 *   Array   messages  the conversation
 *   number  last      turns wanted, Infinity: all
 *   Array   rows      turns.jsonl rows of this session, for the stats
 *
 *   returns  { v, session, madeAt, range, earlier, overview, totals, turns } - plain JSON
 */
import { isFailure } from '../agent/loop-control.js';
import { WRITE_TOOLS } from '../agent/modes.js';

import { reportStart } from '../agent/report-request.js';
import { isAssistant, isSystem, isToolResult, isUser, reasoningOf, toolCallsOf } from '../data/message.js';

const SCAN = '(automatic project scan';
const SUMMARY = /^\[(compacted|handoff)\]/;
const ENDERS = new Set(['done', 'yield_control']);
/* calls of one turn listed, and characters of an older turn's reply, unless `full` */
const MAX_CALLS = 40;
const REPLY_CHARS = 600;

const text = m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''));
const flat = (s, n = 160) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…\n(${s.length - n} more characters, /report full)` : s);
const uniq = list => [...new Set(list)];

/* the one argument that says what a call worked on */
function targetOf(args = {}) {
  const key = ['command', 'path', 'pattern', 'name', 'task', 'query', 'question'].find(k => typeof args[k] === 'string');
  return key ? args[key] : Object.keys(args).length ? JSON.stringify(args) : '';
}

/* does `reply` read as a report: a heading, or three list items */
export const looksLikeReport = reply => /^#{1,4} \S/m.test(reply) || (reply.match(/^\s*([-*]|\d+\.) \S/gm) ?? []).length >= 3;

/* the messages split at what the user typed.
 *
 *   returns  { earlier: the compaction summary or null, turns: [[message]] }
 */
function splitTurns(messages) {
  const marked = messages.some(m => isUser(m) && (m.request || m.typed));
  const starts = m => {
    if(!isUser(m)) return false;
    if(marked) return !!(m.request || m.typed || m.shellExit);
    return !/^[([]/.test(text(m));
  };
  const turns = [];
  let earlier = null;

  for(let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const running = turns.at(-1);

    if(isSystem(m) && !running) continue;
    if(isUser(m) && text(m).startsWith(SCAN)) i++; /* its "Got it" answer */
    else if(isUser(m) && SUMMARY.test(text(m))) {
      earlier = text(m);
      i++; /* "Understood - I will continue ..." */
    } else if(starts(m) && !(m.shellExit && running && !isAssistant(running.at(-1)))) turns.push([m]);
    else running?.push(m);
  }

  return { earlier, turns };
}

/* the messages of every turn that holds one of `picked`, so that a report
 * of a selection has each turn whole */
export function turnsHolding(messages, picked) {
  const wanted = new Set(picked);
  return splitTurns(messages)
    .turns.filter(t => t.some(m => wanted.has(m)))
    .flat();
}

/* a sub-agent run, from the text it answered with */
function delegation(task, kind, out) {
  const head = /^Sub-agent(?: failed| not run)? \(([^)]*)\)/.exec(out);
  const parts = head?.[1].split(', ') ?? [];
  const secs = /^(\d+)s$/.exec(parts.at(-1) ?? '');
  /* without the harness's advice to check a weaker model's work */
  const answer = out.slice(out.indexOf('\n\n') < 0 ? (head?.[0].length ?? 0) : out.indexOf('\n\n')).replace(/\n\n\((A weaker model|Another instance) did this[\s\S]*$/, '').replace(/^:/, '').trim();
  const at = reportStart(answer);

  return {
    model: parts[0] ?? '',
    kind: kind || (parts.length > 2 ? parts.at(-2) : ''),
    task: flat(task),
    ok: !/^(Sub-agent (failed|not run)|error\b|\(declined)/.test(out),
    secs: secs ? +secs[1] : null,
    report: at < 0 ? flat(answer, 300) : answer.slice(at, at + 1500),
  };
}

/* the message a background sub-agent's result comes in with, several in one */
const BACKGROUND = /\[harness\] background sub-agent \S+ \((\S+?), (\d+)s\) (finished|did not finish) the task "([\s\S]*?)":\n\n/g;

function backgroundRuns(out) {
  const heads = [...out.matchAll(BACKGROUND)];

  return heads.map((h, i) => {
    const run = delegation(h[4], h[1], out.slice(h.index + h[0].length, heads[i + 1]?.index).trim());

    return { ...run, secs: +h[2], ok: run.ok && h[3] === 'finished' };
  });
}

/* the lines of the `### Open` part of an asked report, without "nothing" */
function openItems(reply) {
  const at = reportStart(reply);
  const part = at < 0 ? null : /^### Open[ \t]*\n([\s\S]*?)(?=^#|$(?![\s\S]))/m.exec(reply.slice(at))?.[1];

  return (part ?? '')
    .split('\n')
    .map(l => l.replace(/^\s*[-*]\s*/, '').trim())
    .filter(l => l && !/^["']?(nothing|none)\b/i.test(l));
}

/* one turn's messages as a Turn */
function turnOf([first, ...rest], n) {
  const shell = first.typed && text(first).startsWith('!');
  const steps = [];
  const notes = [];
  const calls = new Map(); /* call id -> the entry its result completes */
  const files = { written: [], read: [] };
  const commands = [];
  const delegated = [];
  let reply = '';

  for(const m of rest) {
    if(isAssistant(m)) {
      const say = text(m).trim();
      const step = { say, reasoning: String(reasoningOf(m)).trim(), calls: [] };

      for(const tc of toolCallsOf(m)) {
        const call = { name: tc.name, target: targetOf(tc.args), ok: true, exit: null, result: '' };

        step.calls.push(call);
        calls.set(tc.id, call);
        if(ENDERS.has(tc.name) && tc.args?.summary) reply = String(tc.args.summary);
      }

      if(!step.calls.length && say) reply = say;
      steps.push(step);
    } else if(isToolResult(m)) {
      const out = text(m);
      let call = calls.get(m.toolCallId);

      /* a !command has a result and no call */
      if(!call) steps.push({ say: '', reasoning: '', calls: [(call = { name: m.name ?? 'tool', target: m.toolCallId === '!-user' ? text(first).slice(1).trim() : '', ok: true, exit: null, result: '' })] });

      const exit = /^\(exit (\d+)/.exec(out);

      call.exit = exit ? +exit[1] : null;
      call.ok = !call.exit && !isFailure(out) && !/^\(declined/.test(out);
      call.result = flat(out.split('\n').find(l => l.trim()) ?? '');

      /* a background one answers later, in a message */
      if(call.name === 'spawn_agent' && !/^\S+ started in the background/.test(out)) delegated.push(delegation(call.target, '', out));

      if(call.name === 'run_command') commands.push({ cmd: call.target, exit: call.exit });
      else if(call.ok && WRITE_TOOLS.has(call.name)) files.written.push(call.target);
      else if(call.ok && call.name === 'read_file') files.read.push(call.target);
    } else {
      const runs = backgroundRuns(text(m));

      delegated.push(...runs);
      if(!runs.length) notes.push(flat(text(m)));
    }
  }

  return {
    n,
    kind: first.shellExit ? 'background' : shell ? 'shell' : 'prompt',
    task: first.request || text(first),
    attached: (first.attachedFiles ?? []).map(f => f.path ?? String(f)),
    steps,
    notes,
    reply,
    files: { written: uniq(files.written), read: uniq(files.read) },
    commands,
    delegated,
    stats: null,
  };
}

/* give each turn the turns.jsonl row of its request, newest first */
function addStats(turns, rows) {
  const left = rows.filter(r => !r.type && !r.agent);

  for(let i = turns.length - 1; i >= 0; i--) {
    const head = turns[i].task.slice(0, 200);
    const at = left.findLastIndex(r => r.task === head);
    if(at < 0) continue;

    const [r] = left.splice(at, 1);
    turns[i].stats = { at: r.at, ms: r.ms, requests: r.requests, tokens: (r.tokens?.prompt ?? 0) + (r.tokens?.completion ?? 0), models: r.models ?? [], stop: r.stop, check: r.check?.state ?? null };
  }
}

function totalsOf(turns) {
  const calls = turns.flatMap(t => t.steps.flatMap(s => s.calls));
  const sum = f => turns.reduce((n, t) => n + (t.stats ? (f(t.stats) ?? 0) : 0), 0);

  return {
    turns: turns.length,
    calls: calls.length,
    failed: calls.filter(c => !c.ok).length,
    written: uniq(turns.flatMap(t => t.files.written)),
    commands: turns.reduce((n, t) => n + t.commands.length, 0),
    ms: sum(s => s.ms),
    requests: sum(s => s.requests),
    tokens: sum(s => s.tokens),
    models: uniq(turns.flatMap(t => t.stats?.models ?? [])),
    delegated: turns.reduce((n, t) => n + t.delegated.length, 0),
  };
}

/* the planner runs logged since the first reported turn began; when that is
 * not known, only with all turns reported.
 */
function agentRuns(rows, turns, all) {
  const first = turns[0]?.stats;
  const since = turns.length === all.length ? 0 : first ? first.at - first.ms : Infinity;

  return rows.filter(r => r.type === 'agent-run' && r.at >= since).map(({ at, agent, model, goal, ok, replies, summary, files }) => ({ at, agent, model, goal, ok, replies, summary, files }));
}

/* the overview no model is needed for */
function digestOf(turns, totals, running) {
  const last = turns.at(-1);
  const failed = turns.flatMap(t => t.commands).filter(c => c.exit);
  const lines = [
    `${totals.turns} turn${totals.turns === 1 ? '' : 's'}, ${totals.calls} tool call${totals.calls === 1 ? '' : 's'} (${totals.failed} failed), ${totals.commands} command${totals.commands === 1 ? '' : 's'}.`,
    totals.written.length ? `Files written: ${totals.written.join(', ')}` : 'No file written by a tool.',
    failed.length ? `Commands that failed: ${failed.map(c => `\`${flat(c.cmd, 60)}\` (exit ${c.exit})`).join(', ')}` : '',
    totals.delegated ? `Delegated: ${totals.delegated} sub-agent run${totals.delegated === 1 ? '' : 's'}.` : '',
    running ? 'The last turn is still running.' : last && !last.reply ? 'The last turn ended without a reply.' : '',
  ];

  return lines.filter(Boolean).join('\n');
}

export function buildReport(messages, { last = 1, rows = [], session = '', now = Date.now(), running = false } = {}) {
  const { earlier, turns: split } = splitTurns(messages ?? []);
  const all = split.map((t, i) => turnOf(t, i + 1));
  addStats(all, rows);

  const turns = last === Infinity ? all : all.slice(-last);
  const totals = totalsOf(turns);
  const reply = turns.at(-1)?.reply ?? '';
  /* a report the model was asked for (/report ask) is the overview, without what was said before it */
  const at = reportStart(reply);
  const overview = looksLikeReport(reply) ? { by: 'reply', text: at < 0 ? reply : reply.slice(at) } : { by: 'digest', text: digestOf(turns, totals, running) };

  const agents = agentRuns(rows, turns, all);
  const open = [
    ...openItems(reply),
    ...turns.flatMap(t => t.delegated.filter(d => !d.ok).map(d => `sub-agent failed: ${d.task}`)),
    ...agents.filter(a => !a.ok).map(a => `${a.agent} stopped: ${flat(a.goal)}`),
  ];

  return { v: 1, session, madeAt: new Date(now).toISOString(), range: { shown: turns.length, total: all.length }, earlier, overview, totals, turns, agents, open };
}

const seconds = ms => (ms >= 60e3 ? `${Math.floor(ms / 60e3)}m ${Math.round((ms % 60e3) / 1000)}s` : `${Math.round(ms / 1000)}s`);
const count = n => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

function statsLine(s) {
  return [s.models.join(', '), s.ms ? seconds(s.ms) : '', s.requests ? `${s.requests} requests` : '', s.tokens ? `${count(s.tokens)} tok` : '', s.stop && s.stop !== 'ok' ? `stopped: ${s.stop}` : '', s.check && s.check !== 'none' ? `check: ${s.check}` : ''].filter(Boolean).join(' · ');
}

/* the activity of a turn, one line per thing said or done */
function activity(turn, full) {
  const lines = [];
  let listed = 0,
    hidden = 0;

  for(const step of turn.steps) {
    const thought = step.reasoning && (full ? step.reasoning.replaceAll('\n', '\n    ') : flat(step.reasoning));
    const said = step.say && step.say !== turn.reply && (full ? step.say.replaceAll('\n', '\n    ') : flat(step.say));

    if(!full && listed >= MAX_CALLS) {
      hidden += step.calls.length;
      continue;
    }

    if(thought && (full || !said)) lines.push(`- _thinking:_ ${thought}`);
    if(said) lines.push(`- ${said}`);

    for(const c of step.calls) {
      const how = c.exit ? ` (exit ${c.exit})` : c.ok ? '' : ` — ${c.result}`;
      lines.push(`  - ${c.ok ? '✓' : '✗'} \`${c.name}\` ${full ? c.target : flat(c.target, 90)}${how}`);
      listed++;
    }
  }

  if(hidden) lines.push(`- (${hidden} more calls, /report full)`);
  for(const note of turn.notes) lines.push(`- _harness:_ ${note}`);

  return lines.join('\n');
}

const indented = s => s.replaceAll('\n', '\n    ');

const runLine = (d, full) => `- ${d.ok ? '✓' : '✗'} ${[d.model, d.kind, d.secs === null ? '' : `${d.secs}s`].filter(Boolean).join(', ')}: ${d.task}${d.report ? `\n    ${full ? indented(d.report) : flat(d.report, 200)}` : ''}`;

const agentPart = ({ agents }, full) =>
  agents.length
    ? `## Planner runs\n\n${agents.map(a => `- ${a.ok ? '✓' : '✗'} ${a.agent} (${a.model}): ${flat(a.goal)}\n    ${full ? indented(a.summary) : flat(a.summary, 300)}${a.files.length ? `\n    changed: ${a.files.join(', ')}` : ''}`).join('\n')}`
    : '';

/* the facts of a report as plain text, for another model or the brief.
 *
 *   returns  '' when there is nothing to record
 */
export function workRecord(report, max = 4000) {
  const turns = report.turns;
  const commands = new Map(turns.flatMap(t => t.commands).map(c => [flat(c.cmd, 100), c.exit])); /* the last result of each */
  const list = (head, lines) => (lines.length ? `${head}:\n${lines.map(l => `- ${l}`).join('\n')}` : '');
  const record = [
    list('Asked', turns.map(t => flat(t.task, 200)).slice(-10)),
    list('Files written', report.totals.written),
    list('Commands (last result)', [...commands].slice(-15).map(([cmd, exit]) => `${cmd} -> ${exit ? `exit ${exit}` : 'ok'}`)),
    list('Delegated', turns.flatMap(t => t.delegated).map(d => `${d.model} ${d.ok ? 'finished' : 'failed'}: ${d.task}`)),
    list('Planner runs', report.agents.map(a => `${a.agent} (${a.model}) ${a.ok ? 'finished' : 'stopped'}: ${flat(a.goal, 100)} - ${flat(a.summary, 200)}${a.files.length ? ` [${a.files.join(', ')}]` : ''}`)),
    list('Open', report.open),
  ]
    .filter(Boolean)
    .join('\n\n');

  return record.length > max ? `${record.slice(0, max)}…` : record;
}

export function renderReport(report, { full = false } = {}) {
  const { turns, totals, overview, range } = report;
  const meta = [`${range.shown} of ${range.total} turns`, statsLine({ ...totals, stop: null, check: null }), report.madeAt.slice(0, 16).replace('T', ' ')];
  const out = [`# Report: ${report.session || 'session'}`, meta.filter(Boolean).join(' · ')];

  if(!turns.length) return [...out, 'Nothing was asked yet.', report.earlier ?? '', agentPart(report, full)].filter(Boolean).join('\n\n');

  out.push(`## Task\n\n${turns[0].task}`);
  if(report.earlier) out.push(`## Before these turns\n\n${full ? report.earlier : clip(report.earlier, REPLY_CHARS)}`);
  out.push(`## Overview (${overview.by === 'reply' ? "the model's own report" : overview.by === 'digest' ? 'no model' : `by ${overview.by}`})\n\n${overview.text}`);

  /* the model's own report names its open items itself */
  if(report.open.length && overview.by !== 'reply') out.push(`## Open\n\n${report.open.map(l => `- ${l}`).join('\n')}`);
  if(report.agents.length) out.push(agentPart(report, full));

  for(const [i, t] of turns.entries()) {
    const last = i === turns.length - 1;
    const part = [`## Turn ${t.n}${t.kind === 'prompt' ? '' : ` (${t.kind})`}: ${flat(t.task, 80)}`];

    if(t.stats) part.push(statsLine(t.stats));
    if(i && t.task.length > 80) part.push(`> ${(full ? t.task : clip(t.task, REPLY_CHARS)).replaceAll('\n', '\n> ')}`);
    if(t.attached.length) part.push(`Attached: ${t.attached.join(', ')}`);

    const done = activity(t, full);
    if(done) part.push(`### Activity\n\n${done}`);
    if(t.delegated.length) part.push(`### Delegated\n\n${t.delegated.map(d => runLine(d, full)).join('\n')}`);
    if(t.files.written.length) part.push(`Written: ${t.files.written.join(', ')}`);

    /* the overview already is this reply */
    if(last && overview.by === 'reply') part.push(`### Reply\n\n${t.reply.slice(0, Math.max(0, reportStart(t.reply))).trim() || '(the overview above)'}`);
    else part.push(`### Reply\n\n${t.reply ? (full || last ? t.reply : clip(t.reply, REPLY_CHARS)) : '(none)'}`);

    out.push(part.filter(Boolean).join('\n\n'));
  }

  return out.join('\n\n');
}
