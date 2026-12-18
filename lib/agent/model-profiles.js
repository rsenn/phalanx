/**
 * model-profiles: per-family defaults for models that waste rounds and tokens (the triage of the session cache:
 * repeated timeouts, re-runs of a failing command, big read and command outputs, extra "verify" rounds after the job
 * was done). A profile tightens the tool limits and the loop breakers and adds a short work-style note to the prompt.
 *
 * ```js
 * const p = profileFor('freellm/agnes-2.5-flash');   // { family: 'agnes', readBytes: 24576, ... }
 * profileFor('gpt-oss-120b');                         // null: the harness defaults apply
 * toolLimits(p);                                      // { readBytes, cmdBytes } for executeTool()
 * ```
 *
 *   readBytes  a whole-file read_file above this is refused (slices still work)
 *   cmdBytes   run_command output kept (the head and, mostly, the tail: errors sit at the end)
 *   stopGate   failures of one tool in a row that end the turn
 *   maxStale   rounds without new information that withdraw the tools
 *   maxNudges  "make the change with a tool" nudges before the harness stops
 */

/* the parent-only sentence, stripped from sub-agent prompts (state.js subAgentPrompt) */
export const YIELD_NOTE = " To offer a next step, call yield_control instead of starting it.";

/* the one working rule; the delegation note carries it when delegation is on, WORK_STYLE otherwise */
export const SEAM_RULE = "locate the seam, add the smallest reversible hook, edit, run one check, stop.";

const STYLE_TAIL = ` Do exactly the task asked in as few tool rounds as possible; answer in two lines. Do not re-read a file you just edited, run extra checks, or start a next task. If a command times out or fails the same way twice, change the approach, not just the arguments.${YIELD_NOTE}`;

export const WORK_STYLE = `\n\nWork style: ${SEAM_RULE}${STYLE_TAIL}`;

/* WORK_STYLE without the rule, for a prompt whose delegation note already states it */
export const WORK_STYLE_DEDUPED = `\n\nWork style:${STYLE_TAIL}`;

/* tier2_small: a short, strict note instead of the delegation and style essays */
export const SMALL_NOTES = `\n\nRules: ${SEAM_RULE} Use exact paths from the task or from list_directory, never guessed ones. Never write placeholders (TODO, ..., <fill in>, empty table cells): every table row has real values. Make the edit with a tool at once; do not describe it first.${YIELD_NOTE}`;

/* tier1_mid: one delegation rule, scoped edits, concise output */
export const MID_NOTES = `\n\nDelegation: spawn_agent may take one bounded, low-risk job (docs, build wiring, summaries, repetitive edits) with exact paths and a stated scope; read its diff before relying on it. Everything else you do directly. Rule: ${SEAM_RULE} Change only what the task names; answer briefly.${YIELD_NOTE}`;

/* "tier0_heavy" | "tier1_mid" | "tier2_small": opts.promptTier overrides, else the size in the name (qwen3.5:9b, ...-32b) */
export const resolvePromptTier = (model, opts = {}) => {
  const forced = String(opts?.promptTier ?? '');

  if(/^tier[012]_(heavy|mid|small)$/.test(forced)) return forced;

  const m = /(?:^|[^\d.a-z])(\d+(?:\.\d+)?)b\b/i.exec(String(model ?? ''));
  const b = m ? parseFloat(m[1]) : NaN;

  return b <= 14 ? 'tier2_small' : b >= 20 && b <= 32 ? 'tier1_mid' : 'tier0_heavy';
};

/* the options a tier asks of the client: a small model does not think */
export const tierOptions = tier => (tier === 'tier2_small' ? { think: false } : {});

const FAMILIES = [
  { family: 'agnes', match: /(^|\/)agnes/i, readBytes: 24 * 1024, cmdBytes: 10 * 1024, stopGate: 2, maxStale: 3, maxNudges: 1, bounded: true, notes: WORK_STYLE },
  { family: 'nemotron-3-ultra', match: /(^|\/)(nvidia\/)?nemotron-3-ultra/i, readBytes: 32 * 1024, cmdBytes: 12 * 1024, stopGate: 2, maxStale: 3, maxNudges: 1, bounded: true, notes: WORK_STYLE },
  { family: 'qwen3.8', match: /(^|\/)qwen3\.8/i, readBytes: 24 * 1024, cmdBytes: 10 * 1024, stopGate: 2, maxStale: 3, maxNudges: 1, bounded: true, notes: WORK_STYLE },
  { family: 'laguna-xs', match: /(^|\/)(nvidia\/)?(poolside\/)?laguna-xs/i, readBytes: 24 * 1024, cmdBytes: 10 * 1024, stopGate: 2, maxStale: 3, maxNudges: 1, bounded: true, notes: WORK_STYLE },
];

/** the profile of a model name (a route like "kilo/nvidia/nemotron-3-ultra-550b-a55b:free" counts), null when none */
export const profileFor = model => FAMILIES.find(f => f.match.test(String(model ?? ''))) ?? null;

/** every note a profile can add to the system prompt (the default-prompt check strips them) */
export const PROFILE_NOTES = [...new Set([...FAMILIES.map(f => f.notes), WORK_STYLE_DEDUPED, SMALL_NOTES, MID_NOTES])];

/**
 * the limits executeTool() takes, {} for no profile; bounded off (/bounded off) reads a whole file up to 64 KB
 * and never cuts it to its first lines
 */
export const toolLimits = (p, bounded = true, lim = null) => {
  /* lim(name) is the getter of limitsFor(): user value > profile > default */
  const base = lim ? Object.fromEntries(TOOL_LIMITS.map(k => [k, lim(k)])) : p ? { readBytes: p.readBytes, cmdBytes: p.cmdBytes } : {};

  return bounded ? { ...base, bounded: true } : { ...base, readBytes: Math.max(base.readBytes ?? 0, 64 * 1024), whole: true };
};

const TOOL_LIMITS = ['readBytes', 'cmdBytes', 'softReadLines', 'softReadBytes', 'maxRanges'];
