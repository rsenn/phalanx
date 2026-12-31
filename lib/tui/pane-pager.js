/**
 * pane-pager: a click on the quota, context, report or proxy pane (Alt-5
 * to Alt-8) opens it full-screen in the pager, at the line it is scrolled to.
 *
 * ```js
 * if(clickToPager(tui, repl, 4)) return; // a press on screen row 4
 * ```
 */
import { paneViewLines } from './session-ui.js';
import { runtime } from '../session/runtime.js';

const TITLES = { quota: 'quota', context: 'context', report: 'report', proxy: 'proxy' };

/* opens the pane's view in the pager; false when the view is none of
 * those, or the press is on an empty row below its text
 */
export function clickToPager(tui, repl, row, lines = paneViewLines) {
  const mode = runtime.reportPane?.open ? 'report' : runtime.split?.mode;
  if(!TITLES[mode]) return false;

  /* drawn for the whole screen, not shifted and not cut to the pane */
  const width = tui.cols - 2;
  const all = runtime.reportPane?.open ? runtime.reportPane.viewLines(width) : lines(width, tui.rows - 2);
  if(tui.paneOff + row - 1 >= all.length + (all.foot?.length ?? 0)) return false;

  repl.openPager(TITLES[mode], [...all, ...(all.foot ?? [])].join('\n'), { line: tui.paneOff });
  return true;
}
