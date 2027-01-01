/* test-status-pane.js: the status pane draws in every phase (the "you" phase used to throw ReferenceError: rest) */
import { statusPane, statusLinesNow } from '../lib/tui/session-ui.js';
import { isatty } from 'quickjs:os';
import { runtime } from '../lib/session/runtime.js';
import { phase } from '../lib/session/state.js';
import { replyForModel } from '../lib/tui/session-ui.js';

/* replyForModel: does the last reply answer the current /model, so the status row may show it */
const yes = (what, last, model) => {
  if(!replyForModel(last, model)) throw new Error(`test-status-pane: ${what}`);
};
const no = (what, last, model) => {
  if(replyForModel(last, model)) throw new Error(`test-status-pane: ${what}`);
};
no('a reply older than the model switch', { model: 'small', requested: 'small' }, 'big');
yes('a normal reply to the current model', { model: 'big', requested: 'big' }, 'big');
yes('a failover reply to the current prompt', { model: 'small', requested: 'big' }, 'big');
yes('the current model reached by a failover before the switch', { model: 'big', requested: 'small' }, 'big');
no('an error is not a reply', { model: 'big', requested: 'big', error: 'boom' }, 'big');
console.log('ok test-status-pane: replyForModel');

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

/* piped, names are not coloured */
for(const [what, last] of isatty(1) ? [['before a reply', null], ['after a reply', { model: 'big', routedVia: 'x/big:free' }]] : []) {
  if(!bar(last).includes(JSON.stringify(violet).slice(1, -1))) throw new Error(`test-status-pane: model not coloured ${what}: ${bar(last)}`);
}

/* a reply older than the /model switch shows (no reply yet); a failover reply to the current prompt does not */
if(!bar({ model: 'small', requested: 'small' }).includes('(no reply yet)')) throw new Error('test-status-pane: a stale reply is not hidden');
if(bar({ model: 'small', requested: 'small' }).includes('(asked')) throw new Error('test-status-pane: a stale reply shows (asked)');
if(!bar({ model: 'small', requested: 'small' }).includes('big')) throw new Error('test-status-pane: the new model name is not shown');
if(bar({ model: 'small', requested: 'big' }).includes('(no reply yet)')) throw new Error('test-status-pane: a failover reply to the current prompt is hidden');
console.log('ok test-status-pane: stale reply hidden');

/* a served name spelled other than the scored one keeps the score of what was asked */
if(isatty(1)) {
  const served = bar({ model: 'BIG', requested: 'big', routedVia: 'custom/BIG' });
  if(!served.includes(JSON.stringify('\x1b[38;2;139;92;246mBIG').slice(1, -1))) throw new Error(`test-status-pane: served name not coloured: ${served}`);
  console.log('ok test-status-pane: served name colour');
}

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

  /* the pane's request, model and queue rows: coloured, a cut name keeps its colour */
  const { routingLines } = await import('../lib/tui/session-ui.js');
  runtime.routeQueue = { model: 'big', route: { routedVia: 'custom/Big' }, queue: [{ id: 'p/x', model: 'big', name: 'p/A Display Name' }] };
  phase.name = 'headers';
  phase.meta = { requested: 'big', routedVia: 'custom/Big', bytesOut: 1, bytesIn: 0 };
  const pane = [...statusPane(34), ...routingLines(34)].join('\n');
  for(const want of [`${colour}big\x1b[0m`, `${colour}Big\x1b[0m`, `${colour}A Display Name\x1b[0m`]) {
    if(!pane.includes(want)) throw new Error(`test-status-pane: ${JSON.stringify(want)} not in ${JSON.stringify(pane)}`);
  }
  /* a narrow pane wraps a long name, all of it stays readable and inside the width */
  const long = 'bazaarlink/deepseek/deepseek-v4-flash-0731free';
  runtime.routeQueue = { model: 'big', queue: [{ id: long }] };
  const rows = routingLines(34).map(l => l.replace(/\x1b\[[0-9;]*m/g, ''));
  const from = rows.findIndex(l => l.startsWith('queue'));
  const joined = rows.slice(from).map(l => l.slice(11).trim()).join('');
  if(rows.slice(from).some(l => l.length > 34) || joined.replace(/^1 ?/, '') !== long) throw new Error(`test-status-pane: queue wrap ${JSON.stringify(rows)}`);

  if(!routePainter({})('auto').includes('\x1b[1mauto')) throw new Error('test-status-pane: auto is coloured');
  runtime.routeQueue = null;
  console.log('ok test-status-pane: pane model colours');
} else console.log('test-status-pane: SKIP reply line colour, stdout is not a tty');

/* the headers line is kept as an empty one, so the content below it does not move */
phase.name = 'headers';
phase.meta = { requested: 'big', bytesOut: 1, bytesIn: 0 };
const before = statusPane(60);
phase.meta = { ...phase.meta, ttfbMs: 9300 };
const after = statusPane(60);
const at = after.findIndex(l => l.includes('⚡'));
if(before.length !== after.length || at < 0 || before[at] !== '') throw new Error('test-status-pane: the headers line moves the content below');
console.log('ok test-status-pane headers line');

/* so is the proxy line */
const unknown = statusPane(60);
phase.meta = { ...phase.meta, proxied: false };
const direct = statusPane(60);
const row = direct.findIndex(l => l.includes('⛨'));
if(unknown.length !== direct.length || row < 0 || unknown[row] !== '') throw new Error('test-status-pane: the proxy line moves the content below');
console.log('ok test-status-pane proxy line');
console.log('test-status-pane: ok');
