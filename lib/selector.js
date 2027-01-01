/* selector: the one reading of "which ones", `[SCOPES/]ITEMS [FILTER ...]`
 * (doc/25_SELECTORS.md). Pure: what a kind of selector must know comes in as
 * `ctx` (reading) and `env` (evaluating).
 */

/** the words of a text; a quoted string, `~` in front or not, is one word */
export const words = text => String(text ?? '').match(/~?(?:"[^"]*"|'[^']*')|\S+/g) ?? [];

/* a whole string in quotes without them */
export const unquoted = s => s.replace(/^(["'])(.*)\1$/, '$2');

/* the words before the first one `isFilter.test()` takes, and the rest */
export function splitAtFilters(list, isFilter) {
  const at = list.findIndex(w => isFilter.test(w));
  return { body: at < 0 ? list : list.slice(0, at), filters: at < 0 ? [] : list.slice(at) };
}

/* the items of a comma list, quotes and repeats dropped */
export const commaList = s => [...new Set(s.split(',').map(x => unquoted(x.trim()).trim()).filter(Boolean))];

/* the `+name`/`-name` words that start with `word` */
export const signed = (names, word) => (/^[+-]/.test(word) ? names.map(n => word[0] + n).filter(w => w.startsWith(word)) : []);

const regexSource = mask => String(mask).replace(/[.+^${}()|[\]\\]/g, '\\$&');

/** a mask as a RegExp: `*` any run, `?` one character, everything else literal */
export const maskRe = mask => new RegExp(`^${regexSource(mask).replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');

/* is `value` in a text, any case; `*` and `?` stay within one line.
 *
 *   textMatcher('disk*full')('Disk is full') // true
 */
export function textMatcher(value) {
  if(!/[*?]/.test(value)) return text => text.toLowerCase().includes(value.toLowerCase());

  const re = new RegExp(regexSource(value).replace(/\*/g, '.*?').replace(/\?/g, '.'), 'i');
  return text => re.test(text);
}

/**
 * Selector: which ones of a list, read from a text and written back to it.
 *
 * ```js
 * const s = MessageSelector.parse('user/last:3 -code', ctx); // or { error }
 * s.toString();                    // 'user/last:3 -code'
 * s.select(messages, env);         // [4, 9]  positions, ascending
 * s.matches(one, env);             // true / false
 * s.withFilter('~disk');           // a new one; withItem, withScope, without
 * ```
 *
 * A subclass says what its words mean, all static; each reader returns the
 * value, null for "not one" or { error }:
 *
 *   scope(word, ctx)            a word before `/`; null: there is no prefix
 *   item(word, ctx)             one item
 *   filters                     [{ match(word), parse(word, ctx),
 *                                  test(one, value, env, i, list),
 *                                  format(value) }]
 *   inScope(scope, one, env)    is `one` in that scope
 *   itemMatches(value, one, env, i)
 *   pick(value, pool, list, env)  for an item that depends on the list
 *   split, itemText, any, empty, emptyError, lateError: see below
 *
 * No items means every one of the scopes.
 *
 * plugins say which items a scope has, for Tab and for `parse`:
 *
 * ```js
 * ModelSelector.register('ollama', { list: () => ['qwen3:8b'] });
 * ModelSelector.complete('ollama/qw');  // ['ollama/qwen3:8b']
 * ModelSelector.parse('ollama/nope');   // { error }
 * ```
 *
 * `list()` gives the names, null when they cannot be known (all pass);
 * `has(text, names)` replaces the name or mask test. Also used by
 * `complete`: `scopeNames(ctx)`, `itemNames(ctx)`, a filter's `words(ctx)`
 */
export class Selector {
  static filters = [];
  /* 'all': an empty text selects everything; 'error': it is refused */
  static empty = 'error';
  static emptyError = 'nothing named';
  /* what is written for "every item" behind a scope, and for an empty one */
  static any = 'all';
  static none = '';
  static words = words;
  static split = head => head.split(/[\s,]+/).filter(Boolean);
  static scope = () => null;
  static item = word => word;
  static itemText = (value, word) => word;
  static lateError = word => `"${word}": the filters go at the end`;
  static inScope = () => true;
  static itemMatches = (value, one) => value === one;
  static scopeNames = () => [];
  static itemNames = () => [];
  static plugins = new Map();

  /* `plugin` answers for the items of `scope` */
  static register(scope, plugin) {
    if(!Object.hasOwn(this, 'plugins')) this.plugins = new Map(this.plugins);
    this.plugins.set(scope, plugin);
  }

  /* the error for an item no plugin of the scopes knows, else null. A scope
     that `ctx` names too is served elsewhere as well: nothing is refused */
  static checkItems(scopes, items, ctx) {
    const plugins = scopes.map(s => this.plugins.get(s));

    if(!scopes.length || plugins.includes(undefined) || scopes.some(s => this.scopeNames(ctx).includes(s))) return null;

    const lists = plugins.map(p => p.list());

    if(lists.includes(null)) return null;

    const names = lists.flat();
    const has = plugins[0].has ?? ((text, all) => all.some(n => maskRe(text).test(n)));
    const bad = items.find(i => !has(i.text, names));

    return bad ? `"${bad.text}": not in ${scopes.join(',')} (${names.join(', ') || 'none'})` : null;
  }

  /* the words `word` can become: filters for `+`/`-`, the items of the
   * scope typed, else scopes and items.
   *
   *   string  word  the word being typed, 'ollama/a,qw'
   *   object  ctx   as for parse()
   *
   *   returns  whole words, the part already typed included
   */
  static complete(word, ctx = {}) {
    if(/^[+-]/.test(word)) return this.filters.flatMap(f => f.words?.(ctx) ?? []).filter(w => w.startsWith(word));

    const known = new Set([...this.plugins.keys(), ...this.scopeNames(ctx)]);
    const slash = word.indexOf('/');
    const scopes = slash < 0 ? [] : word.slice(0, slash).split(',');
    const scoped = scopes.length > 0 && scopes.every(s => known.has(s));
    const at = Math.max(word.lastIndexOf(',') + 1, scoped ? slash + 1 : 0);
    const names = scoped
      ? scopes.flatMap(s => this.plugins.get(s)?.list() ?? this.itemNames(ctx, s))
      : [...[...known].map(s => `${s}/`), ...this.itemNames(ctx)];
    const head = word.slice(0, at);

    return [...new Set(names)].map(n => head + n).filter(w => w.startsWith(word));
  }

  static parse(text, ctx = {}) {
    const all = this.words(text);
    const isFilter = w => !!this.filterSpec(w);
    const { body, filters } = splitAtFilters(all, { test: isFilter });
    let head = unquoted(body.join(' '));
    let rest = filters;

    /* "user/since:2h": the filter starts right after the slash */
    const glued = /^([^/~"']*\/)(.+)$/.exec(all[0] ?? '');

    if(glued && isFilter(glued[2])) {
      head = glued[1];
      rest = [glued[2], ...all.slice(1)];
    }

    const prefix = this.readScopes(head, ctx);
    if(prefix.error) return { error: prefix.error };

    const items = [];

    for(const word of this.split(prefix.head)) {
      const item = this.readItem(word, ctx);
      if(item.error) return item;
      items.push(item);
    }

    if(!items.length && !rest.length && this.empty === 'error') return { error: this.emptyError };

    const unknown = this.checkItems(prefix.scopes, items, ctx);
    if(unknown) return { error: unknown };

    const read = [];

    for(const word of rest) {
      const filter = this.readFilter(word, ctx);
      if(filter.error) return filter;
      read.push(filter);
    }

    return new this({ scopes: prefix.scopes, items, filters: read });
  }

  /* `kilo,groq/x` -> { scopes: ['kilo','groq'], head: 'x' } */
  static readScopes(head, ctx) {
    const slash = head.indexOf('/');
    const none = { scopes: [], head };

    if(slash < 0) return none;

    const list = commaList(head.slice(0, slash));
    const scopes = (list.length ? list : ['']).map(w => (this.plugins.has(w) ? w : this.scope(w, ctx)));
    const bad = scopes.find(s => s?.error);

    if(bad) return bad;
    return scopes.includes(null) ? none : { scopes, head: head.slice(slash + 1) };
  }

  static filterSpec(word) {
    return this.filters.find(f => f.match(word));
  }

  /* { value, text } or { error } */
  static readItem(word, ctx) {
    const value = this.item(word, ctx);

    if(value === null) return { error: `"${word}": not an item` };
    return value?.error ? value : { value, text: this.itemText(value, word) };
  }

  /* { spec, value } or { error } */
  static readFilter(word, ctx) {
    const spec = this.filterSpec(word);

    if(!spec) return { error: this.lateError(word) };

    const value = spec.parse(word, ctx);
    return value?.error ? value : { spec, value };
  }

  constructor({ scopes = [], items = [], filters = [] } = {}) {
    this.scopes = Object.freeze([...scopes]);
    this.items = Object.freeze([...items]);
    this.filters = Object.freeze([...filters]);
    Object.freeze(this);
  }

  toString() {
    const { any, none } = this.constructor;
    const named = this.items.map(i => i.text).filter(Boolean).join(',');
    const front = this.scopes.length ? `${this.scopes.join(',')}/` : '';
    const body = front + (named || (front ? any : none));

    return [body, ...this.filters.map(f => f.spec.format(f.value))].filter(Boolean).join(' ');
  }

  /* a copy with some of scopes, items, filters replaced */
  with(parts) {
    const { scopes, items, filters } = this;
    return new this.constructor({ scopes, items, filters, ...parts });
  }

  withScope(word, ctx = {}) {
    const scope = this.constructor.scope(word, ctx);

    if(scope === null) return { error: `"${word}": not a scope` };
    if(scope?.error) return scope;
    return this.scopes.includes(scope) ? this : this.with({ scopes: [...this.scopes, scope] });
  }

  withItem(word, ctx = {}) {
    const item = this.constructor.readItem(word, ctx);

    if(item.error) return item;
    return this.items.some(i => i.text === item.text) ? this : this.with({ items: [...this.items, item] });
  }

  withFilter(word, ctx = {}) {
    const filter = this.constructor.readFilter(word, ctx);

    if(filter.error) return filter;

    const text = filter.spec.format(filter.value);
    return this.filters.some(f => f.spec.format(f.value) === text) ? this : this.with({ filters: [...this.filters, filter] });
  }

  /* without the scope, item or filter written as `word` */
  without(word) {
    return this.with({
      scopes: this.scopes.filter(s => String(s) !== word),
      items: this.items.filter(i => i.text !== word),
      filters: this.filters.filter(f => f.spec.format(f.value) !== word),
    });
  }

  inScopes(one, env) {
    return !this.scopes.length || this.scopes.some(s => this.constructor.inScope(s, one, env));
  }

  passes(one, env, i, list) {
    return this.filters.every(f => f.spec.test(one, f.value, env, i, list));
  }

  /* the positions the items pick from */
  pool(list, env) {
    return list.map((one, i) => i).filter(i => this.inScopes(list[i], env));
  }

  matches(one, env = {}) {
    const { itemMatches } = this.constructor;
    return this.inScopes(one, env) && (!this.items.length || this.items.some(i => itemMatches(i.value, one, env))) && this.passes(one, env);
  }

  select(list, env = {}) {
    const { pick, itemMatches } = this.constructor;
    const pool = this.pool(list, env);
    const hits = ({ value }) => (pick ? pick(value, pool, list, env) : pool.filter(i => itemMatches(value, list[i], env, i)));
    const picked = this.items.length ? [...new Set(this.items.flatMap(hits))].sort((a, b) => a - b) : pool;

    return picked.filter(i => this.passes(list[i], env, i, list));
  }
}
