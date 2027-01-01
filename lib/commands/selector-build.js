/* selector-build: put a selector together in a dialog and say what to do with
 * it (the last row of /model next).
 *
 * ```js
 * const command = await buildSelector({ names });  // '/model pin kilo/qwen* +img', or undefined
 * ```
 */

import { optionDialog } from '../form/dialog.js';
import { SelectorForm } from '../form/selector.js';
import { GatewaySelector, formatSelector, matchesSelector } from '../gateway/selector.js';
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
  const baseSel = GatewaySelector.parse('');
  const ctx = { providers: baseSel.scopes };
  const io = { choose: (q, o) => repl.choose(q, o), ask: q => repl.ask(q), say: t => console.log(note(t, 'warn')) };
  const form = new SelectorForm(ctx.providers);
  const set = await optionDialog({ title: form.command, run: 'use it', fields: form.dialogFields() }, io);
  if(!set) return;

  const sel = form.selection(set);
  const text = formatSelector(sel);
  const count = names.filter(n => matchesSelector(sel, n, { platformsOf: (m) => baseSel.scopes })).length;

  if(!count) return void console.log(note(`no model matches ${text}`, 'warn'));

  const k = await repl.choose(`${text}: ${count} model(s)`, [...ACTIONS.map(a => a[1]), 'cancel']);
  if(!ACTIONS[k]) return;

  const command = `/model ${ACTIONS[k][0]} ${text}`;
  console.log(note(command));
  return command;
}
