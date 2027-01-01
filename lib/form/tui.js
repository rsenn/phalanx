/* tui: a form as a colored panel, drawn and edited with terminal/form.
 *
 * ```js
 * await loadWidget();
 * const view = new FormView();
 * view.lines('/brief recon', { width: 80, rows: 12 });         // drawn rows
 * view.key('/brief', { name: 'right' }, size);                 // { line: '/brief explore' }
 * ```
 *
 * the line is the state; this holds focus, and the exact values only while
 * the line is the one it wrote (a typed space at the end is kept that way)
 */
import { decodeKeys, stringWidth } from 'terminal';
import { bgSgr, fgSgr } from '../ansi.js';
import { isToggle } from '../form.js';
import { FORM_COLORS, joinList, readForm, typeForm } from './index.js';

/* the widget of qjs-modules; null on a qjsm without it */
let widget = null;

export const loadWidget = () => import('terminal/form').then(m => (widget = m), () => null);
export const hasWidget = () => !!widget;

/* shown for a choice that the line may leave unset */
const UNSET = 'usual';

const unsettable = f => f.type === 'choice' && f.default === '' && !f.free;
const listed = v => (v ? v.split(',') : []);

/* the field as the widget takes it */
function adapt(f) {
  if(isToggle(f)) return { ...f, type: 'toggle' };
  if(f.type === 'list') return { ...f, default: listed(f.default) };
  if(unsettable(f)) return { ...f, values: [UNSET, ...f.values], default: UNSET };
  /* a default in a text field could not be cleared, so it is told instead */
  if(f.type === 'text' && f.default) return { ...f, default: '', help: `${f.help}, unset: ${f.default}` };

  return f;
}

/* rows of the widget in a bordered, colored panel, `width` columns wide.
 *
 *   string    command  picks the colors, titles the panel
 *   string[]  rows     at most width - 4 columns each, may hold SGR
 *   number    width    columns, borders included
 */
export function panel(command, rows, width) {
  const { line, back } = FORM_COLORS[command],
    inner = width - 2,
    bg = bgSgr(back),
    edge = bg + fgSgr(line),
    title = ` ${command} `;
  /* a reset inside a row would cut a hole into the background */
  const body = rows.map(r => `${edge}│\x1b[0m${bg} ${r.replace(/\x1b\[0?m/g, m => m + bg)}${' '.repeat(Math.max(0, inner - 1 - stringWidth(r)))}${edge}│\x1b[0m`);

  return [`${edge}╭─\x1b[1m${title}\x1b[22m${'─'.repeat(Math.max(0, inner - 1 - title.length))}╮\x1b[0m`, ...body, `${edge}╰${'─'.repeat(inner)}╯\x1b[0m`];
}

export class FormView {
  #state = {};
  #own = null; /* { line, values } of the last write */

  #read(line) {
    const f = readForm(line);

    if(!f) return null;

    const fields = f.fields.map(adapt),
      values = {};

    if(this.#own?.line === line) Object.assign(values, this.#own.values);
    else for(const { name, type } of f.fields) if(f.values[name]) values[name] = type === 'list' ? listed(f.values[name]) : f.values[name];

    return { command: f.command, fields, values, faults: f.faults };
  }

  /* the drawn panel, null when the line has no form; `foot` is a last dim row */
  lines(line, { width, rows }, foot = '') {
    const r = this.#read(line);

    if(!r || !widget) return null;

    const { command, fields, values, faults } = r,
      inner = width - 4,
      general = faults[''] ? [`  ! ${faults['']}`.slice(0, inner)] : [],
      last = foot ? [`\x1b[2m${foot.slice(0, inner)}\x1b[0m`] : [];
    const drawn = widget.form(fields, { ...this.#state, values }, { width: inner, rows: rows - general.length - last.length - 2, faults });

    return panel(command, [...drawn, ...general, ...last], width);
  }

  /* terminal input, up to the key that submits or cancels */
  keys(line, raw, size) {
    let r = { line };

    for(const { key } of decodeKeys(raw, true).keys) {
      r = this.key(r.line, key, size);
      if(r.action) break;
    }

    return r;
  }

  /* one key: { line } with the new line, action 'submit' or 'cancel' */
  key(line, key, { width, rows }) {
    const r = this.#read(line);

    if(!r || !widget) return { line, action: 'cancel' };

    const { values, fields, faults } = r;
    const { action, values: next, ...state } = widget.formKey(fields, { ...this.#state, values }, key, { width: width - 4, rows: rows - 3, faults });
    const f = fields.find(g => JSON.stringify(next?.[g.name]) !== JSON.stringify(values[g.name]));

    this.#state = state;
    if(!f) return { line, action };

    const value = f.type === 'list' ? joinList(next[f.name], values[f.name] ?? f.default, f.values) : next[f.name] === UNSET ? '' : (next[f.name] ?? '');
    const written = typeForm(line, f.name, value);

    /* a key the grammar cannot hold is dropped */
    if(written === line) return { line, action };

    this.#own = { line: written, values: { ...next, [f.name]: f.type === 'list' ? listed(value) : value } };
    return { line: written, action };
  }
}
