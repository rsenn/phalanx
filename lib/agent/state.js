import { rmSync } from 'fs';
import { userSystemPrompt } from '../config.js';
import { BUILTIN_SYSTEM_PROMPT, QJS_NOTES } from './system-prompt.js';
import { stat } from 'quickjs:os';
import { Delegates, DELEGATE_NOTES } from './delegates.js';
import { isQuickJsProject } from '../project/reference-files.js';
import { editsHarness } from '../session/harness.js';
import { profileFor, PROFILE_NOTES, YIELD_NOTE, MID_NOTES, SMALL_NOTES, WORK_STYLE_DEDUPED, resolvePromptTier } from './model-profiles.js';
import { skillNotes, SKILL_NOTES_HEAD } from './skills.js';
import { RUNTIME_NUDGE } from './loop-control.js';
import { checkNote } from './delegate-check.js';
import { DelegateLocks } from './delegate-locks.js';
import { BackgroundAgents } from './background-agents.js';
import { BackgroundShells } from './background-shells.js';
import { runtime } from '../session/runtime.js';
import { isSystem } from '../data/message.js';

/* rmSync throws on a missing file, os.remove did not */
export const removeFile = path => rmSync(path, { force: true });

/* Bounds the tool-calling loop (see TOOLS/lib/agent/tool-schemas.js and
   runToolLoop() below) - a tool-call round costs a real network round trip
   to the model, so this caps both latency and (if the model gets stuck
   re-requesting) runaway cost, not just literal infinite loops. */

/* a chat site takes one message at a time and some cap it (duck.ai: 16000
   characters): the long default prompt and the project scan would eat that,
   so --provider bridge starts with this short one and no scan (--scan
   brings the scan back) */
export const BRIDGE_PROMPT = `You are a coding assistant working in the user's project directory. Act with
the tools you are given instead of describing changes: read_file a file
before you change it, change it with edit_file (exact old text) or
insert_above, keep the existing style, change only what was asked, and end
with one short sentence saying what you did.`;

/* ~/.config/phalanx/system.md replaces the built-in prompt */
export const SYSTEM_PROMPT = userSystemPrompt() ?? BUILTIN_SYSTEM_PROMPT;

/** "sub-agent: MODEL @ endpoint" while a sub-agent runs (spawnAgent), else '': every phase text carries it */
runtime.subAgentInfo = "";
/* the sub-agents running now, foreground and background: id -> { id, kind, task, model, t0 } */
runtime.subAgents = new Map();

/* Esc three times (lib/tui/chat-repl.js): the whole turn stops. Every loop of the turn looks at this and ends; it is
   cleared when a turn starts and when it ends (doc/17_ARCHITECTURE.md, "Interrupting") */
runtime.stopRequested = false;

/* round kinds of the tool loop that ran last (loop-budget.js): the turn's waste is judged from them */
runtime.turnRounds = [];

runtime.stopKeys = "Esc ×3 or Ctrl-C ×2";

/* what ended the loop, for the closing line */

/** throws the interrupt that ends a stopped turn (the turn says "stopped", not an error) */
export function checkStop() {
  if(runtime.stopRequested) throw Object.assign(new Error("interrupted"), { stopped: true });
}

/* which try of its round the request now being made is (chatRound), written into the usage row by the main client's onMeta */
runtime.usageAttempt = 0;

/* the control socket (--listen, /remote-control), set by startControl(); module level because chatRound() and runToolLoop() publish activity on it */
runtime.control = null;

/* { ip, at } of the last automatic exit change, shown in the status bar */
runtime.lastExit = null;

export const setLastExit = v => void (runtime.lastExit = v);

/* the /proxy command is in lib/commands/ and cannot assign it */
runtime.instantSources = [];

/* set by main(): asks the user to allow a file change (manual mode) */
runtime.approveWrite = null;

/* set by main(): asks before a change to the harness's own files, never remembered */
runtime.approveSelf = null;

/* asked when shish's AST filter intercepts a script (shell_execute_harness) */
runtime.confirmAst = null;

/* the 3-pane web view (--shell-ui), the current run in it, and the round's reasoning for its left pane */
runtime.shellUi = null;

runtime.shellRun = 0;

runtime.shellLeft = "";

/* context window of the model that answers (tokens), set by main(); undefined when unknown */


/* set by main(): pre-fills the input line when the turn ends (yield_control) */
runtime.prefillHook = null;

/** tokens a conversation will cost the next request: characters / 3.5 plus the tool schemas */
export const estimateTokens = msgs => Math.round(totalChars(msgs) / 3.5) + 1500;

/* every file change of the session, newest last, for the diff pane */
export const changes = [];

/* running work projection: context of the routed model x prompts finished x a 20% overhead, shown against
   the route's tightest day window; the prompt count resets when the routed model changes */
export const projFactor = 1.2;

runtime.projTurns = 0;

/* prompts finished while the routed model stayed */
runtime.projRoute = null;

/* the routed model the count belongs to */

/** a client reports to the network pane: OpenAI clients by their phases, the others by wrapping their calls */
runtime.usageSession = null;

/* the session key of the usage rows, set by main() */
runtime.usageProvider = "";

runtime.chooseRef = null;

/* how many messages of a conversation the verbose request panel has shown */
export const shownMessages = new WeakMap();

/** a path the model gave, relative to root */
export const underRoot = (root, p) => (String(p ?? "").startsWith("/") ? p : `${root}/${p}`);

/* the running harness (script as a realpath, directory, whether that is the source tree: smoke.sh sits next to it,
   the installed copy in bin/ has none), and its `target`: the source tree edits and restarts are about. That is
   the running one when it is a source tree, else the examples/phalanx found at or above the project root
   (the installed copy is run from a checkout to work on it). `snap` is the startup snapshot. */
export const harness = { script: "", dir: "", source: false, target: null, snap: null, snapDir: null };

export const isSourceTree = dir => stat(`${dir}/smoke.sh`)[1] === 0 && stat(`${dir}/repl.js`)[1] === 0 && stat(`${dir}/lib`)[1] === 0;

export const SELF_NOTES = () => `

The program that runs you is part of this project: ${harness.target}. Changes to it take effect only after a restart. After editing it, run \`sh ${harness.target}/smoke.sh\` (it must end with "smoke ok") and fix what it reports, then call restart_harness. A restart is refused when that check fails, so a broken edit never costs the session. Change it with edit_file or insert_above in small steps; a write_file that truncates a file breaks the next start.`;

/** QUICKJS notes and, when the harness itself is in the project, how to change it safely */
/* the memory of which sub-agent models did well (lib/agent/delegates.js), and whether the primary is told it may delegate */
export const delegates = new Delegates();

runtime.delegateNotesOn = false;

/** whether the system prompt names the skills (load_skill is offered): not in failsafe, no-system or no-tools runs */
runtime.skillNotesOn = false;

export const skillsApply = o => !o.failsafe && !o.noSystem && !o.noTools;

/** whether this run tells the model it may delegate (and routes spawn_agent by kind): not in failsafe, no-system or no-tools runs */
export const delegationApplies = o => !o.noDelegate && !o.failsafe && !o.noSystem && !o.noTools && (o.provider === "openai" || o.provider === "ollama" || o.provider === "gemini");

runtime.statsRef = null;

/* main()'s stats, for the helpers outside it */
runtime.paneAgent = null;

/* main()'s agent and options, for the status pane */
runtime.paneOpts = null;

export const SESSION_T0 = Date.now();

runtime.lastDelegate = null;

/* { id, kind } of the newest delegated run, for /delegate good|bad */
runtime.delegateCache = { at: 0, ids: [] };

/** per-session scratchpad note: inserted once into the system prompt */
runtime.scratchPadDir = "";

runtime.SCRATCH_NOTE = "";

/* closes every system prompt: points the model at the compact file maps */
const REPO_MAP_NOTE = "\n\nRepo map: read lib/INDEX.md or web/INDEX.md first.";

/**
 * the delegation + work-style notes of a model, each rule once:
 *   tier2_small  strict rules only, no delegation
 *   tier1_mid    one short delegation rule
 *   tier0_heavy  the full delegation note; the profile's style note without the repeated rule
 */
export const promptNotes = (model, delegating, opts = {}) => {
  const tier = resolvePromptTier(model, opts);
  const prof = profileFor(model);

  if(tier === "tier2_small") return SMALL_NOTES;
  if(!delegating) return prof?.notes ?? "";
  if(tier === "tier1_mid") return MID_NOTES;

  return delegateNote() + (prof ? WORK_STYLE_DEDUPED : "");
};

/* set in main() once the session's scratchpad is known */
export const systemNotes = (root, model) =>
  (isQuickJsProject(root) ? QJS_NOTES : "") +
  (editsHarness(root) ? SELF_NOTES() : "") +
  promptNotes(model, runtime.delegateNotesOn && delegates.enabled) +
  (runtime.skillNotesOn ? skillNotes() : "") +
  runtime.SCRATCH_NOTE +
  `\n\n${RUNTIME_NUDGE}` +
  REPO_MAP_NOTE;

/** a system prompt without the parent-only notes (delegation, yield_control): a sub-agent has neither tool */
export const subAgentPrompt = text => [DELEGATE_NOTES, MID_NOTES, YIELD_NOTE].reduce((t, n) => t.replace(n, ""), String(text ?? ""));

/** Replace [INSERT_ROOT_HERE] placeholder with actual root in SYSTEM_PROMPT */
export const formatSystemPrompt = root => SYSTEM_PROMPT.replace("[INSERT_ROOT_HERE]", root);

/**
 * Whether a system message is exactly the built-in prompt for `root`, untouched by /system.
 * Only the built-in notes may follow it: a /system +text addition must survive.
 */
export const isDefaultSystem = (m, root) =>
  isSystem(m) &&
  m.content.startsWith(formatSystemPrompt(root)) &&
  ![QJS_NOTES, SELF_NOTES(), DELEGATE_NOTES, ...PROFILE_NOTES, runtime.SCRATCH_NOTE, `\n\n${RUNTIME_NUDGE}`, RUNTIME_NUDGE, REPO_MAP_NOTE]
    .reduce((rest, n) => rest.replace(n, ""), m.content.slice(formatSystemPrompt(root).length).split(SKILL_NOTES_HEAD)[0])
    .trim();

/**
 * A custom /system text replaces the built-in prompt, and with it the note that a sub-agent may take a job (DELEGATE_NOTES)
 * and the model's profile note (work style): the model then does everything itself.
 * While delegation is on, both follow a custom text (once); off removes them.
 */
export const withDelegateNote = (text, model) => {
  const on = runtime.delegateNotesOn && delegates.enabled;
  const bare = [DELEGATE_NOTES, ...PROFILE_NOTES, runtime.SCRATCH_NOTE].reduce((t, n) => t.replace(n, ""), String(text ?? ""));

  return on ? `${bare.trimEnd()}${promptNotes(model, true)}${runtime.SCRATCH_NOTE}` : bare;
};

/** the delegation note: the permission (optional) */
export const delegateNote = () => DELEGATE_NOTES;

/** the memory's key of a model: the provider keeps a gateway's name apart from an Ollama one */
export const delegateKey = (opts, id) => `${opts.label ?? opts.provider}:${id}`;

/* set by main(): ends this process and runs the restarted one in its place;
   resolves only with an error message (success never returns) */
export const RESTART_EXIT = 75;

runtime.restarting = false;

/**
 * Spawns a sub-agent with isolated conversation history.
 * Returns the sub-agent's final summary.
 */
/** the clients of the running sub-agents: a stop (Ctrl-C, Esc x3, phalanx-ctl cancel) closes every one of their connections */
export const activeSubClients = new Set();

/** the `cancel()` handles of tasks running on another phalanx instance (askPeer) */
export const activePeerHandles = new Set();

/** ids of sub-agents that /stop ended; their loops look here at every round */
export const stoppedAgents = new Set();

/** the most lines a sub-agent sees of one tool result */
export const SUB_LINE_CAPS = { list_directory: 100, run_command: 50 };

/* what a docs sub-agent is told on top of the task: find the files, batch them, write the document, answer with one line */
export const DOCS_BRIEF = `Read web/INDEX.md or lib/INDEX.md first (compact file map). Documentation job. Produce a complete, detailed reference document, not a summary.
Read every file the task names with read_file, whole files (no start/end). Never use run_command to read files. If read_file says "lines 1-N of M ... read_file with start=N+1", continue with start=N+1 until the whole file is read.
Base every statement on code you have read. Do not invent endpoints, flags, cookie names, defaults, file names or behaviours; if you cannot verify something from the files, omit it.
Write Markdown: a short overview, then sections with tables for CLI flags (flag | description), HTTP endpoints (method + path | purpose), WebSocket message types, environment variables, and a file map (file | role). Quote exact names and defaults from the source.
When done, write the complete document with write_file to the path the task names, then read_file that path back to confirm it exists. Your final answer is one short line naming the file; do not paste the document in the answer.`;

/** the automatic check for the kinds that return notes: cited files must exist */
export const notesCheck = (kind, text, root) => (kind === "docs" || kind === "summary" ? checkNote(text, root) : "");

export const delegateLocks = new DelegateLocks();

/** sub-agents started with `background: true`; their results reach the parent as a message (runToolLoop) */
export const bgAgents = (runtime.bgAgents = new BackgroundAgents());

/** shell jobs, foreground and background (lib/agent/background-shells.js); exit events reach the model as a message */
export const bgShells = (runtime.bgShells = new BackgroundShells());

/* tools whose repeat is never short-circuited by the duplicate-call guard: they act on the session */
export const NEVER_CACHED = new Set(["restart_harness", "spawn_agent"]);

/* tokens one run may spend on a direct hosted provider unless --token-budget says otherwise, see doc/17_ARCHITECTURE.md "Spend on direct providers" */

/** the tokens (prompt + completion) this run has spent, from the usage stats */
export const spentTokens = () => runtime.statsRef?.totals().total ?? 0;

/** Total char count across `msgs` - a rough proxy for outgoing request
    size (a diagnostic to catch a ballooning attachment, not a target to minimise), shown
    alongside the message count in /context. */
export function totalChars(msgs) {
  return msgs.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length), 0);
}

export const TIPS = [
  "Ask questions, edit files, or run commands. Name files or globs (src/*.js) to attach them.",
  "Shift-Tab cycles the modes plan, auto, manual, edits. Ctrl-O shows everything the model gets and says.",
  "/help lists the commands, /keys the keyboard shortcuts, /about shows this panel again.",
];
