/**
 * side-scroll: the split pane sideways. A view with a line wider than the
 * pane gets a scrollbar at its bottom; Alt-←/→ or a drag shift the view.
 *
 * ```js
 * sideScrolled(lines, width, 'git'); // the pane's lines, shifted
 * scrollSide(tui, 16);               // 16 cells further right
 * ```
 */
import { stripAnsi, stringWidth } from 'terminal';
import { expandTabs, hbar, hbarLine, skipCells } from './ansi.js';
import { pin, scrollDump } from './net-pane.js';
import { runtime } from '../session/runtime.js';

const offsets = {}; /* cells, by pane view */
let shown = null; /* the scrollbar of the view drawn last */

/* the pane's properties a shifted copy keeps */
const KEPT = ['rows', 'foot', 'specLine', 'head', 'follow'];

/* the lines of view `mode` shifted left by its offset, with a scrollbar row
 * at the bottom when one is wider than the pane. The title line stays unless
 * it is too wide itself; the offset ends where the longest line does
 */
export function sideScrolled(lines, width, mode) {
  const widths = lines.map(l => stringWidth(stripAnsi(expandTabs(l))));
  const total = widths.reduce((a, b) => Math.max(a, b), 0);
  const x = (offsets[mode] = Math.min(offsets[mode] ?? 0, Math.max(0, total - width)));
  shown = hbar(width, total, x);
  if(!shown) return lines;

  const out = lines.map((l, i) => (x && (i || widths[0] > width) ? skipCells(l, x) : l));
  for(const k of KEPT) if(lines[k] !== undefined) out[k] = lines[k];
  out.foot = [...(lines.foot ?? []), hbarLine(shown)];
  return out;
}

/* the view in the pane: the live /report pane lies over the /split one */
const viewNow = () => (runtime.reportPane?.open ? 'report' : runtime.split?.mode);

/* `step` cells further right (negative: left) in whatever the pane shows */
export function scrollSide(tui, step) {
  const mode = viewNow();
  if(!tui?.pane || !mode) return;
  if(mode === 'net' && scrollDump(tui, step)) return;

  offsets[mode] = Math.max(0, (offsets[mode] ?? 0) + step);
  tui.drawPane();
}

/* the scrollbar on screen: the pinned traffic has its own */
const barNow = () => (viewNow() === 'net' && pin.key !== null ? pin.bar : shown);

/* a press at screen cell (x, y): on the scrollbar it returns where in the
 * thumb the pointer holds it (for dragSideBar), elsewhere null
 */
export function grabSideBar(tui, x, y) {
  const b = barNow();
  if(!tui.pane || !viewNow() || !b || y !== tui.top - 1) return null;

  const col = x - tui.width - 3; /* the pane's text starts here */
  if(col < 0 || col >= b.width) return null;
  if(col >= b.from && col < b.from + b.size) return col - b.from;

  const grab = b.size >> 1;
  dragSideBar(tui, x, grab);
  return grab;
}

/* the view shifts so that the thumb's cell `grab` is at screen column x */
export function dragSideBar(tui, x, grab) {
  const b = barNow();
  if(!b || b.width <= b.size) return;

  const track = b.width - b.size;
  const from = Math.max(0, Math.min(track, x - tui.width - 3 - grab));
  const to = Math.round((from * (b.total - b.width)) / track);
  if(b === pin.bar) pin.x = to;
  else offsets[viewNow()] = to;
  tui.drawPane();
}
