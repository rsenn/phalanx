/**
 * tui: the terminal layout of phalanx, built on qjs-modules' terminal
 * module. The transcript scrolls in a scroll region (so the terminal's own
 * scrollback keeps it), the bottom rows stay put:
 *
 *   row 1 .. top-1   transcript: everything written to std.out
 *   row top          rule with the activity (spinner, elapsed time)
 *   rows below       input, the REPL's line editor (grows with the text)
 *   last rows        status lines: model, route, tokens, context, quota
 *
 * ```js
 * const tui = new Tui({ status: () => 'qwen 1.2k tok' });
 * tui.start();            // std.out.puts and std.err.puts (console.warn/error) now write into the transcript
 * tui.setActivity('▘ Making it so…');
 * tui.close();
 * ```
 *
 * The REPL draws its input with relative moves and an erase to the end of
 * the screen. lib/tui/chat-repl.js moves the cursor to the input's first row
 * (moveToInput()) before each redraw and repaints the status line after
 * it, which keeps that code unchanged. The cursor always rests in the
 * input. Transcript writes jump to the remembered output position and
 * back (ESC 7 / ESC 8), so keys typed while the model works land in the
 * input.
 */

import { err as stderr, out as stdout } from 'std';
import { signal, setTimeout, clearTimeout, exec, getcwd, getpid, isatty, kill, realpath, stat, readdir, S_IFDIR, ttyGetWinSize } from 'quickjs:os';
import { SIGWINCH } from 'quickjs:util';
import * as terminal from 'terminal';
import { charWidth, layoutInput, stringWidth, ttyWrite, windowSize, mouseEnable, mouseDisable } from 'terminal';
import { formatOutput, readTableMark } from './markdown.js';
import { Region } from 'terminal/screen';
import { drawBox } from './menu.js';
import { rewrapRows } from './rewrap.js';
import { colorAgents } from '../agent-colors.js';
import { timed } from '../lag.js';
import { runtime } from '../session/runtime.js';
import { commandAt } from './status-click.js';
import { screenText } from './screenshot.js';
import { ESC, CSI, SAVE, RESTORE, ANSI_AT, goto, expandTabs, clip } from './ansi.js';

/* one frame in synchronized output (mode 2026) where the terminal has it; an older terminal module has no syncOutput */
const syncWrite = terminal.syncOutput ?? ttyWrite;

/* press, release and wheel reports in SGR form (decoded by the REPL's line editor) */
const HISTORY_MAX = 10000;
/** the layout is drawn once more this long after the last size change (ms) */
const WINCH_SETTLE_MS = 250;

/** an unfinished agent-N at the end of a write waits this long for the rest (ms) */
const AGENT_HOLD_MS = 40;

/** the activity line in the rule is redrawn at most about 15 times a second */
const ACTIVITY_MIN_MS = 66;

/** the status rows likewise */
const STATUS_MIN_MS = 66;

/* where the prompt has room for the spinner: a marker no other text has (SGR
 * 28, reveal) and five blanks */
export const PROMPT_SLOT = '\x1b[28m     ';

/** a live panel repaints the view at most this often (ms) */
const REPAINT_MS = 120;
const SGR = /^\x1b\[[\d;]*m$/;
/* invisible marks in the history around text a click opens: OSC 7778;ID ... OSC 7778; */
const CLICK = /\x1b\]7778;(\d*)\x07/g;

export class Tui {
  #out;
  #status;
  #puts = null;
  #err = null; // the stream console.warn/console.error write to (std.err), taken over like std.out
  #errPuts = null;
  #activity = '';
  #paintRule;
  /* the transcript as lines, for scrolling back: done lines, the one being written, the SGR in effect */
  /** older transcript on demand: width => [{ kind, text }] | null; asked when a scroll up reaches the top of the history */
  backfill = null;
  #hist = [];
  /* per history line: 0 always shown, 1 only in the verbose view, 2 only outside it */
  #kinds = [];
  /* per history line: the id of the live panel it belongs to (openPanel), 0 for none */
  #owner = [];
  /* per history line: the row ended because the text hit the width, the next row goes on with it (lib/tui/rewrap.js) */
  #soft = [];
  #panelSeq = 0;
  #table = { id: 0, left: 0, cut: false }; // the table being written: its panel, the rows still to come
  #repaintTimer = null;
  /* the transcript rows and the pane rows as last painted (null: unknown, paint everything), see "Repaint rule" in 17_ARCHITECTURE.md */
  #shown = null;
  #paneShown = null;
  #bar = null; // the pane's scrollbar as last painted: { height, size, from }, null: none
  #logShown = null; // the log's scrollbar as last painted, same shape
  /** cached #shownTail results, invalidated by history/view changes */
  #tailCache = null;
  #cacheVer = 0;
  #histVer = 0;
  #cacheWidth = 0;
  #cacheVerbose = false;
  #clicks = []; // what a click on marked text does, by the mark's id - 1
  #panelClicks = new Map(); // panel id -> what a click on it does
  #repaintAt = 0;
  #cur = '';
  #sgr = '';
  /** what the lines written now are: 0 always shown, 1 verbose view only, 2 compact view only (see setVerbose) */
  kind = 0;
  /** the live panel the lines written now belong to, 0 none (openPanel) */
  owner = 0;
  /** the verbose view is on: lines of kind 1 show, lines of kind 2 are hidden */
  verbose = false;
  /** { rows(width, verbose) } drawn in place of the transcript (the raw view), null: the transcript */
  rawSource = null;
  #rawCount = 0;
  /** lines the view is scrolled up from the end of the transcript, 0: following it */
  scrollOff = 0;
  /** the first pane line shown, and the most it can be (the pane's lines minus its height) */
  paneOff = 0;
  paneMax = 0;
  /** whether the terminal reports the mouse (the wheel scrolls the transcript) */
  mouse = true;

  /** a box drawn over the transcript (the context menu): { lines, x, y } with 1-based cells, null for none */
  #overlay = null;

  /* the input and status rows remember what they show: a redraw writes only rows that changed */
  #inputRegion = new Region(1, 1);
  #statusRegion = new Region(1, 1);
  #ruleRegion = new Region(1, 1);

  /** transcript writes held while something else (the pager) owns the screen, else null */
  #held = null;
  #resizePending = false;
#winchTimer = null;
/* the end of a write that may be the start of an agent-N name waits for the next write (a streamed token ends anywhere) */
#agentHold = '';
#agentKind = 0;
#agentTimer = null;
#noHold = false;
  #activityAt = 0;
  #statusAt = 0;
  #statusShown = [];
  /* the rule, input and pane rows as last drawn, for screenText() */
  #ruleShown = '';
  #inputShown = [];
  #paneLines = [];
  #paneRows = null; // { head, body } of the pane as drawn: its pinned and its scrolling rows
  #statusTimer = null;
  #closed = true;

  cols = 80;
  rows = 24;
  /** rows the input takes now */
  inputRows = 1;
  /** rows of the status area at the bottom */
  statusRows = 1;
  #spin = null; /* the spinner's second row, shown in the prompt */
  #editor = null; /* drawEditor's arguments, while the editor is shown */
  #slotDrawn = ''; /* what the prompt's slot held when it was drawn */
  #idleSlot;
  /** the pane function, remembered so it comes back when a narrow window widens (hidden under 80 cols); null: none to restore */
  #paneHidden = null;
  /** (width, height) => lines of the right-hand pane, null: no pane */
  pane = null;
  /** columns of the pane, its divider included */
  paneWidth = 0;
  /** the share of the terminal the pane takes (the divider can be dragged, /split quota %30, Ctrl-X < >) */
  paneFrac = 0.42;
  /** (frac) => void, called when the share changes (the session saves it) */
  onPaneFrac = null;

  /** output position: row (1-based) and column (0-based, == cols: wrap pending) */
  oRow = 1;
  oCol = 0;

  #progressLabel = '';
  #progressPercent = 0;
  #progressActive = false;

  /**
   * @param {object} opts
   * @param {() => string|string[]} opts.status  the status lines, read on every repaint
   * @param {number} [opts.statusRows]   how many status lines there are (1)
   * @param {(cols: number) => void} [opts.onResize]  called after the window changed size
   * @param {(cols: number, label: string) => string} [opts.paintRule]  draws the rule above the input, else a dim line
   * @param {FILE} [opts.out]            terminal to draw on (std.out)
   */
  /** frames go out in synchronized output (queryCapabilities().syncOutput) */
  sync = false;
  /** switches the terminal features off again (enableCapabilities()'s undo), run by close() */
  #restore = null;

  constructor({ status, onResize, paintRule, statusRows = 1, mouse = true, out = stdout, err = out === stdout ? stderr : null, sync = false, restore = null, idleSlot = null } = {}) {
    this.mouse = mouse;
    this.#err = err;
    this.sync = sync;
    this.#restore = restore;
    this.#out = out;
    this.statusRows = statusRows;
    this.#status = status ?? (() => '');
    this.#idleSlot = idleSlot;
    this.onResize = onResize;
    this.#paintRule = paintRule;
  }

  /** the descriptor it draws on (/record) */
  get fd() {
    return this.#out.fileno();
  }

  get active() {
    return !this.#closed;
  }

  /** the pane's columns for a share of the terminal: at least 30, and the transcript keeps at least 40 */
  paneWidthFor(frac = this.paneFrac, cols = this.cols) {
    return Math.max(30, Math.min(cols - 40, Math.floor(cols * frac)));
  }

  /** the pane takes `frac` (0..1) of the terminal from now on; with a pane open it is drawn again at once */
  setPaneFrac(frac) {
    this.paneFrac = Math.max(0.05, Math.min(0.95, +frac || 0.42));
    this.onPaneFrac?.(this.paneFrac);
    if(!this.pane || this.#closed) return false;

    this.paneWidth = this.paneWidthFor();
    this.paneOff = Math.min(this.paneOff, this.paneMax);
    this.redraw();
    return true;
  }

  /** the pane gets `n` columns wider (negative: narrower), inside the bounds of paneWidthFor() */
  widenPane(n) {
    return this.setPaneFrac((this.paneWidth + n) / this.cols);
  }

  /** the divider's column for a pointer at column x, kept inside the bounds of paneWidthFor() */
  dividerCol(x) {
    return Math.max(41, Math.min(this.cols - 30 + 1, x));
  }

  /**
   * while the divider is dragged: only a marker line at column x (inside the bounds) is shown, the transcript and the
   * pane keep their size until dropPane(). Returns the column the marker is at.
   */
  dragPane(x) {
    if(!this.pane || this.#closed || this.#held) return 0;

    const col = this.dividerCol(x);
    const mark = `${CSI}1;38;2;45;212;191m┃${CSI}0m`;

    this.setOverlay({ lines: Array.from({ length: this.top - 1 }, () => mark), x: col, y: 1 });
    this.drawPane();
    return col;
  }

  /** the button was released at column x: the marker goes, the transcript and the pane are drawn at the new split */
  dropPane(x) {
    this.#overlay = null;
    if(!this.pane || this.#closed) return false;

    this.paneFrac = (this.cols - this.dividerCol(x) + 1) / this.cols;
    return this.setPaneFrac(this.paneFrac);
  }

  /** the drag is given up (Esc): the marker goes, nothing changes */
  cancelDragPane() {
    if(!this.#overlay) return;
    this.setOverlay(null);
    this.drawPane();
  }

  /** columns of the transcript: left of the pane, or all but the scrollbar's */
  get width() {
    return this.pane ? this.cols - this.paneWidth : this.cols - 1;
  }

  #paneView = null; // what the pane shows now
  #paneOffs = new Map(); // view -> the scroll position it was left at

  /** remembers the current view's scroll position; call it before the pane's content changes to another view */
  keepPaneScroll() {
    if(this.#paneView) this.#paneOffs.set(this.#paneView, this.paneOff);
    this.#paneView = null;
  }

  /** view -> scroll position, the shown one included: what the session saves */
  get paneScroll() {
    const all = Object.fromEntries(this.#paneOffs);
    if(this.#paneView) all[this.#paneView] = this.paneOff;
    return all;
  }

  /** the positions of an earlier run */
  set paneScroll(offs) {
    for(const [view, off] of Object.entries(offs)) if(off > 0) this.#paneOffs.set(view, Math.floor(off));
  }

  /**
   * a pane on the right of the transcript, fn(width, height) gives its
   * lines; null takes it away. too narrow a terminal (under 80 columns)
   * gets no pane. `view` names what it shows: its scroll position comes back.
   */
  setPane(fn, view) {
    this.keepPaneScroll();
    this.#paneView = fn ? view : null;
    const had = !!this.pane;
    const oldWidth = this.width;

    /* remember the function so a hidden-under-80 pane comes back when the window widens; null clears the memory */
    this.#paneHidden = fn ? fn : null;
    this.pane = fn && this.cols >= 80 ? fn : null;
    this.#shown = this.#paneShown = null;
    this.paneOff = this.#paneOffs.get(view) ?? 0;
    this.paneWidth = this.pane ? this.paneWidthFor() : 0;

    /* the transcript may run into the pane's columns, and back */
    if(this.pane || had) {
      let s = SAVE;
      for(let r = 1; r < this.top; r++) s += `${goto(r, (this.pane ? this.width : this.cols - this.paneWidthFor()) + 1)}${CSI}0m${CSI}K`;
      this.#write(s + RESTORE);
    }

    /* the history was wrapped for the old width: wrap it for the new one and draw it again */
    if(this.width !== oldWidth) {
      this.#rewrapHistory();
      if(!this.#closed && !this.#held) {
        this.scrollOff = 0;
        this.#drawHistory();
      }
    }

    this.oCol = Math.min(this.oCol, this.width);
    this.drawPane();
    return !!this.pane;
  }

  /* the history rows wrapped again at the current width; the line being written (#cur) is the last row */
  #rewrapHistory() {
    const sgr = this.#sgr;
    const r = rewrapRows({ rows: [...this.#hist, this.#cur], soft: [...this.#soft, false], kinds: [...this.#kinds, this.kind], owner: [...this.#owner, this.owner] }, this.width);
    const last = r.rows.pop();

    this.#hist = r.rows;
    this.#soft = r.soft.slice(0, r.rows.length);
    this.#kinds = r.kinds.slice(0, r.rows.length);
    this.#owner = r.owner.slice(0, r.rows.length);
    this.#cur = sgr && last.endsWith('\x1b[0m') ? last.slice(0, -4) : last;
    this.oCol = stringWidth(this.#cur);
    this.#histVer++; // invalidate tail cache

    this.#renderPanels();
  }

  #renderPanels() {
    for(const [id, fn] of this.#panelRender) if(!this.updatePanel(id, fn(this.width))) this.#panelRender.delete(id);
  }

  /** draws every live panel again (one was folded or opened); the view follows the end again */
  redrawPanels() {
    this.scrollOff = 0;
    this.#renderPanels();
    if(this.#closed || this.#held) return;

    this.#drawHistory();
    this.drawRule();
  }

  /** scrolls the pane's lines by n (negative goes back); returns whether it moved */
  scrollPane(n) {
    if(!this.pane || this.#closed || this.#held) return false;
    const off = Math.max(0, Math.min(this.paneMax, this.paneOff + n));
    if(off === this.paneOff) return false;
    this.paneOff = off;
    this.drawPane();
    return true;
  }

  /**
   * a press at the 1-based cell (x, y): on the pane's scrollbar it returns where in the thumb the pointer holds it
   * (for dragScrollbar), elsewhere null. A press on the track first brings the thumb's middle to the pointer.
   */
  grabScrollbar(x, y) {
    const b = this.#bar;
    if(!this.pane || !b || x !== this.cols || y < 1 || y > b.height) return null;

    const at = y - 1 - b.from;
    if(at >= 0 && at < b.size) return at;

    const grab = Math.floor(b.size / 2);
    this.dragScrollbar(y, grab);
    return grab;
  }

  /** the pane scrolls so that the thumb's row `grab` is at screen row y */
  dragScrollbar(y, grab) {
    const b = this.#bar;
    if(!this.pane || !b || b.height <= b.size) return false;

    const track = b.height - b.size;
    const from = Math.max(0, Math.min(track, y - 1 - grab));
    return this.scrollPane(Math.round((from * this.paneMax) / track) - this.paneOff);
  }

  /* the log's scrollbar { height, size, from, max }, null while the log
   * fits. With a pane it stands in for the divider, only while scrolled up.
   */
  #logBar(always = false) {
    const height = this.top - 1;
    if(this.pane && !this.scrollOff && !always) return null;

    let total = 1; // the line being written
    if(this.rawSource) total = this.rawSource.rows(this.width, this.verbose).length;
    else for(const kind of this.#kinds) if(this.#shows(kind)) total++;

    if(total <= height) return null;

    const size = Math.max(1, Math.round((height * height) / total));
    const max = total - height;

    return { height, size, max, from: Math.round(((height - size) * (max - Math.min(max, this.scrollOff))) / max) };
  }

  get #logColumn() {
    return this.pane ? this.width + 1 : this.cols;
  }

  /* what the log's bar column shows in row r (1-based) */
  #logCell(bar, r) {
    if(bar) return r > bar.from && r <= bar.from + bar.size ? `${CSI}0m┃` : `${CSI}0m${CSI}2m│${CSI}0m`;
    return this.pane ? `${CSI}0m${CSI}2m│${CSI}0m` : ' ';
  }

  /* the whole bar column: the scrollbar, else the divider or blanks */
  #logBarFrame() {
    const bar = this.#logBar();
    const had = this.#logShown;
    this.#logShown = bar;
    if(!this.pane && !bar && !had) return '';

    let s = '';
    for(let r = 1; r <= this.top - 1; r++) s += goto(r, this.#logColumn) + this.#logCell(bar, r);
    return s;
  }

  /**
   * a press at the 1-based cell (x, y): on the log's scrollbar it returns
   * where in the thumb the pointer holds it (for dragLogbar), else null
   */
  grabLogbar(x, y) {
    const b = this.#logShown;
    if(!b || x !== this.#logColumn || y < 1 || y > b.height) return null;

    const at = y - 1 - b.from;
    if(at >= 0 && at < b.size) return at;

    const grab = Math.floor(b.size / 2);
    this.dragLogbar(y, grab);
    return grab;
  }

  /** the log scrolls so that the thumb's row `grab` is at screen row y */
  dragLogbar(y, grab) {
    const b = this.#logBar(true);
    if(!b) return false;

    const track = b.height - b.size;
    const from = Math.max(0, Math.min(track, y - 1 - grab));
    const off = track ? b.max - Math.round((from * b.max) / track) : 0;

    return this.scrollBy(this.scrollOff - off);
  }

  /** `text` marked so that a click on it runs `fn`; unmarked outside the TUI */
  clickText(text, fn) {
    if(this.#closed) return text;

    const n = this.#clicks.push(fn);
    return `\x1b]7778;${n}\x07${text}\x1b]7778;\x07`;
  }

  /** the two marks of clickText() apart, for text that is written piece by piece */
  clickMarks(fn) {
    return this.clickText('\0', fn).split('\0');
  }

  /** a click on panel `id` runs `fn` */
  onPanelClick(id, fn) {
    this.#panelClicks.set(id, fn);
  }

  /** what a click on the 1-based cell (x, y) of the log does, null: nothing */
  clickAt(x, y, { anyColumn = false } = {}) {
    if(this.rawSource || y < 1 || y >= this.top) return null;

    const rows = [];
    const owners = [];
    for(let i = 0; i < this.#hist.length; i++)
      if(this.#shows(this.#kinds[i])) {
        rows.push(this.#hist[i]);
        owners.push(this.#owner[i]);
      }
    rows.push(this.#cur);
    owners.push(this.owner);

    const at = Math.max(0, rows.length - this.scrollOff - (this.top - 1)) + y - 1;
    if(at >= rows.length || (!anyColumn && x > stringWidth(rows[at]))) return null;

    if(this.#panelClicks.has(owners[at])) return this.#panelClicks.get(owners[at]);

    /* the row's own opening mark, else the last mark above it */
    const own = [...rows[at].matchAll(CLICK)].find(m => m[1]);
    if(own) return this.#clicks[own[1] - 1] ?? null;

    for(let i = at - 1; i >= 0; i--) {
      const last = [...rows[i].matchAll(CLICK)].at(-1);
      if(last) return last[1] ? (this.#clicks[last[1] - 1] ?? null) : null;
    }

    return null;
  }

  drawPane() {
    if(!this.pane || this.#closed || this.#held) return;

    const s = this.#paneFrame();

    if(s) this.#write(s);
    this.#paintOverlay();
  }

  /** the escape string that brings the pane up to date ('' when nothing changed); only the rows that differ */
  #paneFrame() {
    if(!this.pane || this.#closed || this.#held) return '';

    const height = this.top - 1;
    const w = this.paneWidth - 2;
    let all = this.pane(w, height) ?? [];
    /* all.foot rows stay at the bottom, the rest scrolls above them */
    const foot = (all.foot ?? []).slice(0, height - 1);
    const body = height - foot.length;
    /* too long: the pane's last column goes to the scrollbar */
    const bar = all.length > body;
    const cw = bar ? w - 1 : w;
    if(bar) all = this.pane(cw, height) ?? [];
    /* all.head rows stay put; all.follow: at the end, stay at the end */
    const atEnd = all.follow && this.paneOff >= this.paneMax;
    const head = Math.min(all.head ?? 0, body - 1);
    this.paneMax = Math.max(0, all.length - body);
    this.paneOff = atEnd ? this.paneMax : Math.min(this.paneOff, this.paneMax);
    const lines = [...all.slice(0, head), ...all.slice(head + this.paneOff)].slice(0, body);
    if(foot.length) lines.push(...Array(body - lines.length).fill(''), ...foot);
    /* the thumb: as much of the track as the pane shows of its lines */
    const size = bar ? Math.max(1, Math.round((body * body) / all.length)) : 0;
    const from = this.paneMax ? Math.round(((body - size) * this.paneOff) / this.paneMax) : 0;
    this.#bar = bar ? { height: body, size, from } : null;
    this.#paneRows = { head, body };
    let s = SAVE;
    const logBar = (this.#logShown = this.#logBar());

    const rows = [];
    const old = this.#paneShown?.w === w && this.#paneShown.col === this.width ? this.#paneShown.rows : [];

    for(let r = 1; r <= height; r++) {
      const thumb = r > from && r <= from + size;
      const mark = bar && r <= body ? `${goto(r, this.cols)}${CSI}0m${thumb ? '┃' : `${CSI}2m│`}${CSI}0m` : '';
      const row = `${this.#logCell(logBar, r)} ${clip(lines[r - 1] ?? '', cw)}${CSI}K${mark}`;
      rows.push(row);
      if(old[r - 1] !== row) s += goto(r, this.width + 1) + row;
      /* divider and gap are repainted every time: transcript output that
         runs over them would stay, the row's cache not knowing of it */
      else s += `${goto(r, this.width + 1)}${this.#logCell(logBar, r)} `;
    }

    this.#paneShown = { w, col: this.width, rows };
    this.#paneLines = Array.from({ length: height }, (_, i) => clip(lines[i] ?? '', cw));
    return s !== SAVE ? s + RESTORE : '';
  }

  /**
   * puts a box (lines of text with SGR, all of the same width) over the transcript with its top-left corner at
   * the 1-based cell (x, y), or takes it away again with null: the transcript underneath is drawn again from the
   * history. The box stays on top while output goes on.
   */
  setOverlay(box) {
    const had = this.#overlay;
    this.#overlay = box ? { lines: box.lines, x: box.x, y: box.y } : null;
    if(this.#closed || this.#held) return;

    if(had && (!box || had.x !== box.x || had.y !== box.y || had.lines.length !== box.lines.length)) {
      this.#drawHistory();
      this.drawRule();
    }

    this.#paintOverlay();
  }

  get overlay() {
    return this.#overlay;
  }

  #paintOverlay() {
    const o = this.#overlay;
    if(!o || this.#closed || this.#held) return;
    this.#shown = this.#paneShown = null; // the box covers cells the caches think are text
    this.#write(drawBox(o.lines, o.x, o.y));
  }

  /** what is on screen as plain text: transcript, pane, rule, input and status rows */
  screenText() {
    const height = this.top - 1;
    const all = this.rawSource ? this.#shownTail(height + this.scrollOff) : [...this.#shownTail(height + this.scrollOff), this.#cur];
    const end = all.length - this.scrollOff;
    const view = all.slice(Math.max(0, end - height), end);
    const log = Array.from({ length: height }, (_, i) => clip(view[i] ?? '', this.width));
    const input = Array.from({ length: this.inputRows }, (_, i) => this.#inputShown[i] ?? '');

    return screenText({ log, width: this.width, pane: this.pane ? this.#paneLines : null, below: [this.#ruleShown, ...input, ...this.#statusShown] });
  }

  /** the transcript arrays and the view's position, for copying what is on screen (lib/tui/copy-visible.js) */
  transcriptState() {
    return { hist: this.#hist, kinds: this.#kinds, soft: this.#soft, owner: this.#owner, scrollOff: this.scrollOff, top: this.top, verbose: this.verbose };
  }

  /** first row of the bottom area (the rule), the transcript ends above it */
  get top() {
    return this.rows - this.inputRows - this.statusRows;
  }

  /** first input row */
  get inputTop() {
    return this.top + 1;
  }

  #write(s) {
    (this.sync ? syncWrite : ttyWrite)(this.#out, s);
  }

  /** write a verbose protocol line (kind = 1) - appears only when verbose view is on */
  writeVerbose(text) {
    this.write(text, 1);
  }

  /**
   * takes over the terminal: blank screen (the old content goes to the
   * scrollback), scroll region set, std.out.puts redirected into the
   * transcript
   */
  start() {
    [this.cols, this.rows] = windowSize(this.#out);
    this.#closed = false;
    this.#write('\n'.repeat(this.rows) + goto(1));
    this.oRow = 1;
    this.oCol = 0;
    this.#layout();

    const puts = (this.#puts = this.#out.puts.bind(this.#out));
    this.#out.puts = s => (this.#closed ? puts(s) : this.write(formatOutput(String(s), this.width, { reflow: true })));

    /* console.warn and console.error write to std.err, which is the terminal itself: raw text at the cursor, on the
       prompt row. Into the transcript like everything else. */
    if(this.#err) {
      const eputs = (this.#errPuts = this.#err.puts.bind(this.#err));
      this.#err.puts = s => (this.#closed ? eputs(s) : this.write(String(s)));
    }

    signal(SIGWINCH, () => this.#winch());

    /* alternate scroll (1007): some terminals turn the wheel into Up/Down keys, which the line editor takes for history
       next/previous. saved, switched off for the session, restored by close() */
    this.#write(`${CSI}?1007s${CSI}?1007l`);
    if(this.mouse) mouseEnable(this.#out, 'drag');
  }

  /** mouse reports on (wheel scrolls, Shift-drag selects text) or off (the terminal's own selection) */
  setMouse(on) {
    this.mouse = !!on;
    if(!this.#closed) on ? mouseEnable(this.#out, 'drag') : mouseDisable(this.#out);
  }

  /** gives the terminal back: whole screen scrolls again, cursor below everything */
  close() {
    if(this.#closed) return;
    this.#flushAgents();
    this.#closed = true;

    if(this.#puts) this.#out.puts = this.#puts;
    if(this.#errPuts) this.#err.puts = this.#errPuts;
    signal(SIGWINCH, null);
    if(this.#winchTimer) clearTimeout(this.#winchTimer);
    if(this.mouse) mouseDisable(this.#out);
    this.#write(`${CSI}?1007r${CSI}r${goto(this.rows)}\r${CSI}K\n`);
    this.#restore?.();
    this.#restore = null;
  }

  #layout() {
    this.#shown = this.#paneShown = null;
    this.#inputRegion.invalidate();
    this.#statusRegion.invalidate();
    this.#ruleRegion.invalidate();
    this.#write(`${CSI}1;${this.top - 1}r`);
    this.oRow = Math.min(this.oRow, this.top - 1);
    this.drawRule();
    this.drawStatus(true);
    if(this.pane && this.cols < 80) { this.#paneHidden = this.pane; this.pane = null; } // remember, so it comes back when wide
    if(this.pane) {
      this.paneWidth = this.paneWidthFor();
      this.drawPane();
    }
  }

  /** text with the agent-N names in their colours; a tail that may still become one is held back for the next write */
  #agentNames(text, sgr) {
    if(this.#agentHold && this.#agentKind !== this.kind) this.#flushAgents();

    let all = this.#agentHold + text;
    this.#agentHold = '';
    clearTimeout(this.#agentTimer);
    this.#agentTimer = null;

    const tail = this.#noHold ? undefined : /(?<=^|[^\w-]|\x1b\[[\d;]*m)agent(?:-\d*)?$/.exec(all)?.[0];

    if(tail && !this.#closed) {
      all = all.slice(0, all.length - tail.length);
      this.#agentHold = tail;
      this.#agentKind = this.kind;
      this.#agentTimer = setTimeout(() => this.#flushAgents(), AGENT_HOLD_MS);
    }

    return colorAgents(all, sgr);
  }

  /** writes what #agentNames() held back */
  #flushAgents() {
    const hold = this.#agentHold;
    clearTimeout(this.#agentTimer);
    this.#agentTimer = null;
    this.#agentHold = '';
    if(!hold) return;

    const prev = this.kind;
    this.kind = this.#agentKind;
    try {
      this.#noHold = true;
      this.write(hold);
    } finally {
      this.#noHold = false;
      this.kind = prev;
    }
  }

  /**
   * text into the transcript at the output position, cursor back where
   * it was. Wrapping and scrolling are tracked, so the next write goes on
   * where this one ended.
   */
  write(text, kind) {
    /* an explicit kind is for this write only; without one the current Tui.kind (inKind) applies */
    if(kind !== undefined) {
      const prev = this.kind;
      this.kind = kind;
      try {
        return this.write(text);
      } finally {
        this.kind = prev;
      }
    }

    if(this.#held) return void this.#held.push({ text, kind: this.kind });

    /* a line the current view hides is still kept in the history, wrapped like a shown one, for when the view changes */
    const dry = !this.#shows(this.kind);

    text = this.#agentNames(text, dry ? '' : this.#sgr);
    if(!text) return true;

    const kept = dry ? { row: this.oRow, col: this.oCol, cur: this.#cur, sgr: this.#sgr } : null;

    if(dry) {
      this.#cur = '';
      this.#sgr = '';
      this.oCol = 0;
    }

    const bottom = this.top - 1;
    let s = SAVE + goto(this.oRow, Math.min(this.oCol, this.cols - 1) + 1) + CSI + '0m'; // the input's color is saved with the cursor

    let scrolled = false,
      added = 0;
    const newline = (soft = false) => {
      s += '\r\n';
      this.oCol = 0;
      if(this.oRow < bottom) this.oRow++;
      else scrolled = true;

      this.#hist.push(this.#cur + (this.#sgr ? CSI + '0m' : ''));
      this.#kinds.push(this.kind);
      const tab = this.#table;
      this.#owner.push(tab.left ? tab.id : this.owner);
      this.#soft.push(soft);
      if(tab.left) {
        /* written narrower than it was laid out: drawn again once all of it is in the history */
        tab.cut ||= soft;
        if(!soft && !--tab.left && tab.cut) this.updatePanel(tab.id, this.#panelRender.get(tab.id)(this.width));
      }
      if(this.#hist.length > HISTORY_MAX) {
        this.#hist.splice(0, this.#hist.length - HISTORY_MAX);
        this.#kinds.splice(0, this.#kinds.length - HISTORY_MAX);
        this.#owner.splice(0, this.#owner.length - HISTORY_MAX);
        this.#soft.splice(0, this.#soft.length - HISTORY_MAX);
      }
      this.#histVer++; // invalidate tail cache on any history change
      this.#cur = this.#sgr;
      added++;
    };

    for(let i = 0; i < text.length;) {
      const c = text[i];

      if(c === ESC) {
        const m = ANSI_AT.exec(text.slice(i));

        if(m) {
          s += m[0];
          i += m[0].length;

          /* a table of a reply: a panel of its own, laid out again at another width */
          const mark = !this.owner && m[0].startsWith(`${ESC}]7777;`) && readTableMark(m[0]);
          if(mark) this.#table = { id: this.#tablePanel(mark), left: mark.rows, cut: false };

          /* a click mark stays in the history line, through rewraps and scroll back */
          if(m[0].startsWith(`${ESC}]7778;`)) this.#cur += m[0];

          if(SGR.test(m[0])) {
            this.#cur += m[0];
            this.#sgr = /^\x1b\[0?m$/.test(m[0]) ? '' : this.#sgr + m[0];
          }
          continue;
        }
      }

      if(c === '\n') {
        newline();
        i++;
        continue;
      }

      if(c === '\r') {
        s += '\r';
        this.#cur = this.#sgr; // the line is written again from its start
        this.oCol = 0;
        i++;
        continue;
      }

      if(c === '\b') {
        if(this.oCol > 0) {
          s += '\b';
          this.oCol = Math.min(this.oCol, this.cols) - 1;
        }

        i++;
        continue;
      }

      if(c === '\t') {
        const n = Math.min(8 - (this.oCol % 8), Math.max(1, this.width - this.oCol));
        text = text.slice(0, i) + ' '.repeat(n) + text.slice(i + 1);
        continue;
      }

      const ch = String.fromCodePoint(text.codePointAt(i));
      const w = charWidth(ch);
      i += ch.length;

      if(w === 0 && ch < ' ') continue; // other controls would move the cursor behind our back
      if(this.oCol + w > this.width) newline(true);

      s += ch;
      this.#cur += ch;
      this.oCol += w;
    }

    if(dry) {
      this.#cur = kept.cur;
      this.#sgr = kept.sgr;
      this.oRow = kept.row;
      this.oCol = kept.col;
      return true;
    }

    /* the raw view has the screen, the text waits in the history */
    if(this.rawSource) return true;

    /* scrolled back: the new text is in the history, the view stays where the user put it */
    if(this.scrollOff > 0) {
      this.scrollOff += added;
      this.drawRule();
      return true;
    }

    /* with a pane the terminal does not scroll (its scroll region is as wide as the screen and would take the pane
       along): the transcript columns are drawn again from the history, the pane stays where it is */
    if(this.pane && scrolled) {
      this.#write(SAVE + this.#rowsFrame().s + RESTORE);
      this.#paintOverlay();
      return true;
    }

    /* an erase in the text may have cut into the pane: it is drawn again in the same write */
    const again = this.pane && /\x1b\[[0-2]?K/.test(text);

    if(again) this.#paneShown = null;
    /* scrolling moved the bar's cells along */
    const bar = !this.pane && (scrolled || /\x1b\[[0-2]?K/.test(text)) ? this.#logBarFrame() : '';

    this.#write(s + bar + RESTORE + (again ? this.#paneFrame() : ''));
    this.#shown = null; // the terminal wrote into the rows, and scrolling moved them
    this.#paintOverlay();
    return true;
  }

  /**
   * writes a panel (its lines, a box) into the transcript like write() and returns its id: updatePanel() replaces
   * its lines later, wherever the transcript has got to meanwhile
   */
  openPanel(text, kind = 0) {
    const id = ++this.#panelSeq;
    this.owner = id;
    try {
      this.write(`${String(text).replace(/\n+$/, '')}\n`, kind);
    } finally {
      this.owner = 0;
    }
    return id;
  }

  /**
   * like openPanel() for lines `print` writes itself (console.log, so that
   * what mirrors the output sees them); returns the panel id
   */
  panelOf(print) {
    const id = ++this.#panelSeq;
    this.owner = id;
    try {
      print();
    } finally {
      this.owner = 0;
    }
    return id;
  }

  /**
   * a click on panel `id` swaps its text between `compact(width)` and
   * `box(width)`; scrolled up, the panel's first row stays where it is.
   * Returns a redraw for when what the box shows has changed.
   */
  foldPanel(id, compact, box, target) {
    let open = false;
    const compactLine = width => {
      const line = compact(width);
      // Make the compact line clickable to toggle the box
      return this.clickText(line, toggle);
    };
    const render = width => (open ? box(width) : compactLine(width).split('\n').map(l => clip(l, width)).join('\n'));
    const height = () => this.#owner.reduce((n, o) => n + (o === id ? 1 : 0), 0);

    this.onPanelWidth(id, render);
    /* only the open box scrolls (box.scroll) */
    this.onPanelScroll(id, d => open && !!box.scroll?.(d) && this.updatePanel(id, render(this.width)));
    const toggle = () => {
      const before = height();
      open = !open;
      this.updatePanel(id, render(this.width));
      if(this.scrollOff > 0) this.scrollBy(before - height());
    };
    toggle.target = target;
    this.onPanelClick(id, toggle);

    return () => void (open && this.updatePanel(id, render(this.width)));
  }

  /* a new panel id for a marked table (markdown.js readTableMark) */
  #tablePanel(mark) {
    const id = ++this.#panelSeq;
    this.onPanelWidth(id, width => mark.render(width).join('\n'));
    return id;
  }

  closePanel(id) {
    this.#panelScroll.delete(id);
    this.#panelClicks.delete(id);
    const a = this.#owner.indexOf(id);
    if(a < 0) return false;

    let b = a;
    while(b < this.#owner.length && this.#owner[b] === id) b++;

    const kind = this.#kinds[a];
    this.#hist.splice(a, b - a);
    this.#kinds.splice(a, b - a);
    this.#owner.splice(a, b - a);
    this.#soft.splice(a, b - a);

    if(this.#shows(kind) && !this.#closed && !this.#held) this.#repaintSoon();
    return true;
  }

  /**
   * replaces the lines of the panel `id` (they may be more or fewer than before, the lines after them move). The
   * view is repainted at most every REPAINT_MS and only when the panel is in the current view (its kind is shown).
   *
   * @returns {boolean} false when the panel is gone (cut off the history, or never existed)
   */
  updatePanel(id, text) {
    const a = this.#owner.indexOf(id);
    if(a < 0) return false;

    let b = a;
    while(b < this.#owner.length && this.#owner[b] === id) b++;

    const kind = this.#kinds[a];
    const lines = String(text)
      .replace(/\n+$/, '')
      .split('\n')
      .map(l => l + CSI + '0m');

    let same = b - a === lines.length;
    if(same) {
      for(let i = 0; i < lines.length; i++) {
        if(this.#hist[a + i] !== lines[i]) {
          same = false;
          break;
        }
      }
    }
    if(same) return true;

    /* new arrays, not splice: a splice that grows leaves an array slow for every later trim */
    const put = (old, rows) => old.slice(0, a).concat(rows, old.slice(b));

    this.#hist = put(this.#hist, lines);
    this.#kinds = put(this.#kinds, lines.map(() => kind));
    this.#owner = put(this.#owner, lines.map(() => id));
    this.#soft = put(this.#soft, lines.map(() => false));
    this.#histVer++; // invalidate tail cache

    if(this.#shows(kind) && !this.#closed && !this.#held) this.#repaintSoon();
    return true;
  }

  /** the lines of the transcript the current view shows (for tests and the pager) */
  get transcript() {
    return this.#shownLines();
  }

  #panelScroll = new Map(); // panel id -> fn(n) -> whether the panel moved
  #panelRender = new Map(); // panel id -> fn(width) -> text, to draw it again when the width changes

  /** `fn(width)` makes the text of panel `id`; it is called again after the transcript width changed (pane on/off, resize) */
  onPanelWidth(id, fn) {
    this.#panelRender.set(id, fn);
  }

  /** `fn(n)` scrolls the contents of panel `id` by n lines (negative: up) and says whether it moved */
  onPanelScroll(id, fn) {
    this.#panelScroll.set(id, fn);
  }

  /* panel `id` is drawn by render(width); the wheel over it calls render.scroll(lines) and draws it again */
  onPanelRender(id, render) {
    this.onPanelWidth(id, render);
    this.onPanelScroll(id, d => !!render.scroll?.(d) && this.updatePanel(id, render(this.width)));
  }

  /** the id of the live panel drawn on screen row y (1-based), 0 for none */
  panelAt(y) {
    if(this.rawSource) return 0;

    const height = this.top - 1;
    const owners = this.#owner.filter((_, i) => this.#shows(this.#kinds[i]));
    const total = owners.length + 1; // the current line
    const start = Math.max(0, total - this.scrollOff - height);

    return owners[start + y - 1] ?? 0;
  }

  /** the wheel over row y: the panel there scrolls, true when it moved (false: the transcript should scroll) */
  scrollPanelAt(y, n) {
    const id = this.panelAt(y);
    return id > 0 && !!this.#panelScroll.get(id)?.(n);
  }

  /** whether the history still holds the panel `id` */
  hasPanel(id) {
    return this.#owner.includes(id);
  }

  #repaintSoon() {
    if(this.#repaintTimer) return;

    const wait = Math.max(0, this.#repaintAt + REPAINT_MS - Date.now());
    const run = () => {
      this.#repaintTimer = null;
      this.#repaintAt = Date.now();
      if(this.#closed || this.#held) return;
      this.#drawHistory();
      if(this.scrollOff > 0) this.drawRule();
    };

    if(wait === 0) run();
    else this.#repaintTimer = setTimeout(run, wait);
  }

  /** activity text in the rule above the input (spinner), '' or null clears
      it; `spin`: the spinner's row in the prompt, below the rule */
  setActivity(text, spin = null) {
    this.#activity = text ?? '';
    this.#spin = text ? spin : null;
    if(this.#closed) return;

    /* a frame asked for within ACTIVITY_MIN_MS of the last one is dropped (the text is kept, the next tick draws it);
       clearing is always drawn */
    const now = Date.now();
    if(this.#activity && now - this.#activityAt < ACTIVITY_MIN_MS) return;

    this.#activityAt = now;
    this.drawRule();
    this.#paintSlot();
  }

  /* what the prompt holds: the spinner's second row, else the idle text */
  #slotText() {
    return this.#spin || this.#idleSlot?.() || PROMPT_SLOT;
  }

  /* the width may have changed, so the input is laid out again */
  #paintSlot() {
    if(this.#held || !this.#editor?.[0].includes(PROMPT_SLOT) || this.#slotText() === this.#slotDrawn) return;

    this.drawEditor(...this.#editor);
  }

  /** progress bar in the rule line: label is a string, percent is 0-100 */
  setProgress(label, percent) {
    this.#progressLabel = label ?? '';
    this.#progressPercent = Math.max(0, Math.min(100, percent ?? 0));
    this.#progressActive = this.#progressPercent > 0 && this.#progressPercent <= 100;
    if(!this.#closed) this.drawRule();
  }

  /** clear the progress bar */
  clearProgress() {
    this.#progressActive = false;
    this.#progressLabel = '';
    this.#progressPercent = 0;
    if(!this.#closed) this.drawRule();
  }

  /**
   * scrolls the transcript view by n lines, negative goes back. returns
   * whether it moved. back at the end the view follows the output again.
   */
  #shows(kind) {
    return kind === 0 || (kind === 1) === this.verbose;
  }

  /** the last n lines the view shows, found from the end: a long history is not filtered whole for a screenful */
  #shownTail(n) {
    if(this.rawSource) return this.rawSource.rows(this.width, this.verbose).slice(-n);

    // Use cached full filtered lines if available
    if(this.#tailCache && this.#cacheVer === this.#histVer && this.#cacheWidth === this.width && this.#cacheVerbose === this.verbose) {
      return this.#tailCache.slice(-n);
    }

    // Build full filtered array
    const out = [];
    for(let i = this.#hist.length - 1; i >= 0; i--) if(this.#shows(this.#kinds[i])) out.push(this.#hist[i]);
    out.reverse();

    this.#tailCache = out;
    this.#cacheVer = this.#histVer;
    this.#cacheWidth = this.width;
    this.#cacheVerbose = this.verbose;

    return out.slice(-n);
  }

  #shownLines() {
    if(this.rawSource) return this.rawSource.rows(this.width, this.verbose);

    return this.#hist.filter((_, i) => this.#shows(this.#kinds[i]));
  }

  /** how many lines the view shows, counted from the end up to limit: a
      scroll near the end does not walk a long history */
  #shownCount(limit) {
    if(this.rawSource) return this.rawSource.rows(this.width, this.verbose).length;

    let n = 0;
    for(let i = this.#hist.length - 1; i >= 0 && n < limit; i--) if(this.#shows(this.#kinds[i])) n++;
    return n;
  }

  /** switches the view: lines of kind 1 (verbose only) and 2 (compact only) appear or go, the past ones too */
  /** runs `fn` with what it writes tagged `kind` (1 verbose view only, 2 outside it only), then untags */
  inKind(kind, fn) {
    this.kind = kind;
    try {
      return fn();
    } finally {
      this.kind = 0;
    }
  }

  setRaw(source) {
    this.rawSource = source;
    this.#rawCount = source?.rows(this.width, this.verbose).length ?? 0;
    this.scrollOff = 0;
    if(this.#closed || this.#held) return;

    this.#drawHistory();
    this.drawRule();
  }

  /** the raw source grew: a scrolled back view stays on its rows */
  rawChanged() {
    const count = this.rawSource.rows(this.width, this.verbose).length;

    if(this.scrollOff > 0) this.scrollOff = Math.max(0, this.scrollOff + count - this.#rawCount);
    this.#rawCount = count;
    if(!this.#closed && !this.#held) this.#repaintSoon();
  }

  setVerbose(on) {
    if(this.verbose === !!on) return;
    this.verbose = !!on;
    if(this.#closed || this.#held) return;

    this.scrollOff = 0;
    this.#rawCount = this.rawSource?.rows(this.width, this.verbose).length ?? 0;
    this.#histVer++; // invalidate tail cache
    this.#drawHistory();
    this.drawRule();
  }

  /**
   * older entries on top of the history, wrapped at the current width: `[{ kind, text }]` oldest first, text as for
   * write(). Nothing is drawn; the colour in force at a line break is carried to the next row of an entry.
   */
  prependHistory(entries) {
    const rows = [];
    const kinds = [];
    const owners = [];

    for(const { kind, text, fold, render } of entries) {
      const id = fold || render ? ++this.#panelSeq : 0;
      if(fold) this.foldPanel(id, fold.compact, fold.box);
      else if(render) this.onPanelRender(id, render);

      let sgr = '';
      let skip = 0; // the old rows of a marked table, laid out here for this width

      for(const line of String(text).split('\n')) {
        if(skip && skip--) continue;

        const mark = readTableMark(line);

        if(mark) {
          const id = this.#tablePanel(mark);
          for(const row of mark.render(this.width)) rows.push(`${row}${CSI}0m`), kinds.push(kind), owners.push(id);
          skip = mark.rows - 1;
          sgr = '';
          continue;
        }

        owners.push(id);
        const row = sgr + line;
        for(const m of line.matchAll(/\x1b\[([0-9;]*)m/g)) sgr = m[1] === '' || /^0+$/.test(m[1]) ? '' : sgr + m[0];
        rows.push(sgr ? `${row}${CSI}0m` : row);
        kinds.push(kind);
      }
    }

    const r = rewrapRows({ rows, soft: rows.map(() => false), kinds, owner: owners }, this.width);
    const room = Math.max(0, HISTORY_MAX - this.#hist.length);
    const from = Math.max(0, r.rows.length - room);

    /* concat, not unshift, for the same reason as in updatePanel */
    this.#hist = r.rows.slice(from).concat(this.#hist);
    this.#soft = r.soft.slice(from).concat(this.#soft);
    this.#kinds = r.kinds.slice(from).concat(this.#kinds);
    this.#owner = r.owner.slice(from).concat(this.#owner);
    this.#histVer++; // invalidate tail cache

  }

  scrollBy(n) {
    if(this.#closed || this.#held) return false;

    const height = this.top - 1;
    /* enough lines to know whether the wanted position exists */
    const reach = () => Math.max(0, this.#shownCount(this.scrollOff - n + height) + 1 - height);
    let max = reach();

    /* a scroll up past the top of the history draws the next older chunk first; the position counts from the bottom */
    while(!this.rawSource && this.backfill && this.scrollOff - n > max) {
      const chunk = this.backfill(this.width);

      if(!chunk?.length) {
        this.backfill = null;
        break;
      }

      this.prependHistory(chunk);
      max = reach();
    }

    const off = Math.max(0, Math.min(max, this.scrollOff - n));
    if(off === this.scrollOff) return false;

    this.scrollOff = off;
    this.#drawHistory();
    this.drawRule();
    return true;
  }

  /** the first shown row of one of the panels `ids` comes near the top of the transcript; false: none is shown */
  scrollToPanel(ids) {
    if(this.rawSource || this.#closed || this.#held) return false;

    let at = -1;
    let rows = 0;

    for(let i = 0; i < this.#hist.length; i++) {
      if(!this.#shows(this.#kinds[i])) continue;
      if(at < 0 && ids.includes(this.#owner[i])) at = rows;
      rows++;
    }

    if(at < 0) return false;

    /* two rows of what came before stay above it; the line being written counts as a row */
    this.scrollBy(this.scrollOff - Math.max(0, rows + 1 - (this.top - 1) - Math.max(0, at - 2)));
    return true;
  }

  /** the line of the pane's content at screen row y; -1 outside it and on the rows pinned at the bottom */
  paneLineAt(y) {
    const p = this.#paneRows;
    if(!this.pane || !p || y < 1 || y > p.body) return -1;

    return y <= p.head ? y - 1 : y - 1 + this.paneOff;
  }

  /** back to the end of the transcript */
  scrollEnd() {
    return this.scrollBy(this.scrollOff);
  }

  /**
   * the escape string that brings the transcript rows up to date with the history (only the rows that differ), and the
   * rows of the view. A changed row is written over the old one, never blanked first: no flicker. With a pane the row is
   * padded with spaces to the transcript width instead of erased to its end, so the pane's cells are never touched.
   */
  #rowsFrame() {
    const height = this.top - 1;
    const all = this.rawSource ? this.#shownTail(height + this.scrollOff) : [...this.#shownTail(height + this.scrollOff), this.#cur];
    const end = all.length - this.scrollOff;
    const view = all.slice(Math.max(0, end - height), end);
    const old = this.#shown?.width === this.width && this.#shown.pane === !!this.pane ? this.#shown.rows : [];
    const rows = [];
    let s = '';

    for(let r = 0; r < height; r++) {
      const text = view[r] !== undefined ? clip(view[r], this.width) : '';
      const row = this.pane ? `${CSI}0m${text}${CSI}0m${' '.repeat(Math.max(0, this.width - stringWidth(text)))}` : `${CSI}0m${text}${CSI}K`;
      rows.push(row);
      if(old[r] !== row) s += goto(r + 1) + row;
    }

    this.#shown = { width: this.width, rows, pane: !!this.pane };
    return { s, view };
  }

  /* the transcript rows drawn from the history, ending scrollOff lines before its end */
  #drawHistory() {
    const { s, view } = this.#rowsFrame();

    const bar = this.pane ? '' : this.#logBarFrame();

    if(s || bar) this.#write(SAVE + s + bar + RESTORE);
    this.drawPane();
    this.#paintOverlay();

    /* at the end the output goes on after the last line */
    if(this.scrollOff === 0) {
      this.oRow = Math.max(1, view.length);
      this.oCol = stringWidth(this.#cur);
    }
  }

  /** another full-screen view takes over: transcript writes wait, nothing is drawn */
  suspend() {
    this.#held ??= [];
  }

  get suspended() {
    return this.#held !== null;
  }

  /** the layout drawn again (after a resize meanwhile, too), then the held writes */
  resume() {
    const held = this.#held ?? [];
    this.#held = null;

    if(this.#resizePending) {
      this.#resizePending = false;
      this.resize();
    } else this.#layout();

    const kind = this.kind;

    for(const h of held) {
      this.kind = h.kind;
      this.write(h.text);
    }

    this.kind = kind;
  }

  /** the divider column alone, cheap enough for every spinner frame: output that ran over it is mended */
  #paintDivider() {
    if(this.#closed || this.#held) return;

    const s = this.#logBarFrame();
    if(s) this.#write(SAVE + s + RESTORE);
  }

  drawRule() {
    if(this.#held) return;
    this.#paintDivider();
    if(this.rawSource && !this.scrollOff) {
      const label = `${this.rawSource.label}${this.#activity ? ` · ${terminal.stripAnsi(this.#activity)}` : ''}`;
      return this.#drawRuleLine(`${CSI}7m${clip(` ${label} `.padEnd(this.cols), this.cols)}`);
    }
    if(this.scrollOff > 0) {
      const label = `↑ ${this.scrollOff} lines up · PgDn, wheel or any key goes back${this.#activity ? ` · ${terminal.stripAnsi(this.#activity)}` : ''}`;
      return this.#drawRuleLine(`${CSI}7m${clip(` ${label} `.padEnd(this.cols), this.cols)}`);
    }

    /* build the rule line: activity, then progress bar if active, then fill */
    const activityPart = this.#activity ? `─ ${this.#activity} ` : '';
    const progressPart = this.#progressActive ? this._progressBarString() : '';
    /* measured as the activity is: the visible width of the escapes stripped, plus 1 for the blank before the filler */
    const minLen = Math.max(this.#activity ? stringWidth(terminal.stripAnsi(this.#activity)) + 3 : 0, stringWidth(terminal.stripAnsi(progressPart)) + 1);
    const fillCount = Math.max(0, this.cols - minLen);
    const filler = '─'.repeat(fillCount);

    let line = '';
    if(this.#progressActive) {
      line = progressPart + ' ' + filler;
    } else if(this.#activity) {
      line = activityPart + filler;
    }

    this.#drawRuleLine(`${CSI}2m${clip(line, this.cols)}`);
  }

  /** returns a progress bar string like [████████░░░░░░░░] 50% */
  _progressBarString() {
    const filledBlocks = Math.round((this.#progressPercent / 100) * 16);
    const emptyBlocks = 16 - filledBlocks;
    const filled = '\x1b[44;97m█'.repeat(filledBlocks) + '\x1b[0m';
    const empty = '\x1b[100m░'.repeat(emptyBlocks) + '\x1b[0m';
    const percentText = ` ${this.#progressPercent}%`;
    return `[${filled}${empty}]${percentText}`;
  }

  /* the rule row, written only when it changed */
  #drawRuleLine(line) {
    this.#ruleShown = line;
    const s = this.#ruleRegion.moveTo(this.top, 1, this.cols).update([line]);
    if(s) this.#write(SAVE + s + RESTORE);
  }

  /**
   * the status rows, at most every STATUS_MIN_MS: a call inside the gap is merged into one trailing draw, so a burst of
   * network events does not rebuild them each time; `now` draws at once (layout, resize)
   */
  drawStatus(now = false) {
    if(this.#closed || this.#held) return;

    const wait = STATUS_MIN_MS - (Date.now() - this.#statusAt);

    if(!now && wait > 0) {
      this.#statusTimer ??= setTimeout(() => {
        this.#statusTimer = null;
        this.drawStatus();
      }, wait);
      return;
    }

    this.#statusAt = Date.now();

    const lines = timed('drawStatus.lines', () => [].concat(this.#status()).map(l => clip(l ?? '', this.cols - 1)));
    this.#statusShown = lines;
    const s = timed('drawStatus.update', () => this.#statusRegion.moveTo(this.rows - this.statusRows + 1, this.statusRows, this.cols).update(lines));

    if(s) this.#write(SAVE + s + RESTORE);
  }

  /** the slash command shown at column x, row y in the last status row, '' for none */
  statusCommandAt(x, y) {
    return y === this.rows ? commandAt(this.#statusShown[this.statusRows - 1], x) : '';
  }

  /** lines in the input rows instead of the line editor (a dialog), cursor hidden until showCursor() */
  drawInput(lines) {
    if(this.#held) return;
    this.ensureInputRows(lines.length);

    this.#editor = null;
    this.#inputShown = lines.map(l => clip(l, this.cols - 1));
    this.#write(CSI + '?25l' + this.#inputRegion.moveTo(this.inputTop, this.inputRows, this.cols).update(this.#inputShown));
    this.drawStatus();
  }

  /**
   * the line editor's text in the input rows, prompt before it, cont
   * before each line after a newline, the cursor at index cursor. only
   * rows that changed are written, nothing below them is erased, so
   * typing does not flicker. `ghost` is a completion hint drawn dark grey
   * after the text; the cursor stays at `cursor`. `below` are rows drawn
   * under the text (a command form), `above` rows over it (a help pane).
   */
  drawEditor(prompt, cont, text, cursor, ghost = '', below = [], above = []) {
    if(this.#closed || this.#held) return;

    this.#editor = [prompt, cont, text, cursor, ghost, below, above];
    this.#slotDrawn = this.#slotText();

    const first = prompt.replace(PROMPT_SLOT, () => this.#slotDrawn);
    let { lines, row, col } = layoutInput([first, cont], text.replaceAll('\t', ' ') + ghost, cursor, this.cols);
    this.ensureInputRows(above.length + lines.length + below.length);

    /* a completion hint after the text, dark grey, over as many rows as it wraps to; the cursor stays before it */
    if(ghost && lines.length) {
      const head = layoutInput([first, cont], text.replaceAll('\t', ' '), cursor, this.cols).lines;
      const k = head.length - 1;

      if(lines[k]?.startsWith(head[k])) {
        lines[k] = `${head[k]}${CSI}38;5;240m${lines[k].slice(head[k].length)}${CSI}0m`;
        for(let i = k + 1; i < lines.length; i++) lines[i] = `${CSI}38;5;240m${lines[i]}${CSI}0m`;
      }
    }

    /* more rows than fit: keep the cursor's row in view */
    const over = above.slice(0, Math.max(0, this.inputRows - lines.length)).map(l => clip(l, this.cols - 1));
    const room = this.inputRows - over.length;
    const skip = Math.max(0, Math.min(row - room + 1, lines.length - room));
    lines = [...over, ...lines.slice(skip), ...below.map(l => clip(l, this.cols - 1))].slice(0, this.inputRows);

    this.#inputShown = lines;
    const s = this.#inputRegion.moveTo(this.inputTop, this.inputRows, this.cols).update(this.#inputShown);
    this.#write(`${s ? CSI + '?25l' + s : ''}${goto(this.inputTop + over.length + row - skip, col + 1)}${CSI}?25h`);
  }

  showCursor() {
    this.#write(CSI + '?25h');
  }

  /** puts the cursor on the first input row, column 1 */
  moveToInput() {
    this.#write(goto(this.inputTop));
  }

  /** Ctrl-L: empty transcript, output from the top again */
  clear() {
    this.scrollOff = 0;
    this.backfill = null;
    this.#write(`${CSI}r${CSI}2J`);
    this.oRow = 1;
    this.oCol = 0;
    this.#layout();
  }

  /**
   * makes room for an input of `n` rows (at most half the screen). A
   * taller input scrolls the transcript up, a shorter one gives the rows
   * back to it.
   */
  ensureInputRows(n) {
    n = Math.max(1, Math.min(n, Math.floor(this.rows / 2)));
    if(n === this.inputRows || this.#closed || this.#held) return;

    const grow = n - this.inputRows;
    const oldTop = this.top;

    if(grow > 0) {
      /* scroll the transcript up by grow rows while the region is still the old one */
      this.#write(`${SAVE}${goto(this.top - 1)}${'\n'.repeat(grow)}${RESTORE}`);
      this.oRow = Math.max(1, this.oRow - grow);
    }

    this.inputRows = n;
    /* a shrinking input leaves its old rows above the new rule */
    this.#write(`${SAVE}${goto(Math.min(oldTop, this.top))}${CSI}J${RESTORE}`);
    this.#layout();
  }

  /** after SIGWINCH: new size, layout drawn again */
  /** a size change draws at once and again after the burst: a phone keyboard opening sends several, the last size wins */
  #winch() {
    this.resize();
    if(this.#winchTimer) clearTimeout(this.#winchTimer);
    this.#winchTimer = setTimeout(() => {
      this.#winchTimer = null;
      this.resize();
    }, WINCH_SETTLE_MS);
  }

  resize() {
    if(this.#closed) return;

    if(this.#held) {
      this.#resizePending = true; // drawn on resume(), the full-screen view resizes itself
      return void this.onResize?.(windowSize(this.#out)[0]);
    }

    const [newCols, newRows] = windowSize(this.#out);
    if(newCols === this.cols && newRows === this.rows) return; // size unchanged, no redraw needed

    this.#overlay = null; // the owner of the box draws it again for the new size
    this.redraw();
  }

  /**
   * the whole screen drawn again from memory: the size is read again, the visible screen cleared, the history
   * re-wrapped for the width and drawn, then the pane, rule, status and prompt. After a resize, or when the terminal
   * garbled the screen (/redraw). The scrollback above is not touched.
   */
  redraw() {
    if(this.#closed) return;

    if(this.#held) {
      this.#resizePending = true; // drawn on resume()
      return;
    }

    [this.cols, this.rows] = windowSize(this.#out);
    this.inputRows = Math.min(this.inputRows, Math.max(1, Math.floor(this.rows / 2)));
    this.scrollOff = 0;
    if(this.cols >= 80 && !this.pane && this.#paneHidden) this.pane = this.#paneHidden; // a hidden-under-80 pane comes back when wide
    this.#write(`${CSI}r${CSI}0m${goto(1)}${CSI}2J`);
    this.oRow = 1;
    this.oCol = 0;
    this.#layout();
    this.#rewrapHistory();
    this.#drawHistory();
    this.drawRule();
    this.onResize?.(this.cols);
  }

  /** rows the REPL needs for `prompt` and the lines of `cmd` at the current width */
  rowsFor(prompt, cmd, ps2width = 0) {
    let n = 0;

    for(const [k, line] of cmd.split('\n').entries()) n += Math.floor(((k ? ps2width : stringWidth(prompt)) + stringWidth(line)) / this.cols) + 1;

    return n;
  }
}

/** window width in columns minus the panel border, 80 when it cannot be asked */
export function listWidth() {
  const { tui } = runtime;
  /* in the TUI: the room inside a panel of the transcript (a split pane takes the rest of the window) */
  if(tui?.active) return Math.max(30, tui.width - 5);

  try {
    return Math.max(30, (ttyGetWinSize(1)?.[0] ?? 80) - 4);
  } catch(e) {
    return 76;
  }
}
