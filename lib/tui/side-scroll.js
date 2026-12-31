/**
 * side-scroll: the split pane sideways. Alt-←/→ shift the git diff, the
 * changes and the pinned connection's traffic; the traffic also has a
 * scrollbar to drag.
 *
 * ```js
 * sideScrolled(lines, width, 'git'); // the pane's lines, shifted
 * scrollSide(tui, 16);               // 16 cells further right
 * ```
 */
import { stripAnsi, stringWidth } from 'terminal';
import { expandTabs, skipCells } from './ansi.js';
import { pin, scrollDump } from './net-pane.js';
import { runtime } from '../session/runtime.js';

const offsets = { git: 0, diff: 0 }; /* cells, by pane view */

/* the lines of view `mode` shifted left by its offset, the title line
 * staying; .rows and .foot are kept. The offset ends where the longest does
 */
export function sideScrolled(lines, width, mode) {
  const longest = Math.max(0, ...lines.slice(1).map(l => stringWidth(stripAnsi(expandTabs(l)))));
  const x = (offsets[mode] = Math.min(offsets[mode], Math.max(0, longest - width)));
  if(!x) return lines;

  const out = lines.map((l, i) => (i ? skipCells(l, x) : l));
  return Object.assign(out, { rows: lines.rows, foot: lines.foot });
}

/* `step` cells further right (negative: left) in whatever the pane shows */
export function scrollSide(tui, step) {
  const mode = runtime.split?.mode;
  if(!tui?.pane) return;
  if(mode === 'net') return void scrollDump(tui, step);
  if(!(mode in offsets)) return;

  offsets[mode] = Math.max(0, offsets[mode] + step);
  tui.drawPane();
}

/* a press at screen cell (x, y): on the traffic's scrollbar it returns where
 * in the thumb the pointer holds it (for dragSideBar), elsewhere null
 */
export function grabSideBar(tui, x, y) {
  const b = pin.bar;
  if(!tui.pane || runtime.split?.mode !== 'net' || pin.key === null || !b || y !== tui.top - 1) return null;

  const col = x - tui.width - 3; /* the pane's text starts here */
  if(col < 0 || col >= b.width) return null;
  if(col >= b.from && col < b.from + b.size) return col - b.from;

  const grab = b.size >> 1;
  dragSideBar(tui, x, grab);
  return grab;
}

/* the traffic shifts so that the thumb's cell `grab` is at screen column x */
export function dragSideBar(tui, x, grab) {
  const b = pin.bar;
  if(!b || b.width <= b.size) return;

  const track = b.width - b.size;
  const from = Math.max(0, Math.min(track, x - tui.width - 3 - grab));
  pin.x = Math.round((from * (b.total - b.width)) / track);
  tui.drawPane();
}
