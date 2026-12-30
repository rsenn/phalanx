/* views: what is not the conversation, in logs of their own that the main
 * pane switches to with Alt-V.
 *
 * ```js
 * useViews(() => tui.active);              // the TUI is there to show them
 * toView('status', 'probe: m responds');   // no TUI: console.log
 * views.status.set('explore-0', width => panel(title, body, width));
 * nextView(tui);                           // main -> status -> agents
 * ```
 */
import { wrapLine } from './rewrap.js';

const MAX_ENTRIES = 2000;

export class ViewLog {
  entries = [];
  /* called after every change, while the view is shown */
  onChange = null;
  #keys = new Map();

  constructor(label) {
    this.label = label;
  }

  /* text: a string, or (width) => string to be laid out again */
  add(text) {
    const entry = { text };

    this.entries.push(entry);
    if(this.entries.length > MAX_ENTRIES) this.entries.shift();
    this.onChange?.();
    return entry;
  }

  /* replaces what was last set under `key`, in place */
  set(key, text) {
    const entry = this.#keys.get(key);

    if(!entry || !this.entries.includes(entry)) return void this.#keys.set(key, this.add(text));

    entry.text = text;
    entry.width = undefined;
    this.onChange?.();
  }

  remove(key) {
    const at = this.entries.indexOf(this.#keys.get(key));

    this.#keys.delete(key);
    if(at >= 0) (this.entries.splice(at, 1), this.onChange?.());
  }

  rows(width) {
    if(!this.entries.length) return ['(nothing yet)'];

    return this.entries.flatMap(e => {
      if(e.width !== width) {
        const text = typeof e.text === 'function' ? e.text(width) : e.text;

        e.width = width;
        e.rows = String(text)
          .replace(/\n+$/, '')
          .split('\n')
          .flatMap(line => wrapLine(line, width))
          .map(row => `${row}\x1b[0m`);
      }
      return e.rows;
    });
  }
}

export const views = {
  status: new ViewLog('status view · Alt-V next view'),
  agents: new ViewLog('agents view · Alt-V next view'),
};

let shown = () => false;

export const useViews = fn => (shown = fn);

/* whether there are views to write into */
export const hasViews = () => !!shown();

export function toView(name, text) {
  if(!shown()) return console.log(text);
  views[name].add(text);
}

/* main -> status -> agents -> main; from the raw view to status */
export function nextView(tui) {
  if(!tui?.active) return;

  const order = [null, views.status, views.agents],
    at = order.indexOf(tui.rawSource),
    next = order[(Math.max(0, at) + 1) % order.length];

  if(tui.rawSource) tui.rawSource.onChange = null;
  if(next) next.onChange = () => tui.rawChanged();
  tui.setRaw(next);
}
