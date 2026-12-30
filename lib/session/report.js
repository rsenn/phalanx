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
  const marked = messages.some(m => m.role === 'user' && (m.request || m.typed));
  const starts = m => {
    if(m.role !== 'user') return false;
    if(marked) return !!(m.request || m.typed || m.shellExit);
    return !/^[([]/.test(text(m));
  };
  const turns = [];
  let earlier = null;

  for(let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const running = turns.at(-1);

    if(m.role === 'system' && !running) continue;
    if(m.role === 'user' && text(m).startsWith(SCAN)) i++; /* its "Got it" answer */
    else if(m.role === 'user' && SUMMARY.test(text(m))) {
      earlier = text(m);
      i++; /* "Understood - I will continue ..." */
    } else if(starts(m) && !(m.shellExit && running && running.at(-1).role !== 'assistant')) turns.push([m]);
    else running?.push(m);
  }

  return { earlier, turns };
}

/* one turn's messages as a Turn */
function turnOf([first, ...rest], n) {
  const shell = first.typed && text(first).startsWith('!');
  const steps = [];
  const notes = [];
  const calls = new Map(); /* call id -> the entry its result completes */
  const files = { written: [], read: [] };
  const commands = [];
  let reply = '';

  for(const m of rest) {
    if(m.role === 'assistant') {
      const say = text(m).trim();
      const step = { say, reasoning: String(m.reasoning ?? '').trim(), calls: [] };

      for(const tc of m.toolCalls ?? []) {
        const call = { name: tc.name, target: targetOf(tc.args), ok: true, exit: null, result: '' };

        step.calls.push(call);
        calls.set(tc.id, call);
        if(ENDERS.has(tc.name) && tc.args?.summary) reply = String(tc.args.summary);
      }

      if(!step.calls.length && say) reply = say;
      steps.push(step);
    } else if(m.role === 'tool') {
      const out = text(m);
      let call = calls.get(m.toolCallId);

      /* a !command has a result and no call */
      if(!call) steps.push({ say: '', reasoning: '', calls: [(call = { name: m.name ?? 'tool', target: m.toolCallId === '!-user' ? text(first).slice(1).trim() : '', ok: true, exit: null, result: '' })] });

      const exit = /^\(exit (\d+)/.exec(out);

      call.exit = exit ? +exit[1] : null;
      call.ok = !call.exit && !isFailure(out) && !/^\(declined/.test(out);
      call.result = flat(out.split('\n').find(l => l.trim()) ?? '');

      if(call.name === 'run_command') commands.push({ cmd: call.target, exit: call.exit });
      else if(call.ok && WRITE_TOOLS.has(call.name)) files.written.push(call.target);
      else if(call.ok && call.name === 'read_file') files.read.push(call.target);
    } else notes.push(flat(text(m)));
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
    turns[i].stats = { ms: r.ms, requests: r.requests, tokens: (r.tokens?.prompt ?? 0) + (r.tokens?.completion ?? 0), models: r.models ?? [], stop: r.stop, check: r.check?.state ?? null };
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
  };
}

/* the overview no model is needed for */
function digestOf(turns, totals, running) {
  const last = turns.at(-1);
  const failed = turns.flatMap(t => t.commands).filter(c => c.exit);
  const lines = [
    `${totals.turns} turn${totals.turns === 1 ? '' : 's'}, ${totals.calls} tool call${totals.calls === 1 ? '' : 's'} (${totals.failed} failed), ${totals.commands} command${totals.commands === 1 ? '' : 's'}.`,
    totals.written.length ? `Files written: ${totals.written.join(', ')}` : 'No file written by a tool.',
    failed.length ? `Commands that failed: ${failed.map(c => `\`${flat(c.cmd, 60)}\` (exit ${c.exit})`).join(', ')}` : '',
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

  return { v: 1, session, madeAt: new Date(now).toISOString(), range: { shown: turns.length, total: all.length }, earlier, overview, totals, turns };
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

export function renderReport(report, { full = false } = {}) {
  const { turns, totals, overview, range } = report;
  const meta = [`${range.shown} of ${range.total} turns`, statsLine({ ...totals, stop: null, check: null }), report.madeAt.slice(0, 16).replace('T', ' ')];
  const out = [`# Report: ${report.session || 'session'}`, meta.filter(Boolean).join(' · ')];

  if(!turns.length) return [...out, 'Nothing was asked yet.', report.earlier ?? ''].filter(Boolean).join('\n\n');

  out.push(`## Task\n\n${turns[0].task}`);
  if(report.earlier) out.push(`## Before these turns\n\n${full ? report.earlier : clip(report.earlier, REPLY_CHARS)}`);
  out.push(`## Overview (${overview.by === 'reply' ? "the model's own report" : overview.by === 'digest' ? 'no model' : `by ${overview.by}`})\n\n${overview.text}`);

  for(const [i, t] of turns.entries()) {
    const last = i === turns.length - 1;
    const part = [`## Turn ${t.n}${t.kind === 'prompt' ? '' : ` (${t.kind})`}: ${flat(t.task, 80)}`];

    if(t.stats) part.push(statsLine(t.stats));
    if(i && t.task.length > 80) part.push(`> ${(full ? t.task : clip(t.task, REPLY_CHARS)).replaceAll('\n', '\n> ')}`);
    if(t.attached.length) part.push(`Attached: ${t.attached.join(', ')}`);

    const done = activity(t, full);
    if(done) part.push(`### Activity\n\n${done}`);
    if(t.files.written.length) part.push(`Written: ${t.files.written.join(', ')}`);

    /* the overview already is this reply */
    if(last && overview.by === 'reply') part.push(`### Reply\n\n${t.reply.slice(0, Math.max(0, reportStart(t.reply))).trim() || '(the overview above)'}`);
    else part.push(`### Reply\n\n${t.reply ? (full || last ? t.reply : clip(t.reply, REPLY_CHARS)) : '(none)'}`);

    out.push(part.filter(Boolean).join('\n\n'));
  }

  return out.join('\n\n');
}
