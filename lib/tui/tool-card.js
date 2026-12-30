/* tool-card: the compact view's tool lines, which a click opens into the box
 * of the call and its result, and a second click closes again
 *
 *   const card = toolCard(tui, { n: 7 });           // /view 7 shows it all
 *   card.set('⚙ grep · running', args);
 *   card.print(width => toolCallLine('grep', a, width), { tag: true });
 *   card.set('⚙ grep · ✔ 3 lines', `${args}\n${result}`);  // open boxes follow
 */
import { agentLines } from '../agent-colors.js';
import { panel } from '../look.js';
import { inKind } from '../session/state.js';

/* lines shown in the compact view only */
const COMPACT = 2;

/* the box, at most about half the screen high */
export function toolBox(tui, title, body, width, { n, ...opts } = {}) {
  const max = Math.max(6, Math.floor(tui.rows / 2) - 4);
  const more = k => `… ${k} more lines${n ? ` · /view ${n} shows all` : ''}`;

  return panel(title, body, width, { type: 'tool', max, more, ...opts });
}

/* one tool call's card
 *
 *   Tui     tui
 *   number  n        its /view number
 *   string  agentId  the sub-agent whose gutter the lines carry, or undefined
 *
 *   returns  { set(title, body, opts), print(line, { tag }) }
 */
export function toolCard(tui, { n, agentId } = {}) {
  let title = '',
    body = '',
    opts = {};
  const redraws = [];

  return {
    set(t, b, o = {}) {
      [title, body, opts] = [t, b, o];
      for(const redraw of redraws) redraw();
    },

    /* writes `line(width)` to the transcript and makes it open the box */
    print(line, { tag = false } = {}) {
      const gutter = text => (agentId ? agentLines(agentId, text, { tag }) : text);
      const id = tui.panelOf(() => inKind(COMPACT, () => globalThis.console.log(gutter(line(tui.width)))));

      redraws.push(
        tui.foldPanel(
          id,
          width => gutter(line(width)),
          width => toolBox(tui, title, body, width, { n, ...opts }),
          { kind: 'tool', n },
        ),
      );
    },
  };
}
