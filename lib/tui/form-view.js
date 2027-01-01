/* form-view: where a REPL shows the forms of lib/form/, and their keys. */
import { FormView, hasWidget } from '../form/tui.js';
import { readForm } from '../form/index.js';
import { dialogsOn } from '../config.js';
import { helpRows } from './help-pane.js';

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
