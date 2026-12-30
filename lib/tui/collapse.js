/**
 * collapse: which panel categories are folded to one line, and that line.
 *
 * ```js
 * toggleCollapsed('reasoning', tui);
 * if(collapsed.reasoning) collapsedLine('◌ reasoning', text, tui.width, { n: 7 });
 * // '▸ ◌ reasoning · 1.2KB · 14 lines · ~340 tok · text · /view 7'
 * ```
 */
import { stripAnsi } from 'terminal';
import { clip } from './ansi.js';
import { contentSize, contentSummary } from '../content-kind.js';

/* reasoning: the model's thinking; messages: planner and sub-agent panels */
export const collapsed = { reasoning: false, messages: false };

/* the one line a folded panel shows.
 *
 *   number   n        its /view number, when it has one
 *   string   color    SGR put before the line, default dim
 *   boolean  growing  still streaming: size only, no content detection
 */
export function collapsedLine(title, text, width, { n, color = '\x1b[2m', growing = false } = {}) {
  const what = growing ? contentSize(text) : contentSummary(text);
  const line = `▸ ${stripAnsi(String(title))} · ${what}${n ? ` · /view ${n}` : ''}`;

  return `${color}${clip(line, Math.max(1, width - 1))}\x1b[0m`;
}

/* folds or opens `kind` and draws the panels of the transcript again */
export function toggleCollapsed(kind, tui) {
  collapsed[kind] = !collapsed[kind];
  tui?.redrawPanels();

  return collapsed[kind];
}
