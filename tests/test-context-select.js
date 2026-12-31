/* test-context-select.js: picking messages in the context pane by click and
 * key, and the specifier it writes */
import { contextPaneLines } from '../lib/tui/context-pane.js';
import * as pick from '../lib/tui/context-select.js';
import { inspectPayload } from '../lib/agent/inspect.js';

const eq = (what, got, want) => {
  if(JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`test-context-select: ${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};

const messages = ['one', 'two', 'three', 'four error', 'five', 'six'].map((content, i) => ({ id: i + 1, role: i % 2 ? 'assistant' : 'user', content }));
const draw = () => {
  const { context } = inspectPayload({ messages: pick.matching(messages), window: 1000 });
  const view = () => ({ selected: pick.selected(), cursor: pick.cursorId(), spec: pick.spec(), find: pick.findText() });
  let lines = contextPaneLines(60, context, view());
  pick.setRows(lines.rows, lines.specLine);
  lines = contextPaneLines(60, context, view());
  pick.setRows(lines.rows, lines.specLine);
  return lines;
};
const click = (id, mods) => {
  draw();
  pick.pickRow(pick.lineOf(id), mods);
};

draw();
eq('nothing picked', pick.spec(), '');
pick.moveCursor(-1);
eq('Alt-Up starts at the newest', pick.spec(), 'msg:6');
pick.moveCursor(-1);
eq('and moves', pick.spec(), 'msg:5');
pick.moveCursor(-1, true);
pick.moveCursor(-1, true);
eq('Shift extends from where it started', pick.spec(), 'msg:3-5');

pick.toggleMarks();
pick.moveCursor(-1);
pick.moveCursor(-1);
eq('marks stay while moving on', pick.spec(), 'msg:1,3-5');

click(2);
eq('a click picks one alone', pick.spec(), 'msg:2');
click(4, { shift: true });
eq('Shift-click a range', pick.spec(), 'msg:2-4');
click(6, { ctrl: true });
eq('Ctrl-click adds', pick.spec(), 'msg:2-4,6');
click(3, { ctrl: true });
eq('and takes away', pick.spec(), 'msg:2,4,6');
click(5);
click(5);
eq('a second click clears', pick.spec(), '');

click(2);
const lines = draw();
eq('the line with the specifier', lines[lines.specLine].includes('selected msg:2'), true);
eq('which the click knows', pick.isSpecLine(lines.specLine), true);
eq('the picked row is in reverse video', lines[pick.lineOf(2)].startsWith('\x1b[7m'), true);
eq('no message there', pick.pickRow(0), false);

eq('a bad specifier is told', typeof pick.setFind('wat:1').error, 'string');
pick.resetSelection();
pick.setFind('~error');
eq('find lists the matches only', draw().rows.map(r => r.id), [4]);
pick.setFind('');
eq('and all again', draw().rows.length, 6);

console.log('test-context-select: ok');
