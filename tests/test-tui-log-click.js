/* test-tui-log-click.js: the log's scrollbar (scrolled, with and without a
 * pane), and clicks on marked text and panels
 */
import { open, loadFile } from 'std';
import { Tui } from '../lib/tui/tui.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-tui-log-click: ${what}`);
};

const file = '/tmp/phalanx-test-log-click.out';
const out = open(file, 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();

const painted = () => {
  out.flush();
  return loadFile(file);
};
let mark = 0;
const since = () => {
  const s = painted().slice(mark);
  mark = painted().length;
  return s;
};
const height = tui.top - 1;

check('one column is left for the scrollbar', tui.width === tui.cols - 1);

const hit = [];
tui.write(`${tui.clickText('\nquestion', () => hit.push('user'))}\n`);
const [a, z] = tui.clickMarks(() => hit.push('reply'));
tui.write(a);
tui.write('first line\nsecond ');
tui.write(`line${z}\n`);
const id = tui.openPanel('a panel\nits end');
tui.onPanelClick(id, () => hit.push('panel'));
tui.write('plain\n');

const click = (x, y) => {
  const fn = tui.clickAt(x, y);
  hit.length = 0;
  fn?.();
  return hit[0] ?? null;
};

/* rows: '', question, first line, second line, a panel, its end, plain */
check('a prompt', click(1, 2) === 'user');
check('the first row of a reply', click(3, 3) === 'reply');
check('the last row of a reply', click(3, 4) === 'reply');
check('a panel', click(1, 5) === 'panel' && click(1, 6) === 'panel');
check('plain text after them', click(1, 7) === null);
check('right of the text', click(30, 2) === null);
check('no scrollbar while the log fits', !since().includes('┃') && !tui.grabLogbar(tui.cols, 1));

for(let i = 0; i < height * 3; i++) tui.write(`line ${i}\n`);
check('a long log has a scrollbar at the bottom', since().includes('┃'));
check('a press beside it takes nothing', tui.grabLogbar(tui.cols - 1, 1) === null);
check('a press on its top scrolls up', tui.grabLogbar(tui.cols, 1) !== null && tui.scrollOff > height);
tui.dragLogbar(1, 0);
check('dragged to the top: the marks still answer', click(1, 2) === 'user' && click(3, 3) === 'reply');
tui.dragLogbar(height, 0);
check('dragged to the bottom', tui.scrollOff === 0);

if(tui.cols >= 80) {
  since();
  tui.setPane(() => ['pane']);
  const col = tui.width + 1;
  check('with a pane, at the bottom: the divider, no scrollbar', !since().includes('┃') && tui.grabLogbar(col, 1) === null);
  tui.scrollBy(-5);
  check('scrolled up: the scrollbar replaces the divider', since().includes('┃') && tui.grabLogbar(col, height) !== null);
  tui.scrollEnd();
  since();
  tui.write('more\n');
  check('back at the bottom the divider returns', !since().includes('┃'));
}

tui.close?.();
console.log('test-tui-log-click: ok');
