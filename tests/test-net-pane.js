/* test-net-pane.js: cards of one kind one under the other are told apart by a black line in fill mode */
import { clickCard, pin, pinCard, block, legendChip, netPaneLines, scrollDump, selectCard, selection, stackBlocks, stableOrder } from '../lib/tui/net-pane.js';
import { stringWidth } from 'terminal';
import { ReportPane } from '../lib/tui/report-pane.js';
import { dragSideBar, grabSideBar, scrollSide, sideScrolled } from '../lib/tui/side-scroll.js';
import { runtime } from '../lib/session/runtime.js';
import { wire, WireLogger } from '../lib/wire/wire-log.js';
import { getColor, getPanelMode, setPanelMode } from '../lib/palette.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-net-pane: ${what}`);
};
const strip = s => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const card = (kind, text) => ({ kind, lines: [text.padEnd(10), ''.padEnd(10)] });
const was = getPanelMode('net.model');

setPanelMode('net.model', 'fill');
let out = stackBlocks([card('model', 'a'), card('model', 'b'), card('control', 'c')]);
check('a separator goes between two cards of one kind', out.length === 7 && /^─{10}$/.test(strip(out[2])));
check('the separator is black on the card colour', out[2].includes('38;2;0;0;0') && out[2].includes(`48;2;`));
check('no separator between different kinds', !/^─+$/.test(strip(out[5])) && strip(out[5]).startsWith('c'));
check('one card has none', stackBlocks([card('model', 'a')]).length === 2);

setPanelMode('net.model', 'border');
out = stackBlocks([card('model', 'a'), card('model', 'b')]);
check('border mode has its own border, no separator', out.length === 4);

setPanelMode('net.model', was);

/* a connection keeps its place; a new one goes last; a gone one is forgotten */
const sk = l => ({ local: l, peer: '127.0.0.1:3001', kind: 'tcp', state: 'ESTAB', sent: 0, received: 0 });
check('first order', stableOrder([sk('a:1'), sk('b:2')]).map(x => x.local).join() === 'a:1,b:2');
check('the order does not follow the list', stableOrder([sk('b:2'), sk('a:1'), sk('c:3')]).map(x => x.local).join() === 'a:1,b:2,c:3');
stableOrder([sk('c:3')]);
check('a gone connection is forgotten, it comes back last', stableOrder([sk('a:1'), sk('c:3')]).map(x => x.local).join() === 'c:3,a:1');

/* a running request shows whole seconds, the same text for the whole second */
const rec = ms => ({ t0: 1000, done: false, label: 'main', phase: 'waiting', meta: { url: 'http://127.0.0.1:3001/v1/chat/completions', requested: 'auto' } });
const at = ms => strip(netPaneLines(60, [sk('x:9')], [rec()], 1000 + ms).join('\n'));
check('under a second reads <1s', at(73).includes('<1s'));
check('the text is the same within one second', at(1100) === at(1900) && at(1900) !== at(2100));

/* border mode: the card keeps its outer width and is one row taller than the filled one; the legend chip changes with the mode */
{
  const width = 30;
  const rows = ['title', 'one line', 'another'];
  const sgr = /\x1b\[[0-9;]*m/g;
  const was = getPanelMode('net.model');

  setPanelMode('net.model', 'fill');
  const filled = block('model', rows, width);
  const filledChip = legendChip('model');

  setPanelMode('net.model', 'border');
  const boxed = block('model', rows, width);
  const boxedChip = legendChip('model');

  check('border card is one row taller than the filled one', boxed.length === filled.length + 1);
  check('both cards are as wide as the pane', [...filled, ...boxed].every(l => strip(l).length === width));
  check('border mode draws a box', strip(boxed[0]).startsWith('╭') && strip(boxed[boxed.length - 1]).startsWith('╰'));
  check('fill mode draws no box', !filled.some(l => /[╭╰│]/.test(strip(l))));
  check('legend chip: background in fill mode', /\x1b\[[0-9;]*48;2;/.test(filledChip) && !/\x1b\[[0-9;]*38;2;/.test(filledChip));
  check('legend chip: foreground colour in border mode', /\x1b\[[0-9;]*38;2;/.test(boxedChip) && !/\x1b\[[0-9;]*48;2;/.test(boxedChip));
  check('the chip text is the same in both', boxedChip.replace(sgr, '') === filledChip.replace(sgr, ''));

  setPanelMode('net.model', was);
}

{
  /* the bar counts against the wait the request really has */
  const bar = (url, secs) => strip(netPaneLines(60, [sk('x:9')], [{ label: 'main', t0: 1000, meta: { url, requested: 'm' } }], 46000, () => null, secs).join('\n'));
  const fill = t => (t.match(/█/g) ?? []).length;
  const remote = fill(bar('http://h:9/v1/chat/completions'));
  check('a local model has ten times as long', remote > 0 && fill(bar('http://localhost:11434/api/chat')) < remote, [remote, fill(bar('http://localhost:11434/api/chat'))]);
  check('--first-token-secs decides', fill(bar('http://h:9/v1/chat/completions', 45)) > remote);
  check('no wait, no bar', fill(bar('http://h:9/v1/chat/completions', 0)) === 0);
}

/* a card of a model with a strength colour has its darkened shade as background; an unknown one keeps the type's */
{
  const { runtime } = await import('../lib/session/runtime.js');
  const { strengthShade } = await import('../lib/gateway/state.js');
  runtime.availability = { byModel: new Map([['big', { intelligence: 0.95 }]]) };
  check('violet, darkened', strengthShade('big', 'x/big:free') === '#312056', strengthShade('big', 'x/big:free'));
  check('unknown model has none', strengthShade('no-such-model') === null && strengthShade(undefined) === null);

  const lines = model => netPaneLines(60, [sk('x:9')], [{ label: 'main', t0: 1000, meta: { url: 'http://127.0.0.1:3001/v1', requested: model } }], 2000, () => null, undefined, strengthShade).join('\n');
  check('the card has it', lines('big').includes('48;2;49;32;86m'));
  check('an unknown model keeps the type colour', !lines('no-such-model').includes('48;2;49;32;86m'));
}

/* Alt-Up/Down: a card is picked and framed; scrolls only to show it whole */
{
  const socks = ['p:1', 'p:2', 'p:3', 'p:4'].map(sk);
  const lines = () => netPaneLines(40, socks, []).map(strip);
  const plain = lines();
  const framed = l => l.filter(x => /^[┏┃┗]/.test(x));
  const height = 14;

  let off = selectCard(1, 0, height);
  let now = lines();
  check('the first card is picked', selection.key === 'p:1' && off === 0);
  check('it is framed', framed(now)[0].startsWith('┏━') && framed(now).at(-1).endsWith('━┛'));
  check('the frame keeps rows and widths', now.length === plain.length && now.every((l, i) => [...l].length === [...plain[i]].length));

  off = selectCard(1, off, height);
  check('a card on screen does not scroll', selection.key === 'p:2' && off === 0);

  off = selectCard(1, off, height);
  now = lines();
  const end = now.findIndex(l => l.startsWith('┗'));
  check('a cut card is scrolled just into view', selection.key === 'p:3' && off === end + 1 - height && off > 0);

  selectCard(-1, off, height);
  selectCard(-1, off, height);
  check('up from the first picks none, at the top', selectCard(-1, off, height) === 0 && selection.key === null);
  check('no frame left', !framed(lines()).length);
}


/* Alt-Enter: the picked card alone, its traffic below, a colour per direction */
{
  const tui = { paneOff: 3, drawPane: () => {} };
  const sockets = [sk('p:1'), { ...sk('p:2'), peer: '127.0.0.1:9' }];
  const log = new WireLogger('/dev/null');

  selection.key = null;
  check('nothing picked: the key is not taken', !pinCard(tui) && pin.key === null && !scrollDump(tui, 16));

  wire.entries.length = 0;
  log.request('POST', 'http://127.0.0.1:3001/v1/chat/completions', {});
  log.body('sent-text', 'out');
  log.body('got-text');
  selection.key = 'p:1';
  check('picked: pinned', pinCard(tui) && pin.key === 'p:1');

  const out = netPaneLines(60, sockets, [], 5000);
  const text = strip(out.join('\n'));
  check('the other card is hidden', text.includes('p:1') && !text.includes('p:2'));
  check('the card rows stay at the top', out.head > 2 && out.follow);
  const row = t => out.find(l => strip(l).includes(t));
  check('sent is yellow-orange', row('sent-text').includes('38;2;251;191;36'));
  check('received is light blue', row('got-text').includes('38;2;125;211;252'));
  log.body(`long-${'x'.repeat(200)}`);
  const long = netPaneLines(60, sockets, [], 5000).filter(l => strip(l).includes('xxx'));
  check('a long line is cut, not wrapped', long.length === 1 && strip(long[0]).length <= 60 && strip(long[0]).endsWith('…'));
  const dump = () => netPaneLines(60, sockets, [], 5000).map(strip);
  check('Alt-Right scrolls the dump', scrollDump(tui, 16) && pin.x === 16 && !dump().some(l => l.includes('long-')));
  check('the rule shows the column', dump().some(l => l.startsWith('─ ← 16 ─')));
  const thumb = () => strip(netPaneLines(60, sockets, [], 5000).foot[0]);
  check('a scrollbar stays under the wide traffic', stringWidth(thumb()) === pin.bar.width && thumb().includes('━'));
  Object.assign(tui, { pane: true, top: 21, width: 40 });
  runtime.split = { mode: 'net' };
  check('a press beside the bar is not taken', grabSideBar(tui, 50, 19) === null);
  const grab = grabSideBar(tui, 43 + pin.bar.from, 20);
  dragSideBar(tui, 43 + 99, grab);
  check('dragged to the end', grab === 0 && pin.x === pin.bar.total - pin.bar.width && thumb().endsWith('━'));
  dragSideBar(tui, 43, grab);
  check('dragged back', pin.x === 0 && thumb().startsWith('━'));
  scrollDump(tui, 16);
  scrollDump(tui, 10000);
  const end = dump().find(l => l.includes('xxx'));
  check('stops at the end of the longest line', pin.x > 16 && pin.x < 10000 && end.endsWith('x') && end.length >= 50);
  scrollDump(tui, -10000);
  check('Alt-Left back to the start', pin.x === 0 && dump().some(l => l.includes('long-')));
  log.response(200, 'OK', {});
  log.body('next-reply');
  const next = strip(netPaneLines(60, sockets, [], 5000).join('\n'));
  check('a new response clears the dump', next.includes('next-reply') && !next.includes('got-text') && !next.includes('sent-text'));
  check('a closed connection stays', strip(netPaneLines(60, [], [], 5000).join('\n')).includes('p:1'));
  check('again: back, scroll restored', pinCard(tui) && pin.key === null && tui.paneOff === 3);
  selection.key = null;
  wire.entries.length = 0;
}
/* git diff and changes: Alt-←/→ shift all lines but the title */
{
  const tui = { pane: true, drawPane: () => {} };
  const lines = () => sideScrolled(['title', `\x1b[32m+${'a'.repeat(30)}END\x1b[0m`, 'short'], 20, 'git').map(strip);

  runtime.split = { mode: 'git' };
  scrollSide(tui, 16);
  check('git diff shifts', lines()[0] === 'title' && lines()[1].endsWith('END') && lines()[2] === '');
  scrollSide(tui, 1000);
  check('stops at the longest line', lines()[1].length === 20);
  scrollSide(tui, -1000);
  check('and back', lines()[1].startsWith('+a'));
}

/* any view: a scrollbar when a line is too wide, none otherwise */
{
  const tui = { pane: true, top: 21, width: 40, drawPane: () => {} };
  const wide = () => Object.assign(['title', 'b'.repeat(50)], { foot: ['keys'] });

  runtime.split = { mode: 'quota' };
  check('no scrollbar when all fits', sideScrolled(['title', 'b'], 20, 'quota').foot === undefined);
  const out = sideScrolled(wide(), 20, 'quota');
  check('the scrollbar is the last row', out.foot.length === 2 && strip(out.foot[1]).includes('━') && stringWidth(strip(out.foot[1])) === 20);
  const grab = grabSideBar(tui, 43, 20);
  dragSideBar(tui, 43 + 99, grab);
  check('dragged to the end', strip(sideScrolled(wide(), 20, 'quota')[1]).length === 20);
  dragSideBar(tui, 43, grab);
  check('dragged back', strip(sideScrolled(wide(), 20, 'quota')[1]).length === 50);
}

/* the live /report pane lies over the /split view and scrolls by itself */
{
  const tui = { pane: null, setPane(fn) { this.pane = fn; }, drawPane: () => {} };
  const pane = new ReportPane({ tui, messages: () => [{ role: 'user', content: 'go' }, { role: 'assistant', content: 'x'.repeat(90) }], rows: () => [], session: () => 's', opts: () => ({}), restore: () => {} });
  runtime.split = { mode: null };
  runtime.reportPane = pane;
  pane.update('/report');

  const lines = () => tui.pane(30, 40);
  check('a scrollbar for a wide report', strip(lines().foot.at(-1)).includes('━'));
  const before = strip(lines().join('\n'));
  scrollSide(tui, 16);
  check('Alt-Right shifts it without a /split view', strip(lines().join('\n')) !== before);

  /* its gathering timer must not outlive the test */
  pane.update('');
  runtime.reportPane = null;
}

/* a card is as wide as its longest line, nothing is cut */
{
  const model = `provider/${'m'.repeat(80)}`;
  const card = netPaneLines(40, [sk('w:1')], [{ label: 'main', t0: 1000, meta: { url: 'http://127.0.0.1:3001/v1', requested: model } }], 2000).map(strip);
  const rows = card.slice(card.findIndex(l => l.includes('w:1')));

  check('the model is whole', rows.some(l => l.includes(model)));
  check('the card has one width', new Set(rows.filter(l => l.trim()).map(l => stringWidth(l))).size === 1);
}

/* a click on a card pins it; the header and a second click do nothing */
{
  const tui = { paneOff: 0, drawPane: () => {} };
  const sockets = [sk('c:1'), sk('c:2')];

  selection.key = null;
  const rows = strip(netPaneLines(60, sockets, [], 5000).join('\n')).split('\n');
  const at = rows.findIndex(l => l.includes('c:2'));

  check('a click on the header is not taken', !clickCard(tui, 1) && pin.key === null);
  tui.paneOff = 2;
  check('a click on a card of a scrolled pane pins it', clickCard(tui, at + 1 - 2) && pin.key === 'c:2');
  netPaneLines(60, sockets, [], 5000);
  const rowsOfCard = pin.card.length;
  check('pinned: a click on the header or under the card is not taken', !clickCard(tui, 1) && !clickCard(tui, 2 + rowsOfCard) && pin.key === 'c:2');
  check('a second click on the card closes the traffic', clickCard(tui, 2) && pin.key === null && tui.paneOff === 2);
  selection.key = null;
}

console.log('test-net-pane: ok');
