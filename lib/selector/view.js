/**
 * ViewSelector: items are `N`, `#N` and a planner id; no scopes,
 * no filters; empty text is the last panel. `msg:SEL` is a
 * `MessageSelector`, returned as the selector's `messages` instead of panel items.
 *
 * ```js
 * const s = ViewSelector.parse('2 5', ctx);
 * s.toString();                      // '2,5'
 * s.select(panels, env);             // [1, 4]  positions, ascending
 * s.matches(one, env);               // true / false
 * ```
 *
 *   ITEMS   N | #N | planner-id | msg:SEL
 *   empty   last panel
 */
import { Selector, unquoted, commaList, splitAtFilters, words as splitWords, maskRe } from '../selector.js';
import { MessageSelector } from './message.js';

const PANEL = /^#?(\d+)$/;
const AGENT = /^[A-Za-z][\w-]*$/;
const MSG = /^msg:/i;

function parseItem(word, ctx) {
  if(word === '' || word === '*') return { all: true };
  const m = PANEL.exec(word);
  if(m) return { panel: +m[1] };
  if(AGENT.test(word)) return { agent: word };
  if(MSG.test(word)) return { msg: word.slice(4) };
  return { error: `"${word}": a panel is #N or N, an agent id, or msg:SEL` };
}

function parseFilter(word) {
  return { error: `"${word}": no filters in a view selector` };
}

export class ViewSelector extends Selector {
  static scope = (word, ctx) => ({ error: `"${word}": no scopes in a view selector` });

  static item = (word, ctx) => {
    const item = parseItem(word, ctx);
    if(item.error) return item;
    return { ...item, text: word };
  };

  static itemText = (value) => value.text;

  static filters = [
    { match: w => /^[+\-~]/.test(w) && !/^msg:/i.test(w) || /^since:/i.test(w) || /^until:/i.test(w), parse: parseFilter, test: () => false, format: () => '' },
  ];

  static empty = 'all';
  static any = '*';
  static none = '*';
  static words = (text) => {
    // Split on spaces but keep quoted strings together, and keep msg:... as one word (including its filters)
    return String(text ?? '').match(/msg:\s*[\s\S]*|~?(?:"[^"]*"|'[^']*')|\S+/g) ?? [];
  };
  static split = head => head.startsWith('msg:') ? [head] : head.split(/[\s,]+/).filter(Boolean);

  static inScope = (scope, one, env) => false;

  static itemMatches = (value, one, env) => {
    if(value.all) return true;
    if(value.panel !== undefined) return env.index === value.panel - 1;
    if(value.agent !== undefined) return one.title.startsWith(`${value.agent} `);
    if(value.msg !== undefined) {
      const ms = MessageSelector.parse(value.msg);
      if(ms.error) return false;
      return ms.matches(one, env);
    }
    return false;
  };

  static pick = (value, pool, list, env) => {
    if(value.all && pool.length > 0) return [pool[pool.length - 1]]; // empty = last panel
    if(value.msg !== undefined) return [];
    return pool.filter(i => {
      const one = list[i];
      return this.itemMatches(value, one, { ...env, index: i });
    });
  };

  /* the panels in the order named; no item is the last one.
   *
   *   returns  { list, missing }: `missing` is set for `#9` of 2 panels
   */
  named(panels) {
    if(!this.items.length) return { list: panels.slice(-1), missing: false };

    let missing = false;
    const list = this.items.flatMap(({ value }) => {
      if(value.all) return panels;
      if(value.agent !== undefined) return panels.filter(p => p.title.startsWith(`${value.agent} `));

      const one = panels[value.panel - 1];
      if(value.panel !== undefined && !one) missing = true;
      return one ? [one] : [];
    });

    return { list: [...new Set(list)], missing };
  }
}
