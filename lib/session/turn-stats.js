/**
 * turn-stats: what the turn rows (turns.jsonl) say per model.
 *
 * ```js
 * const t = turnStats(readTurns({ sinceMs }));
 * t[0]   // { model, turns, change, done, verified, noEdit, interrupted, gate, rounds, firstEdit, tokens, ms, stops }
 * ```
 *
 *   object[]  rows  turn rows, oldest first; user signals (`type`) and sub-agent rows (`agent`) are left out unless `agents`
 *
 *   returns  one entry per model that served the last request of a turn, most turns first; "model" is the last routed id
 *            of the turn, because that is the one that finished (or failed) it
 *
 *   change    turns that asked for a change
 *   done      of those, the ones that ended ok or yield with at least one edit
 *   verified  of those, the ones whose last edit was followed by a run that exited 0
 *   noEdit    change turns that ended without an edit
 *   infra     turns that ended on a gateway fault (hold, quota, upstream), not the model's failure
 */
const median = list => {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : null;
};

export function turnStats(rows, { agents = false } = {}) {
  const by = new Map();

  for(const r of rows) {
    if(r.type || (r.agent && !agents)) continue;
    const model = r.models?.at(-1) ?? r.requested ?? '?';
    const e = by.get(model) ?? { model, turns: 0, change: 0, done: 0, verified: 0, noEdit: 0, interrupted: 0, infra: 0, gate: 0, nudged: 0, roundsList: [], firstEditList: [], tokens: 0, ms: 0, stops: {} };
    by.set(model, e);

    e.turns++;
    e.stops[r.stop] = (e.stops[r.stop] ?? 0) + 1;
    e.roundsList.push(r.rounds);
    e.tokens += (r.tokens?.prompt ?? 0) + (r.tokens?.completion ?? 0);
    e.ms += r.ms ?? 0;
    if(r.infra) e.infra++;
    else if(r.stop === 'interrupted') e.interrupted++;
    if(r.stop === 'gate') e.gate++;
    if(r.nudges > 0) e.nudged++;

    if(r.change) {
      e.change++;
      if((r.stop === 'ok' || r.stop === 'yield') && r.edits > 0) e.done++;
      if(r.verified && r.edits > 0) e.verified++;
      if(!(r.edits > 0)) e.noEdit++;
      if(r.firstEditRound != null) e.firstEditList.push(r.firstEditRound);
    }
  }

  return [...by.values()]
    .map(({ roundsList, firstEditList, ...e }) => ({ ...e, rounds: median(roundsList), firstEdit: median(firstEditList) }))
    .sort((a, b) => b.turns - a.turns);
}

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '-');

/** the table as text: one line per model */
export function turnStatsText(stats) {
  if(!stats.length) return '(no turn rows yet: turns.jsonl fills as phalanx is used)';

  const head = ['model', 'turns', 'change', 'done', 'verified', 'no edit', 'intr.', 'infra', 'gate', 'rounds', '1st edit', 'tok/turn', 'sec/turn'];
  const rows = stats.map(s => [s.model.slice(-34), s.turns, s.change, pct(s.done, s.change), pct(s.verified, s.change), pct(s.noEdit, s.change), s.interrupted, s.infra, s.gate, s.rounds ?? '-', s.firstEdit ?? '-', Math.round(s.tokens / s.turns), Math.round(s.ms / s.turns / 1000)].map(String));
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)));
  const line = r => r.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ');

  return [line(head), ...rows.map(line)].join('\n');
}

/* the guard scoreboard: per guard, model family and build, the turns it fired in
 * and how many of them saw an edit within 6 calls.
 *
 *   object[]  rows  turn rows
 *
 *   returns  [{ guard, family, build, fired, measured, edited }], most fired
 *            first; `measured` are the rows that recorded the edit
 */
export function guardStats(rows) {
  const by = new Map();

  for(const r of rows) {
    if(r.type) continue;

    for(const guard of Object.keys(r.guards ?? {})) {
      const family = r.family ?? '?';
      const build = r.build ?? '?';
      const key = `${guard} ${family} ${build}`;
      const e = by.get(key) ?? { guard, family, build, fired: 0, measured: 0, edited: 0 };

      by.set(key, e);
      e.fired++;

      if(r.guardEdit?.[guard] !== undefined) {
        e.measured++;
        e.edited += r.guardEdit[guard];
      }
    }
  }

  return [...by.values()].sort((a, b) => b.fired - a.fired);
}

export function guardStatsText(stats) {
  if(!stats.length) return '(no guard fired in these rows)';

  const head = ['guard', 'family', 'build', 'fired', 'edit <=6 calls'];
  const rows = stats.map(s => [s.guard, s.family, s.build, String(s.fired), s.measured ? `${s.edited}/${s.measured}` : '-']);
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)));
  const line = r => r.map((c, i) => (i < 3 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  ').trimEnd();

  return [line(head), ...rows.map(line)].join('\n');
}
