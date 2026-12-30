/* menu-context: which items the context menu offers, from the key table and
 * from what is under the pointer (doc/17_ARCHITECTURE.md, "Keyboard help and
 * the context menu")
 *
 * ```js
 * const { title, items } = contextItems(menuItems(), { running: false, pane: true, target });
 * ```
 */

/* the order of the groups */
const AREAS = ['request', 'target', 'view', 'pane', 'app'];

/* whether an item's `when` holds */
const applies = {
  running: c => c.running,
  text: c => !c.raw,
  raw: c => c.raw,
  pane: c => c.pane,
  onpane: c => c.onPane,
  nopane: c => !c.pane,
};

/* the own items of a transcript block
 *
 *   function  open    what a click on the block does
 *   object    target  { kind: 'user'|'assistant'|'panel'|'tool', n?, text? }
 */
function blockItems(open, { kind, n, text }, copy) {
  if(kind === 'user' || kind === 'assistant') {
    const what = kind === 'user' ? 'prompt' : 'reply';

    return {
      title: what,
      items: [
        { label: `Open the ${what}`, run: open },
        { label: `Copy the ${what}`, run: () => copy(text(), what) },
      ],
    };
  }

  const view = { label: `View ${kind} #${n}`, run: `/view ${n}` };
  const items = kind === 'tool' ? [{ label: 'Open or close the box', run: open }, view] : [view];

  return { title: `${kind} #${n}`, items: [...items, { label: `Copy ${kind} #${n}`, run: `/copy ${n}` }] };
}

/* the items of the menu in drawing order, and its title
 *
 *   Array     items    menuItems() of keys-help.js
 *   boolean   running  a request is in flight
 *   boolean   pane     the side pane is open
 *   boolean   onPane   it was asked for over the side pane
 *   boolean   raw      the raw view is on
 *   function  open     the click action under the pointer, its .target says what
 *   function  copy     (text, what) puts text on the clipboard
 */
export function contextItems(items, { running = false, pane = false, onPane = false, raw = false, open, copy } = {}) {
  const ctx = { running, pane, onPane, raw };
  const block = !onPane && open?.target ? blockItems(open, open.target, copy) : null;
  const shown = items.filter(it => (!it.when || applies[it.when](ctx)) && !(onPane && it.area === 'view'));
  const all = [...shown, ...(block?.items ?? []).map(it => ({ ...it, area: 'target' }))];

  return {
    title: onPane ? 'side pane' : (block?.title ?? 'phalanx'),
    items: AREAS.flatMap(area => all.filter(it => it.area === area).map(it => ({ ...it, group: area }))),
  };
}
