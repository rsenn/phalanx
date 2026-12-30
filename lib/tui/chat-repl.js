/**
 * Adapts qjs-modules' interactive `REPL` (built-in module 'repl' -
 * /usr/local/lib/quickjs/repl.js, a full-featured readline: history
 * (up/down arrow, ^R reverse-search), line editing (^A/^E/^K/word-motion/
 * kill-ring), persisted-across-sessions history file) to a chat loop
 * instead of a JS eval loop.
 *
 * `REPL#handleCmd()` is the method that runs once a line is submitted -
 * normally it colorizes/evals the line as JS (see repl.js). The stock
 * extension point for a non-JS handler, `run(inputHandler)` (which sets
 * `this.handleInput`), doesn't actually work in this build: `handleCmd()`
 * only consults `this.handleInput` when `hasBignum` is false, but this
 * build has BigFloat, so every submitted line silently takes the
 * BigFloatEnv/evalAndPrintStart path instead, no matter what
 * `run()` was given. Overriding `handleCmd()` directly sidesteps that
 * entirely - confirmed working (including a fix below for a related
 * batching bug) against a real interactive run.
 */
import { isatty, readdir, S_IFDIR } from 'quickjs:os';
import { exit as stdExit, in as stdin, out as stdout } from 'std';
import { fileMode } from '../match.js';
import { expandHome } from '../paths.js';
import { REPL } from 'quickjs:repl';
import { stringWidth, stripAnsi, ttyRead, EAGAIN } from 'terminal';
import { FormView, hasWidget, loadWidget } from './form-view.js';
import { FORM_COMMANDS, readForm } from '../commands/form-line.js';
import { GATEWAY_VIEW } from './instant-commands.js';
import { dialogsOn } from '../config.js';
import { helpOrder, helpRows } from './help-pane.js';
import { gradient } from 'terminal/style';
import { Pager } from './pager.js';
import { dialogKey, pickAnswer, scrollWindow, visibleOptions } from './choose-dialog.js';
import { SessionBrowser } from './session-browser.js';
import { PressCounter, createInterrupt } from './press-counter.js';
import { messageClick } from './open-message.js';
import { STOPS, remoteMark, remoteText, note, replyMark } from '../look.js';
import { clickCard, pinCard, stepCard } from './net-pane.js';
import { runtime } from '../session/runtime.js';
import { install } from '../session/update.js';
import { getcwd } from 'quickjs:os';
import { copyText, putClipboard, saveText } from '../attach/clipboard.js';
import { extractBlocks, joinBlocks, visibleSlice } from './copy-visible.js';
import { red, yellow, bgSgr } from '../ansi.js';
import { onThemeChange, SELECT_BG } from '../palette.js';
import { ThemeEditor } from './theme-editor.js';
import { splitPaste } from './paste.js';
import { pastedPath } from '../attach/attachments.js';
import { menuItems } from './keys-help.js';
import { contextItems } from './menu-context.js';
import { panelLine, picksMany, popupKey, popupLines, popupSelect } from './complete-popup.js';
import { matchArgs } from './match-args.js';
import { PromptBroker } from '../agent/prompt-broker.js';
import { firstEnabled, menuHit, menuKey, menuLines, menuModel, placeMenu } from './menu.js';
import { emptyState, eventDebugLines, inputState, parseKey, parseMouse, pushEvent } from './event-debug.js';
import { pendingText } from './pending-text.js';
import { EMPTY, chordNotice, pickAt } from './prompt-queue.js';
import { abbreviate } from './abbreviate.js';
import { ShellsPanel } from './shells-pane.js';
import { EXIT_OPTIONS, exitQuestion } from './exit-shells.js';

export const PrintError = e => console.log(red(`error: ${e.detail ?? e.message}${e.stack && e.message != 'interrupted' ? '\nstack: ' + e.stack : ''}`));

/* Bright white (not bold-as-in-JS-syntax-colors - just the one plain,
   readable color) instead of the base REPL's live JS-syntax highlighting
   (identifiers/keywords/strings each in a different color, since it
   normally colorizes input as JavaScript for its eval loop - meaningless,
   and visually noisy, for plain chat prompts). showColors=false below
   turns off colorizeJs()/printColorText() entirely, which means the
   prompt text itself is drawn with a single out.puts(this.cmd) call and
   *no* embedded color codes of its own - terminals keep whatever SGR
   (color) state was last set until something changes it, so emitting
   this code (with no trailing reset) as part of ps1 - which gets
   reprinted at the start of every prompt cycle, in readlinePrintPrompt()
   - makes the typed text inherit it too. */
const BRIGHT_WHITE = '\x1b[97m';
const RESET = '\x1b[0m';

/* a steering line that only says stop */
const STOP_WORD = /^(stop|cancel|abort|halt)[.!]?$/i;
/* /js runs at once beside a running turn: no queue, no cancel, #busy untouched (`/queue ...` forms never match) */
const JS_NOW = /^\/js(\s|$)/;

/** the widest cell of each column over the rows that have cells */
const cellWidths = rows => {
  const w = [];
  for(const r of rows) if(r) r.forEach((c, i) => (w[i] = Math.max(w[i] ?? 0, stringWidth(c))));
  return w;
};

/**
 * the columns to show in `room` cells: all, then the ones named in `drop` (in that order) are left out until the
 * widest row fits
 */
function keepColumns(rows, drop, room) {
  const w = cellWidths(rows);
  const keep = w.map((_, i) => i);
  const total = () => keep.reduce((n, i) => n + w[i], 0) + 2 * (keep.length - 1);

  for(const d of drop) {
    if(total() <= room) break;
    keep.splice(keep.indexOf(d), 1);
  }

  return { keep, w };
}

/** row k as aligned columns of `keep`, separated by two spaces; the last column is not padded */
const columns = (rows, k, { keep, w }) =>
  keep.map((i, j) => (j === keep.length - 1 ? (rows[k][i] ?? '') : (rows[k][i] ?? '') + ' '.repeat(Math.max(0, w[i] - stringWidth(rows[k][i] ?? ''))))).join('  ');

/** the keys that scroll the transcript (PgUp/PgDn, with Ctrl or Alt): they do not return it to the end first */
const SCROLL_KEYS = new Set(['\x1b[5~', '\x1b[6~', '\x1b[5;5~', '\x1b[6;5~', '\x1b[5;3~', '\x1b[6;3~', '\x1b\x1b[5~', '\x1b\x1b[6~']);

/** Ctrl-X and then this key: a view of the split pane */
const SPLIT_CHORD = { d: '/split diff', g: '/split git', s: '/split status', n: '/split net', q: '/split quota', c: '/split context', o: '/split off', '0': '/split off', '\t': '/split next' };

const UP_DOWN = new Set(['\x1b[A', '\x1bOA', '\x1b[B', '\x1bOB']);

/* a command line with a form is one line: 'a\n  b' -> 'a b' */
const oneLine = s => s.replace(/[ \t]*[\r\n]\s*/g, ' ');

export class ChatREPL extends REPL {
  #busy = false;
  #queue = [];
  #watched = []; // queued lines whose sender wants to know their fate: { line, tell }
  /* Ctrl-C / Esc aborted the running turn: the queue waits for the next prompt */
  #interrupted = false;
  #interruptedAt = 0;
  #chordX = false;
  /** the number typed after Ctrl-X (columns for < and >), 0 for none */
  #chordN = 0;
  /** the divider is being dragged (a left press on it, no release yet) */
  #drag = false;
  /** the log's scrollbar is being dragged, like #barDrag */
  #logDrag = null;
  /** the pane's scrollbar is being dragged: the row of the thumb the pointer holds, null: not */
  #barDrag = null;
  /** the open context menu: { model, cursor, box, at }, null when closed (openMenu) */
  #menu = null;
  /* the input-event popover (Ctrl-X M): { log, total, state } while open, else null */
  #evDbg = null;
  /** the open completion popup: { tab, pos, cursor, box }, null when closed (showCompletions) */
  #comp = null;
  #front = false;
  #prefill = '';
  /** (text) called when the suggestion is set, taken or dropped: the session keeps it over a restart (repl.js) */
  onPrefillChange = null;
  #current = null; /* the line #run() is handling */
  #frontQueued = false;
  /** called whenever the queue of pending prompts changed (repl.js saves the session and redraws the status) */
  onQueue = null;
  #root;

  #onAbort;
  /** Esc three times within 2 s: stop the whole turn, not just the running step */
  #escRun = new PressCounter(3, 2000);
  /* the failsafe: three Ctrl-C within 2 s end the process at once, whatever state the turn is in */
  #killRun = new PressCounter(3, 2000);
  #haltedAt = 0; // when #haltAll last ran
  /* Ctrl-C while a request runs: 1st aborts it, a 2nd within 2 s stops everything */
  #intRun = createInterrupt(2000);
  /** called when the whole turn is to stop (repl.js sets its stop flag and aborts what runs) */
  onStop = null;

  /* hooks for lib/agent/control-socket.js: onIdle() once every submitted line
     has been handled, onPrompt(kind, text) when a question is put to the
     terminal user */
  onIdle;
  onPrompt;
  /* every ask_open / ask_resolved of `prompts`, sent to the control socket clients by repl.js */
  onPromptEvent;
  /** the open approvals and questions, one entry each, whoever answers (lib/agent/prompt-broker.js) */
  prompts = new PromptBroker(ev => this.onPromptEvent?.(ev));

  /* lib/tui/tui.js layout while it is active: the line editor is drawn in its
     input rows, see the overrides at the end of the class */
  tui = null;

  /* key hooks: Shift-Tab or Alt-Tab cycles the mode, Ctrl-O toggles verbose */
  onCycleMode;
  onToggleVerbose;
  /** called with 'reasoning' or 'messages' (Alt-R, Alt-A) */
  onToggleCollapse;
  /** Ctrl-W with no argument; 'wrap' (Alt-W), 'color' (Alt-C) or 'all' (Alt-H) flips that switch of the raw view */
  onToggleRaw;
  /** Alt-V: the main pane shows the conversation, the status log, the agents' log */
  onNextView;
  #historyPath;
  /** called with every line typed on the terminal (not remote ones), repl.js shows it to the Web UI */
  onTyped;
  /** called with the typed line every time it is drawn (the /report pane follows it) */
  onLineDrawn;
  /* edited-but-not-submitted history entries: index => text */
  #drafts = new Map();

  /* Up/Down keep an edited entry: it is stashed, and comes back when you return to it */
  /* Ctrl-X y: the replies, reasoning and tool calls on screen go to the clipboard as plain text (tool results do not) */
  #copyVisible() {
    const t = this.tui?.transcriptState?.();
    const sl = t && visibleSlice(t.hist, t.kinds, t.soft, t.owner, t.scrollOff, t.top - 1, t.verbose);
    const blocks = sl ? extractBlocks(t.hist, t.kinds, t.soft, t.owner, sl.first, sl.last, { replyMark: replyMark(), verbose: t.verbose }) : [];
    if(!blocks.length) return void console.log(note('copy: no replies, reasoning or tool calls on screen'));
    copyText(joinBlocks(blocks), 'Visible replies');
    console.log(note(`copied ${blocks.length} block${blocks.length === 1 ? '' : 's'} to the clipboard`));
  }

  #stashDraft() {
    const { history, historyIndex: i } = this;
    if(i >= 0 && i < history.length && this.cmd !== history[i]) this.#drafts.set(i, this.cmd);
  }

  #restoreDraft() {
    const text = this.#drafts.get(this.historyIndex);
    if(text !== undefined) {
      this.cmd = text;
      this.cursorPos = text.length;
    }
  }

  historyPrevious() {
    if(this.lineMove(-1)) return;
    this.#stashDraft();
    super.historyPrevious();
    this.#restoreDraft();
  }

  /**
   * Down on the newest history entry with text in the input starts one new empty entry (only one: on an empty
   * newest entry it does nothing); the empty entry is dropped again when a line is added
   */
  historyNext() {
    const { history } = this;

    const atNewest = this.cmd !== '' && this.historyIndex === history.length - 1;

    if(atNewest) {
      if(this.lineMove(1)) return;
      this.#stashDraft();
      history.push('');
      this.historyIndex = history.length - 1;
      this.cmd = '';
      this.cursorPos = 0;
      return;
    }

    if(this.lineMove(1)) return;
    this.#stashDraft();
    super.historyNext();
    this.#restoreDraft();
  }

  historyAdd(str) {
    if(this.#secret) return;
    const { history } = this;
    if(history.length && history[history.length - 1] === '') history.pop();
    this.#drafts.clear();
    return super.historyAdd(str);
  }

  /** the prompt proposed to the user: drawn dark grey on the empty input line, cursor at column 0, Tab takes it (getCompletions) */
  setPrefill(text) {
    this.#prefill = String(text ?? '').replace(/\s*\n\s*/g, ' ').trim();
    this.onPrefillChange?.(this.#prefill);
    if(this.#tuiOn && !this.cmd) this.render();
  }

  /** a named session keeps its own history file */
  historyFile() {
    return this.#historyPath ?? super.historyFile();
  }

  /** (cols, label) => the pager's header line, else reverse video */
  pagerHeader;

  /** slash commands Tab completes at the start of the line ('/cd', ...) */
  commandNames = [];

  /**
   * (line) => boolean: lines handled at once even while the model works
   * (flags and read-only reports); `onImmediate(line)` runs them beside the
   * running request instead of queueing them behind it. Everything else
   * waits its turn, a line that changes the conversation must not overlap.
   */
  immediate = null;
  /** the model name now in use, to see whether a /model line changed it */
  getModel = null;
  onImmediate = null;

  /**
   * (command, words before the cursor's word, the word) => candidate words
   * for the argument of a slash command, [] when it takes none, null to
   * leave it to the filename completion
   */
  argCompleter = null;

  /* (line, candidate) -> its row in the completion box, null: the word */
  argLabel = null;

  get busy() {
    return this.#busy;
  }

  /** true while the queue sits idle after an interrupt, waiting for a new prompt or /queue next */
  get paused() {
    return !this.#busy && this.#queue.length > 0;
  }

  /**
   * @param {string} name    ps1 prefix (e.g. "you" -> "you> ")
   * @param {(line: string) => Promise<void>} onLine  called once per
   *   submitted, non-empty, non-directive line, one at a time (a line
   *   submitted while a previous one is still being handled is queued,
   *   not run concurrently - see #run() below); the REPL prompt doesn't
   *   reappear until every queued onLine() call has settled.
   * @param {string} [root] project root, for Tab-completing paths.
   * @param {() => boolean} [onAbort] called on Ctrl-C before the base
   *   REPL's own handling (see sigintHandler() below); should cancel
   *   whatever request is currently in flight and return true if it did,
   *   false if nothing was actually pending.
   */
  constructor(name, onLine, root = '.', onAbort, historyPath) {
    super(name, false);
    loadWidget();
    this.#historyPath = historyPath ?? null;
    this.onLine = onLine;
    this.#root = root;
    /* a cancel or a steer declines every open prompt first, or the tool loop would wait on it forever */
    this.#onAbort = onAbort && (() => (this.prompts.cancelAll('cancel'), onAbort()));
    this.showColors = false;
    /* the base REPL's JavaScript aids (red prompt while the input does not parse, live result preview of a typed
       property chain) are for code: chat text and slash commands are neither */
    this.syntaxCheck = false;
    this.preview = false;
    /* line editing only when input is a terminal: the base REPL decides
       from stdout alone, but a script feeding stdin needs piped mode too */
    this.piped ||= !isatty(stdin.fileno());
    this.setPromptName(name);
    /* the prompt carries the gradient: a theme change makes it again (the next redraw shows it) */
    let promptPending = false;
    onThemeChange(() => {
      if(promptPending) return;
      promptPending = true;
      /* a load or an edit moves several entries: one prompt for all of them */
      Promise.resolve().then(() => {
        promptPending = false;
        this.setPromptName(this.promptName);
      });
    });
    this.inspectOptions.maxStringLength = Infinity;
    this.historyLoad(); // also registers historySave() as a cleanup handler

    const cycle = () => void this.onCycleMode?.();
    this.commands['\x1b[Z'] = cycle; // Shift-Tab
    this.commands['\x1b\t'] = cycle; // Alt-Tab, where the window manager lets it through
    this.commands['\x0f'] = () => void this.onToggleVerbose?.(); // Ctrl-O
    this.commands['\x17'] = () => void this.onToggleRaw?.(); // Ctrl-W
    this.commands['\x1bw'] = () => void this.onToggleRaw?.('wrap'); // Alt-W
    this.commands['\x1bc'] = () => void this.onToggleRaw?.('color'); // Alt-C
    this.commands['\x1bh'] = () => void this.onToggleRaw?.('all'); // Alt-H
    this.commands['\x1bv'] = () => void this.onNextView?.(); // Alt-V
    this.commands['\x1br'] = () => void this.onToggleCollapse?.('reasoning'); // Alt-R
    this.commands['\x1ba'] = () => void this.onToggleCollapse?.('messages'); // Alt-A
    /* Ctrl-X Ctrl-S sends the typed prompt now, ahead of the queue, cancelling the running request; Ctrl-S alone stays the search */
    const search = this.commands['\x13'];
    this.commands['\x18'] = () => void (this.#chordX = true);
    this.commands['\x13'] = function(k) {
      if(!this.#chordX) return search.call(this, k);
      this.#chordX = false;
      this.#sendNow();
    };
    /* the split pane: F2 next view, Shift-F2 the one before, Alt-1..6 diff/git/status/net/quota/context, Alt-0 off, Alt-\\ on or off;
       Ctrl-X then d, g, s, n, q, c, o (off) or Tab does the same where the terminal does not pass the others */
    for(const k of ['\x1bOQ', '\x1b[12~']) this.commands[k] = () => void this.runNow('/split next');
    for(const k of ['\x1b[1;2Q', '\x1b[24~']) this.commands[k] = () => void this.runNow('/split prev');
    ['diff', 'git', 'status', 'net', 'quota', 'context'].forEach((m, i) => (this.commands[`\x1b${i + 1}`] = () => void this.runNow(`/split ${m}`)));
    this.commands['\x1b0'] = () => void this.runNow('/split off');
    this.commands['\x1b\\'] = () => void this.runNow('/split');
    /* Alt-←/→: the divider 2 columns left or right */
    this.commands['\x1b[1;3D'] = () => void (this.tui?.pane && this.tui.widenPane(2));
    this.commands['\x1b[1;3C'] = () => void (this.tui?.pane && this.tui.widenPane(-2));
    /* with Shift: 8 columns */
    this.commands['\x1b[1;4D'] = () => void (this.tui?.pane && this.tui.widenPane(8));
    this.commands['\x1b[1;4C'] = () => void (this.tui?.pane && this.tui.widenPane(-8));
    /* the context menu: Alt-M, Ctrl-X then m, or a right click (handleMouse) */
    this.commands['\x1bm'] = () => void this.openMenu();
    /* PgUp/PgDn scroll the transcript back and forth by a page, Ctrl by half a page, Alt to the top / the end of the
       history; the pane scrolls with Ctrl-X then PgUp/PgDn (the TUI keeps its own history) */
    const page = () => Math.max(1, this.tui.top - 2);
    this.commands['\x1b[5~'] = () => void this.tui?.scrollBy(-page());
    this.commands['\x1b[6~'] = () => void this.tui?.scrollBy(page());
    this.commands['\x1b[5;5~'] = () => void this.tui?.scrollBy(-Math.max(1, page() >> 1));
    this.commands['\x1b[6;5~'] = () => void this.tui?.scrollBy(Math.max(1, page() >> 1));
    /* Alt-PgUp/PgDn: a page of the pane while one is open; otherwise to the top / the end (tmux sends ESC ESC [5~) */
    for(const k of ['\x1b[5;3~', '\x1b\x1b[5~']) this.commands[k] = () => void (this.tui?.pane ? this.tui.scrollPane(-page()) : this.tui?.scrollBy(-Number.MAX_SAFE_INTEGER));
    for(const k of ['\x1b[6;3~', '\x1b\x1b[6~']) this.commands[k] = () => void (this.tui?.pane ? this.tui.scrollPane(page()) : this.tui?.scrollEnd());
    /* Alt-Up/Down: one line of the pane, in the net view the card above /
       below; Alt-Home/End to its top / bottom */
    const step = n => this.tui?.pane && (runtime.split?.mode === 'net' ? stepCard(this.tui, n) : this.tui.scrollPane(n));
    for(const k of ['\x1b[1;3A', '\x1b\x1b[A']) this.commands[k] = () => void step(-1);
    for(const k of ['\x1b[1;3B', '\x1b\x1b[B']) this.commands[k] = () => void step(1);
    /* Alt-Enter: pins the picked connection; with none picked it is a newline as before */
    for(const k of ['\x1b\r', '\x1b\n']) {
      const newline = this.commands[k];
      this.commands[k] = function(key) {
        if(!(this.tui?.pane && runtime.split?.mode === 'net' && pinCard(this.tui))) return newline?.call(this, key);
      };
    }
    for(const k of ['\x1b[1;3H', '\x1b\x1b[H', '\x1b[7;3~', '\x1b\x1b[7~']) this.commands[k] = () => void (this.tui?.pane && this.tui.scrollPane(-Number.MAX_SAFE_INTEGER));
    for(const k of ['\x1b[1;3F', '\x1b\x1b[F', '\x1b[8;3~', '\x1b\x1b[8~']) this.commands[k] = () => void (this.tui?.pane && this.tui.scrollPane(Number.MAX_SAFE_INTEGER));
  }

  /** the prompts waiting behind the running one, oldest first */
  get queue() {
    return [...this.#queue];
  }

  /** removes the pending prompt number `n` (1-based), returns it or undefined */
  dropQueued(n) {
    const [gone] = this.#queue.splice(n - 1, 1);
    if(gone !== undefined) this.#queueChanged();
    return gone;
  }

  clearQueue() {
    const n = this.#queue.length;
    this.#queue.length = 0;
    if(n) this.#queueChanged();
    return n;
  }

  /** interrupts the running request; the queue then runs in order (the drain in #run). Returns how many prompts will be sent. */
  flushQueue() {
    const n = this.#queue.length;
    if(!n) return 0;
    if(this.#busy) {
      this.#interrupted = false;
      this.#abort('send queued now');
    } else {
      this.#run(this.#queue.shift());
      this.#queueChanged();
    }
    return n;
  }

  /** prompt `n` (1-based) goes first and a running request is interrupted for it; returns it, undefined for a bad n */
  pickQueued(n) {
    const r = pickAt(this.#queue, n);
    if(!r) return undefined;
    this.#queue = [r.picked, ...r.rest];
    if(this.#busy) {
      this.#interrupted = false;
      this.#abort('send queued now');
    } else this.#run(this.#queue.shift());
    this.#queueChanged();
    return r.picked;
  }

  /** puts prompts saved with a session back: they run one after the other, the first at once when nothing runs */
  restoreQueue(list) {
    for(const expr of list) {
      if(this.#busy) this.#queue.push(expr);
      else this.#run(expr);
    }

    this.#queueChanged();
  }

  /* a watched line that left the queue without being run was dropped. A microtask later: a line is taken off the
     queue before it is run */
  #checkWatched() {
    const left = [...this.#queue];
    this.#watched = this.#watched.filter(({ line, tell }) => {
      const i = left.indexOf(line);
      if(i < 0) return void tell('dropped');
      left.splice(i, 1);
      return true;
    });
  }

  #queueChanged() {
    if(this.#watched.length) queueMicrotask(() => this.#checkWatched());
    this.onQueue?.();
    if(this.#tuiOn) this.tui.drawStatus();
  }

  /** Ctrl-X Ctrl-S: the typed line goes first, a running request is cancelled for it; idle it is just submitted */
  #sendNow() {
    if(!this.cmd.trim()) {
      /* an empty line: send what is queued */
      const n = this.flushQueue();
      if(this.#tuiOn) this.tui.write(`\x1b[2m${n ? chordNotice(n) : EMPTY}\x1b[0m\n`);
      return;
    }

    this.#front = true;
    this.#frontQueued = false;
    this.handleKey('\r');
    this.#front = false;

    if(this.#frontQueued) this.#abort('send now');
    this.#frontQueued = false;
  }

  /** Ctrl-X Ctrl-S for a remote line (control socket): `expr` goes first, a running request is cancelled for it */
  sendNow(expr, from, source = 'send now', tell) {
    this.#front = true;
    this.#frontQueued = false;
    this.handleCmd(expr, from, tell);
    this.#front = false;

    if(this.#frontQueued) this.#abort(source);
    this.#frontQueued = false;
  }

  /**
   * opens the context menu: what applies to the block or pane at `at` first
   * (menu-context.js). `at` is the 1-based cell it was asked for, the box is
   * moved inside the transcript; without one it sits in the lower left
   * corner. Returns whether it opened.
   */
  openMenu(at) {
    if(!this.#tuiOn || this.#pager || this.#dialog) return false;

    const tui = this.tui;
    const onPane = !!(at && tui.pane && at.x > tui.width);
    const open = at && !onPane ? tui.clickAt(at.x, at.y, { anyColumn: true }) : null;
    const { title, items } = contextItems(menuItems(), { running: this.#busy, pane: !!tui.pane, onPane, raw: !!tui.rawSource, open, copy: copyText });
    const model = menuModel(items);
    const cols = onPane ? tui.cols : tui.width;
    const box = menuLines(model, { cursor: firstEnabled(model), title, maxWidth: Math.min(cols, 48), maxHeight: tui.top - 1 });
    const pos = placeMenu(box, at ?? { x: 2, y: tui.top }, cols, tui.top - 1);

    this.#menu = { model, cursor: firstEnabled(model), box, at: pos, title };
    this.tui.setOverlay({ lines: box.lines, x: pos.x, y: pos.y });
    return true;
  }

  /** opens the input-event popover (lower right of the transcript), a second call closes it; returns whether it is open */
  toggleEventDebug() {
    if(this.eventDebugOpen) return this.closeEventDebug(), false;
    if(!this.#tuiOn || this.#pager || this.#dialog) return false;
    this.closeMenu();
    this.#evDbg = { log: [], total: 0, state: emptyState() };
    this.#eventDebugDraw();
    return true;
  }

  /** the popover is open (a resize drops the box, then it is closed too) */
  get eventDebugOpen() {
    if(this.#evDbg && !this.tui?.overlay) this.#evDbg = null;
    return !!this.#evDbg;
  }

  closeEventDebug() {
    if(!this.#evDbg) return;
    this.#evDbg = null;
    this.tui?.setOverlay(null);
  }

  /* adds an event to the log and the state, draws the box again */
  #eventDebugAdd(ev) {
    const d = this.#evDbg;
    d.log = pushEvent(d.log, ev);
    d.total++;
    d.state = inputState(d.state, ev);
    this.#eventDebugDraw();
  }

  #eventDebugDraw() {
    const d = this.#evDbg;
    const box = eventDebugLines(d.log, { maxWidth: Math.min(this.tui.width, 64), maxHeight: Math.min(14, this.tui.top - 1), total: d.total, state: d.state });
    const pos = placeMenu(box, { x: this.tui.width, y: this.tui.top }, this.tui.width, this.tui.top - 1);
    this.tui.setOverlay({ lines: box.lines, x: pos.x, y: pos.y });
  }

  /** the menu is open (a resize drops the box, then it is closed too) */
  get menuOpen() {
    if(this.#menu && !this.tui?.overlay) this.#menu = null;
    return !!this.#menu;
  }

  closeMenu() {
    if(!this.#menu) return;
    this.#menu = null;
    this.tui?.setOverlay(null);
  }

  /* draws the box again with the cursor on another row */
  #menuRedraw() {
    const m = this.#menu;
    m.box = menuLines(m.model, { cursor: m.cursor, title: m.title, maxWidth: m.box.width, maxHeight: m.box.height, first: m.box.first });
    this.tui.setOverlay({ lines: m.box.lines, x: m.at.x, y: m.at.y });
  }

  /* an item was chosen: the menu closes, then the item does what its shortcut does */
  #menuChoose(item) {
    this.closeMenu();
    const run = item.run;
    if(typeof run === 'function') return void run();
    if(typeof run === 'string') return void this.runNow(run);
    if(run?.key === '\x03') return void this.sigintHandler();

    /* raw keys, one after the other as if typed */
    for(const k of run?.key.match(/\x1b\[[\d;]*[A-Za-z~]|\x1b.|[^]/g) ?? []) this.handleKey(k);
  }

  #menuKey(keys) {
    const r = menuKey(this.#menu.model, this.#menu.cursor, keys);
    if(r.action === 'close') return void this.closeMenu();
    if(r.action === 'choose') return void this.#menuChoose(r.item);

    if(r.cursor !== this.#menu.cursor) {
      this.#menu.cursor = r.cursor;
      this.#menuRedraw();
    }
  }

  /** a command line from a shortcut key: runs at once, beside a running request, without touching the line being typed */
  runNow(line) {
    if(this.onImmediate) Promise.resolve(this.onImmediate(line)).catch(PrintError);
    else this.restoreQueue([line]);
  }

  /** New prompt text (the model name) after a /model switch. */
  setPromptName(name) {
    this.promptName = name;
    this.ps1 = this.piped ? name + '> ' : `${gradient('◆', STOPS.slice(0, 1))} ${BRIGHT_WHITE}${name}${RESET} ${gradient('❯❯', STOPS.slice(1))} ${BRIGHT_WHITE}`;
  }

  /**
   * Base REPL's own Ctrl-C (see /usr/local/lib/quickjs/repl.js's
   * sigintHandler()) just forwards to readline, which without a request
   * in flight is the desired "press again to quit" behavior - but with one
   * in flight, forwarding it the same way did nothing to the actual
   * pending chat()/chatStream() call (it kept running in the background)
   * and a second, impatient press then killed the whole app instead of
   * just that one request. Ask `onAbort` (repl.js wires it to the active
   * client's abort()) whether there's actually a request to cancel first -
   * if so, cancel it and stop there; otherwise fall through to the base
   * behavior unchanged.
   */
  sigintHandler(arg) {
    /* the 3rd press quits, also when the stop that the first two started took longer than the 2 s window */
    const afterStop = Date.now() - this.#haltedAt < 5000;
    if(this.#killRun.press() || afterStop) return this.#shellsRunning() ? void this.requestExit(1) : this.#forceQuit('Ctrl-C ×3');

    /* idle: the base behaviour (an empty line asks to press again to quit) */
    if(!this.#busy) {
      /* 2 s after an interrupt a 2nd Ctrl-C still stops the sub-agents */
      if(Date.now() - this.#interruptedAt < 2000) return void this.#haltAll('Ctrl-C ×2');
      this.#intRun.reset();
      return super.sigintHandler(arg);
    }

    /* a running request is never quit by Ctrl-C: the 1st press aborts it, the 2nd within 2 s halts everything */
    if(this.#intRun.press() === 'stop') this.#haltAll('Ctrl-C ×2');
    else if(this.#abort('Ctrl-C')) {
      this.#interrupted = true;
      this.#interruptedAt = Date.now();
      const what = this.#pendingText();
      this.tui?.write(what ? `\n(interrupted - Ctrl-C again within 2 s also stops: ${what})\n` : '\n(interrupted)\n');
    }
  }

  /* Ctrl-D with a request running and nothing typed is the failsafe: die now (the base one would exit the loop with status 0) */
  controlD() {
    if(this.#busy && !this.editorMode && this.cmd.length === 0) this.#forceQuit('Ctrl-D while a request runs');
    return super.controlD();
  }

  #shellsRunning() {
    return !this.piped && !this.#exiting && (this.shells?.active().length ?? 0) > 0;
  }

  #exiting = false;

  /**
   * quits; with shell jobs running it asks first (lib/tui/exit-shells.js): stop them and exit, leave them running
   * and exit, or stay. Nothing is killed without that answer, except by a signal.
   */
  async requestExit(code = 0) {
    if(!this.#shellsRunning()) return this.exit(code);

    this.#exiting = true;
    let k;

    try {
      k = await this.choose(exitQuestion(this.shells.active()), EXIT_OPTIONS);
    } finally {
      this.#exiting = false;
    }

    if(k === 2) return;
    if(k === 1) {
      const kept = this.shells.detach();
      console.log(note(`left running: ${kept.map(j => `${j.id} (${j.logPath})`).join(', ') || 'nothing'}`));
    }

    this.exit(code);
  }

  /* quits: a cleanup handler that throws must not keep the process alive, every one runs, then std.exit */
  exit(code = 0) {
    try {
      this.onExit?.();
    } catch(e) {}

    for(const handler of this.cleanupHandlers) {
      try {
        handler.call(this);
      } catch(e) {}
    }

    this.running = false;
    stdExit(code);
  }

  /**
   * Dies now: the terminal is given back (screen reset, mouse off), nothing else runs - no save, no queue, no cleanup handlers.
   * For a turn that cannot be stopped any other way (a stuck request, a zombie sub-agent).
   */
  #forceQuit(keys) {
    try {
      this.tui?.close();
    } catch(e) {}

    stdout.puts(`\n■ force quit (${keys})\n`);
    stdout.flush();
    stdExit(1);
  }

  /* what cancelled the last request, null when nobody did; a turn row records it */
  abortSource = null;

  #abort(source) {
    this.abortSource = source;
    return this.#onAbort?.();
  }

  /** the whole loop: the queue stays (only /stop clears it), every loop of the turn ends, the prompt is idle */
  #haltAll(keys, clear = false) {
    const what = this.#pendingText();
    if(clear) this.clearQueue();
    this.#haltedAt = Date.now();
    this.#interrupted = false;
    this.#interruptedAt = 0;
    this.onStop?.(keys);
    this.#abort(keys);
    this.tui?.write(`\n\x1b[1;31m■ stopped\x1b[0m\x1b[2m - ${keys}: the running request${what ? `, ${what}` : ''} interrupted\x1b[0m\n`);
  }

  /** what a stop would end besides the running request: '2 queued prompts, 1 sub-agent, 1 delegated run', '' when nothing
   (pendingSubAgents and pendingPeerRuns are hooks the session sets) */
  #pendingText() {
    return pendingText({ queued: this.#queue.length, subAgents: this.pendingSubAgents?.() ?? 0, peerRuns: this.pendingPeerRuns?.() ?? 0 });
  }

  /**
   * Esc interrupts the running request, like Ctrl-C (and like Claude Code).
   * The base line editor takes a lone ESC byte as the start of an escape
   * sequence and waits for the next key, so Esc alone did nothing there. A
   * terminal sends a lone Esc key press as a read of exactly one 0x1b byte,
   * while arrow keys, Alt-keys and the rest arrive as one read with the whole
   * sequence: that is the difference used here. (A sequence that a slow link
   * splits right after its ESC byte is taken for an Esc press.) With no
   * request running a lone Esc is ignored (the editor would otherwise
   * swallow the next key as an Alt chord); while a dialog is open the byte
   * goes to the base editor as before.
   */
  termReadHandler() {
    if(this.piped) return super.termReadHandler();

    const l = ttyRead(stdin.fileno(), this.readBuf.buffer, 0, this.readBuf.length);
    if(l == -EAGAIN) return;
    /* 0 or EIO (-5): the terminal is gone and stays readable, the loop would spin */
    if(l === 0 || l === -5) return void this.exit(129);

    /* a lone Esc closes the context menu */
    if(l === 1 && this.readBuf[0] === 0x1b && this.menuOpen) return void this.closeMenu();
    if(l === 1 && this.readBuf[0] === 0x1b && this.eventDebugOpen) return void this.closeEventDebug();

    /* a lone Esc in a dialog is its way out (the last option), like Esc Esc */
    if(l === 1 && this.readBuf[0] === 0x1b && this.#dialog) return void this.handleKey('\x1b\x1b');

    /* a lone Esc closes the shells panel */
    if(l === 1 && this.readBuf[0] === 0x1b && this.#shellsPane) return void this.handleKey('\x1b');

    /* a lone Esc closes a form, modal or docked, and clears the typed line */
    if(l === 1 && this.readBuf[0] === 0x1b && (this.#form || this.#dockRows().length)) return void this.handleKey('\x1b');

    if(l === 1 && this.readBuf[0] === 0x1b && !this.#dialog) {
      /* idle, a lone Esc is dropped: handed to the editor it would swallow the next key as an Alt chord */
      if(!this.#busy) return void this.#escRun.reset();

      if(this.#escRun.press()) {
        this.#haltAll('Esc ×3');
      } else if(this.#abort('Esc')) {
        this.#interrupted = true;
        this.tui?.write('\n(interrupted)\n');
      }
      return;
    }

    for(let i = 0; i < l; i++) this.handleByte(this.readBuf[i]);
  }

  /**
   * Tab completion: slash-command names at the start of the line, else a
   * filesystem path relative to the root. A typed ~ or ~user stays as
   * typed, an absolute path is taken as is, after /cd only directories
   * are offered. Returns the base REPL's { tab, pos, ctx } shape: tab the
   * replacement candidates, pos how much of the word is already typed.
   *
   *   '/mo'          -> ['/mode ', '/model ']
   *   '/cd ~/Sou'    -> ['~/Sources/']
   *   'see /usr/inc' -> ['/usr/include/']
   */
  getCompletions(line, pos) {
    if(!line && this.#prefill) {
      const text = this.#prefill;
      this.#prefill = '';
      this.onPrefillChange?.('');
      return { tab: [text], pos: 0, ctx: {} };
    }

    const start = line.slice(0, pos).search(/[^\s]*$/);
    const word = line.slice(start, pos);

    if(start === 0 && word.startsWith('/') && !word.includes('/', 1)) {
      const names = this.commandNames.filter(n => n.startsWith(word));
      if(names.length) return { tab: names.map(n => n + ' '), pos: word.length, ctx: {} };
    }

    const arg = this.argCandidates(line.slice(0, pos));
    if(arg) return { tab: arg.names.map(n => (n.endsWith('=') ? n : n + ' ')), pos: arg.word.length, word: arg.word, ctx: {} };

    const dirsOnly = /^\/cd\s+$/.test(line.slice(0, start));
    const slash = word.lastIndexOf('/');
    const dirPart = slash === -1 ? '' : word.slice(0, slash + 1);
    const prefix = slash === -1 ? word : word.slice(slash + 1);

    /* ~ alone (no slash yet): complete it to ~/ */
    if(/^~[^/]*$/.test(word) && expandHome(word + '/') !== word + '/') return { tab: [word + '/'], pos: word.length, ctx: {} };

    const real = expandHome(dirPart);
    const base = real.startsWith('/') ? real || '/' : this.#root === '.' ? real || '.' : real ? `${this.#root}/${real}` : this.#root;
    const [names] = readdir(base);

    const tab = (names ?? [])
      .filter(name => name !== '.' && name !== '..' && name.startsWith(prefix))
      .sort()
      .map(name => ({ name, isDir: fileMode(`${base.replace(/\/$/, '')}/${name}`) == S_IFDIR }))
      .filter(({ isDir }) => isDir || !dirsOnly)
      .map(({ name, isDir }) => dirPart + name + (isDir ? '/' : ''));

    return { tab, pos: word.length, ctx: {} };
  }

  /**
   * The candidates for the argument being typed after a slash command
   * ('/mode pl' -> plan), or null when the line is not such a command or the
   * command leaves its argument to the filename completion.
   *
   * @param {string} text  the line up to the cursor
   * @returns {{names: string[], word: string}|null}
   */
  argCandidates(text) {
    const m = /^(\/[a-z-]+)\s+([\s\S]*)$/.exec(text);
    if(!m || !this.argCompleter) return null;

    const words = m[2].split(/\s+/);
    const word = words.pop();
    const names = this.argCompleter(m[1], words, word);

    return names ? { names: matchArgs(names, word), word } : null;
  }

  /**
   * What Tab would add to a slash command typed at the start of the line,
   * shown dark grey after the cursor: the part the matching commands have
   * in common ('/mo' -> 'de', for /mode and /model). '' when nothing would
   * be added, the cursor is not at the end or the line is not a command name.
   */
  ghost() {
    const line = this.cmd;
    if(!line && this.#prefill) return this.#prefill;   /* the proposed prompt, Tab takes it */
    if(this.cursorPos !== line.length || !line.startsWith('/')) return '';

    /* an argument: what the matching candidates have in common beyond the typed word */
    if(/\s/.test(line)) {
      const arg = this.argCandidates(line);
      if(!arg?.names.length) return '';

      let common = arg.names[0];
      for(const n of arg.names) while(!n.startsWith(common)) common = common.slice(0, -1);
      return common.startsWith(arg.word) ? common.slice(arg.word.length) : '';
    }

    const names = this.commandNames.filter(n => n.startsWith(line));
    if(!names.length) return '';

    let common = names[0];
    for(const n of names) while(!n.startsWith(common)) common = common.slice(0, -1);

    return common.slice(line.length);
  }

  /* Enter always submits: the base REPL's continuation() parses the line
     as JavaScript and keeps it open while a bracket/quote/regex is
     unterminated, so "/model list" (a leading "/" starts a regex literal)
     just printed "  ..." continuation lines instead of running. */
  continuation() {
    return null;
  }

  /**
   * @param {string|null} expr  the submitted line, null for Ctrl-D
   * @param {string} [from]     who sent it, shown in the transcript (remote)
   * @param {(fate: 'queued'|'dequeued'|'dropped'|'ran', position?: number) => void} [tell]  told of a queued line, and of one run beside the turn
   */
  handleCmd(expr, from, tell) {
    if(expr === null) {
      // Ctrl-D on an empty line - same intent as /exit; while a request runs it is the failsafe: die now.
      if(this.#busy && !this.#shellsRunning()) this.#forceQuit('Ctrl-D while a request runs');
      this.requestExit(0);
      return true;
    }

    // IMMEDIATE BYPASS: /exit and /quit must NEVER be queued - they must
    // terminate the process instantly, even if a sub-agent is hanging.
    const trimmed = expr ? expr.trim() : '';
    if(trimmed === '/exit' || trimmed === '/quit') {
      this.requestExit(0);
      return true;
    }

    /* /stop: the whole-loop stop at once, never queued */
    if(trimmed === '/stop') {
      /* the line is taken: left in the editor, the next prompt is appended to it */
      this.historyAdd(expr);
      this.#inputDone();
      if(this.#busy || this.#queue.length) this.#haltAll('/stop', true);
      else if(this.#tuiOn) this.tui.write('\x1b[2mnothing to stop\x1b[0m\n');
      return true;
    }

    /* /restart force: goes first and cancels the running request, like Ctrl-X Ctrl-S; the interrupted turn is kept in the
       session that the restart saves */
    if(trimmed === '/restart force' && !this.#front && (this.#busy || this.#queue.length)) {
      this.sendNow(expr, from, '/restart force', tell);
      return true;
    }

    /* a remote command is never a dialog's answer: an unknown one would pick the last option, and be lost */
    if(this.#dialog && from === 'remote' && !trimmed.startsWith('/')) {
      this.#dialog.finish(this.#dialog.pick(expr), 'remote');
      return true;
    }

    if(expr === '') return false;

    /* a form on the screen would hold back a line from the web */
    if(from === 'remote') {
      if(this.#form) this.#closeForm(null);
      if(FORM_COMMANDS.includes(expr.trim())) this.#fromRemote.add(expr.trim());
    }
    this.#dockFocus = false;

    this.historyAdd(expr);
    if(!from) this.onTyped?.(expr);
    if(this.#tuiOn)
      this.tui.write(this.tui.clickText(`\n${from === 'remote' ? `${remoteMark()} ` : from ? `[${from}]> ` : '\x1b[38;2;45;212;191m❯\x1b[0m '}${from === 'remote' ? remoteText(this.tui.verbose ? expr : abbreviate(expr, { cols: this.tui.width, rows: this.tui.rows })) : `\x1b[1;97m${expr}\x1b[0m`}`, messageClick('user', expr)) + '\n');

    /* Reset the line buffer *before* onLine() below resolves -
       termReadHandler() (repl.js) drains every currently-buffered byte in
       one synchronous loop, so if more than one line was already waiting
       (piped input, paste, fast typing outrunning a response) the bytes
       for the *next* line arrive and get appended to `this.cmd` before
       our promise settles and a fresh prompt/readlineStart() resets it.
       Confirmed via a standalone repro: without this reset, three piped
       lines ("hello"/"world"/"/exit") collapsed into
       "hello"/"helloworld"/"helloworld/exit" instead of three separate
       submissions.

       lastCmd/lastCursorPos are reset right alongside cmd/cursorPos,
       mirroring what readlinePrintPrompt() (base REPL) always does when it
       prints a fresh prompt - except no new prompt is printed here
       (onLine() may run for a long time: a whole chat round, tokens
       streamed straight to stdout by chatRound()/repl.js, bypassing
       readline's own cursor tracking entirely). Without this second
       reset, a keystroke typed before the next prompt reappears makes
       update() (repl.js) diff against the *previous* submitted command
       line instead of blank - it then relocates the cursor back to that
       stale position and clears forward, tearing into whatever the
       spinner/streamed reply has since printed there ("the prompt
       spilling into the output"). With lastCmd reset to '' too, update()
       takes its cheap append-from-current-cursor path instead: the typed
       character still lands wherever the streamed output currently
       leaves the cursor (unavoidable without buffering input separately -
       tolerable), but nothing already on screen gets relocated over or
       erased. */
    this.#inputDone();

    /* The same batched-bytes situation means a *second* complete line can
       arrive and reach handleCmd() again before the first's onLine()
       promise has settled - e.g. piped "<prompt>\n/exit\n" both land in
       one termReadHandler() pass. Without this guard that ran onLine()
       for both concurrently, so "/exit" could reach repl.exit()->std.exit()
       and kill the process while the first (real, in-flight network)
       request was still pending - confirmed directly: the reply and its
       log line never appeared. Queue instead of running concurrently. */
    /* a steering line that is only a control word cancels the running request and is not sent to the model */
    if(this.#front && this.#busy && STOP_WORD.test(expr.trim())) {
      this.#inputDone();
      if(this.#abort('cancel word') && this.#tuiOn) this.tui.write('\x1b[2m⚡ cancelled\x1b[0m\n');
      return true;
    }

    /* /model NAME while a request runs: switch at once, cancel the request and send its prompt again to the new model */
    const switching = this.#busy && /^\/model\s+(?!(list|skip|unskip)\b)\S/.test(expr.trim());

    if(this.#busy && this.onImmediate && (switching || JS_NOW.test(expr.trim()) || this.immediate?.(expr))) {
      const redo = switching && this.#current !== null && !this.#current.startsWith('/') ? this.#current : null;
      const before = this.getModel?.();

      Promise.resolve(this.onImmediate(expr, tell?.reply))
        .catch(PrintError)
        .then(() => {
          /* its sender need not wait for the turn; a /gateway view replies later */
          if(!GATEWAY_VIEW.test(expr.trim())) tell?.('ran');

          if(redo === null || !this.#busy || this.#current !== redo || this.getModel?.() === before) return;

          this.#queue.unshift(redo);
          this.#queueChanged();
          if(this.#abort('/model') && this.#tuiOn) this.tui.write('\x1b[2m⚡ the running request is cancelled, its prompt goes to the new model\x1b[0m\n');
        });
      return true;
    }

    if(this.#busy) {
      if(this.#front) {
        this.#queue.unshift(expr);
        this.#frontQueued = true;
      } else this.#queue.push(expr);

      if(tell) {
        this.#watched.push({ line: expr, tell });
        tell('queued', this.#front ? 1 : this.#queue.length);
      }

      if(this.#tuiOn) this.tui.write(`\x1b[2m${this.#front ? '⚡ sent now, the running request is cancelled' : `⏳ queued, ${this.#queue.length} waiting`}\x1b[0m\n`);
      this.#queueChanged();
      return true;
    }

    if(!from && this.#tuiOn && install.offer(trimmed)) this.#offerRestart(expr);
    else this.#run(expr, tell?.reply);
    return true; // tells readlineHandleCmd() not to re-prompt immediately
  }

  /* phalanx was installed anew: restart before this command? */
  async #offerRestart(expr) {
    const k = await this.choose(`phalanx was updated. Restart before running ${expr.trim()}?`, ['Restart, then run it', 'Run it now', 'Cancel']);

    if(k === 0) runtime.thenRun = expr;
    if(k < 2) this.handleCmd(k === 0 ? '/restart' : expr);
  }

  /* a click on /help or /restart runs it; what is typed stays */
  #clickCommand(line) {
    const typed = this.cmd,
      at = this.cursorPos;

    this.handleCmd(line);

    if(typed) {
      this.cmd = typed;
      this.cursorPos = at;
      this.update();
    }
  }

  #run(expr, reply) {
    const i = this.#watched.findIndex(w => w.line === expr);
    if(i >= 0) {
      const [{ tell }] = this.#watched.splice(i, 1);

      reply ??= tell.reply;
      tell('dequeued');
    }
    this.#interrupted = false;
    this.#current = expr;
    /* a slash command (/restart, /model ...) leaves the suggestion standing; a prompt to the model drops it */
    if(this.#prefill && !/^\s*\//.test(expr ?? '')) {
      this.#prefill = '';
      this.onPrefillChange?.('');
    }
    this.#busy = true;
    this.pipeBusy = true; // piped: hold EOF/the next line back until this settles

    this.onLine(expr, reply)
      .catch(PrintError)
      .then(() => {
        this.#busy = false;
        const interrupted = this.#interrupted;
        this.#interrupted = false;

        if(!interrupted && this.#queue.length) {
          const next = this.#queue.shift();
          this.#queueChanged();
          this.#run(next);
        } else {
          /* TUI: keys typed while the model worked stay in the input */
          const typed = this.#tuiOn ? this.cmd : '';
          if(!this.#tuiOn) this.#prefill = '';
          this.handleCmdEnd();

          if(typed) {
            this.cmd = typed;
            this.cursorPos = typed.length;
            this.update();
          } else if(this.#prefill) this.render();   /* draws the suggestion: update() repaints only a changed line */

          this.onIdle?.();
        }
      });
  }

  /**
   * a prompt answered on the terminal line (piped, no TUI) or by a client: opens it in the broker, shows `text`
   * and resolves with what settled it ({ choice } or { text }). Bypasses handleCmd()/#run() on purpose: it is
   * called from inside a running onLine(), queueing the answer behind that call would deadlock.
   *
   *   Object    info   { kind, title, options?, detail?, message? } for the broker
   *   string    text   what is printed
   *   string    ps1    the prompt shown while waiting, e.g. '[y/N]'
   *   function  parse  line -> { choice } | { text }, for an answer typed here
   *   function  label  result -> the text echoed after the prompt
   */
  #linePrompt(info, text, ps1, parse, label) {
    const savedPs1 = this.ps1;

    return new Promise(resolve => {
      let answered = false;

      this.ps1 = `${ps1} `;
      console.log(text);

      const id = this.prompts.open(info, result => {
        /* resets cmd/cursorPos like handleCmd() does: termReadHandler() may already have drained more lines */
        this.ps1 = savedPs1;
        this.#inputDone(`${ps1} ${label(result)}\n`);
        answered = true;
        this.pipeBusy = true;
        resolve(result);
      });

      /* later lines (piped, pasted) are for the next prompt, not for this one-shot callback */
      const cb = answer => {
        if(!answered) this.prompts.reply(id, parse(answer ?? ''), 'tui');
        else if(answer) this.handleCmd(answer);
      };

      this.readlineStart('', cb);
      this.#awaitPipedAnswer();
    });
  }

  /**
   * a yes/no question, gates run_command (lib/agent/tool-requests.js) on the user. Answered by the terminal line
   * or a client (ask_reply choice 0 = yes).
   *
   * @returns {Promise<boolean>}
   */
  async confirm(promptText) {
    const title = stripAnsi(promptText);
    this.onPrompt?.('confirm', title);

    const r = await this.#linePrompt({ kind: 'confirm', title, options: ['Yes', 'No'] }, promptText.includes('\x1b') ? promptText : yellow(promptText), yellow('[y/N]'), a => ({ choice: /^y(es)?$/i.test(a.trim()) ? 0 : 1 }), r => (r.choice === 0 ? 'y' : 'n'));

    return r.choice === 0;
  }

  /**
   * a free-text question, backs the `ask_user` tool. Answered by the terminal line or a client (ask_reply text).
   *
   * @returns {Promise<string>}
   */
  async ask(promptText) {
    this.onPrompt?.('ask', promptText);

    const r = await this.#linePrompt({ kind: 'ask', title: promptText }, yellow(promptText), yellow('(answer)>'), a => ({ text: a }), r => r.text);

    return r.text;
  }

  #secret = false; // a secret prompt is open: the editor shows dots, history keeps nothing

  /**
   * like ask(), for a key: the typed text shows as dots, stays out of the history and of the events
   *
   * @returns {Promise<string>}
   */
  async askSecret(promptText) {
    this.onPrompt?.('ask', promptText);
    this.#secret = true;
    try {
      const r = await this.#linePrompt({ kind: 'ask', title: promptText, secret: true }, yellow(promptText), yellow('(key, hidden)>'), a => ({ text: a }), () => '••••');
      return r.text;
    } finally {
      this.#secret = false;
    }
  }

  /** the open choose() dialog: { question, options, sel, finish, view } */
  #dialog = null;
  #dlgTyped = ''; // printable keys typed since the last other key, while a dialog is open
  /** the open full-screen pager, keys go there first */
  #pager = null;

  /**
   * text full-screen in a scrollable pager (TUI), printed elsewhere. the
   * transcript waits behind it, keys go to it until q.
   */
  openPager(title, text, { select, parts } = {}) {
    if(!this.#tuiOn) return void console.log(`${title}\n${text}`);
    if(this.#pager) return;

    this.tui.suspend();
    this.#pager = new Pager({
      title,
      text,
      out: stdout,
      header: this.pagerHeader,
      select,
      parts,
      keep: {
        copy: t => {
          const tool = putClipboard(t);
          return tool ? `copied to clipboard (${tool})` : 'no clipboard tool: install wl-copy, xclip, xsel or pbcopy';
        },
        save: t => {
          const path = saveText(getcwd()[0], title, t);
          return path ? `saved: ${path}` : 'cannot write in the current directory';
        },
      },
      mouse: this.tui.mouse,
      sync: this.tui.sync,
      onClose: () => {
        this.#pager = null;
        this.tui.resume();
        this.render();
      },
    }).open();
  }

  /**
   * the session browser full-screen (TUI), see lib/tui/session-browser.js; false when there is no TUI or another
   * full-screen view is open. `o` is the SessionBrowser's options without out, header, sync.
   */
  openSessionBrowser(o) {
    if(!this.#tuiOn || this.#pager) return false;

    this.tui.suspend();
    this.#pager = new SessionBrowser({
      ...o,
      out: stdout,
      header: this.pagerHeader,
      sync: this.tui.sync,
      onClose: () => {
        this.#pager = null;
        this.tui.resume();
        this.render();
        o.onClose?.();
      },
    }).open();
    return true;
  }

  /**
   * the theme editor full-screen (TUI), see lib/tui/theme-editor.js; false when there is no TUI or another
   * full-screen view is open. `o` is the ThemeEditor's options without out, header, sync.
   */
  openThemeEditor(o = {}) {
    if(!this.#tuiOn || this.#pager) return false;

    this.tui.suspend();
    this.#pager = new ThemeEditor({
      ...o,
      out: stdout,
      mouse: this.tui.mouse,
      header: this.pagerHeader,
      sync: this.tui.sync,
      onClose: () => {
        this.#pager = null;
        this.tui.resume();
        this.render();
        o.onClose?.();
      },
    }).open();
    return true;
  }

  /**
   * a question with a fixed set of answers, returns the index chosen.
   * TUI: a dialog in the input rows, up/down (j/k, Tab) and Enter, a
   * digit, y for the first and n, Esc Esc or Ctrl-C for the last option.
   * elsewhere a numbered question answered by number, y or n. a line from
   * the control socket answers it the same way. a list of cell rows (the
   * model chooser) is filtered by typing instead (j k y n and digits are
   * text then): the words must all be in a row, the last option stays, Esc Esc
   * clears the filter first.
   *
   *   await repl.choose('Apply this change?', ['Yes', 'Yes, always', 'No'])   // 0, 1 or 2
   */
  async choose(question, rawOptions, opts = {}) {
    /* one dialog at a time: a question that comes while another is open (a background shell's approval beside the
       turn's) waits for its turn instead of replacing it */
    const before = this.#chooseTail;
    let release;
    this.#chooseTail = new Promise(res => (release = res));
    await before;

    try {
      return await this.#chooseNow(question, rawOptions, opts);
    } finally {
      release();
    }
  }

  #chooseTail = Promise.resolve();

  async #chooseNow(question, rawOptions, { view, drop = [], detail, message, markable = 0 } = {}) {
    /* an option is a string, or an array of cells that are aligned in columns with the others' (the selected row gets a background) */
    const cells = rawOptions.some(Array.isArray) ? rawOptions.map(o => (Array.isArray(o) ? o : null)) : null;
    const options = rawOptions.map(o => (Array.isArray(o) ? o.filter(Boolean).join(' · ') : o));
    const last = options.length - 1;
    const pick = s => pickAnswer(s, options.length);
    const info = { kind: 'choose', title: question, message, options, detail };

    if(!this.#tuiOn) {
      const text = `${question}\n${options.map((o, k) => `  ${k + 1}. ${o}`).join('\n')}\n(1-${options.length}, y = 1, n = ${options.length})`;

      this.onPrompt?.('choose', stripAnsi(text));
      return (await this.#linePrompt(info, yellow(text), yellow('(answer)>'), a => ({ choice: pick(a) }), r => String(r.choice + 1))).choice;
    }

    this.onPrompt?.('choose', `${question} ${options.map((o, k) => `${k + 1}. ${o}`).join(' ')}`.replace(/\x1b\[[0-9;]*m/g, ''));

    return new Promise(resolve => {
      let d;

      /* runs once, for a key here or a client: tears the dialog down, then the caller goes on */
      const id = this.prompts.open(info, ({ choice: k, marked, pin }, by) => {
        if(this.#dialog === d) this.#dialog = null;
        this.tui.showCursor();
        /* only markable rows can be marked or pinned */
        const rows = marked || pin ? (marked ?? [k]).filter(i => i < markable) : [];
        this.tui.write(`  ${k === last ? '\x1b[31m✗' : '\x1b[32m✓'} ${rows.length ? `${pin ? 'pin' : 'models'}: ${rows.map(i => rawOptions[i][0] ?? rawOptions[i]).join(', ')}` : options[k]}${by == 'tui' ? '' : `\x1b[2m (${by})`}\x1b[0m\n`);
        this.render();
        /* a markable dialog says more than the index when rows are marked or pinned */
        resolve(rows.length ? { index: k, marked: rows, pin: !!pin } : k);
      });

      this.#dlgTyped = '';
      d = this.#dialog = {
        question,
        options,
        cells,
        drop,
        sel: 0,
        pick,
        view,
        markable,
        marked: new Set(),
        /* a list of aligned cells (the model chooser) is filtered by typing; the last option stays, it is the way out */
        filterable: !!cells,
        filter: '',
        plain: options.map(o => stripAnsi(o).toLowerCase()),
        finish: (k, by = 'tui', pin = false) => {
          /* marks count for Ctrl-T and on a model row, else they are dropped */
          const marked = (pin || k < d.markable) && d.marked.size ? [...d.marked].sort((a, b) => a - b) : undefined;
          return this.prompts.reply(id, { choice: k, marked, pin }, by);
        },
      };
      this.#drawDialog();
    });
  }

  /* command forms (lib/tui/form-view.js): the modal one { view, line, done },
     the one under the prompt, and whether keys go to that one */
  #form = null;
  #docked = new FormView();
  #dockFocus = false;
  /* bare commands that came from the web, and lines the docked form runs */
  #fromRemote = new Set();
  #runAsIs = new Set();

  /**
   * the form of a command in the input rows. resolves with the line to run,
   * null on cancel, undefined when there is no form to show here.
   * command is the bare command, line what the form starts with
   */
  openForm(command, line = command) {
    if(this.#runAsIs.delete(command)) return Promise.resolve(command);
    if(this.#fromRemote.delete(command) || !this.#tuiOn || !hasWidget() || this.#form) return Promise.resolve(undefined);

    return new Promise(done => {
      this.#form = { view: new FormView(), line: oneLine(line), done };
      this.#drawForm();
    });
  }

  #formSize() {
    return { width: (this.tui.cols ?? 80) - 1, rows: Math.max(8, Math.floor(this.tui.rows / 2) - 2) };
  }

  #drawForm() {
    const { view, line } = this.#form;

    this.tui.drawInput([`\x1b[1;33m? ${line}\x1b[0m`, ...(view.lines(line, this.#formSize(), '↑↓ field · ←→ space change · Enter run · Esc cancel') ?? [])]);
  }

  #closeForm(result) {
    const { done } = this.#form;

    this.#form = null;
    this.tui.showCursor();
    this.render();
    done(result);
  }

  #formKeys(raw) {
    if(raw === '\x03' || raw === '\x1b' || raw === '\x1b\x1b') {
      this.#clearLine();
      return this.#closeForm(null);
    }

    const { line, action } = this.#form.view.keys(this.#form.line, raw, this.#formSize());

    this.#form.line = line;
    if(action) return this.#closeForm(action === 'submit' ? line : null);
    this.#drawForm();
  }

  /* the form under the typed line, or the help pane above it while dialogs
     are off; none until a command and a blank are there */
  #dockRows() {
    if(this.#dialog || this.#secret || !(this.#dockFocus || /^\/\S+\s/.test(this.cmd))) return [];

    if(!dialogsOn()) return (this.#dockFocus = false), this.#helpPane(this.#marked);

    const foot = this.#dockFocus ? '↑↓ field · ←→ space change · Enter run · Esc close · Ctrl-X back to the line' : '↑↓: into the form · Ctrl-X f: edit it · Esc close';
    const rows = this.#docked.lines(this.cmd, this.#formSize(), foot);

    if(!rows) return (this.#dockFocus = false), [];

    return rows;
  }

  #helpPane(mark) {
    return helpRows(this.cmd, { width: this.#formSize().width, rows: Math.floor(this.tui.rows / 2) - 1, mark });
  }

  /* the completion the help pane marks, undefined while none is */
  get #marked() {
    return this.#comp?.inline ? this.#comp.tab[this.#comp.cursor] : undefined;
  }

  /* the typed line with its dock rows: a form below it, a help pane above */
  #drawLine(prompt, cont, text, cursor, ghost) {
    this.onLineDrawn?.(this.#secret ? '' : this.cmd);

    const rows = this.#dockRows();
    const form = dialogsOn();

    const mark = this.#marked;
    const typed = mark && this.cmd.slice(this.cursorPos - this.#comp.pos, this.cursorPos);
    const hint = mark ? (mark.startsWith(typed) ? mark.slice(typed.length) : '') : ghost;

    this.tui.drawEditor(prompt, cont, text, cursor, hint, form ? rows : [], form ? [] : rows);
  }

  #focusForm() {
    if(!dialogsOn() || !hasWidget() || !readForm(this.cmd)) return;

    this.#dockFocus = true;
    this.render();
  }

  /* collapses a multi-line buffer as soon as it has a form */
  #collapseForm() {
    if(this.#secret || !dialogsOn() || !hasWidget() || !/[\r\n]/.test(this.cmd) || !/^\/\S+\s/.test(this.cmd) || !readForm(this.cmd)) return;

    this.cursorPos = oneLine(this.cmd.slice(0, this.cursorPos)).length;
    this.cmd = oneLine(this.cmd);
  }

  /* Up and Down go from the typed line into the docked form, except on a
     recalled, unedited history entry and in a history search */
  #entersForm(keys) {
    if(!this.#tuiOn || !dialogsOn() || !UP_DOWN.has(keys) || this.readlineCallback === this.searchCb || !this.#dockRows().length) return false;

    const recalled = this.history[this.historyIndex];

    return recalled === undefined || oneLine(recalled) !== this.cmd;
  }

  #clearLine() {
    this.cmd = '';
    this.cursorPos = 0;
  }

  /* a key while the docked form has the focus */
  #dockKeys(raw) {
    if(raw === '\x03' || raw === '\x18') this.#dockFocus = false;
    else if(raw === '\r' || raw === '\n') {
      this.#dockFocus = false;
      this.#runAsIs.add(this.cmd.trim());
      return super.handleKey(raw);
    } else if(raw === '\t') {
      /* completion works on the typed line, so the focus goes back to it */
      this.#dockFocus = false;
      return void this.handleKey(raw);
    } else if(raw === '\x1b[Z') return void super.handleKey(raw);
    else {
      this.cmd = this.#docked.keys(this.cmd, raw, this.#formSize()).line;
      this.cursorPos = this.cmd.length;
    }

    this.render();
  }

  /** the open shells panel (lib/tui/shells-pane.js) and its redraw timer: it owns the input rows like a dialog */
  #shellsPane = null;
  #shellsTimer = null;

  /** the registry the panel lists and the exit prompt asks about (BackgroundShells, set by the session) */
  shells = null;
  /** called with a job id when the panel's stop key is pressed */
  onStopShell = null;
  /** called with true when the panel opens and false when it closes (the status line highlights its indicator) */
  onShellsPane = null;

  /** opens the shells panel in the input rows; false when there is no TUI */
  openShells() {
    if(!this.#tuiOn || !this.shells || this.#shellsPane) return false;

    this.#shellsPane = new ShellsPanel({ shells: this.shells, onStop: id => this.onStopShell?.(id) });
    this.onShellsPane?.(true);
    /* runtime and output change while it is open */
    const tick = () => {
      if(!this.#shellsPane) return;
      this.#drawShells();
      this.#shellsTimer = setTimeout(tick, 400);
    };
    this.#shellsTimer = setTimeout(tick, 400);
    this.#drawShells();
    return true;
  }

  #closeShells() {
    if(this.#shellsTimer !== null) clearTimeout(this.#shellsTimer);
    this.#shellsTimer = null;
    this.#shellsPane = null;
    this.onShellsPane?.(false);
    this.tui.showCursor();
    this.render();
  }

  #shellsKey(keys) {
    const pane = this.#shellsPane;

    pane.key(keys);
    if(pane.closed) return this.#closeShells();
    this.#drawShells();
  }

  #drawShells() {
    this.tui.drawInput(this.#shellsPane.lines(this.tui.cols ?? 80, this.tui.rows));
  }

  #drawDialog() {
    const d = this.#dialog;
    const vis = visibleOptions(d);
    const n = vis.length;
    const rows = scrollWindow(d, n, this.tui.rows); /* the window keeps the selection in view; the hidden options are counted above and below */

    const lines = [
      ...d.question.split('\n').map((l, i) => (i === 0 ? `\x1b[1;33m? ${l}\x1b[0m` : `\x1b[33m  ${l}\x1b[0m`)),
      ...(d.top > 0 ? [`\x1b[2m  ↑ ${d.top} more above\x1b[0m`] : []),
      ...vis.slice(d.top, d.top + rows).map((k, j) => {
        const o = d.options[k];
        const at = d.top + j;
        if(d.layoutCols !== this.tui.cols) {
          d.layoutCols = this.tui.cols;
          d.layout = d.cells ? keepColumns(d.cells.filter(Boolean), d.drop, (this.tui.cols ?? 80) - 6) : null;
        }
        const text = d.cells?.[k] ? columns(d.cells, k, d.layout) : o;
        const marked = d.marked.has(k);
        if(at !== d.sel) return `  ${marked ? '\x1b[32m●' : '\x1b[2m○'}\x1b[0m ${text}`;
        /* the selected row: a background across the width, kept through the resets inside the cells */
        const bg = bgSgr(SELECT_BG);
        const row = `  \x1b[1;93m▶\x1b[0m${bg}${marked ? '\x1b[32m●\x1b[0m' : ' '}${text}`.replace(/\x1b\[0m/g, `\x1b[0m${bg}`);
        return `${row}${' '.repeat(Math.max(0, (this.tui.cols ?? 80) - stringWidth(row) - 1))}\x1b[0m`;
      }),
      ...(d.top + rows < n ? [`\x1b[2m  ↓ ${n - d.top - rows} more below · PgDn End\x1b[0m`] : []),
      ...(d.markable ? [`\x1b[2m  Tab mark${d.marked.size ? ` (${d.marked.size} marked, Enter takes them)` : ''} · Ctrl-T pin\x1b[0m`] : []),
      d.filterable
        ? `\x1b[2m  type to filter\x1b[0m${d.filter ? ` \x1b[33m${d.filter}▏\x1b[0m\x1b[2m · ${n - 1} of ${d.options.length - 1}` : ''}\x1b[2m · ↑↓ PgUp PgDn · Enter · Esc Esc${d.filter ? ' clears, again' : ''} none\x1b[0m`
        : `\x1b[2m  ↑↓ PgUp PgDn choose · Enter · 1-9 · y · n/Esc Esc${d.view ? ' · v view all' : ''}\x1b[0m`,
    ];

    this.tui.drawInput(lines);
  }

  /**
   * the end of a bracketed paste: leading /commands (or !commands) run line by line, the first other line starts the prompt
   * that is sent last, with all its lines; a block of only commands leaves the last in the input line; text that starts with
   * a non-command is inserted whole, newlines included (base behaviour)
   */
  pasteChar(c) {
    this.pasting += c;
    if(!this.pasting.endsWith('\x1b[201~')) return;

    const text = this.pasting.slice(0, -6).replace(/\r\n?/g, '\n');
    this.pasting = null;

    /* one pasted image or audio path: attached, its label goes into the line */
    const path = this.onAttachPath && !this.#dialog ? pastedPath(text) : null;
    const label = path ? this.onAttachPath(path) : null;
    const split = label ? null : splitPaste(text);

    /* into a modal form: its focused field, not the hidden line */
    if(this.#form && !this.#dialog) return void this.#formKeys(text.replaceAll('\n', ' '));

    if(label) this.insert(label);
    else if(split && !this.#dialog) {
      /* what was typed before the paste belongs to its first line */
      const before = this.cmd.slice(0, this.cursorPos);
      const after = this.cmd.slice(this.cursorPos);

      split.commands.forEach((line, i) => this.handleCmd(i === 0 ? before + line : line));
      if(split.prompt !== null) this.handleCmd(split.commands.length ? split.prompt : before + split.prompt);
      this.insert(split.rest + after);
      this.cursorPos -= after.length;
    } else this.insert(text);

    this.lastFun = this.insert;
    this.update();
  }

  handleKey(keys) {
    /* the input-event popover lists every key (the key still does its job) */
    if(this.eventDebugOpen) this.#eventDebugAdd(parseKey(keys));

    if(this.#pager) return void this.#pager.key(keys);
    if(this.menuOpen) return void this.#menuKey(keys);

    /* the event popover keeps the editor: Esc closes it, c clears the list, any other key goes on */
    if(this.eventDebugOpen && !this.#chordX) {
      if(keys === '\x1b') return void this.closeEventDebug();
      if(keys === 'c' && this.cmd === '') return void ((this.#evDbg.log = []), this.#eventDebugDraw());
    }

    if(this.compOpen) return void this.#compKey(keys);
    if(this.#form && !this.#dialog) return void this.#formKeys(keys);
    /* Esc closes the docked form, which takes the typed line with it */
    if((keys === '\x1b' || keys === '\x1b\x1b') && !this.#shellsPane && this.#dockRows().length) {
      this.#dockFocus = false;
      this.#clearLine();
      return void this.update();
    }
    if(this.#dockFocus && !this.#dialog) return void this.#dockKeys(keys);
    if(!this.#shellsPane && !this.#chordX && this.#entersForm(keys)) {
      this.#dockFocus = true;
      return void this.#dockKeys(keys);
    }
    if(this.#shellsPane && !this.#dialog) return void this.#shellsKey(keys);

    /* Down at an empty prompt opens the shell jobs */
    /* Up at an empty prompt pulls the newest queued prompt back into the input */
    if(!this.#dialog && this.#tuiOn && this.cmd === '' && this.#queue.length > 0 && (keys === '\x1b[A' || keys === '\x1bOA')) {
      this.cmd = this.#queue.pop();
      this.#queueChanged();
      this.cursorPos = this.cmd.length;
      return void this.update();
    }

    if(!this.#dialog && this.#tuiOn && this.cmd === '' && (keys === '\x1b[B' || keys === '\x1bOB') && this.shells?.active().length) return void this.openShells();
    this.#barDrag = null;
    if(this.#drag) {
      this.#drag = false;
      this.tui?.cancelDragPane();
    }

    /* any other key while scrolled back returns to the end first, then does its job */
    if(this.tui?.scrollOff && !SCROLL_KEYS.has(keys)) this.tui.scrollEnd();

    const d = this.#dialog;
    if(!d) {
      /* Ctrl-V: the clipboard image is attached, its label goes into the line (the hook says why when there is none) */
      if(keys === '\x16' && this.onAttachClipboard) {
        const label = this.onAttachClipboard();
        if(label) {
          this.insert(label);
          this.lastFun = this.insert;
          this.update();
        }
        return;
      }

      /* Ctrl-X and then a letter: a view of the split pane; any other key ends the chord (Ctrl-X Ctrl-S sends now) */
      /* Ctrl-X then PgUp/PgDn: a page of the split pane */
      if(this.#chordX && (keys === '\x1b[5~' || keys === '\x1b[6~')) {
        this.#chordX = false;
        return void this.tui?.scrollPane(keys === '\x1b[5~' ? -Math.max(1, this.tui.top - 2) : Math.max(1, this.tui.top - 2));
      }
      /* Ctrl-X, an optional number, then < or >: the divider N columns (default 2) left or right (where the terminal
         sends no drag reports); Ctrl-X 10 < moves it 10 */
      if(this.#chordX && /^\d$/.test(keys) && (this.#chordN || keys !== '0') && this.tui?.pane) {
        this.#chordN = Math.min(999, +`${this.#chordN || ''}${keys}`);
        return;
      }
      if(this.#chordX && (keys === '<' || keys === '>') && this.tui?.pane) {
        const n = this.#chordN || 2;
        this.#chordX = false;
        this.#chordN = 0;
        return void this.tui.widenPane(keys === '<' ? n : -n);
      }
      if(this.#chordX && keys === 'f') {
        this.#chordX = false;
        return void this.#focusForm();
      }
      if(this.#chordX && keys === 'y') {
        this.#chordX = false;
        return void this.#copyVisible();
      }
      if(this.#chordX && SPLIT_CHORD[keys]) {
        this.#chordX = false;
        return void this.runNow(SPLIT_CHORD[keys]);
      }
      if(this.#chordX && keys === 'M') {
        this.#chordX = false;
        return void this.toggleEventDebug();
      }
      if(this.#chordX && keys === 'm') {
        this.#chordX = false;
        return void this.openMenu();
      }
      if(keys !== '\x18' && keys !== '\x13') (this.#chordX = false), (this.#chordN = 0);
      return super.handleKey(keys);
    }

    /* "/exit" or "/quit" typed into a dialog and Enter: quits, the dialog does not swallow it */
    if(/^[^\x00-\x1f\x7f]+$/.test(keys)) this.#dlgTyped += keys;
    else {
      const quit = (keys === '\r' || keys === '\n') && /^\/(exit|quit)$/.test(this.#dlgTyped.trim());
      this.#dlgTyped = '';
      if(quit) return void this.exit(0);
    }

    const act = dialogKey(d, keys, this.tui.rows);
    if(act?.view) return void d.view();
    if(act) return d.finish(act.finish, 'tui', act.pin);

    this.#drawDialog();
  }

  /**
   * an SGR mouse report from the line editor: the wheel scrolls the pager
   * when it is open, else the transcript, 3 lines per notch. a left click
   * on /help or /restart in the status row runs it.
   */
  handleMouse(keys) {
    /* a full-screen view that takes the mouse itself (the theme editor: clicks, sliders) */
    if(this.#pager?.mouse) return void this.#pager.mouse(keys);

    /* the input-event popover lists every mouse report and swallows it */
    if(this.eventDebugOpen) {
      const ev = parseMouse(keys);
      if(ev) this.#eventDebugAdd(ev);
      return;
    }

    const b = +(/<(\d+)/.exec(keys)?.[1] ?? -1);

    /* the context menu: a left press chooses the item under it or closes the menu, a right press opens it where it
       was pressed (again: moves it), the wheel is ignored while it is open */
    const m = /<(\d+);(\d+);(\d+)([Mm])/.exec(keys);

    if(m && m[4] === 'M' && !this.#pager && this.#tuiOn && !this.#dialog) {
      const x = +m[2];
      const y = +m[3];

      if(this.menuOpen) {
        if(b === 0) {
          const hit = menuHit(this.#menu.box, this.#menu.at, x, y);
          const item = hit >= 0 ? this.#menu.model.items[hit] : undefined;
          if(item && !item.disabled) this.#menuChoose(item);
          else if(hit === undefined) this.closeMenu();
          return;
        }

        if(b !== 2) return;
        this.closeMenu();
      }

      if(b === 2 && y < this.tui.top) return void this.openMenu({ x, y });

      const command = b === 0 && !this.#form ? this.tui.statusCommandAt(x, y) : '';
      if(command) return void this.#clickCommand(command);
    }

    /* the divider of the split pane: a left press on it (or a cell beside it) starts a drag, only a marker line follows the
       pointer, the panes are drawn again at the new split when the button is released */
    /* the log's scrollbar, and a click on a panel or message opens it */
    if(m && this.#tuiOn && !this.#pager && !this.#dialog && !this.menuOpen) {
      const x = +m[2];
      const y = +m[3];

      if(m[4] === 'm') this.#logDrag = null;
      if(this.#logDrag !== null && b === 32) return void this.tui.dragLogbar(y, this.#logDrag);

      if(m[4] === 'M' && b === 0 && !this.#form) {
        this.#logDrag = this.tui.grabLogbar(x, y);
        if(this.#logDrag !== null) return;

        const open = x <= this.tui.width ? this.tui.clickAt(x, y) : null;
        if(open) return void open();
      }
    }

    if(m && this.#tuiOn && !this.#pager && !this.#dialog && !this.menuOpen && this.tui.pane) {
      const x = +m[2];
      const y = +m[3];

      /* the pane's scrollbar: the content follows the pointer while the button is held */
      if(m[4] === 'M' && b === 0) {
        this.#barDrag = this.tui.grabScrollbar(x, y);
        if(this.#barDrag !== null) return;
      }

      if(this.#barDrag !== null && m[4] === 'M' && b === 32) return void this.tui.dragScrollbar(y, this.#barDrag);
      if(m[4] === 'm') this.#barDrag = null;

      if(m[4] === 'M' && b === 0 && y < this.tui.top && x >= this.tui.width && x <= this.tui.width + 2) {
        this.#drag = true;
        return void this.tui.dragPane(x);
      }

      if(this.#drag && m[4] === 'M' && b === 32) return void this.tui.dragPane(x);

      if(this.#drag && m[4] === 'm') {
        this.#drag = false;
        return void this.tui.dropPane(x);
      }

      /* a connection card in the net view: its traffic */
      if(m[4] === 'M' && b === 0 && x > this.tui.width + 2 && y < this.tui.top && runtime.split?.mode === 'net' && clickCard(this.tui, y)) return;
    }

    /* the wheel: 64 up, 65 down; Alt (+8) a page, Ctrl (+16) one line, otherwise 3 lines; Shift (+4) is the terminal's */
    if((b & ~28) !== 64 && (b & ~28) !== 65) return;
    if(this.menuOpen) return;

    const up = (b & 1) === 0;

    if(this.#pager) for(let k = 0; k < 3; k++) this.#pager.key(up ? '\x1b[A' : '\x1b[B');
    else if(this.#tuiOn && !this.#dialog) {
      const n = (b & 8 ? Math.max(1, this.tui.top - 2) : b & 16 ? 1 : 3) * (up ? -1 : 1);

      /* over the split pane (right of the transcript) the wheel scrolls the pane */
      const x = +(/<\d+;(\d+)/.exec(keys)?.[1] ?? 0);
      const y = +(/<\d+;\d+;(\d+)/.exec(keys)?.[1] ?? 0);
      if(this.tui.pane && x > this.tui.width) this.tui.scrollPane(n);
      else if(!this.tui.scrollPanelAt(y, n)) this.tui.scrollBy(n);
    }
  }

  get #tuiOn() {
    return !!this.tui?.active;
  }

  /**
   * empties the line buffer after a submitted line (see handleCmd()), TUI:
   * `echo` goes to the transcript and the input shows the prompt again,
   * ready for keys typed ahead
   */
  #inputDone(echo) {
    this.cmd = '';
    this.cursorPos = 0;
    this.lastCmd = '';
    this.lastCursorPos = 0;

    if(!this.#tuiOn) return;
    if(echo) this.tui.write(echo);
    this.prompt = this.pstate + this.ps1;
    this.render();
  }

  /* TUI overrides of the base line editor: each redraw starts at the first
     input row with renderRow 0, so its relative moves and its erase to the
     end of the screen stay inside the input, the status line is painted
     again after it */

  render(cursorMarks = true) {
    if(!this.#tuiOn) return super.render(cursorMarks);
    if(this.#pager) return this.#pager.resize(); // only a resize reaches here while it is open
    if(this.#dialog) return this.#drawDialog(); // the dialog owns the input rows until it is answered
    if(this.#form) return this.#drawForm();
    if(this.#shellsPane) return this.#drawShells();

    this.#collapseForm();
    this.#drawLine(this.prompt, ' '.repeat(this.plen) + this.ps2, this.#shown(this.cmd), this.cursorPos, this.ghost());
    this.renderRow = 0;
    this.lastCmd = this.cmd;
    this.lastCursorPos = this.cursorPos;
    this.tui.drawStatus();
  }

  /** the line as drawn: dots while a secret prompt is open */
  #shown(text) {
    return this.#secret ? '•'.repeat(text.length) : text;
  }

  paintLine(text, index) {
    if(!this.#tuiOn) return super.paintLine(text, index);
    if(this.#pager) return;
    if(this.#dialog) return this.#drawDialog();
    if(this.#form) return this.#drawForm();
    if(this.#shellsPane) return this.#drawShells();

    this.#drawLine('', '', this.#shown(text), text.length > index ? index : text.length, '');
    this.renderRow = 0;
    this.tui.drawStatus();
  }

  readlinePrintPrompt() {
    if(!this.#tuiOn) return super.readlinePrintPrompt();
    if(this.#pager) return;
    if(this.#dialog) return this.#drawDialog();
    if(this.#form) return this.#drawForm();
    if(this.#shellsPane) return this.#drawShells();

    /* keep the typed line: the base also calls this after listing the Tab candidates */
    this.#collapseForm();
    this.#drawLine(this.prompt, ' '.repeat(this.plen) + this.ps2, this.#shown(this.cmd), this.cursorPos, this.ghost());
    this.renderRow = 0;
    this.lastCmd = this.cmd;
    this.lastCursorPos = this.cursorPos;
    this.tui.drawStatus();
  }

  readlineRemovePrompt() {
    if(!this.#tuiOn) return super.readlineRemovePrompt();

    this.tui.drawEditor('', '', '', 0);
    this.renderRow = 0;
  }

  /* the base moves below the input to print there, the TUI prints into the transcript */
  moveBelow() {
    if(!this.#tuiOn) return super.moveBelow();

    const pos = this.cursorPos;
    this.cursorPos = this.cmd.length;
    this.render(false);
    this.cursorPos = pos;
  }

  /* Tab: a candidate that does not start with the typed word ('qwen' ->
     'kilo/qwen3') replaces it; the base only ever appends */
  completion() {
    /* an empty line holds at most the proposed prompt, which is taken by asking */
    if(!this.cmd) return super.completion();

    const { tab, word } = this.getCompletions(this.cmd, this.cursorPos);
    /* the help pane marks them at the first Tab */
    if(tab.length > 1 && this.#paneOpen()) return this.showCompletions(tab, {});
    if(!word || !tab.length || tab.every(t => t.startsWith(word))) return super.completion();

    if(tab.length === 1) return this.#replaceWord(word.length, tab[0]);
    this.showCompletions(tab, {});
  }

  /* the help pane is on screen: it takes the place of the completion box */
  #paneOpen() {
    return this.#tuiOn && !dialogsOn() && this.#dockRows().length > 0;
  }

  /* the piped REPL's preview appends too: none for a match inside a name */
  completionPreview() {
    if(!this.cmd) return super.completionPreview();

    const { tab, word } = this.getCompletions(this.cmd, this.cmd.length);
    return word && !tab.every(t => t.startsWith(word)) ? '' : super.completionPreview();
  }

  #replaceWord(n, text) {
    this.cmd = this.cmd.slice(0, this.cursorPos - n) + this.cmd.slice(this.cursorPos);
    this.cursorPos -= n;
    for(const c of text) this.insert(c);
  }

  /**
   * several candidates: a bounded box above the input line (at most 10 rows, scrolls) instead of a list printed
   * into the transcript. Tab / Shift-Tab / arrows choose, Enter or → takes it, Esc closes, any other key closes it
   * and is handled as usual (handleKey, #compKey). /copy and /say ID take several (picksMany).
   */
  showCompletions(tab, ctx) {
    if(!this.#tuiOn) return super.showCompletions(tab, ctx);
    if(!tab.length) return;

    const res = this.getCompletions(this.cmd, this.cursorPos);
    const labels = tab.map(name => this.argLabel?.(this.cmd, name) ?? stripAnsi(this.completionLabel(ctx, name)));

    const inline = this.#paneOpen();
    const items = inline ? helpOrder(this.cmd, tab) : tab;

    /* panel numbers, none typed yet: start at the panel shown last */
    const last = panelLine(this.cmd) && /\s$/.test(this.cmd) ? items.findLastIndex(name => /^\d+ ?$/.test(name)) : -1;
    const sel = !inline && picksMany(this.cmd, items) ? { marked: new Set(), anchor: null, base: null } : null;

    this.#comp = { tab: items, labels, inline, pos: res.pos, cursor: Math.max(0, last), first: 0, box: null, sel };
    this.#compDraw();
  }

  get compOpen() {
    if(this.#comp && !this.#comp.inline && !this.tui?.overlay) this.#comp = null;   /* a resize drops the box */
    return !!this.#comp;
  }

  closeCompletions() {
    if(!this.#comp) return;
    const { inline } = this.#comp;

    this.#comp = null;
    if(inline) return void this.render();
    this.tui?.setOverlay(null);
  }

  #compDraw() {
    const c = this.#comp;
    if(c.inline) return void this.render();
    c.box = popupLines(c.labels, { cursor: c.cursor, first: c.first, maxRows: Math.max(3, Math.min(10, this.tui.top - 4)), maxWidth: Math.min(panelLine(this.cmd) ? 90 : 60, this.tui.width), marked: c.sel?.marked });
    c.first = c.box.first;
    this.tui.setOverlay({ lines: c.box.lines, x: 1, y: Math.max(1, this.tui.top - c.box.height) });
  }

  #compKey(keys) {
    const c = this.#comp;
    const r = popupKey(keys, c.cursor, c.tab.length, !!c.sel);

    if(r.action === 'pass') {
      this.closeCompletions();
      return void this.handleKey(keys);
    }

    if(r.action === 'close') return void this.closeCompletions();

    if(r.action === 'take') {
      /* all marked ones in list order, else the one under the cursor */
      const marked = c.tab.filter((_, i) => c.sel?.marked.has(i)),
        word = marked.length ? `${marked.map(w => w.trim()).join(' ')} ` : c.tab[c.cursor];
      this.closeCompletions();
      this.#replaceWord(c.pos, word);
      this.lastFun = this.insert;
      return void this.update();
    }

    if(c.sel) c.sel = popupSelect(c.sel, r, c.cursor, c.tab);
    c.cursor = r.cursor ?? c.cursor;
    this.#compDraw();
  }

  controlC() {
    if(this.#tuiOn && this.cmd === '' && this.lastFun !== this.controlC) return void this.tui.write(`${note('press Ctrl+C again, Ctrl+D or type /exit to quit', 'quit')}\n`);

    /* the second press quits: with shell jobs running the exit prompt comes first */
    if(this.lastFun === this.controlC && this.#shellsRunning()) return void this.requestExit(0);

    return super.controlC();
  }

  controlL() {
    if(!this.#tuiOn) return super.controlL();

    this.tui.clear();
    this.render();
  }

  /* piped EOF: the base class runs the cleanup handlers once the last
     line has settled but never exits; timers and the lws context would
     keep the process alive, so end it here (cleanup ran, not again) */
  pipeDrain() {
    const done = this.pipeDone;

    super.pipeDrain();

    if(this.pipeDone && !done) {
      try {
        this.onExit?.();
      } catch(e) {}

      stdExit(0);
    }
  }

  /* Piped: the line being handled holds pipeBusy, so the next input line
     would wait behind the very question it is meant to answer. Release it
     for the one-off callback (which re-takes it on the first answer). */
  #awaitPipedAnswer() {
    if(!this.piped) return;

    this.pipeBusy = false;
    this.pipeDrain();
  }
}
