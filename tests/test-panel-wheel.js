/* test-panel-wheel.js: panelAt maps a screen row to the live panel under it, and the registered handler scrolls it */
import { open } from 'std';
import { Tui } from '../lib/tui/tui.js';
import { stripAnsi } from 'terminal';
import { lineWindow } from '../lib/tui/line-window.js';
import { toolCard } from '../lib/tui/tool-card.js';
import { showPanel } from '../lib/tui/session-ui.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-panel-wheel: ${what}`);
};

const out = open('/tmp/phalanx-test-panel-wheel.out', 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();

tui.write('before\n');
const id = tui.openPanel('╭ one\n│ a\n│ b\n╰', 0);
tui.write('after\n');

const height = tui.top - 1;
const rowOf = text => { /* screen row of the transcript line `text`, from the end of the history */
  const lines = tui.transcript.map(l => l.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''));
  const total = lines.length + 1;
  const start = Math.max(0, total - tui.scrollOff - height);
  return lines.indexOf(text) - start + 1;
};

check('a panel row maps to the panel', tui.panelAt(rowOf('│ a')) === id && tui.panelAt(rowOf('╰')) === id);
check('other rows map to none', tui.panelAt(rowOf('before')) === 0 && tui.panelAt(rowOf('after')) === 0);

let got = null;
tui.onPanelScroll(id, n => (got = n, n < 0));
check('the wheel reaches the panel', tui.scrollPanelAt(rowOf('│ a'), -3) === true && got === -3);
check('false from the panel: the transcript scrolls', tui.scrollPanelAt(rowOf('│ a'), 3) === false);
check('no panel there', tui.scrollPanelAt(rowOf('after'), -3) === false);

/* the window itself */
const ten = Array.from({ length: 10 }, (_, i) => `l${i}`).join('\n');
const win = lineWindow({ n: 4 });
const shown = () => stripAnsi(win.view(ten, 3)).split('\n');
check('the window starts at the top', shown()[0] === 'l0' && shown()[3] === '… 7 more lines · wheel scrolls · /view 4 shows all');
check('up at the top does not move', !win.scroll(-3));
check('down moves it', win.scroll(3) && shown()[0].startsWith('… 3 earlier lines') && shown()[1] === 'l3');
check('the end stops it', win.scroll(99) && shown().at(-1) === 'l9' && !win.scroll(1));

/* the static panel and the opened tool box scroll the same way */
runtime.tui = tui;
const long = Array.from({ length: 80 }, (_, i) => `row-${i}.`).join('\n');
const has = text => tui.transcript.some(l => stripAnsi(l).includes(text));
const at = text => {
  const rows = tui.transcript.map(stripAnsi);
  const start = Math.max(0, rows.length + 1 - tui.scrollOff - height);
  return rows.findLastIndex(l => l.includes(text)) - start + 1;
};

showPanel('static', long, { type: 'info' });
check('a long panel is cut', has('row-0.') && !has('row-79.'));
check('the wheel scrolls it', tui.scrollPanelAt(at('more lines'), 3) && has('row-3.') && !has('row-0.'));

const log = console.log;
console.log = (...a) => tui.write(`${a.join(' ')}\n`);
const card = toolCard(tui, { n: 9 });
card.set('tool', long.replaceAll('row', 'box'));
card.print(() => '● card');
console.log = log;
check('a closed card does not scroll', !tui.scrollPanelAt(at('● card'), 3));
tui.clickAt(1, at('● card'))();
check('the open box scrolls', tui.scrollPanelAt(at('more lines'), 3) && has('box-3.') && !has('box-0.'));

tui.close();
console.log('test-panel-wheel: ok');
