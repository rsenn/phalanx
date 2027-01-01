import { shareSpinner } from '../tui/shared-spinner.js';
import { tuiSpinner, plainSpinner, paneLinesNow, statusLinesNow } from '../tui/session-ui.js';
import { setNamer, setSink, showAlways, eventLine } from '../events.js';
import { strengthColor, tierOf } from '../gateway/state.js';
import { appendEvent } from './persist.js';
import { ui } from './ui-state.js';
import { wire } from '../wire/wire-log.js';
import { NetActivity } from '../tui/net-activity.js';
import { pin, selection } from '../tui/net-pane.js';
import { memoTtl } from '../memo.js';
import { timed } from '../lag.js';
import { changes } from '../agent/state.js';
import { fgSgr, bgSgr } from '../ansi.js';
import { TIMES, SIZES, NUMBERS, TOKENS } from '../palette.js';
import { agentColor, AGENT_INK } from '../agent-colors.js';
import { stripAnsi } from 'terminal';
import { setNoteSink } from '../look.js';
import { runtime } from './runtime.js';
import { runCommand } from '../run-command.js';
import { views } from '../tui/views.js';

/** @returns {{ text: string, attached: string[] }} */

/* a spinner frame lasts this long; what it shows: lib/tui/spinner-anim.js */
export const SPINNER_MS = 120;

/* How long a call runs before the spinner starts showing elapsed time -
   the TCP connection can legitimately sit open and idle for minutes
   (Ollama cold-loading a model, a long generation) with nothing else to
   show for it; below this, "Thinking..." alone is enough and a timer
   would just be noise for the common fast-reply case. Same idea as
   Claude Code's own "still working" indicator. */
export const SPINNER_ELAPSED_THRESHOLD_MS = 60_000;

/* requests that run at the same time (sub-agents, /each) share one spinner: their own timers took turns writing the one
   status line and flickered (lib/tui/shared-spinner.js) */
export const spinners = shareSpinner(label => (runtime.tui?.active ? tuiSpinner(label) : plainSpinner(label)));

/* the TUI shows the spinner in the rule above the input, elapsed time always */
/* what the session does right now: the rule above the input says it, the status pane shows it */
export const phase = { name: "idle", since: Date.now(), meta: null, tool: null };

/* the status pane is redrawn at most every PANE_MS: a fast model changes the phase several times a second */
export const PANE_MS = 250;

export const PANE_WAIT_MS = 1000;

/* waiting for the first token nothing but the clock moves */
runtime.paneAt = 0;

runtime.paneTimer = null;

/** 900 -> '900B', 12345 -> '12.1KB' */
export const fmtBytes = n => (n == null ? "-" : n < 1024 ? `${n}B` : n < 1048576 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`);

/* the sources of the INSTANT patterns (commands that run at once while the model works), told to the web console */

/* lib/tui/tui.js layout, set by main() on a terminal unless --no-tui */
runtime.tui = null;

/* view switches: verbose (Ctrl-O) shows reasoning, full tool results and
   every request/response */

/* background events (lib/events.js) in the verbose view: one line each, kept in the transcript tagged verbose-only, so Ctrl+O shows the past ones too */
setNamer(id => (id && !/\s/.test(id) ? strengthColor(tierOf(id)) : null));

setSink(ev => {
  appendEvent(ev); /* quota, failover and proxy events outlive the session (events.jsonl) */
  const always = showAlways(ev);
  if(runtime.tui?.active) {
    views.status.add(eventLine(ev));
    /* the user's own action: in the transcript too */
    if(ev.kind === 'send') console.log(eventLine(ev));
  } else if(always || ui.verbose) console.log(eventLine(ev));
  /* the web console shows them too, except the chatter of the exploration and the lag log */
  if(runtime.control && !["explore", "lag", "rating"].includes(ev.kind)) runtime.control.event({ type: "bg", kind: ev.kind, level: ev.level, text: ev.text, at: ev.at, always });
});

/* the right-hand pane (/split): mode diff, git, status or net, and what it shows */
/* diffView, gitView: the view of the changes and git pane, ids of CHANGE_VIEWS */
runtime.split = { mode: null, diffView: "full", gitView: "full", git: "", sockets: [], timer: null };

/* the HTTP requests in flight or just done, for the network pane (/split net) */
export const net = new NetActivity();

/* the provider name of the rows of a direct (no gateway) run, set by main() */

/** lines of the pane, width cells wide (Tui clips them) */
/* the pane is drawn from several places in a burst (poll, phase change, resize): one build serves them for 300 ms */
export const paneLinesMemo = memoTtl(
  (...args) => timed(`paneLines:${runtime.split.mode}`, () => paneLinesNow(...args)),
  (width, height) => [runtime.split.mode, runtime.split.diffView, runtime.split.gitView, width, height, phase.name, phase.tool, changes.length, runtime.split.git, runtime.split.sockets, runtime.paneAgent, runtime.subAgentInfo, selection.key, pin.key, pin.x, pin.key && wire.entries.at(-1)],
  300,
  2,
);

export const paneLines = (...args) => paneLinesMemo(...args);

/* the status pane uses the highlight roles of the theme (TIMES, SIZES, TOKENS, NUMBERS, FILE), as the transcript does */
export const tint = (hex, text) => `${fgSgr(hex)}${text}\x1b[0m`;

export const time = text => tint(TIMES, text);

export const size = text => tint(SIZES, text);

export const num = text => tint(NUMBERS, text);

export const toks = text => tint(TOKENS, text);

export const head = (glyph, title) => `\x1b[1m${glyph} ${title}\x1b[0m`;

/** an agent's id on its own colour, as a chip: agent-3 in dark ink on the agent's pastel */
export const agentChip = id => `${bgSgr(agentColor(/\d+/.exec(id)?.[0]))}${fgSgr(AGENT_INK)} ${id} \x1b[0m`;

/* the panels shown in the TUI, full text kept for /view N.
 * `who` is the agent it came from or went to, 'main' for the main model */
export const panels = [];

/** keeps text for the pager, returns its number; without `who` a title `agent-N ...` names it */
export const keepPanel = (title, text, who) => panels.push({ title: stripAnsi(title), text, who: who ?? /^agent-\d+(?![\w-])/.exec(stripAnsi(title))?.[0] ?? 'main' });

/* several panels as one text, each under its title */
export const joinPanels = list => list.map(p => `── ${p.title}\n${p.text}`).join('\n\n');

/** the columns a table has inside a panel of the TUI (0 = no limit) */
export const panelInner = () => (runtime.tui?.active ? runtime.tui.width - 5 : 0);

/* what the web console gets of the TUI log: `activity` phases 'panel' and 'note' on the control socket, and the same
   lines in transcript.jsonl (lib/session/transcript.js) for its history; verbose-only panels are always sent, the web
   decides by its own verbose switch */
/* title and text keep their SGR colours: the web paints them like the TUI */
runtime.journal = null;

runtime.journalN = () => 0;

runtime.panelSeq = 0;

export const processTag = Date.now().toString(36);

/* ids stay unique across restarts: the transcript keeps the last line of an id */
export const livePending = new Map();

/* id -> the journal line of a live panel's latest text, written at idle */
/* `at` is when the panel was first seen, not when its last state is written */
export const panelEvent = (title, text, kind, id) => ({ n: runtime.journalN(), at: livePending.get(id)?.ev.at ?? Date.now(), ...(id ? { id } : {}), title: String(title), text: String(text), vonly: kind === 1 });

/* notes and cards are copied as 'note' activity, except while a report command's output is captured into its own panel */
runtime.capturing = false;

setNoteSink((text, kind) => {
  if(runtime.capturing) return;
  const ev = { n: runtime.journalN(), note: true, text, kind };
  runtime.control?.activity("note", ev);
  runtime.journal?.add(ev);
});

export const fmtAgo = ms => (ms < 90e3 ? `${Math.round(ms / 1e3)}s` : ms < 5400e3 ? `${Math.round(ms / 60e3)}m` : `${Math.round(ms / 3600e3)}h`);

/** runs `fn` with what it writes to the TUI transcript tagged: 1 shown in the verbose view only, 2 outside it only (Tui.kind) */
export function inKind(kind, fn) {
  return !runtime.tui?.active || !kind ? fn() : runtime.tui.inKind(kind, fn);
}

/** the verbose switch, applied to the transcript already written, too (the TUI keeps the verbose panels either way) */
export function setVerbose(on) {
  ui.verbose = on;
  runtime.tui?.setVerbose(on);
}

/**
 * the three status rows of the TUI, cols wide
 *
 *   ───────────────────────────── (gradient)
 *    edits  ~/src/x          qwen3-coder via Cerebras        ctx ███····· 34% 44k/128k
 *   last 1.2k+300 · session 5 req 20k tok · req/min ██·· 3/10 · ... · Shift-Tab mode
 */
export const statusLines = (...args) => timed("statusLines", () => statusLinesNow(...args));

/* lines the exploration panes of a sweep keep, closed when it ends */
export function resetExploreLanes() {
  for(const L of runtime.exploreLanes) L?.pane?.close();
  runtime.exploreLanes = [];
}

/* the git diff and git log the /split git pane shows */
export async function refreshGit() {
  const { output, status } = await runCommand("git -c color.ui=always diff --stat && git -c color.ui=always diff", { cwd: runtime.opts.root });
  runtime.split.git = status === 0 ? output.trimEnd() : `(not a git repository: ${runtime.opts.root})`;
  const log = await runCommand('git -c color.ui=always log --decorate -n 500', { cwd: runtime.opts.root, maxBytes: 256 * 1024 });
  runtime.split.gitLog = log.status === 0 ? log.output.trimEnd() : '';
  runtime.tui?.drawPane();
}
