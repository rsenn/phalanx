/* test-shells-pane.js: the shells panel (list, details, keys), Down at an empty prompt, the exit prompt.
   Headless: the Tui draws into a file. Needs a terminal (ChatREPL): script -qec "qjsm tests/test-shells-pane.js" /dev/null */
import * as std from 'std';
import { open, getenv } from 'std';
import { piped } from '../lib/ansi.js';
import { stripAnsi } from 'terminal';
import { ChatREPL } from '../lib/tui/chat-repl.js';
import { Tui } from '../lib/tui/tui.js';
import { ShellsDock, ShellsPanel } from '../lib/tui/shells-pane.js';
import { exitQuestion, EXIT_OPTIONS } from '../lib/tui/exit-shells.js';
import { BackgroundShells } from '../lib/agent/background-shells.js';
import { WAKE_LINE, wakeOnShellExit } from '../lib/agent/shell-turn.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-shells-pane: ${what}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, fn, ms = 5000) => {
  for(const t0 = Date.now(); !fn(); await sleep(20)) if(Date.now() - t0 > ms) throw new Error(`test-shells-pane: timeout: ${what}`);
};
const plain = lines => lines.map(stripAnsi).join('\n');

const tmp = getenv('TMPDIR') || '/tmp';
const shells = new BackgroundShells({ logDir: `${tmp}/phalanx-test-pane-${Date.now()}`, tickMs: 20 });
const a = shells.start('echo first-output; sleep 30', { cwd: '/tmp' });
const b = shells.start('sleep 31', { cwd: '/tmp' });
const fg = shells.beginFg('make -j8 all', '/tmp');
await until('output in the tail', () => shells.get(a).tailBuffer.includes('first-output'));

/* the dock: open draws and reports, a second open is refused, Esc closes */
const seen = [];
const dock = new ShellsDock({
  tui: () => ({ cols: 80, rows: 30, drawInput: () => seen.push('draw'), showCursor: () => seen.push('cursor') }),
  on: () => true,
  shells: () => shells,
  stop: () => {},
  shown: v => seen.push(`shown ${v}`),
  render: () => seen.push('render'),
});
check('dock opens', dock.open() && dock.isOpen && seen.join() === 'shown true,draw');
check('dock is opened once', !dock.open());
seen.length = 0;
dock.key('\x1b');
check('Esc closes the dock', !dock.isOpen && seen.join() === 'shown false,cursor,render');

/* the list */
const pane = new ShellsPanel({ shells, onStop: id => shells.stop(id) });
let text = plain(pane.lines(80, 30));
check('list header and count', text.includes('Background') && text.includes('3 active shells'));
check('rows: marker, kind, command, state', /> +bg +echo first-output/.test(text) && /bg +sleep 31/.test(text) && /fg +make -j8 all/.test(text) && text.includes('running'));
check('footer', text.includes('↑/↓ to select · Enter to view · x to stop · Esc to close'));
pane.key('\x1b[B');
check('down moves the selection', pane.sel === 1 && /> +bg +sleep 31/.test(plain(pane.lines(80, 30))));
pane.key('\x1b[A');
check('up moves it back', pane.sel === 0);

/* the details */
pane.key('\r');
text = plain(pane.lines(80, 30));
check('details: status, runtime, command, output', pane.view === 'details' && /Status +running/.test(text) && /Runtime/.test(text) && /Command +echo first-output; sleep 30/.test(text) && text.includes('first-output'));
check('details footer', text.includes('← to go back · Esc/Enter/Space to close · x to stop'));
const narrow = plain(pane.lines(20, 30));
check('re-wraps at a narrow width', narrow.split('\n').every(l => l.length <= 20) && narrow.includes('first-output'));
pane.key('\x1b[D');
check('left goes back to the list', pane.view === 'list' && !pane.closed);
pane.key('\r');
pane.key('x');
await until('x stopped the shown shell', () => shells.get(a).state === 'killed');
check('stop key works in details', /killed/.test(plain(pane.lines(80, 30))));
pane.key('\r');
check('Enter in details closes', pane.closed);

const p2 = new ShellsPanel({ shells, onStop: id => shells.stop(id) });
p2.key('\x1b[B');
p2.key('\x1b[B');
check('the foreground row is selectable', p2.selected.kind === 'fg');
p2.key('x');
check('x stops an fg job too', fg.isStopped() === true);
p2.key(' ');
check('Space closes', p2.closed);
const p3 = new ShellsPanel({ shells, onStop: () => {} });
p3.key('\x1b');
check('Esc closes', p3.closed);

/* live output: the details view takes what is appended */
const c = shells.start('echo one; sleep 0.3; echo two; sleep 30', { cwd: '/tmp' });
const p4 = new ShellsPanel({ shells, onStop: () => {} });
p4.sel = shells.list().findIndex(j => j.id === c);
p4.key('\r');
await until('first line', () => /one/.test(plain(p4.lines(80, 30))));
await until('second line follows', () => /two/.test(plain(p4.lines(80, 30))), 3000);

/* past the cap of the tail the length no longer grows: the new output still shows */
{
  const small = new BackgroundShells({ logDir: `${tmp}/phalanx-test-cap-${Date.now()}`, tickMs: 20, tailBytes: 12 });
  const d = small.start('for w in 1 2 3 4; do echo L$w$w; sleep 0.2; done; sleep 30', { cwd: '/tmp' });
  const p = new ShellsPanel({ shells: small, onStop: () => {} });
  p.key('\r');
  check('details of the capped job', p.view === 'details' && small.get(d).id === d);
  await until('the last line shows', () => /L44/.test(plain(p.lines(80, 30))));
  const out = plain(p.lines(80, 30)).split('Output')[1];
  check('only the tail, each line once', !out.includes('L11') && out.match(/L33/g)?.length === 1 && out.match(/L44/g)?.length === 1);
  small.killAll();
}

/* the rest types into a ChatREPL, which needs a terminal */
if(piped) {
  shells.killAll();
  console.log('test-shells-pane: ok (no terminal: the prompt keys and the exit dialog skipped)');
  std.exit(0);
}

/* Down at an empty prompt opens it; the exit prompt */
const path = `${tmp}/phalanx-test-pane-${Date.now()}.out`;
const repl = new ChatREPL('m', () => {}, '/tmp', () => false, `${path}.hist`);
const tui = new Tui({ status: () => 'status', out: open(path, 'w'), mouse: false });
tui.start();
repl.tui = tui;
repl.shells = shells;
repl.onStopShell = id => shells.stop(id);
let lit = false;
repl.onShellsPane = v => (lit = v);

repl.handleKey('\x1b[B');
check('Down at an empty prompt opens the panel', lit === true);
repl.handleKey('\x1b[B');
repl.handleKey('\x1b');
check('Esc closes it', lit === false);
repl.insert('abc');
repl.handleKey('\x1b[B');
check('Down with text typed does not open it', lit === false);
repl.cmd = '';

const exits = [];
repl.exit = code => void exits.push(code);

/* 3 = Stay: nothing exits, nothing stops */
const before = shells.active().length;
check('there is work running', before >= 3);
repl.handleCmd('/exit');
await until('the dialog is up', () => repl.busy === false && exits.length === 0);
await sleep(50);
repl.handleKey('3');
await sleep(50);
check('Stay: no exit, jobs run', exits.length === 0 && shells.active().length === before && !shells.detached);

/* Esc is Stay too */
repl.handleCmd('/exit');
await sleep(50);
repl.handleKey('\x1b\x1b');
await sleep(50);
check('Esc stays', exits.length === 0);

/* 2 = move to background and exit: bg jobs go on, fg ends, the exit hook leaves them */
repl.handleCmd('/exit');
await sleep(50);
repl.handleKey('2');
await until('exit called', () => exits.length === 1);
check('move to background: detached, bg still running', shells.detached === true && shells.active('bg').length >= 1);
shells.detached = false;

/* 1 = stop and exit (the default): the exit hook ends them */
repl.handleCmd('/exit');
await sleep(50);
repl.handleKey('\r');
await until('exit called', () => exits.length === 2);
check('stop and exit: not detached', shells.detached === false);
shells.killAll();
await sleep(200);
check('killAll ends them all', shells.active('bg').length === 0);

/* with nothing running /exit quits at once */
fg.end(null, true);
repl.handleCmd('/exit');
await until('exit at once', () => exits.length === 3);

/* the idle wake-up on a real ChatREPL: a shell that ends while the prompt is idle makes it run /bg --notify by itself */
{
  const got = [];
  const idle = new ChatREPL('m', async line => void got.push(line), '/tmp', () => false, `${path}.hist2`);
  const w = new BackgroundShells({ logDir: `${tmp}/phalanx-test-wake-${Date.now()}`, tickMs: 20 });
  wakeOnShellExit(w, idle);
  check('idle before', !idle.busy && got.length === 0);
  w.start('sleep 1; echo done', { cwd: '/tmp' });
  await sleep(300);
  check('nothing yet while the shell runs', got.length === 0);
  await until('the REPL got a line with no input', () => got.length === 1, 4000);
  check('the line is the wake line', got[0] === WAKE_LINE);
}

/* one dialog at a time: a second question waits for the first */
{
  const r = new ChatREPL('m', () => {}, '/tmp', () => false, `${path}.hist3`);
  const t = new Tui({ status: () => 's', out: open(`${path}.3`, 'w'), mouse: false });
  t.start();
  r.tui = t;
  const first = r.choose('first?', ['a', 'b']);
  const second = r.choose('second?', ['c', 'd']);
  let secondDone = false;
  second.then(() => (secondDone = true));
  await sleep(50);
  r.handleKey('2');
  check('the first answer is its own', (await first) === 1);
  await sleep(50);
  check('the second waits until the first is answered', !secondDone);
  r.handleKey('1');
  check('and then gets its own answer', (await second) === 0);
  /* marked rows come back together, Ctrl-T pins; the other rows stay plain indexes */
  const rows = [['aa', '1'], ['bb', '2'], 'none'];
  let drawn = [];
  const draw = t.drawInput.bind(t);
  t.drawInput = lines => draw((drawn = lines));
  const marked = r.choose('which?', rows, { markable: 2 });
  await sleep(50);
  const hints = plain(drawn.slice(-2)).split('\n');
  check('the mark hint and the filter hint are one line each', hints[0].includes('Tab mark') && hints[1].includes('type to filter'));
  r.handleKey('\t');
  r.handleKey('\t');
  r.handleKey('\x1b[H');
  r.handleKey('\r');
  check('Enter takes all marked', JSON.stringify(await marked) === '{"index":0,"marked":[0,1],"pin":false}');
  const pinned = r.choose('which?', rows, { markable: 2 });
  await sleep(50);
  r.handleKey('\x1b[B');
  r.handleKey('\x14');
  check('Ctrl-T pins the row under the cursor', JSON.stringify(await pinned) === '{"index":1,"marked":[1],"pin":true}');
  const none = r.choose('which?', rows, { markable: 2 });
  await sleep(50);
  r.handleKey('\t');
  r.handleKey('\x1b[F');
  r.handleKey('\r');
  check('the way-out row drops the marks', (await none) === 2);
  const away = r.choose('which?', rows, { markable: 2 });
  await sleep(50);
  r.handleKey('\t');
  r.handleKey('\x1b[F');
  r.handleKey('\x14');
  check('Ctrl-T on the way-out row pins the marked ones', JSON.stringify(await away) === '{"index":2,"marked":[0],"pin":true}');
  t.close?.();
}

/* the question text */
const q = exitQuestion([{ id: 'bg-1', command: 'x'.repeat(200) }, ...[2, 3, 4, 5, 6, 7].map(n => ({ id: `bg-${n}`, command: `cmd ${n}` }))]);
check('question: title, list, cut, rest counted', q.startsWith('Background work is running\nThe following will stop when you exit:') && q.includes('…') && q.includes('and 2 more') && EXIT_OPTIONS.length === 3 && EXIT_OPTIONS[2] === 'Stay');
tui.close?.();
console.log('test-shells-pane: ok');
