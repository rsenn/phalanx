/**
 * context-keys: the keys and clicks of the context pane, on the running TUI
 *
 * ```js
 * stepMessage(tui, -1, false); // Alt-Up; true: with Shift
 * markMessages(tui);           // Alt-S
 * clickPane(tui, repl, 12, { ctrl: false, shift: false }); // screen row
 * insertSpec(repl);            // Alt-I: 'msg:2,5-7 ' into the input line
 * ```
 */
import { cursorId, isSpecLine, lineOf, moveCursor, pickRow, spec, toggleMarks } from './context-select.js';

/* draws, then scrolls so that the cursor's row shows */
function follow(tui) {
  tui.drawPane();

  const line = lineOf(cursorId());
  const height = tui.top - 1;
  if(line < 0) return;
  if(line < tui.paneOff) tui.scrollPane(line - tui.paneOff);
  else if(line >= tui.paneOff + height) tui.scrollPane(line - height + 1 - tui.paneOff);
}

export function stepMessage(tui, step, extend = false) {
  if(moveCursor(step, extend)) follow(tui);
}

export function markMessages(tui) {
  if(!toggleMarks()) return false;
  tui.drawPane();
  return true;
}

export function insertSpec(repl) {
  const text = spec();
  if(!text) return false;
  repl.insert(`${text} `);
  repl.update();
  return true;
}

export function clickPane(tui, repl, row, mods) {
  const line = tui.paneOff + row - 1;
  if(isSpecLine(line)) return insertSpec(repl);
  if(!pickRow(line, mods)) return false;
  tui.drawPane();
  return true;
}
