/* planner-block: what goes to a planner and what comes back, in a box of the agent's colour.
 *
 * ```js
 * plannerBlock('agent-1', '← planner', 'two words', 20);
 * // '╭─ ← planner ─────╮'
 * // '│ two words       │'
 * // '╰─────────────────╯'   border and title background agent-1's colour, inside black
 * ```
 *
 *   string  id     'agent-N', picks the colour
 *   string  head   the title in the top border
 *   string  body   the text, its own colours are dropped, highlighted anew (block-ink)
 *   number  width  columns of the view, the box leaves one free; 0: no box, unwrapped and unpadded
 *
 *   boolean sent   the text went out: '❯' before it, as before a typed prompt
 *
 *   returns  the lines, each with the background and a reset
 */
import { stringWidth, stripAnsi } from 'terminal';
import { agentColor, AGENT_INK } from '../agent-colors.js';
import { bgSgr, fgSgr } from '../ansi.js';
import { wrapLine } from '../tui/rewrap.js';
import { blockPainter, BLOCK_TEXT } from './block-ink.js';

/* the teal '❯' of a typed prompt, then the block's text colour again */
const PROMPT_MARK = `${fgSgr('#2dd4bf')}❯${fgSgr(BLOCK_TEXT)}`;

/* a summary that came as one long line, broken up to be read.
 *
 * ```js
 * reflow('Two steps: (1) scan. (2) check.'); // 'Two steps:\n\n(1) scan.\n(2) check.'
 * ```
 *
 * text with line breaks of its own stays as it is
 */
export function reflow(text) {
  const s = String(text).trim();
  if(s.includes('\n')) return s;

  /* (1) (2) … or 1. 2. …, counting up; a lone or stray number is no list */
  const starts = [];
  for(const m of s.matchAll(/(?<=^|\s)(?:\((\d{1,2})\)|(\d{1,2})[.)])(?=\s)/g)) if(Number(m[1] ?? m[2]) === starts.length + 1) starts.push(m.index);
  if(starts.length < 2) return paragraphs(s);

  const items = starts.map((at, i) => s.slice(at, starts[i + 1]).trim()),
    intro = s.slice(0, starts[0]).trim();

  return `${intro ? `${paragraphs(intro)}\n\n` : ''}${items.join('\n')}`;
}

/* sentences gathered into paragraphs of some 240 characters */
function paragraphs(s) {
  const out = [];
  for(const sentence of s.split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|vs)\.)\s+(?=[A-Z(`"])/)) {
    if(out.length && out.at(-1).length + sentence.length < 240) out[out.length - 1] += ` ${sentence}`;
    else out.push(sentence);
  }
  return out.join('\n\n');
}

export function plannerBlock(id, head, body, width = 0, sent = false) {
  const n = /\d+/.exec(id)?.[0];
  const text = fgSgr(BLOCK_TEXT),
    edge = fgSgr(agentColor(n)),
    on = bgSgr('#000000') + text;
  /* a border and a margin on both sides, one cell free so a full row never soft-wraps */
  const inner = width > 0 ? Math.max(1, width - 5) : 0;
  const clean = t => stripAnsi(String(t)).replace(/\t/g, '  ').replace(/[\x00-\x1f\x7f]/g, '');
  const side = inner ? `${edge}│${text}` : '';

  const row = (line, back) => {
    const pad = inner ? ' '.repeat(Math.max(0, inner - stringWidth(stripAnsi(line)))) : '';
    /* wrapLine ends a coloured row in a reset, which would cut the background before the padding */
    const content = line.replaceAll('\x1b[0m', '');

    return `${on}${side} ${back ? bgSgr(back) : ''}${content}${pad}${back ? on : ''} ${side}\x1b[0m`;
  };
  const rows = ({ text: line, back }) => (inner ? wrapLine(line, inner) : [line]).map(r => row(r, back));
  const paint = blockPainter();
  /* marked after painting, so the first line is still highlighted as what it is */
  const lines = String(body)
    .split('\n')
    .flatMap((l, i) => {
      const p = paint(clean(l));
      return rows(sent && !i ? { ...p, text: `${PROMPT_MARK} ${p.text}` } : p);
    });
  /* the title stands on the agent's colour, then the block's own colours again */
  const title = t => `${bgSgr(agentColor(n))}${fgSgr(AGENT_INK)} ${t} ${on}`;

  if(!inner) return [row(title(clean(head))), ...lines].join('\n');

  const name = wrapLine(clean(head), Math.max(1, inner - 2))[0].replaceAll('\x1b[0m', '');
  const rule = k => '─'.repeat(Math.max(0, k));

  return [`${on}${edge}╭─${title(name)}${edge}${rule(inner - stringWidth(name) - 1)}╮\x1b[0m`, ...lines, `${on}${edge}╰${rule(inner + 2)}╯\x1b[0m`].join('\n');
}
