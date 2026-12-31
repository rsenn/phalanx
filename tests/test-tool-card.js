/* test-tool-card.js: a click opens a compact tool line into its box and a second click closes it, live, replayed and
 * scrolled back in */
import { open, out as stdout } from 'std';
import { stripAnsi } from 'terminal';
import { Tui } from '../lib/tui/tui.js';
import { toolCard } from '../lib/tui/tool-card.js';
import { livePanel } from '../lib/tui/session-ui.js';
import { replayEntries } from '../lib/session/replay.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-tool-card: ${what}`);
};

const out = open('/tmp/phalanx-test-tool-card.out', 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();
runtime.tui = tui;
const log = console.log;
console.log = (...a) => tui.write(`${a.join(' ')}\n`);

const view = () => tui.transcript.map(stripAnsi);
const rowOf = text => view().findIndex(l => l.includes(text));
/* a click on the transcript row holding `text`; the view follows the end */
const click = text => {
  const rows = view();
  const first = Math.max(0, rows.length + 1 - (tui.top - 1) - tui.scrollOff);
  const fn = tui.clickAt(1, rowOf(text) - first + 1);
  fn?.();
  return !!fn;
};

const card = toolCard(tui, { n: 1 });
card.set('⚙ grep · running', 'pattern=needle');
card.print(() => '● grep needle', { tag: true });
check('compact: the line', rowOf('● grep needle') >= 0 && rowOf('pattern=needle') < 0);
check('a click opens the box', click('● grep needle') && rowOf('pattern=needle') >= 0 && rowOf('● grep needle') < 0);
card.set('⚙ grep · done', 'pattern=needle\nfound-it');
check('an open box follows the result', rowOf('found-it') >= 0);
check('a second click closes it', click('found-it') && rowOf('found-it') < 0 && rowOf('● grep needle') >= 0);

/* a live call: its line and, later, the result's line, both of one card */
const two = toolCard(tui, { n: 2 });
two.set('⚙ read · running', 'path=a');
two.print(() => '● read a', { tag: true });
two.set('⚙ read · done', 'path=a\ncontent-of-a');
two.print(() => '⎿ 1 line');
check('the call line opens it', click('● read a') && rowOf('content-of-a') >= 0);
check('and closes it again', click('content-of-a') && rowOf('● read a') >= 0);

const entries = replayEntries(
  [
    { role: 'user', content: 'go' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'list_dir', args: { path: 'lib' } }] },
    { role: 'tool', name: 'list_dir', toolCallId: 'a', content: 'alpha\nbeta' },
  ],
  { width: tui.width, frame: false },
);
const folds = entries.filter(e => e.fold);
check('replayed call and result lines fold', folds.length === 2 && folds.every(e => e.kind === 2));
tui.prependHistory(folds);
tui.redrawPanels();
check('a replayed line opens the result', click('list_dir') && rowOf('beta') >= 0);
check('and closes', click('beta') && rowOf('beta') < 0);

/* verbose view: the tool's box is there, a click shows it as /view does */
const shown = [];
runtime.repl = { openPager: title => shown.push(title) };
tui.setVerbose(true);
livePanel('⚙ grep · done', 'verbose-body', { type: 'tool', kind: 1 });
check('verbose: a click on the box opens /view', click('verbose-body') && /grep/.test(shown[0]));

console.log = log;
tui.close();
console.log('test-tool-card: ok');
