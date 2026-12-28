/* test-status-pane.js: the status pane draws in every phase (the "you" phase used to throw ReferenceError: rest) */
import { statusPane, statusLinesNow } from '../lib/tui/session-ui.js';
import { isatty } from 'quickjs:os';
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

/* (the colours need a terminal: script -qec "qjsm tests/test-status-pane.js" /dev/null)
 * both model names in the same strength colour, the provider dim */
if(isatty(1)) {
  const { routePainter } = await import('../lib/gateway/state.js');
  const { routeLine } = await import('../lib/session/usage-stats.js');
  const { paintText } = await import('../lib/look.js');
  const meta = { requested: 'big', routedVia: 'custom/Big', model: 'Big', ms: 4000 };
  const line = paintText(routeLine(meta, routePainter(meta)), { fg: '#808080' });
  const colour = '\x1b[38;2;139;92;246m';
  for(const want of [`${colour}big\x1b[0m`, `${colour}Big\x1b[0m`, '\x1b[2mcustom/']) {
    if(!line.includes(want)) throw new Error(`test-status-pane: ${JSON.stringify(want)} not in ${JSON.stringify(line)}`);
  }
  console.log('ok test-status-pane: reply line colour');
} else console.log('test-status-pane: SKIP reply line colour, stdout is not a tty');

/* the headers line is kept as an empty one, so the content below it does not move */
phase.name = 'headers';
phase.meta = { requested: 'big', bytesOut: 1, bytesIn: 0 };
const before = statusPane(60);
phase.meta = { ...phase.meta, ttfbMs: 9300 };
const after = statusPane(60);
const at = after.findIndex(l => l.includes('headers'));
if(before.length !== after.length || at < 0 || before[at] !== '') throw new Error('test-status-pane: the headers line moves the content below');
console.log('ok test-status-pane headers line');

/* so is the proxy line */
const unknown = statusPane(60);
phase.meta = { ...phase.meta, proxied: false };
const direct = statusPane(60);
const row = direct.findIndex(l => l.includes('proxy'));
if(unknown.length !== direct.length || row < 0 || unknown[row] !== '') throw new Error('test-status-pane: the proxy line moves the content below');
console.log('ok test-status-pane proxy line');
