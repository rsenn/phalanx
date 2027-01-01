/**
 * MessageSelector: `[ROLES/]ITEMS [FILTER ...]`, the one reading of "which
 * messages" (doc/24_CONTEXT-SELECTION.md, doc/25_SELECTORS.md step 2)
 *
 * ```js
 * const s = MessageSelector.parse('user/last:3 -code', ctx);
 * s.toString();                      // 'user/last:3 -code'
 * s.select(messages, env);           // [4, 9]   positions, ascending
 * s.matches(one, env);               // true / false
 * s.withFilter('~disk');             // a new one; withItem, withScope, without
 * ```
 *
 *   ROLES   user, assistant, system, tool, tool:NAME-or-mask
 *   ITEMS   N | N-M | N- | last:N | all   (message ids, a union; with a
 *           filter it may be left out: every message)
 *   FILTER  +KIND -KIND since: until: ~TEXT   (all must hold)
 */
import { Selector, unquoted, commaList, splitAtFilters, words as splitWords, maskRe, textMatcher } from '../selector.js';

const ROLE = /^(user|assistant|system|tool(:[\w.*?-]+)?)$/i;
const FILTER = /^([+-].|since:|until:|~)/i;
const LANGS = ['js', 'ts', 'c', 'cpp', 'python', 'shell'];
export const KINDS = ['code', 'diff', 'json', 'markdown', 'files', 'tools', 'reasoning', ...LANGS];
const UNIT = { s: 1000, m: 60000, h: 3600000, d: 86400000 };

/* completion of one filter word of a selection, `msg:` in front or not.
 *
 *   selectionCandidates('-di');    // ['-diff']
 *   selectionCandidates('msg:si'); // ['msg:since:10m', ...]
 *
 *   returns  words, [] when `word` starts no filter
 */
export function selectionCandidates(word) {
  const head = word.startsWith('msg:') ? 'msg:' : '';
  const rest = word.slice(head.length);
  const times = /^[su]/.test(rest) ? ['since:', 'until:'].flatMap(op => ['10m', '1h', '1d', '1p', '2p'].map(t => op + t)) : [];

  return [...signed(KINDS, rest), ...times.filter(t => t.startsWith(rest))].map(w => head + w);
}

/* signed filter names: +kind, -kind */
const signed = (names, word) => (/^[+-]/.test(word) ? names.map(n => word[0] + n).filter(w => w.startsWith(word)) : []);

/* "10m" as { ago: ms }; "20:00", "8:00pm" or "8pm" as { hour, minute };
 * null if neither.
 */
function parseTime(value) {
  let m;
  if((m = /^(\d+)([smhd])$/i.exec(value))) return { ago: +m[1] * UNIT[m[2].toLowerCase()] };
  if(!(m = /^(\d{1,2})(?::([0-5]\d))?([ap]m)?$/i.exec(value)) || (m[2] === undefined && !m[3])) return null;

  const half = m[3]?.toLowerCase();
  let hour = +m[1];

  if(half ? hour < 1 || hour > 12 : hour > 23) return null;
  if(half) hour = (hour % 12) + (half === 'pm' ? 12 : 0);

  return { hour, minute: +(m[2] ?? 0) };
}

function parseItem(word) {
  let m;
  if(/^all$/i.test(word)) return { from: 0, to: Infinity };
  if((m = /^last:(\d+)$/i.exec(word))) return +m[1] > 0 ? { last: +m[1] } : null;
  if(!(m = /^#?(\d+)(-(?:#?(\d+))?)?$/.exec(word))) return null;

  const from = +m[1],
    to = m[2] === undefined ? from : m[3] === undefined ? Infinity : +m[3];

  return from <= to ? { from, to } : null;
}

function parseFilter(word) {
  if(word[0] === '~') {
    const text = unquoted(word.slice(1));
    return text ? { op: '~', value: text } : { error: '~: no text to search for' };
  }

  const time = /^(since|until):(.*)$/i.exec(word);

  if(time) {
    const value = time[2];
    return parseTime(value) || /^[1-9]\d*p$/i.test(value) ? { op: time[1].toLowerCase(), value: time[2] } : { error: `${word}: a time is 30s, 10m, 2h, 1d, 20:00 or 8pm, or Np (N prompts back)` };
  }

  const value = word.slice(1).toLowerCase().replace(/,$/, '');

  if(!KINDS.includes(value)) return { error: `${word}: not a kind (${KINDS.join(' ')})` };
  return { op: word[0], value };
}

/* a clock time is the last time the clock showed it */
function moment(value, now) {
  const t = parseTime(value);
  if(t.ago !== undefined) return now - t.ago;

  const d = new Date(now);
  d.setHours(t.hour, t.minute, 0, 0);
  if(d.getTime() > now) d.setDate(d.getDate() - 1);
  return d.getTime();
}

function hasRole(m, role) {
  const [name, tool] = role.split(':');
  return m.role === name.toLowerCase() && (!tool || maskRe(tool).test(m.name ?? ''));
}

function textOf(m) {
  return typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
}

/* describe content is in content-kind.js; import it here to avoid cycle */
import { describeContent } from '../content-kind.js';
import { isToolMessage, isUser, reasoningOf } from '../data/message.js';

function hasKind(m, kind) {
  if(kind === 'tools') return isToolMessage(m);

  const d = describeContent(textOf(m));

  if(kind === 'json') return d.json;
  if(kind === 'markdown') return d.markdown;
  if(kind === 'files') return d.files.length > 0;
  if(kind === 'reasoning') return !!reasoningOf(m) || d.reasoning > 0;
  if(kind === 'code') return Object.keys(d.code).some(lang => lang !== 'diff');
  return !!d.code[kind];
}

const isPrompt = m => isUser(m) && (m.typed || !!m.request);

function promptAt(messages, n) {
  let at = messages.flatMap((m, i) => (isPrompt(m) ? [i] : []));
  if(!at.length) at = messages.flatMap((m, i) => (isUser(m) ? [i] : []));
  return at[Math.max(0, at.length - n)] ?? messages.length;
}

function inPrompts(i, { op, value }, messages) {
  const at = promptAt(messages, parseInt(value, 10));
  return op === 'since' ? i >= at : i < at;
}

function passes(m, { op, value }, now) {
  if(op === '+') return hasKind(m, value);
  if(op === '-') return !hasKind(m, value);
  if(op === '~') return textMatcher(value)(`${textOf(m)}\n${m.toolCalls ? JSON.stringify(m.toolCalls) : ''}`);

  if(m.at === undefined) return true;
  return op === 'since' ? m.at >= moment(value, now) : m.at <= moment(value, now);
}

export class MessageSelector extends Selector {
  static scope = (word, ctx) => (ROLE.test(word) ? word.toLowerCase() : { error: `"${word}": a role is user, assistant, system, tool or tool:NAME` });

  static item = (word, ctx) => {
    const item = parseItem(word);
    if(!item) return { error: `"${word}": a message is N, N-M, N-, last:N or all` };
    return { ...item, text: word.replace(/#/g, '') };
  };

  static itemText = (value) => value.text;

  static filters = [
    { match: w => w[0] === '~', parse: parseFilter, test: (one, value, env, i, list) => textMatcher(value.value)(`${textOf(one)}\n${one.toolCalls ? JSON.stringify(one.toolCalls) : ''}`), format: v => v.op === '~' && /\s/.test(v.value) ? `~"${v.value}"` : `${v.op}${v.value}` },
    { match: w => /^since:/i.test(w), parse: parseFilter, test: (one, value, env, i, list) => /^\d+p$/i.test(value.value) ? inPrompts(i, value, list) : passes(one, { op: 'since', value: value.value }, env.now), format: v => `since:${v.value}` },
    { match: w => /^until:/i.test(w), parse: parseFilter, test: (one, value, env, i, list) => /^\d+p$/i.test(value.value) ? inPrompts(i, value, list) : passes(one, { op: 'until', value: value.value }, env.now), format: v => `until:${v.value}` },
    { match: w => /^[+-]/.test(w) && !/^\+?\d/.test(w), parse: parseFilter, test: (one, value, env, i, list) => passes(one, { op: value.op, value: value.value }, env.now), format: v => `${v.op}${v.value}` },
  ];

  static empty = 'error';
  static emptyError = 'no messages named (N, N-M, N-, last:N, all or a filter)';
  static any = 'all';
  static none = '';
  static words = splitWords;

  static split = head => head.split(/[\s,]+/).filter(Boolean);

  static inScope = (scope, one, env) => hasRole(one, scope);

  static itemMatches = (value, one, env) => {
    const id = one.id ?? env.i;
    if(value.last !== undefined) return false; // handled by pick
    return id >= value.from && id <= value.to;
  };

  static pick = (value, pool, list, env) => {
    if(value.last !== undefined) return pool.slice(-value.last);
    if(value.all) return pool;
    return pool.filter(i => {
      const m = list[i];
      const id = m.id ?? i;
      return id >= value.from && id <= value.to;
    });
  };
}

/* ids as items with runs condensed: [2,5,6,7] -> "2,5-7" */
export function selectionOfIds(ids) {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  const out = [];

  for(let i = 0, j; i < sorted.length; i = j) {
    for(j = i + 1; j < sorted.length && sorted[j] === sorted[j - 1] + 1; j++);
    out.push(j - i > 2 ? `${sorted[i]}-${sorted[j - 1]}` : sorted.slice(i, j).join(','));
  }

  return out.join(',');
}

/* Compatibility exports for old importers */
export function parseSelection(text) {
  const result = MessageSelector.parse(text);
  if(result.error) return { error: result.error };
  return {
    roles: result.scopes,
    items: result.items.map(i => i.value),
    filters: result.filters.map(f => ({ op: f.value.op, value: f.value.value }))
  };
}

export function formatSelection({ roles = [], items = [], filters = [] }) {
  const front = roles.length ? `${roles.join(',')}/` : '';
  const named = items.map(i => i.text).filter(Boolean).join(',');
  const body = front + (named || (front ? 'all' : ''));
  const rest = filters.map(f => {
    if(f.op === '~' && /\s/.test(f.value)) return `~"${f.value}"`;
    if(f.op === 'since' || f.op === 'until') return `${f.op}:${f.value}`;
    return `${f.op}${f.value}`;
  });
  const sel = MessageSelector.parse(`${body} ${rest.join(' ')}`.trim());
  if(sel.error) return '';
  return sel.toString();
}

export function selectMessages({ roles = [], items = [], filters = [] }, messages, { now = Date.now() } = {}) {
  const front = roles.length ? `${roles.join(',')}/` : '';
  const named = items.map(i => i.text).filter(Boolean).join(',');
  const body = front + (named || (front ? 'all' : ''));
  const rest = filters.map(f => {
    if(f.op === '~' && /\s/.test(f.value)) return `~"${f.value}"`;
    if(f.op === 'since' || f.op === 'until') return `${f.op}:${f.value}`;
    return `${f.op}${f.value}`;
  });
  const text = `${body} ${rest.join(' ')}`.trim();
  const sel = MessageSelector.parse(text);
  if(sel.error) return [];
  return sel.select(messages, { now });
}