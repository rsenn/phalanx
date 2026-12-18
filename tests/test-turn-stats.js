/* test-turn-stats.js: the per-model numbers of the turn rows */
import { turnStats, turnStatsText } from '../lib/session/turn-stats.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-turn-stats: ${what}`); process.exit(1); }
};
const row = (o = {}) => ({ models: ['a'], change: true, stop: 'ok', edits: 1, verified: true, rounds: 4, firstEditRound: 2, tokens: { prompt: 900, completion: 100 }, ms: 4000, nudges: 0, ...o });

const rows = [
  row(), row({ verified: false }), row({ stop: 'gate', edits: 0, firstEditRound: null }), row({ stop: 'interrupted', edits: 0, firstEditRound: null }),
  row({ change: false, edits: 0 }),
  row({ models: ['b'] }), row({ models: ['b'], stop: 'yield' }),
  { type: 'undo', at: 1 }, row({ agent: 'agent-1' }),
];
const t = turnStats(rows);
check('two models, the busier first', t.length === 2 && t[0].model === 'a' && t[0].turns === 5 && t[1].turns === 2);
const a = t[0];
check('change turns', a.change === 4 && a.done === 2 && a.verified === 1 && a.noEdit === 2);
check('stops', a.gate === 1 && a.interrupted === 1 && a.stops.ok === 3);
check('medians and sums', a.rounds === 4 && a.firstEdit === 2 && a.tokens === 5000 && a.ms === 20000);
check('yield counts as done', t[1].done === 2);
check('agents optional', turnStats(rows, { agents: true })[0].turns === 6);
check('text', /^model/.test(turnStatsText(t)) && /50%/.test(turnStatsText(t)) && /no turn rows/.test(turnStatsText([])));
console.log('ok test-turn-stats');

/* infra rows are counted apart from the model's interruptions */
{
  const t = turnStats([{ stop: 'interrupted', infra: 'hold', models: ['m'], rounds: 1 }, { stop: 'interrupted', models: ['m'], rounds: 1 }]);
  if(t[0].infra !== 1 || t[0].interrupted !== 1) { console.log('FAIL test-turn-stats: infra'); process.exit(1); }
  console.log('ok test-turn-stats infra');
}
