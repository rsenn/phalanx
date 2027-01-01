/* Form: the data model of one form, shared by the terminal and the web page.
 *
 * ```js
 * const f = briefForm.read('/brief recon 4000 preload=2');
 * // f.values.source 'recon', f.values.size '4000', f.faults {}
 * briefForm.write('/brief recon 4000 preload=2', 'size', ''); // '/brief recon preload=2'
 * ```
 *
 * the command line is the state: write() touches only the words of one field.
 * a subclass (lib/form/) names the fields; one without a line grammar uses
 * only dialogFields(). no tty and no DOM here, the page imports this file
 *
 * a field:
 *
 *   name, help     label and hint
 *   type           'choice', 'text' or 'list' (several, comma separated)
 *   values         the choices
 *   free           other text is allowed beside the choices
 *   default        what an unset field means, '' for none
 *   key            the word before =, when it is not the name
 *   as             how the line writes it, for a line form:
 *
 *                    word    a bare word: one of values, or match; `first`
 *                            only right after the command
 *                    flag    the bare word `name`, there or not
 *                    key     name=value
 *                    rest    the bare words nothing else takes, joined
 *                    tail    everything from the first non-option, as typed
 *                    quoted  a word in quotes
 */
import { choice, spin, text } from './commands/spec/fields.js';
import { isCount, parseCount } from './count-arg.js';

export { choice, text, spin };

const MATCH = { count: isCount, any: () => true, rounds: v => /^(turn|rounds:[1-9]\d*)$/.test(v) };

/* words with their places; a quote keeps spaces, an open one runs to the end */
function split(line) {
  return [...line.matchAll(/(?:[^\s"']+|"[^"]*"?|'[^']*'?)+/g)].map(m => ({ raw: m[0], start: m.index, end: m.index + m[0].length }));
}

const unquote = w => w.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b);
export const keyOf = w => /^([\w-]+)=/.exec(w.raw)?.[1];


/* takeTo: the line without its to=ID word, and the ID.
 *
 *   string  line  '/brief recon to=agent-1'
 *
 *   returns  { line: '/brief recon', to: 'agent-1' }, to is null without one;
 *            a to= in quotes or in the msg: selection stays as text, in
 *            /apply any to= but the first word
 */
export function takeTo(line) {
  /* the rest of /apply is a paste: only its first word is a to= */
  if(/^\s*\/apply(\s|$)/.test(line)) {
    const first = /^(\s*\/apply)[ \t]+to=(\S*)(?=\s|$)/.exec(line);

    return first ? { line: first[1] + line.slice(first[0].length), to: first[2] } : { line, to: null };
  }

  const end = /\smsg:/i.exec(line)?.index ?? line.length;
  let to = null;
  const head = line.slice(0, end).replace(/(\s)(?:(["'])[^]*?\2(?=\s|$)|to=(\S*)(?=\s|$))/g, (m, space, quote, id) => {
    if(quote) return m;
    to = id;
    return '';
  });

  return { line: head + line.slice(end), to };
}

/* a field that is only on or off is shown as a tick-box */
export const isToggle = f => f.type === 'choice' && !f.free && f.values.length === 2 && f.values.includes('on') && f.values.includes('off');

/* does the field's condition hold for these values */
export function active({ when }, value) {
  if(!when) return true;

  const v = value(when.field);

  return 'in' in when ? when.in.includes(v) : 'equals' in when ? v === when.equals : 'not' in when ? v !== when.not : v.startsWith(when.startsWith);
}

/* is this bare word the field's value */
function takes(f, raw) {
  if(f.as === 'flag') return raw === f.name;

  return f.as === 'word' && raw !== f.default && (f.match ? MATCH[f.match](raw) : f.values.includes(raw));
}

const span = (w, value, to = w) => ({ from: w.start, to: to.end, value });
const keyed = (fields, k) => fields.find(f => k && (f.alias === k || ((f.key ?? f.name) === k && f.as !== 'word' && f.as !== 'flag')));
export const keyedSpan = w => ({ ...span(w, unquote(w.raw.slice(keyOf(w).length + 1))), key: keyOf(w) });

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

const put = (line, pos, word) => `${line.slice(0, pos).replace(/\s+$/, '')} ${word}${line.slice(pos).replace(/^(?=\S)/, ' ')}`;

/* the words that set a field to a value; key keeps a name=value spelling */
function spell(f, value, key) {
  if(f.as === 'tail') return value;
  if(f.as === 'flag') return f.name;
  if(f.as === 'quoted') return value.includes('"') ? `'${value}'` : `"${value}"`;
  if(!key && f.as !== 'key') return quoted(value);

  return `${key ?? f.key ?? f.name}=${quoted(value)}`;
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

/* a list after a change, as the line takes it; 'none' stands alone.
 * nothing ticked must say 'none' where the field has it: no word at all
 * would mean the default, which grants things */
export function joinList(now, before, values) {
  if(now.includes('none') && !before.includes('none')) return 'none';

  const rest = now.filter(v => v !== 'none').join(',');

  return !rest && values.includes('none') ? 'none' : rest;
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

export class Form {
  /* command  '/brief'; fields  in the order of the words in a line
   * once     fields about this one run, never remembered
   * actions  first words that make the line an action, not a form
   * colors   { line, back } of its panel
   * asked    fields the question dialog lists, all by default */
  constructor({ command, fields = [], once = [], actions = [], colors, asked }) {
    Object.assign(this, { command, fields, once, actions, colors });
    this.asked = asked ?? fields.map(f => f.name);
  }

  field(name) {
    return this.fields.find(f => f.name === name);
  }

  /* the command and its words, null when the line is not this form's */
  parse(line) {
    const [head, ...words] = split(line);

    if(!head || head.start !== 0 || head.raw !== this.command || this.actions.includes(words[0]?.raw)) return null;

    return { command: this.command, head, words, fields: this.fields, at: locate(this.fields, words, line) };
  }

  /* name -> fault text of a parsed line, '' is general */
  faults() {
    return {};
  }

  /* what the form of a command line shows, null when it has none; a value is
     '' when the line does not set it */
  read(line) {
    const p = this.parse(line);

    if(!p) return null;

    const values = Object.fromEntries(p.fields.map(f => [f.name, p.at[f.name]?.value ?? '']));

    return { command: p.command, fields: p.fields, values, faults: this.faults(p, line) };
  }

  /* the line with one field set, '' or the default removes it; the old line
     when it has no form or no such field */
  write(line, name, value) {
    const p = this.parse(line),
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
      const q = this.parse(out);

      out = put(out, place(q, f, out), word);
    }

    /* a bare word now read as something else is spelled out: 'from max-chars=900' */
    for(const g of p.fields) {
      const want = gone.includes(g) ? '' : now(g.name),
        got = this.parse(out).at[g.name];

      if(g.alias && want && got?.value !== want && MATCH[g.match](want)) {
        const bare = split(out).find(w => w.raw === want);

        if(bare) out = edit(out, [{ at: span(bare, want), word: spell(g, want, g.alias) }]);
      }
    }

    return out;
  }

  /* the line to remember as the last values of its command */
  kept(line) {
    return this.once.reduce((l, n) => this.write(l, n, ''), takeTo(line).line);
  }

  /* the fields as optionDialog() asks them (lib/form/dialog.js) */
  dialogFields(values = {}) {
    return this.asked.map(name => {
      const f = this.field(name),
        typed = f.type === 'text';

      return {
        name,
        help: f.help,
        values: typed ? undefined : f.values,
        toggle: isToggle(f),
        list: f.type === 'list',
        free: !!f.free,
        value: values[name] ?? (typed ? '' : f.default),
        reset: f.type === 'choice' && f.default === '' && !f.free ? 'as usual' : undefined,
        check: f.match === 'count' ? v => (isCount(v) ? '' : `${JSON.stringify(v)} is not a number`) : undefined,
      };
    });
  }
}

/* '/brief' -> its words; 'a b' needs quotes in a line */
export const quoted = v => (/[\s"']/.test(v) ? (v.includes('"') ? `'${v}'` : `"${v}"`) : v);
