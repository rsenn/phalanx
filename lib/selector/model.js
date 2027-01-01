/**
 * ModelSelector: `[PROVIDERS/]MODELS [+cap -cap]`, the one reading of "which
 * models" (doc/15_DESIGNATORS.md, doc/25_SELECTORS.md step 3).
 *
 * ```js
 * const s = ModelSelector.parse('kilo,groq/qwen*,glm* -tools', ctx);
 * s.toString();                      // 'kilo,groq/qwen*,glm* -tools'
 * s.select(models, env);             // [3, 7, 9]  positions, ascending
 * s.matches(one, env);               // true / false
 * s.withFilter('+img');              // a new one; withItem, withScope, without
 * ```
 *
 *   SCOPES  providers (only known ones, anything else is an error)
 *   ITEMS   names, masks (comma list), `*` or empty for all
 *   FILTER  +cap -cap  (capabilities from CAPS)
 *
 * `ollama/...` is checked and completed against `ollama list`.
 */
import { popen } from 'std';
import { Selector, unquoted, commaList, splitAtFilters, words as splitWords, maskRe } from '../selector.js';

const ALIAS = { image: 'img', audio: 'aud', video: 'vid', tool: 'tools' };
const FILTER = /^[+-]./;

function parseItem(word, ctx) {
  if(word === '*' || word === '') return { all: true };
  // Model names can contain slashes, colons, etc. They are not split by comma here.
  return { name: word };
}

function parseFilter(word, ctx) {
  const caps = ctx.caps ?? [];
  const tag = word.slice(1).toLowerCase().replace(/,$/, '');
  const cap = ALIAS[tag] ?? tag;
  if(!caps.includes(cap)) return { error: `${word}: not a capability (${caps.map(c => `+${c}`).join(' ')})` };
  return { op: word[0], value: cap };
}

/** @returns {string[]|null} names `ollama list` shows, null if it cannot be run */
export function ollamaModels() {
  const pipe = popen('ollama list 2>/dev/null', 'r');
  if(!pipe) return null;

  const out = pipe.readAsString();
  /* a missing or unreachable ollama: unknown, not "no models" */
  if(pipe.close() !== 0) return null;

  return ollamaNames(out);
}

/* the first column of `ollama list`, without its heading */
export const ollamaNames = out =>
  out
    .split('\n')
    .slice(1)
    .map(l => l.split(/\s+/)[0])
    .filter(Boolean);

/* `ollama list`, asked at most every 10 s: Tab and parse come in bursts */
let listed = null;
function cachedOllama() {
  if(!listed || Date.now() - listed.at > 10000) listed = { at: Date.now(), names: ollamaModels() };
  return listed.names;
}

/* `qwen3` names `qwen3:latest` */
export const ollamaPlugin = (list = cachedOllama) => ({
  list,
  has: (text, names) => names.some(n => maskRe(text).test(n) || maskRe(`${text}:latest`).test(n)),
});

export class ModelSelector extends Selector {
  static scopeNames = ctx => [...(ctx.providers ?? [])];
  static itemNames = ctx => ctx.models ?? [];
  static scope = (word, ctx) => {
    const providers = ctx.providers ?? new Set();
    if(providers.has(word) || (word === '*' && providers.size)) return word;
    if(/[*?]/.test(word) && [...providers].some(p => maskRe(word).test(p))) return word;
    return { error: `"${word}": unknown provider (${[...providers].join(', ')})` };
  };

  static item = (word, ctx) => {
    const item = parseItem(word, ctx);
    if(item.error) return item;
    return { ...item, text: word };
  };

  static itemText = (value) => value.text;

  static filters = [
    { match: FILTER.test.bind(FILTER), parse: parseFilter, words: ctx => (ctx.caps ?? []).flatMap(c => [`+${c}`, `-${c}`]), test: (one, value, env) => {
      // one is a model id (string), value is the capability
      const has = env.hasCap ?? (() => false);
      const bare = one.split('/').pop().replace(/:free$/, '');
      if(value.op === '+') return has(bare, value.value);
      return !has(bare, value.value);
    }, format: v => `${v.op}${v.value}` },
  ];

  static empty = 'all';
  static any = '*';
  static none = '*';
  static words = (text) => {
    // Split on spaces but keep quoted strings together
    return String(text ?? '').match(/~?(?:"[^"]*"|'[^']*')|\S+/g) ?? [];
  };
  static split = head => commaList(head);
  static inScope = (scope, one, env) => {
    // one is a full model ID like 'kilo/qwen3.8-27b'
    // scope is a provider like 'kilo' or 'kilo*'
    const provider = one.split('/')[0];
    return maskRe(scope).test(provider);
  };
  static itemMatches = (value, one, env) => {
    if(value.all) return true;
    // Model name matching with mask support
    const m = value.name.toLowerCase();
    const id = one.toLowerCase();
    const bare = id.split('/').pop().replace(/:free$/, '');
    if(/[*?]/.test(m)) return maskRe(m).test(id) || maskRe(m).test(bare);
    return id === m || bare === m;
  };
}

ModelSelector.register('ollama', ollamaPlugin());
