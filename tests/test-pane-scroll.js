/* test-pane-scroll.js: the split pane scrolls by itself (wheel over it, Shift-PgUp/PgDn), the offset stays within its lines */
import { runtime } from '../lib/session/runtime.js';
import { reopenPane } from '../lib/commands/view.js';
import { pickSettings, applySettings } from '../lib/session/session-cache.js';
import * as std from 'std';
import { open } from 'std';
import { Tui } from '../lib/tui/tui.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-pane-scroll: ${what}`);
};

const out = open('/tmp/phalanx-test-pane.out', 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();
const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
const height = () => tui.top - 1;

if(!tui.setPane(() => lines)) {
  console.log('test-pane-scroll: skipped (terminal under 80 columns)');
} else {
  check('starts at the top', tui.paneOff === 0 && tui.paneMax === 100 - height());
  check('scrolls down', tui.scrollPane(3) && tui.paneOff === 3);
  check('does not go above the first line', tui.scrollPane(-10) && tui.paneOff === 0 && !tui.scrollPane(-1));
  check('does not go below the last line', tui.scrollPane(1000) && tui.paneOff === tui.paneMax && !tui.scrollPane(1));
  const painted = () => {
    out.flush();
    return std.loadFile('/tmp/phalanx-test-pane.out');
  };
  const widths = [];
  tui.setPane(w => (widths.push(w), lines));
  check('a long pane has a scrollbar', painted().includes('┃'));
  check('the scrollbar takes one column', widths.at(-1) === tui.paneWidth - 3);
  const mark = painted().length;
  tui.setPane(() => lines.slice(0, 10));
  check('a short pane has none', !painted().slice(mark).includes('┃'));
  check('a new pane starts at the top', tui.paneOff === 0);
  check('a short pane does not scroll', !tui.scrollPane(5));

  tui.setPane(() => lines, 'diff');
  tui.scrollPane(7);
  tui.keepPaneScroll();
  tui.setPane(() => lines.slice(0, 10), 'git');
  check('another view has its own position', tui.paneOff === 0);
  tui.setPane(() => lines, 'diff');
  check('a view comes back where it was left', tui.paneOff === 7);
  /* a view that follows its end (the net view's traffic) */
  let n = 100;
  const growing = () => Object.assign(Array.from({ length: n }, (_, i) => `line ${i}`), { follow: true });
  tui.setPane(growing, 'follow');
  tui.scrollPane(1000);
  n = 120;
  tui.drawPane();
  check('at the bottom it follows new lines', tui.paneOff === tui.paneMax && tui.paneMax === 120 - height());
  tui.scrollPane(-5);
  const off = tui.paneOff;
  n = 140;
  tui.drawPane();
  check('scrolled up it stays', tui.paneOff === off);
  n = 3;
  tui.drawPane();
  n = 140;
  tui.drawPane();
  check('after the dump starts over it follows again', tui.paneOff === tui.paneMax && tui.paneMax === 140 - height());
  tui.setPane(() => lines, 'diff');

  tui.setPane(null);
  tui.setPane(() => lines, 'diff');
  check('also after the pane was off', tui.paneOff === 7);

  /* over a restart: saved with the session settings, read into a new Tui */
  const saved = JSON.parse(JSON.stringify(pickSettings({}, { paneScroll: tui.paneScroll })));
  check('saved with the settings', saved.paneScroll.diff === 7);
  const opts = {};
  applySettings(opts, saved);
  const next = new Tui({ status: () => 'status', out: std.open('/tmp/phalanx-test-pane2.out', 'w'), mouse: false });
  next.start();
  next.paneScroll = opts.paneScroll;
  next.setPane(() => lines, 'diff');
  check('a new run starts where the last one was', next.paneOff === 7);
  next.close();
  /* the open view is opened again at the next start */
{
  const t = new Tui({ status: () => 'status', out: std.open('/tmp/phalanx-test-pane3.out', 'w'), mouse: false });
  t.start();
  Object.assign(runtime, { tui: t, split: { mode: null, timer: null }, opts: { paneView: 'diff' } });
  await reopenPane();
  check('the last view is open again', runtime.split.mode === 'diff' && !!t.pane === t.cols >= 80);
  Object.assign(runtime, { split: { mode: null, timer: null }, opts: { paneView: '' } });
  t.setPane(null);
  await reopenPane();
  check('a closed pane stays closed', !runtime.split.mode && !t.pane);
  t.close();
}
console.log('test-pane-scroll: ok');
}

tui.close();
