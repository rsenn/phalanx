/* planner-block: what goes to a planner and what comes back, on the agent's colour.
 *
 * ```js
 * plannerBlock('agent-1', '← planner', 'two words', 20);
 * // two rows of 19 cells, black on agent-1's colour: ' ← planner …', ' two words …'
 * ```
 *
 *   string  id     'agent-N', picks the colour
 *   string  head   the first row, bold
 *   string  body   the text, its own colours are dropped, highlighted anew (block-ink)
 *   number  width  columns to fill; 0 leaves the lines unwrapped and unpadded
 *
 *   returns  the lines, each with the background and a reset
 */
import { stringWidth, stripAnsi } from 'terminal';
import { agentColor, AGENT_INK } from '../agent-colors.js';
import { bgSgr, fgSgr } from '../ansi.js';
import { wrapLine } from '../tui/rewrap.js';
import { blockPainter } from './block-ink.js';

export function plannerBlock(id, head, body, width = 0) {
  const on = bgSgr(agentColor(/\d+/.exec(id)?.[0])) + fgSgr(AGENT_INK);
  /* one cell of margin on both sides, one free so a full row never soft-wraps */
  const inner = width > 0 ? Math.max(1, width - 3) : 0;
  const clean = t => stripAnsi(String(t)).replace(/\t/g, '  ').replace(/[\x00-\x1f\x7f]/g, '');

  const row = (text, back) => {
    const pad = inner ? ' '.repeat(Math.max(0, inner - stringWidth(stripAnsi(text)))) : '';
    /* wrapLine ends a coloured row in a reset, which would cut the background before the padding */
    const body = text.replaceAll('\x1b[0m', '');

    return `${on} ${back ? bgSgr(back) : ''}${body}${pad}${back ? on : ''} \x1b[0m`;
  };
  const rows = ({ text, back }) => (inner ? wrapLine(text, inner) : [text]).map(r => row(r, back));
  const paint = blockPainter();

  return [...rows({ text: `\x1b[1m${clean(head)}\x1b[22m` }), ...String(body).split('\n').flatMap(l => rows(paint(clean(l))))].join('\n');
}
