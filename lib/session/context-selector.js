/**
 * context-selector: `[ROLES/]ITEMS [filter...]`, the one reading of "which
 * messages" (doc/24_CONTEXT-SELECTION.md)
 *
 * ```js
 * const s = parseSelection('user/all since:10m ~"disk full"');
 * selectMessages(s, messages); // [3, 8]   positions in `messages`
 * formatSelection(s);          // the text again
 * selectionOfIds([2, 5, 6, 7]); // '2,5-7'
 * ```
 *
 *   ROLES   user, assistant, system, tool, tool:NAME-or-mask
 *   ITEMS   N | N-M | N- | last:N | all   (message ids, a union; with a
 *           filter it may be left out: every message)
 *   filter  +KIND -KIND since:10m until:8:00pm since:3p ~TEXT   (all must hold)
 *
 *   parseSelection returns the object, or { error }
 */
import { unquoted, commaList, splitAtFilters, signed } from '../filter-words.js';
import { maskRe } from '../gateway/designator.js';
import { describeContent } from '../content-kind.js';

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
    return parseTime(value) || /^[1-9]\d*p$/i.test(value) ? { op: time[1].toLowerCase(), value } : { error: `${word}: a time is 30s, 10m, 2h, 1d, 20:00 or 8pm, or Np (N prompts back)` };
  }

  const value = word.slice(1).toLowerCase().replace(/,$/, '');

  if(!KINDS.includes(value)) return { error: `${word}: not a kind (${KINDS.join(' ')})` };
  return { op: word[0], value };
}

/* the text of a selection as { roles, items, filters }; never "all" for an
 * empty or misread text, so that a removal cannot take more than was said.
 */
export function parseSelection(text) {
  const words = String(text ?? '').match(/(?:~|)(?:"[^"]*"|'[^']*')|\S+/g) ?? [];
  const { body, filters } = splitAtFilters(words, FILTER);
  let head = unquoted(body.join(' '));
  let roles = [];
  /* "user/since:2h": the filter starts right after the slash */
  const glued = /^([^/~"']*\/)([+~-].*|since:.*|until:.*)$/i.exec(words[0] ?? '');

  if(glued) {
    head = glued[1];
    filters.splice(0, filters.length, glued[2], ...words.slice(1));
  }
  const slash = head.indexOf('/');

  if(slash >= 0) {
    roles = commaList(head.slice(0, slash));
    head = head.slice(slash + 1);

    const bad = roles.find(r => !ROLE.test(r));
    if(bad !== undefined || !roles.length) return { error: `"${bad ?? ''}/": a role is user, assistant, system, tool or tool:NAME` };
  }

  const items = [];

  for(const word of head.split(/[\s,]+/).filter(Boolean)) {
    const item = parseItem(word);
    if(!item) return { error: `"${word}": a message is N, N-M, N-, last:N or all` };
    items.push({ ...item, text: word.replace(/#/g, '') });
  }

  /* filters alone mean every message; an empty text never does */
  if(!items.length) {
    if(!filters.length) return { error: 'no messages named (N, N-M, N-, last:N, all or a filter)' };
    items.push({ from: 0, to: Infinity, text: '' });
  }

  const parsed = [];

  for(const word of filters) {
    if(!FILTER.test(word)) return { error: `"${word}": the filters go at the end` };
    const filter = parseFilter(word);
    if(filter.error) return filter;
    parsed.push(filter);
  }

  return { roles, items, filters: parsed };
}

export function formatSelection({ roles = [], items = [], filters = [] }) {
  const named = items.map(i => i.text).filter(Boolean).join(',');
  const body = `${roles.length ? `${roles.join(',')}/` : ''}${named || (roles.length ? 'all' : '')}`;
  const rest = filters.map(f => (f.op === 'since' || f.op === 'until' ? `${f.op}:${f.value}` : f.op === '~' && /\s/.test(f.value) ? `~"${f.value}"` : `${f.op}${f.value}`));

  return [body, ...rest].filter(Boolean).join(' ');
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

const hasRole = (m, role) => {
  const [name, tool] = role.split(':');
  return m.role === name.toLowerCase() && (!tool || maskRe(tool).test(m.name ?? ''));
};

const textOf = m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''));

function hasKind(m, kind) {
  if(kind === 'tools') return m.role === 'tool' || (m.toolCalls?.length ?? 0) > 0;

  const d = describeContent(textOf(m));

  if(kind === 'json') return d.json;
  if(kind === 'markdown') return d.markdown;
  if(kind === 'files') return d.files.length > 0;
  if(kind === 'reasoning') return !!m.reasoning || d.reasoning > 0;
  if(kind === 'code') return Object.keys(d.code).some(lang => lang !== 'diff');
  return !!d.code[kind];
}

/* is `value` in `text`, any case; `*` any run and `?` one character, both
 * within one line.
 */
const found = (value, text) =>
  /[*?]/.test(value)
    ? new RegExp(value.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*?').replace(/\?/g, '.'), 'i').test(text)
    : text.toLowerCase().includes(value.toLowerCase());

/* a clock time is the last time the clock showed it */
function moment(value, now) {
  const t = parseTime(value);
  if(t.ago !== undefined) return now - t.ago;

  const d = new Date(now);
  d.setHours(t.hour, t.minute, 0, 0);
  if(d.getTime() > now) d.setDate(d.getDate() - 1);
  return d.getTime();
}

function passes(m, { op, value }, now) {
  if(op === '+') return hasKind(m, value);
  if(op === '-') return !hasKind(m, value);
  if(op === '~') return found(value, `${textOf(m)}\n${m.toolCalls ? JSON.stringify(m.toolCalls) : ''}`);

  /* a message without a time matches every time filter */
  if(m.at === undefined) return true;
  return op === 'since' ? m.at >= moment(value, now) : m.at <= moment(value, now);
}

/* a prompt somebody sent: the harness's own notes have the user role too */
const isPrompt = m => m.role === 'user' && (m.typed || !!m.request);

/* where the Nth prompt from the end is; the first one when there are fewer.
 * A list with no prompt marked counts every user message.
 */
function promptAt(messages, n) {
  let at = messages.flatMap((m, i) => (isPrompt(m) ? [i] : []));
  if(!at.length) at = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []));
  return at[Math.max(0, at.length - n)] ?? messages.length;
}

/* since:3p is from the third-last prompt on, until:3p all before it */
function inPrompts(i, { op, value }, messages) {
  const at = promptAt(messages, parseInt(value, 10));
  return op === 'since' ? i >= at : i < at;
}

/* positions in `messages` that the selection names, ascending. `last:N`
 * counts among the messages of the roles asked for.
 *
 *   object    sel       from parseSelection()
 *   object[]  messages  a message without .id is numbered by its position
 *   number    now       what since: and until: count back from
 */
export function selectMessages({ roles = [], items = [], filters = [] }, messages, { now = Date.now() } = {}) {
  const pool = messages.map((m, i) => i).filter(i => !roles.length || roles.some(r => hasRole(messages[i], r)));
  const picked = new Set();

  for(const item of items) {
    const hits = item.last ? pool.slice(-item.last) : pool.filter(i => (messages[i].id ?? i) >= item.from && (messages[i].id ?? i) <= item.to);
    for(const i of hits) picked.add(i);
  }

  const holds = (i, f) => (/^\d+p$/i.test(f.value) && (f.op === 'since' || f.op === 'until') ? inPrompts(i, f, messages) : passes(messages[i], f, now));

  return [...picked].sort((a, b) => a - b).filter(i => filters.every(f => holds(i, f)));
}
