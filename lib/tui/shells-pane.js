/**
 * shells-pane: the bottom panel of the shell jobs (Down at an empty prompt).
 *
 * ```js
 * const pane = new ShellsPanel({ shells: bgShells, onStop: id => bgShells.stop(id) });
 * pane.key('\x1b[B');                    // Down: the selection moves; true when the key was used
 * tui.drawInput(pane.lines(cols, rows)); // the rows of the panel, at most half the terminal
 * pane.closed;                           // true once Esc / Enter / Space asked to close it (list view)
 * ```
 *
 * Two views. List: `Background`, `N active shells`, one row per job (`> bg  command  state`), the keys footer.
 * Details (Enter on a row): Status, Runtime, the full Command wrapped, and the Output in a ScrollView in source
 * mode, so output that grows wraps once and a resize only re-wraps what was pushed (setWidth).
 *
 *   key        list                 details
 *   ↑ ↓        move the selection   scroll the output
 *   Enter      open the details     close the panel
 *   ←          -                    back to the list
 *   Esc, Space close the panel      close the panel
 *   x          stop the selected    stop this one
 */
import { clearTimeout, setTimeout } from 'quickjs:os';
import { decodeKeys, stringWidth, truncate, wrap } from 'terminal';
import { ScrollView } from 'terminal/scrollview';
import { rule } from 'terminal/widgets';
import { style } from 'terminal/style';
import { ACCENT, ERROR, SLATE, TEXT, WARN } from '../palette.js';
import { fmtMs } from '../session/usage-stats.js';

const STATE_COLOR = { running: ACCENT, 'pending-approval': WARN, exited: SLATE, killed: WARN, failed: ERROR };
const LIST_FOOTER = '↑/↓ to select · Enter to view · x to stop · Esc to close';
const DETAIL_FOOTER = '← to go back · Esc/Enter/Space to close · x to stop';

/** the rows a list may take: at most half the terminal, less the 4 fixed lines */
export const listRows = terminalRows => Math.max(3, Math.floor(terminalRows / 2) - 4);

export class ShellsPanel {
  view = 'list';
  sel = 0;
  closed = false;
  #shells;
  #onStop;
  #scroll = null;
  #detail = null; /* id of the job in the details view */
  #fed = ''; /* the tail of that job as it is in the ScrollView */
  #top = 0;

  /**
   *   object    shells  a BackgroundShells
   *   function  onStop  (id) => void, the stop key
   */
  constructor({ shells, onStop }) {
    this.#shells = shells;
    this.#onStop = onStop;
  }

  /** the job rows, newest last; ended ones stay until pruned */
  get rows() {
    return this.#shells.list();
  }

  get selected() {
    return this.rows[Math.min(this.sel, this.rows.length - 1)];
  }

  /** one key (a raw string as the terminal sent it); true when the panel used it */
  key(raw) {
    const k = decodeKeys(raw, true).keys[0]?.key;
    if(!k) return false;

    const name = k.name;
    const rows = this.rows;

    if(this.view === 'list') {
      if(name === 'up') this.sel = Math.max(0, this.sel - 1);
      else if(name === 'down') this.sel = Math.min(Math.max(0, rows.length - 1), this.sel + 1);
      else if(name === 'return' || name === 'enter') return this.#open(rows[this.sel]);
      else if(name === 'escape' || name === 'space') this.closed = true;
      else if(name === 'x' && !k.ctrl) this.#stopSelected();
      else return false;

      return true;
    }

    if(name === 'left') this.view = 'list';
    else if(name === 'escape' || name === 'space' || name === 'return' || name === 'enter') this.closed = true;
    else if(name === 'x' && !k.ctrl) this.#stopSelected();
    else return this.#scroll?.handleKey(k) ?? false;

    return true;
  }

  #open(job) {
    if(!job) return true;

    this.view = 'details';
    this.#detail = job.id;
    this.#scroll = new ScrollView(1);
    this.#scroll.setWidth(80);
    this.#fed = '';
    return true;
  }

  #stopSelected() {
    const job = this.view === 'details' ? this.#shells.get(this.#detail) : this.selected;
    if(job) this.#onStop(job.id);
  }

  /**
   * the lines to draw
   *
   *   number  cols, rows  the terminal size; the panel takes at most half the rows
   */
  lines(cols, rows = 30) {
    return this.#build(cols, rows).map(l => (stringWidth(l) > cols - 1 ? truncate(l, cols - 1) : l));
  }

  #build(cols, rows) {
    const w = cols - 1;
    const dim = t => style(t, { dim: true });
    const jobs = this.rows;

    if(this.view === 'list') {
      const active = jobs.filter(j => j.state === 'running' || j.state === 'pending-approval').length;
      this.sel = Math.min(this.sel, Math.max(0, jobs.length - 1));

      const room = listRows(rows);
      this.#top = Math.max(0, Math.min(this.#top, jobs.length - room));
      if(this.sel < this.#top) this.#top = this.sel;
      if(this.sel >= this.#top + room) this.#top = this.sel - room + 1;

      const body = jobs.slice(this.#top, this.#top + room).map((j, i) => {
        const at = this.#top + i === this.sel;
        const state = style(j.state === 'pending-approval' ? 'needs approval' : j.state, { fg: STATE_COLOR[j.state] ?? TEXT });
        const left = `${at ? style('>', { fg: ACCENT, bold: true }) : ' '} ${j.kind === 'fg' ? dim('fg') : style('bg', { fg: ACCENT })}  `;
        const right = `${state} ${dim(fmtMs(j.elapsedMs))}`;
        const cmd = truncate(j.command.replace(/\s+/g, ' '), Math.max(8, w - stringWidth(left) - stringWidth(right) - 4));

        return `${left}${at ? style(cmd, { bold: true }) : cmd}${' '.repeat(Math.max(1, w - stringWidth(left) - stringWidth(cmd) - stringWidth(right)))}${right}`;
      });

      return [style('Background', { bold: true, fg: ACCENT }), dim(`${active} active shell${active === 1 ? '' : 's'}${jobs.length > active ? ` · ${jobs.length - active} ended` : ''}`), ...(body.length ? body : [dim('  (no shell jobs)')]), dim(LIST_FOOTER)];
    }

    const job = this.#shells.get(this.#detail);
    if(!job) return [style('Background', { bold: true, fg: ACCENT }), dim('(this shell is gone)'), dim(DETAIL_FOOTER)];

    const state = style(job.state === 'pending-approval' ? 'waiting for approval' : job.state, { fg: STATE_COLOR[job.state] ?? TEXT, bold: true });
    const cmdLines = wrap(job.command, w - 10).slice(0, 4);
    const head = [
      style(`Background › ${job.id}`, { bold: true, fg: ACCENT }),
      `${dim('Status')}   ${state}${job.exitCode !== null ? dim(` (exit ${job.exitCode})`) : ''}${job.reason ? dim(` - ${job.reason}`) : ''}`,
      `${dim('Runtime')}  ${fmtMs(job.elapsedMs)}`,
      `${dim('Command')}  ${cmdLines[0] ?? ''}`,
      ...cmdLines.slice(1).map(l => `         ${l}`),
      dim('Output'),
    ];

    const height = Math.max(3, Math.floor(rows / 2) - head.length - 1);
    const out = this.#scroll;
    out.resize(height);
    out.setWidth(w - 3); /* a no-op unless the terminal was resized: then every pushed text wraps again */

    /* the buffer is the capped tail: its length stops growing, so compare the text and set it whole */
    const text = job.tailBuffer;
    if(text !== this.#fed) (out.setText([text.replace(/\n$/, '')]), (this.#fed = text));

    const body = job.tailBuffer ? out.render(w - 2) : [dim(job.kind === 'fg' ? '  (a foreground command: the output is also returned to the model)' : '  (no output yet)'), ...Array(height - 1).fill('')];
    return [...head, ...body.map(l => `  ${l}`), dim(DETAIL_FOOTER)];
  }
}

/* ShellsDock: the shells panel in the input rows, with its redraw timer.
 *
 * ```js
 * const dock = new ShellsDock({ tui, on, shells, stop, shown, render });
 * dock.open();        // false without a TUI or a registry, or when open
 * dock.key('\x1b');   // closes it
 * ```
 *
 *   function  tui     the Tui to draw into
 *   function  on      true while the TUI is in use
 *   function  shells  the BackgroundShells listed
 *   function  stop    the stop key on job `id`
 *   function  shown   true when the panel opens, false when it closes
 *   function  render  draws the typed line again after closing
 */
export class ShellsDock {
  #pane = null;
  #timer = null;
  #host;

  constructor(host) {
    this.#host = host;
  }

  get isOpen() {
    return !!this.#pane;
  }

  open() {
    const host = this.#host;

    if(!host.on() || !host.shells() || this.#pane) return false;

    this.#pane = new ShellsPanel({ shells: host.shells(), onStop: id => host.stop(id) });
    host.shown(true);
    /* runtime and output change while it is open */
    const tick = () => {
      if(!this.#pane) return;
      this.draw();
      this.#timer = setTimeout(tick, 400);
    };
    this.#timer = setTimeout(tick, 400);
    this.draw();
    return true;
  }

  #close() {
    if(this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#pane = null;
    this.#host.shown(false);
    this.#host.tui().showCursor();
    this.#host.render();
  }

  key(keys) {
    const pane = this.#pane;

    pane.key(keys);
    if(pane.closed) return this.#close();
    this.draw();
  }

  draw() {
    const tui = this.#host.tui();

    tui.drawInput(this.#pane.lines(tui.cols ?? 80, tui.rows));
  }
}
