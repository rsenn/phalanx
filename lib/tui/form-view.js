/* form-view: the form of a command line, drawn and edited with terminal/form.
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
import { FORM_COLORS, joinList, readForm, typeForm } from '../commands/form-line.js';
import { dialogsOn } from '../config.js';
import { helpRows } from './help-pane.js';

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

const UP_DOWN = new Set(['\x1b[A', '\x1bOA', '\x1b[B', '\x1bOB']);

/* a command line with a form is one line: 'a\n  b' -> 'a b' */
const oneLine = s => s.replace(/[ \t]*[\r\n]\s*/g, ' ');

/* FormDock: the command forms of a REPL, modal and under the typed line.
 *
 * ```js
 * const forms = new FormDock(repl, { tuiOn, dialog, secret, marked, clear, base });
 * const line = await forms.open('/brief'); // null on cancel
 * ```
 *
 *   object    host    the REPL: cmd, cursorPos, tui, render, handleKey,
 *                     history, historyIndex, readlineCallback, searchCb
 *   function  tuiOn   true while the TUI is in use
 *   function  dialog  true while a dialog is open
 *   function  secret  true while a secret is typed
 *   function  marked  the completion the help pane marks
 *   function  clear   empties the typed line
 *   function  base    the line editor's own handling of a key
 */
export class FormDock {
  #form = null; /* the modal one: { view, line, done } */
  #docked = new FormView();
  #focus = false; /* keys go to the form under the line */
  /* bare commands that came from the web, and lines the docked form runs */
  #fromRemote = new Set();
  #runAsIs = new Set();
  #host;
  #is;

  constructor(host, callbacks) {
    this.#host = host;
    this.#is = callbacks;
  }

  get modal() {
    return !!this.#form;
  }

  get focused() {
    return this.#focus;
  }

  focus() {
    this.#focus = true;
  }

  blur() {
    this.#focus = false;
  }

  /* the next open() of this bare command shows no form */
  fromRemote(command) {
    this.#fromRemote.add(command);
  }

  /**
   * the form of a command in the input rows. resolves with the line to run,
   * null on cancel, undefined when there is no form to show here.
   * command is the bare command, line what the form starts with
   */
  open(command, line = command) {
    if(this.#runAsIs.delete(command)) return Promise.resolve(command);
    if(this.#fromRemote.delete(command) || !this.#is.tuiOn() || !hasWidget() || this.#form) return Promise.resolve(undefined);

    return new Promise(done => {
      this.#form = { view: new FormView(), line: oneLine(line), done };
      this.draw();
    });
  }

  size() {
    const { tui } = this.#host;

    return { width: (tui.cols ?? 80) - 1, rows: Math.max(8, Math.floor(tui.rows / 2) - 2) };
  }

  draw() {
    const { view, line } = this.#form;

    this.#host.tui.drawInput([`\x1b[1;33m? ${line}\x1b[0m`, ...(view.lines(line, this.size(), '↑↓ field · ←→ space change · Enter run · Esc cancel') ?? [])]);
  }

  close(result) {
    const { done } = this.#form;

    this.#form = null;
    this.#host.tui.showCursor();
    this.#host.render();
    done(result);
  }

  /* a key while the modal form is open */
  keys(raw) {
    if(raw === '\x03' || raw === '\x1b' || raw === '\x1b\x1b') {
      this.#is.clear();
      return this.close(null);
    }

    const { line, action } = this.#form.view.keys(this.#form.line, raw, this.size());

    this.#form.line = line;
    if(action) return this.close(action === 'submit' ? line : null);
    this.draw();
  }

  /* the form under the typed line, or the help pane above it while dialogs
     are off; none until a command and a blank are there */
  rows() {
    const { cmd, tui } = this.#host;

    if(this.#is.dialog() || this.#is.secret() || !(this.#focus || /^\/\S+\s/.test(cmd))) return [];

    if(!dialogsOn()) return (this.#focus = false), helpRows(cmd, { width: this.size().width, rows: Math.floor(tui.rows / 2) - 1, mark: this.#is.marked() });

    const foot = this.#focus ? '↑↓ field · ←→ space change · Enter run · Esc close · Ctrl-X back to the line' : '↑↓: into the form · Ctrl-X f: edit it · Esc close';
    const rows = this.#docked.lines(cmd, this.size(), foot);

    if(!rows) return (this.#focus = false), [];

    return rows;
  }

  focusForm() {
    if(!dialogsOn() || !hasWidget() || !readForm(this.#host.cmd)) return;

    this.#focus = true;
    this.#host.render();
  }

  /* collapses a multi-line buffer as soon as it has a form */
  collapse() {
    const host = this.#host;

    if(this.#is.secret() || !dialogsOn() || !hasWidget() || !/[\r\n]/.test(host.cmd) || !/^\/\S+\s/.test(host.cmd) || !readForm(host.cmd)) return;

    host.cursorPos = oneLine(host.cmd.slice(0, host.cursorPos)).length;
    host.cmd = oneLine(host.cmd);
  }

  /* Up and Down go from the typed line into the docked form, except on a
     recalled, unedited history entry and in a history search */
  enters(keys) {
    const host = this.#host;

    if(!this.#is.tuiOn() || !dialogsOn() || !UP_DOWN.has(keys) || host.readlineCallback === host.searchCb || !this.rows().length) return false;

    const recalled = host.history[host.historyIndex];

    return recalled === undefined || oneLine(recalled) !== host.cmd;
  }

  /* a key while the docked form has the focus */
  dockKeys(raw) {
    const host = this.#host;

    if(raw === '\x03' || raw === '\x18') this.#focus = false;
    else if(raw === '\r' || raw === '\n') {
      this.#focus = false;
      this.#runAsIs.add(host.cmd.trim());
      return this.#is.base(raw);
    } else if(raw === '\t') {
      /* completion works on the typed line, so the focus goes back to it */
      this.#focus = false;
      return void host.handleKey(raw);
    } else if(raw === '\x1b[Z') return void this.#is.base(raw);
    else {
      host.cmd = this.#docked.keys(host.cmd, raw, this.size()).line;
      host.cursorPos = host.cmd.length;
    }

    host.render();
  }
}
