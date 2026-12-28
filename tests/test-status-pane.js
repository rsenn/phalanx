/* test-status-pane.js: the status pane draws in every phase (the "you" phase used to throw ReferenceError: rest) */
import { statusPane, statusLinesNow } from '../lib/tui/session-ui.js';
import { runtime } from '../lib/session/runtime.js';
import { phase } from '../lib/session/state.js';

for(const name of ['idle', 'you', 'tool', 'sub-agent']) {
  phase.name = name;
  const lines = statusPane(60);
  if(!Array.isArray(lines) || !lines.length) throw new Error(`test-status-pane: no lines in phase ${name}`);
}
console.log('ok test-status-pane');

/* the status bar names the model in its strength colour (score 0.95 is tier 0, violet) */
runtime.availability = { byModel: new Map([['big', { intelligence: 0.95 }]]) };
const violet = '\x1b[1m\x1b[38;2;139;92;246m';
const bar = last => JSON.stringify(statusLinesNow({ mode: 'auto', root: '.', model: 'big', provider: 'p' }, stats(last), [], 0, false, null, null, 200));
const stats = last => ({ totals: () => ({ requests: 0, total: 0, prompt: 0, completion: 0 }), live: () => [], last: () => last, records: [] });

for(const [what, last] of [['before a reply', null], ['after a reply', { model: 'big', routedVia: 'x/big:free' }]]) {
  if(!bar(last).includes(JSON.stringify(violet).slice(1, -1))) throw new Error(`test-status-pane: model not coloured ${what}: ${bar(last)}`);
}
console.log('ok test-status-pane: model colour');
