/* tool-card: the compact view's tool lines, which a click opens into the box
 * of the call and its result, and a second click closes again
 *
 *   const card = toolCard(tui, { n: 7 });           // /view 7 shows it all
 *   card.set('⚙ grep · running', args);
 *   card.print(width => toolCallLine('grep', a, width), { tag: true });
 *   card.set('⚙ grep · ✔ 3 lines', `${args}\n${result}`);  // open boxes follow
 */
import { agentLines } from '../agent-colors.js';
import { hasViews, toView } from './views.js';
import { panel } from '../look.js';
import { inKind } from '../session/state.js';
import { lineWindow } from './line-window.js';

/* lines shown in the compact view only */
const COMPACT = 2;

/* the box, at most about half the screen high; `win` keeps where the wheel left it */
export function toolBox(tui, title, body, width, { n, win = lineWindow({ n }), ...opts } = {}) {
  const max = Math.max(6, Math.floor(tui.rows / 2) - 4);

  return panel(title, win.view(body, max), width, { type: 'tool', ...opts });
}

/* one tool call's card
 *
 *   Tui     tui
 *   number  n        its /view number
 *   string  agentId  the sub-agent whose gutter the lines carry, or undefined
 *
 *   returns  { set(title, body, opts), print(line, { tag }), id }, id being
 *            the transcript panel of the line once printed
 */
export function toolCard(tui, { n, agentId } = {}) {
  let title = '',
    body = '',
    opts = {};
  const redraws = [];
  const win = lineWindow({ n });

  return {
    set(t, b, o = {}) {
      [title, body, opts] = [t, b, o];
      for(const redraw of redraws) redraw();
    },

    /* writes `line(width)` to the transcript and makes it open the box */
    print(line, { tag = false } = {}) {
      const gutter = text => (agentId ? agentLines(agentId, text, { tag }) : text);
      /* a sub-agent's call: one line in the agents view, no box to open */
      if(agentId && hasViews()) return toView('agents', gutter(line(tui.width)));

      const id = tui.panelOf(() => inKind(COMPACT, () => globalThis.console.log(gutter(line(tui.width)))));

      this.id = id;

      const box = width => toolBox(tui, title, body, width, { n, win, ...opts });
      box.scroll = d => win.scroll(d);
      redraws.push(tui.foldPanel(id, width => gutter(line(width)), box, { kind: 'tool', n }));
    },
  };
}
