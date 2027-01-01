/* /model caps: which models of the provider have which capability
 *
 *   /model caps             per tag, how many models and which
 *   /model caps qwen*       the same over the matching models
 *   /model caps img         a bare tag reads as +img
 *   /model caps gpt-4o      every tag of one model, yes or -
 */

import { CAP_TEXT, CAPS, capsList } from '../gateway/capabilities.js';
import { GatewaySelector, matchesSelector } from '../gateway/selector.js';
import { loadModalities } from '../gateway/modalities.js';
import { compactTable } from '../session/usage-stats.js';
import { listWidth } from '../tui/tui.js';
import { note } from '../look.js';
import { red } from '../ansi.js';

/* rows [tag, meaning, count, names] for the tags at least one model has */
export function capsSummary(names, capsOf) {
  const by = new Map(CAPS.map(c => [c, []]));
  for(const n of names) for(const c of capsOf(n)) by.get(c)?.push(n);
  return CAPS.filter(c => by.get(c).length).map(c => [c, CAP_TEXT[c], String(by.get(c).length), by.get(c).join(', ')]);
}

/* rows [tag, meaning, yes or -] of one model */
export const capsDetail = caps => CAPS.map(c => [c, CAP_TEXT[c], caps.includes(c) ? 'yes' : '-']);

const table = (head, rows, widths) => compactTable([head, ...rows], listWidth(), head.length - 1, widths, (r, c, text) => (r === 0 ? `\x1b[1m${text}\x1b[0m` : text));

export function modelCaps(filter, names, provider, out = console.log) {
  if(!names?.length) return void out(note('this provider lists no models', 'warn'));

  const cache = loadModalities();
  const capsOf = n => capsList(n, cache);
  let pick = names;

  if(filter && names.includes(filter)) {
    for(const l of table(['tag', 'meaning', filter], capsDetail(capsOf(filter)), [7, 16, 0])) out(l);
    return;
  }

  if(filter) {
    const filterText = filter.split(/\s+/).map(w => (CAPS.includes(w) ? `+${w}` : w)).join(' ');
    const sel = GatewaySelector.parse(filterText, { caps: CAPS });
    if(sel.error) return void out(red(`error: ${sel.error}`));
    pick = names.filter(n => matchesSelector(sel, n, { platformsOf: (m) => sel.scopes, partial: true }));
    if(!pick.length) return void out(red(`error: no model matches "${filter}" (/model list)`));
  }

  const rows = capsSummary(pick, capsOf);
  out(`Capabilities of ${pick.length} ${provider} model(s):`);
  for(const l of table(['tag', 'meaning', 'n', 'models'], rows, [7, 16, 5, 0])) out(l);
  out('\n/model list +TAG -TAG narrows the list; a tag nobody declared counts as no');
  if(provider === 'openai') out('generation and speech models are no chat models: /gateway media');
}
