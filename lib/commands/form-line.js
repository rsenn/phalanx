/* form-line: a command line as form values, and back.
 *
 * ```js
 * const f = readForm('/brief recon 4000 preload=2');
 * // f.values.source 'recon', f.values.size '4000', f.faults {}
 * writeForm('/brief recon 4000 preload=2', 'size', ''); // '/brief recon preload=2'
 * ```
 *
 * the line is the state: writeForm() touches only the words of one field
 */
import { CONTEXT_LINES, MODES, PRELOAD, SECTIONS, parseBrief } from '../project/brief-spec.js';
import { BRIDGES, OPTIONS, optionFault } from '../planner/agent-options.js';
import { DEFAULT_INCLUDE, INCLUDE, REVIEW_OPTIONS, reviewFault } from '../planner/review-options.js';
import { isCount, parseCount } from '../count-arg.js';

/* /brief show|save|copy and /agent list|show|say|close are actions, not forms */
const SOURCES = MODES.filter(m => m !== 'show' && m !== 'save');
const SUBCOMMANDS = ['list', 'show', 'say', 'close', 'monitor', 'replay', 'delete'];
const AGENT_OPTIONS = ['chat', 'mode', 'may', 'turns', 'max-chars', 'monitor', 'monitor-replies', 'monitor-tools'];
const MONITORING = { field: 'monitor', equals: 'on' };
const BRIDGE = { field: 'model', startsWith: 'bridge:' };
const NOT_FROM = { field: 'source', not: 'from' };

/* a field and how the line writes it, `as`:
 *
 *   word  a bare word: one of values, or match; `first` only right after the command
 *   flag  the bare word `name`, there or not
 *   key   name=value
 *   rest  the bare words nothing else takes, joined
 *   tail    everything from the first word that is no option, as typed
 *   quoted  a word in quotes
 */
const choice = (as, name, values, def, help) => ({ name, as, type: 'choice', values, default: def, help });
const text = (as, name, help, def = '') => ({ name, as, type: 'text', default: def, help });

/* how a count steps: by `step` within `min`..`max`, from `start` when the line
 * and the field have no value */
const spin = (step, min, start, max = Number.MAX_SAFE_INTEGER) => ({ step, min, start, max });
const AGENT_SPIN = { turns: spin(5, 1, 40, 999), 'max-chars': spin(1000, 100, 20000, 9999999) };

const agentField = o => ({
  spin: AGENT_SPIN[o.name],
  name: o.name,
  as: 'key',
  type: o.list ? 'list' : o.values ? 'choice' : 'text',
  values: o.values,
  free: !!o.test && !!o.values,
  default: o.def ?? '',
  help: o.help,
  when: o.bridge ? BRIDGE : o.name.startsWith('monitor-') ? MONITORING : undefined,
});

/* the order is the order of the words in a line */
const reviewField = name => {
  const o = REVIEW_OPTIONS.find(o => o.name === name);

  return { name, as: 'key', help: o.help };
};

const FIELDS = {
  '/brief': [
    { ...choice('word', 'source', ['default', ...SOURCES], 'default', 'default explores, then recons'), first: true },
    { ...text('rest', 'file', 'the doc file to follow'), when: { field: 'source', equals: 'from' } },
    { ...text('word', 'size', 'characters, e.g. 6000 or 6k'), match: 'count', alias: 'max-chars', spin: spin(1000, 1000, 6000) },
    { ...choice('flag', 'refresh', ['on', 'off'], 'off', 'build again'), when: NOT_FROM },
    { ...text('quoted', 'focus', 'what the brief is about'), when: NOT_FROM },
    choice('key', 'state', ['on', 'off'], '', 'open tasks section'),
    { name: 'only', as: 'key', type: 'list', values: SECTIONS, default: '', help: 'sections to write' },
    { ...text('key', 'preload', 'files read ahead'), spin: spin(1, 0, PRELOAD) },
    { ...text('key', 'ctx', 'context lines around a match'), spin: spin(1, 0, CONTEXT_LINES) },
    text('key', 'model', 'local model for this run'),
  ],
  '/handoff': [
    choice('key', 'local', ['on', 'off'], 'off', 'the local summarizer writes it'),
    { ...text('key', 'model', 'local model for this run, implies local'), match: 'any' },
    { ...text('key', 'size', 'characters', '24000'), match: 'count', spin: spin(1000, 1000, 24000) },
    choice('key', 'replace', ['on', 'off'], 'off', 'swap the conversation for it'),
    text('tail', 'text', 'what to keep, told to the reader'),
  ],
  '/agent': [
    { ...choice('word', 'model', BRIDGES, '', 'MODEL or bridge:SITE'), free: true, first: true, match: 'any' },
    ...AGENT_OPTIONS.map(n => agentField(OPTIONS.find(o => o.name === n))),
  ],
  '/review': [
    { ...choice('word', 'reviewer', ['agent-1', ...BRIDGES], '', 'open planner ID, MODEL or bridge:SITE'), free: true, first: true, match: 'any' },
    { ...reviewField('history'), type: 'choice', values: ['all', 'none', '3', '10'], free: true, default: 'all' },
    { ...reviewField('include'), type: 'list', values: [...INCLUDE, 'none'], default: DEFAULT_INCLUDE.join(',') },
    { ...reviewField('files'), type: 'choice', values: ['session', 'all'], default: 'session' },
    text('rest', 'paths', 'only these files or directories'),
    { ...reviewField('note'), type: 'text', default: '' },
    /* no default: unset leaves the planner as it was opened */
    choice('key', 'mode', ['manual', 'auto'], '', 'ask before sending and committing'),
    { ...text('key', 'max-chars', 'size of one message'), spin: spin(1000, 100, 20000, 9999999) },
  ],
};

export const FORM_COMMANDS = Object.keys(FIELDS);

/* the colors of each command's form panel, in the terminal and on the page */
export const FORM_COLORS = {
  '/brief': { line: '#2dd4bf', back: '#0d2826' },
  '/handoff': { line: '#a78bfa', back: '#1f1838' },
  '/agent': { line: '#fbbf24', back: '#2c220c' },
  '/review': { line: '#f472b6', back: '#2e1222' },
};

/* words with their places; a quote keeps spaces, an open one runs to the end */
function split(line) {
  return [...line.matchAll(/(?:[^\s"']+|"[^"]*"?|'[^']*'?)+/g)].map(m => ({ raw: m[0], start: m.index, end: m.index + m[0].length }));
}

const unquote = w => w.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b);
const quoted = v => (/[\s"']/.test(v) ? (v.includes('"') ? `'${v}'` : `"${v}"`) : v);
const keyOf = w => /^([\w-]+)=/.exec(w.raw)?.[1];

const MATCH = { count: isCount, any: () => true };

/* takeTo: the line without its to=ID word, and the ID.
 *
 *   string  line  '/brief recon to=agent-1'
 *
 *   returns  { line: '/brief recon', to: 'agent-1' }, to is null without one;
 *            a to= in quotes or in the msg: selection stays as text
 */
export function takeTo(line) {
  const end = /\smsg:/i.exec(line)?.index ?? line.length;
  let to = null;
  const head = line.slice(0, end).replace(/(\s)(?:(["'])[^]*?\2(?=\s|$)|to=(\S*)(?=\s|$))/g, (m, space, quote, id) => {
    if(quote) return m;
    to = id;
    return '';
  });

  return { line: head + line.slice(end), to };
}

/* does the field's condition hold for these values */
function active({ when }, value) {
  if(!when) return true;

  const v = value(when.field);

  return 'equals' in when ? v === when.equals : 'not' in when ? v !== when.not : v.startsWith(when.startsWith);
}

/* is this bare word the field's value */
function takes(f, raw) {
  if(f.as === 'flag') return raw === f.name;

  return f.as === 'word' && raw !== f.default && (f.match ? MATCH[f.match](raw) : f.values.includes(raw));
}

const span = (w, value, to = w) => ({ from: w.start, to: to.end, value });
const keyed = (fields, k) => fields.find(f => k && (f.alias === k || (f.name === k && f.as !== 'word' && f.as !== 'flag')));
const keyedSpan = w => ({ ...span(w, unquote(w.raw.slice(keyOf(w).length + 1))), key: keyOf(w) });

/* name -> { from, to, value, key }: where the line holds each field */
function locate(fields, words, line) {
  const at = {},
    plain = [],
    tail = fields.find(f => f.as === 'tail');

  for(const w of words) {
    /* to=ID is no field and no part of a tail text */
    if(keyOf(w) === 'to' && !at[tail?.name]) continue;

    const f = keyed(fields, keyOf(w));

    /* before a tail only a well formed option is one, the text may hold anything */
    if(tail) {
      const v = f && keyedSpan(w).value;

      if(!f || !(f.values?.includes(v) || MATCH[f.match]?.(v))) {
        at[tail.name] = { from: w.start, to: line.length, value: line.slice(w.start).trimEnd() };
        break;
      }
    }
    if(f) at[f.name] = keyedSpan(w);
    else if(!keyOf(w)) plain.push(w);
  }

  const value = n => at[n]?.value ?? '';
  const claim = (f, w) => (at[f.name] = span(w, f.as === 'flag' ? 'on' : unquote(w.raw)));

  for(const f of fields) if(f.first && plain[0] && takes(f, plain[0].raw)) claim(f, plain.shift());

  const quote = fields.find(f => f.as === 'quoted' && active(f, value)),
    i = quote ? plain.findIndex(w => /^["']/.test(w.raw)) : -1;

  if(i >= 0) claim(quote, ...plain.splice(i, 1));

  const others = fields.filter(f => !f.first && active(f, value)),
    rest = others.find(f => f.as === 'rest');

  if(!rest) {
    for(const w of plain) for(const f of others) if(takes(f, w.raw)) claim(f, w);
    return at;
  }

  /* the rest keeps at least one word, a word field may take the last one */
  for(const f of others) if(plain.length > 1 && takes(f, plain[plain.length - 1].raw)) claim(f, plain.pop());
  if(plain.length) at[rest.name] = span(plain[0], unquote(plain.map(w => w.raw).join(' ')), plain[plain.length - 1]);

  return at;
}

/* the command and its words, null when the line has no form */
function parts(line) {
  const [head, ...words] = split(line),
    command = head?.raw;

  if(!command || head.start !== 0 || !Object.hasOwn(FIELDS, command)) return null;

  const first = words[0]?.raw;

  if((command === '/brief' && (first === 'show' || first === 'save' || first === 'copy' || first === '?')) || (command === '/agent' && SUBCOMMANDS.includes(first))) return null;

  return { command, head, words, fields: FIELDS[command], at: locate(FIELDS[command], words, line) };
}

function faultsOf({ command, words, at }, line) {
  const faults = {};

  if(command === '/brief') {
    const error = words.length ? parseBrief(takeTo(line).line.slice(command.length)).error : undefined;

    if(error) faults[at.source?.value === 'from' && !at.file ? 'file' : ''] = error;
  } else if(command === '/handoff') {
    if(/^(size|local|replace|model)=/.test(at.text?.value ?? '')) faults[at.text.value.split('=')[0]] = `not a value: ${at.text.value.split(/\s/)[0]}`;
  } else if(command === '/review') {
    for(const w of words) {
      const k = keyOf(w),
        fault = k ? reviewFault(k, keyedSpan(w).value) : '';

      if(fault) faults[FIELDS[command].some(f => f.name === k) ? k : ''] = fault;
    }
  } else {
    for(const w of words.slice(at.model ? 1 : 0)) {
      const k = keyOf(w);

      /* role=, feed= and other options have no field: the value is the word's,
         and their fault is a general one */
      const fault = !k ? `${JSON.stringify(w.raw)} is not name=value` : optionFault(k, keyedSpan(w).value) || (OPTIONS.find(o => o.name === k).bridge && !at.model?.value.startsWith('bridge:') ? `${k}= is for bridge:SITE models` : '');

      if(fault) faults[AGENT_OPTIONS.includes(k) ? k : ''] = fault;
    }
  }

  return faults;
}

/* readForm: what the form of a command line shows.
 *
 *   string  line  the whole line, '/brief recon'
 *
 *   returns  { command, fields, values, faults } or null when it has no form;
 *            a value is '' when the line does not set it, faults[''] is general
 */
export function readForm(line) {
  const p = parts(line);

  if(!p) return null;

  const values = Object.fromEntries(p.fields.map(f => [f.name, p.at[f.name]?.value ?? '']));

  return { command: p.command, fields: p.fields, values, faults: faultsOf(p, line) };
}

const put = (line, pos, word) => `${line.slice(0, pos).replace(/\s+$/, '')} ${word}${line.slice(pos).replace(/^(?=\S)/, ' ')}`;

/* the words that set a field to a value; key keeps a name=value spelling */
function spell(f, value, key) {
  if(f.as === 'tail') return value;
  if(f.as === 'flag') return f.name;
  if(f.as === 'quoted') return value.includes('"') ? `'${value}'` : `"${value}"`;
  if(!key && f.as !== 'key') return quoted(value);

  return `${key ?? f.name}=${quoted(value)}`;
}

/* where the grammar wants a word that the line does not have yet */
function place({ head, fields, at }, f, line) {
  if(f.first) return head.end;
  if(f.as === 'word' || f.as === 'rest') {
    const before = fields.slice(0, fields.indexOf(f)).filter(g => at[g.name] && (g.as === 'word' || g.as === 'rest'));

    return Math.max(head.end, ...before.map(g => at[g.name].to));
  }

  const tail = fields.find(g => g.as === 'tail');

  return f !== tail && tail && at[tail.name] ? at[tail.name].from : line.trimEnd().length;
}

/* replace or remove the spans, last first so the earlier places hold */
function edit(line, edits) {
  for(const { at, word } of edits.sort((a, b) => b.at.from - a.at.from)) {
    if(word !== undefined) line = line.slice(0, at.from) + word + line.slice(at.to);
    else line = line.slice(0, at.from).replace(/\s+$/, '') + line.slice(at.to);
  }

  return line;
}

/* writeForm: the line with one field set; '' or the default removes it.
 *
 *   returns  the new line, the old one when it has no form or no such field
 */
export function writeForm(line, name, value) {
  const p = parts(line),
    f = p?.fields.find(g => g.name === name);

  if(!f) return line;

  const old = p.at[name],
    next = value === f.default ? '' : value,
    now = n => (n === name ? next : (p.at[n]?.value ?? ''));

  /* words whose field no longer applies go with the change */
  const gone = p.fields.filter(g => g !== f && p.at[g.name] && !active(g, now));
  const edits = gone.map(g => ({ at: p.at[g.name] }));
  const word = next === '' ? undefined : spell(f, next, old?.key);

  if(old) edits.push({ at: old, word });

  let out = edit(line, edits);

  if(!old && word !== undefined) {
    const q = parts(out);

    out = put(out, place(q, f, out), word);
  }

  /* a bare word now read as something else is spelled out: 'from max-chars=900' */
  for(const g of p.fields) {
    const want = gone.includes(g) ? '' : now(g.name),
      got = parts(out).at[g.name];

    if(g.alias && want && got?.value !== want && MATCH[g.match](want)) {
      const bare = split(out).find(w => w.raw === want);

      if(bare) out = edit(out, [{ at: span(bare, want), word: spell(g, want, g.alias) }]);
    }
  }

  return out;
}

/* a list after a change, as the line takes it; 'none' stands alone.
 * nothing ticked must say 'none' where the field has it: no word at all
 * would mean the default, which grants things */
export function joinList(now, before, values) {
  if(now.includes('none') && !before.includes('none')) return 'none';

  const rest = now.filter(v => v !== 'none').join(',');

  return !rest && values.includes('none') ? 'none' : rest;
}

/* fields that are about this one run, never remembered */
const ONCE = { '/brief': ['file', 'focus', 'model'], '/handoff': ['model', 'replace', 'text'], '/agent': [], '/review': ['paths', 'note'] };

/* the line to remember as the last values of its command */
export const keptLine = line => ONCE[parts(line).command].reduce((l, n) => writeForm(l, n, ''), takeTo(line).line);

/* writeForm for a value being typed: the old line when the grammar cannot
 * hold it, such as a letter in a bare size */
export function typeForm(line, name, value) {
  const written = writeForm(line, name, value),
    form = readForm(written),
    fallback = form?.fields.find(f => f.name === name)?.default,
    want = value.trim();

  return want && want !== fallback && form?.values[name]?.trim() !== want ? line : written;
}

/* stepValue: a count field's value one step up or down.
 *
 *   object  field  a field with `spin`
 *   string  value  what it holds, '' for unset
 *   number  dir    1 or -1
 *
 *   returns  the new value, '6k' stepping to '7k'; the old one when no count
 */
export function stepValue({ spin, default: def }, value, dir) {
  const text = value.trim() || def || '';

  if(!text) return String(spin.start);

  const n = parseCount(text);

  if(Number.isNaN(n)) return value;

  const unit = /[km]$/i.exec(text)?.[0] ?? '',
    size = unit ? parseCount(`1${unit}`) : 1,
    next = n + dir * (unit ? size : spin.step);

  /* a value already outside the range is not pulled the wrong way */
  if(dir < 0 && next < spin.min) return String(Math.min(n, spin.min));
  if(dir > 0 && next > spin.max) return String(Math.max(n, spin.max));

  return unit && next % size === 0 ? `${next / size}${unit}` : String(next);
}
