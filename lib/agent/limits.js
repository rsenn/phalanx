/* limits: the one table of loop limits and waste detectors.
 *
 * ```js
 * limitOf('readStreak');                                  // 3, the default
 * limitOf('stopGate', { profile, settings: { stopGate: 4 } });  // 2: profile beats settings
 * limitOf('maxStale', { cli: { maxStale: 0 } });          // 0: the detector is off
 * ```
 *
 *   string  name    a key of LIMITS
 *   object  layers  { cli, session, profile, settings }, each a map name -> number
 *
 *   returns  the value of the first layer that has one, else the default
 *
 * Order, highest first: cli > session > profile > settings > default.
 * A layer entry that is not a finite number >= 0 is skipped; 0 = off.
 */

import { parseAmount } from '../count-arg.js';

/* name: { value: default, group, text, off: 0 switches the detector off, min: 1 rules 0 out } */
export const LIMITS = {
  maxRounds: { min: 1, value: 40, group: 'rounds', text: 'tool rounds of one turn' },
  continueRounds: { min: 1, value: 12, group: 'rounds', text: 'rounds of a bare "continue"' },
  subAgentRounds: { min: 1, value: 12, group: 'rounds', text: 'rounds of a delegated sub-agent' },
  directRounds: { min: 1, value: 15, group: 'rounds', text: 'rounds of a direct edit' },
  roundGrace: { value: 3, group: 'rounds', text: 'extra rounds for a call the model wrote as text' },
  extendStep: { min: 1, value: 12, group: 'rounds', text: 'rounds added when progress earns an extension' },
  hardMaxRounds: { min: 1, value: 48, group: 'rounds', text: 'cap no extension goes past' },
  tokenBudget: { off: true, value: 0, group: 'rounds', text: 'tokens of one turn, 0 = no budget' },
  taskRequests: { off: true, value: 150, group: 'rounds', text: 'requests of one task before it asks to go on' },
  taskTokens: { off: true, value: 5000000, group: 'rounds', text: 'tokens of one task before it asks to go on' },
  maxStale: { off: true, value: 4, group: 'detectors', text: 'rounds without new information that stop the turn' },
  staleMinNew: { off: true, value: 0.2, group: 'detectors', text: 'share of new lines under which a round is stale' },
  repeatRounds: { off: true, value: 2, group: 'detectors', text: 'rounds of the same calls that stop the turn' },
  wasteRounds: { off: true, value: 3, group: 'detectors', text: 'rounds of repeat or no tool call that count as waste' },
  readStreak: { off: true, value: 3, group: 'detectors', text: 'read-only rounds in a row that fire the hint' },
  stopGate: { off: true, value: 3, group: 'detectors', text: 'failures of one tool in a row that halt the turn' },
  maxNudges: { value: 2, group: 'detectors', text: 'nudges to make the change with a tool' },
  checkNudge: { off: true, value: 1, group: 'detectors', text: 'times a turn ending with unchecked code is sent back' },
  wasteWarn: { off: true, value: 3, group: 'detectors', text: 'turns without progress that warn' },
  wasteRunaway: { off: true, value: 15, group: 'detectors', text: 'turns without progress that report a runaway' },
  boundedCallLines: { min: 1, value: 400, group: 'bounded', text: 'lines of one read_file call in bounded mode' },
  boundedTurnLines: { min: 1, value: 1500, group: 'bounded', text: 'lines all reads of a turn may take in bounded mode' },
  softReadLines: { min: 1, value: 150, group: 'reads', text: 'lines a whole-file read returns when it is big' },
  softReadBytes: { min: 1, value: 8 * 1024, group: 'reads', text: 'bytes above which a whole-file read is cut to softReadLines' },
  maxRanges: { min: 1, value: 6, group: 'reads', text: 'slices of one read_file call' },
  readBytes: { min: 1, value: 64 * 1024, group: 'reads', text: 'a whole-file read_file above this is refused' },
  cmdBytes: { min: 1, value: 32 * 1024, group: 'reads', text: 'run_command output kept (head and tail)' },
  attachFileBytes: { min: 1, value: 48 * 1024, group: 'reads', text: 'bytes of one file the prompt names that are attached whole' },
  attachTotalBytes: { min: 1, value: 120 * 1024, group: 'reads', text: 'bytes of all attached files of a prompt' },
  attachFiles: { min: 1, value: 6, group: 'reads', text: 'files of a prompt that are attached whole' },
  contextBudget: { min: 1, value: 24000, group: 'context', text: 'tokens the history may take before old results are cut (instructions not counted)' },
  keepResults: { value: 4, group: 'context', text: 'newest tool results the budget never cuts' },
  compactHint: { off: true, value: 90000, group: 'context', text: 'prompt tokens that suggest /compact' },
  compactAt: { off: true, value: 80, group: 'context', text: 'percent of the window where /compact runs on its own' },
};

const LAYER_ORDER = ['cli', 'session', 'profile', 'settings'];

/** whether `v` is a usable limit value */
export const validLimit = (v, name) => typeof v === 'number' && Number.isFinite(v) && v >= (LIMITS[name]?.min ?? 0);

/** the layer a name's value comes from: 'cli', 'session', 'profile', 'settings' or 'default' */
export function limitSource(name, layers = {}) {
  if(!(name in LIMITS)) throw new Error(`unknown limit: ${name}`);

  return LAYER_ORDER.find(l => validLimit(layers?.[l]?.[name], name)) ?? 'default';
}

export function limitOf(name, layers = {}) {
  const src = limitSource(name, layers);

  return src === 'default' ? LIMITS[name].value : layers[src][name];
}

/* the options that already carry a limit: opts field, set when it differs from the default */
const OPT_FIELDS = {
  maxRounds: (v, o) => o.maxRoundsExplicit || v !== LIMITS.maxRounds.value,
  maxStale: v => v != null,
  tokenBudget: v => v > 0,
  compactAt: v => v !== LIMITS.compactAt.value,
};

/** the session layer: opts.limits (/limits set) over the option fields that hold a limit */
export function sessionLayer(opts = {}) {
  const out = {};

  for(const [k, used] of Object.entries(OPT_FIELDS)) if(opts[k] != null && used(opts[k], opts)) out[k] = opts[k];

  return { ...out, ...opts.limits };
}

/**
 * limitsFor: a getter bound to a session's options and, optionally, the model profile.
 *
 *   const lim = limitsFor(opts, profileNow);  lim('stopGate')  // 2 on a profiled model
 *
 *   object    opts     session layer: opts.limits and the fields maxRounds, maxStale, tokenBudget;
 *                      settings layer: opts.limitsSettings
 *   function  profile  returns the model profile or null, asked at every call
 */
export const limitsFor = (opts = {}, profile = () => null) => name => limitOf(name, layersOf(opts, profile()));

/** the layers of a session's options, for limitOf, limitRows */
export const layersOf = (opts = {}, profile = null) => ({ cli: opts.limitsCli, session: sessionLayer(opts), profile, settings: opts.limitsSettings });

/**
 * setSessionLimit: sets (value is a number) or resets (undefined) one limit for the session.
 * The fields maxRounds, maxStale, tokenBudget keep their option so the rest of the code sees it.
 */
export function setSessionLimit(opts, name, value) {
  opts.limits = { ...opts.limits };

  if(value === undefined) delete opts.limits[name];
  else opts.limits[name] = value;

  if(name === 'maxRounds') {
    opts.maxRounds = value ?? LIMITS.maxRounds.value;
    opts.maxRoundsExplicit = value !== undefined;
  } else if(name === 'maxStale') opts.maxStale = value;
  else if(name === 'tokenBudget') opts.tokenBudget = value ?? 0;
  else if(name === 'compactAt') opts.compactAt = value ?? LIMITS.compactAt.value;
}

/** whether `count` has reached `limit`; a limit of 0 never does (the detector is off) */
export const hits = (count, limit) => limit > 0 && count >= limit;

/** the names of one group, in table order */
export const groupNames = group => Object.keys(LIMITS).filter(k => LIMITS[k].group === group);

/**
 * parseLimitValue: text -> number for one limit, or an error message.
 *
 *   parseLimitValue('readStreak', '5')   // { value: 5 }
 *   parseLimitValue('maxRounds', '-1')   // { error: 'maxRounds takes a number >= 0' }
 */
export function parseLimitValue(name, text) {
  if(!(name in LIMITS)) return { error: `unknown limit "${name}" (${Object.keys(LIMITS).join(', ')})` };
  /* Number() takes the rest, so that -1 is refused by its range */
  const n = typeof text === 'number' ? text : text === '' ? NaN : Number.isNaN(parseAmount(text)) ? Number(text) : parseAmount(text);

  if(!validLimit(n, name)) return { error: `${name} takes a number >= ${LIMITS[name].min ?? 0}` };

  return { value: n };
}

/** the valid entries of a `limits` object (from settings.json or session.json), wrong ones dropped */
export const cleanLimits = o => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, v]) => k in LIMITS && validLimit(v, k)));

/**
 * limitRows: the table of /limits.
 *
 *   returns  [{ name, value, from, text }] in table order; `from` is cli, session, profile, settings or default
 */
export function limitRows(layers = {}) {
  return Object.keys(LIMITS).map(name => ({ name, value: limitOf(name, layers), from: limitSource(name, layers), text: LIMITS[name].text }));
}
