/* line-window: the lines of a panel that is too long, moved by the wheel
 *
 *   const win = lineWindow({ n: 7 });
 *   panel(title, win.view(text, 10), cols);   // 10 lines and "… 5 more lines"
 *   win.scroll(3);                            // true: draw the panel again
 */
import { HINT, fg } from './rawcolor.js';

/* one panel's window
 *
 *   number   n     its /view number, named in the hints
 *   boolean  tail  starts at the end and follows it while the text grows
 *
 *   returns  { view(text, max), scroll(lines), top }
 */
export function lineWindow({ n, tail = false } = {}) {
  /* the first line shown, null follows the end */
  let off = tail ? null : 0;
  let total = 0,
    size = 0;
  const clamp = line => Math.max(0, Math.min(line, total - size));
  const hint = (count, what) => `${fg(HINT)}… ${count} ${what} lines · wheel scrolls${n ? ` · /view ${n} shows all` : ''}`;

  return {
    get top() {
      return clamp(off ?? Infinity);
    },

    /* at most `max` lines of `text`, with a line for what is above and below */
    view(text, max) {
      const lines = String(text).replace(/\n+$/, '').split('\n');
      [total, size] = [lines.length, max];
      if(total <= max) return lines.join('\n');

      const top = this.top,
        below = total - top - max;

      return [...(top ? [hint(top, 'earlier')] : []), ...lines.slice(top, top + max), ...(below ? [hint(below, 'more')] : [])].join('\n');
    },

    /* false at either end, the wheel then scrolls the transcript */
    scroll(lines) {
      const next = clamp(this.top + lines);
      if(next === this.top) return false;

      off = tail && next === total - size ? null : next;
      return true;
    },
  };
}
