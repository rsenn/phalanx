/* selector-build: put a selector together in a dialog and say what to do with
 * it (the last row of /model next).
 *
 * ```js
 * const command = await buildSelector({ names });  // '/model pin kilo/qwen* +img', or undefined
 * ```
 */

import { optionDialog } from '../tui/option-dialog.js';
import { CAPS } from '../gateway/capabilities.js';
import { formatSelector, matchesSelector, selectorContext } from '../gateway/selector.js';
import { note } from '../look.js';
import { runtime } from '../session/runtime.js';

const ACTIONS = [
  ['next', 'choose one of them now'],
  ['pin', 'pin: automatic switches stay inside'],
  ['scope', 'scope: restrict the choice to these'],
  ['skip', 'skip them for 10 minutes'],
];

export async function buildSelector({ names }) {
  const { repl } = runtime;
  const ctx = selectorContext(names);
  const io = { choose: (q, o) => repl.choose(q, o), ask: q => repl.ask(q), say: t => console.log(note(t, 'warn')) };
  const set = await optionDialog(
    {
      title: 'model selector: [providers/]models [+cap -cap]',
      run: 'use it',
      fields: [
        { name: 'providers', values: [...ctx.providers].sort(), list: true },
        { name: 'models', help: 'names or masks, comma separated' },
        { name: 'has', values: CAPS, list: true },
        { name: 'has not', values: CAPS, list: true },
      ],
    },
    io,
  );
  if(!set) return;

  const split = v => String(v ?? '').split(',').map(x => x.trim()).filter(Boolean);
  const sel = { providers: split(set.providers), models: split(set.models), need: split(set.has), not: split(set['has not']) };
  const text = formatSelector(sel);
  const count = names.filter(n => matchesSelector(sel, n, ctx)).length;

  if(!count) return void console.log(note(`no model matches ${text}`, 'warn'));

  const k = await repl.choose(`${text}: ${count} model(s)`, [...ACTIONS.map(a => a[1]), 'cancel']);
  if(!ACTIONS[k]) return;

  const command = `/model ${ACTIONS[k][0]} ${text}`;
  console.log(note(command));
  return command;
}
