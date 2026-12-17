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

/* name: { value: default, group, text: what it limits } */
export const LIMITS = {
  maxRounds: { value: 40, group: 'rounds', text: 'tool rounds of one turn' },
  continueRounds: { value: 12, group: 'rounds', text: 'rounds of a bare "continue"' },
  subAgentRounds: { value: 12, group: 'rounds', text: 'rounds of a delegated sub-agent' },
  directRounds: { value: 15, group: 'rounds', text: 'rounds of a direct edit' },
  roundGrace: { value: 3, group: 'rounds', text: 'extra rounds for a call the model wrote as text' },
  extendStep: { value: 12, group: 'rounds', text: 'rounds added when progress earns an extension' },
  hardMaxRounds: { value: 48, group: 'rounds', text: 'cap no extension goes past' },
  tokenBudget: { value: 0, group: 'rounds', text: 'tokens of one turn, 0 = no budget' },
  maxStale: { value: 4, group: 'detectors', text: 'rounds without new information that stop the turn' },
  staleMinNew: { value: 0.2, group: 'detectors', text: 'share of new lines under which a round is stale' },
  repeatRounds: { value: 2, group: 'detectors', text: 'rounds of the same calls that stop the turn' },
  wasteRounds: { value: 3, group: 'detectors', text: 'rounds of repeat or no tool call that count as waste' },
  readStreak: { value: 3, group: 'detectors', text: 'read-only rounds in a row that fire the hint' },
  stopGate: { value: 3, group: 'detectors', text: 'failures of one tool in a row that halt the turn' },
  maxNudges: { value: 2, group: 'detectors', text: 'nudges to make the change with a tool' },
  wasteWarn: { value: 3, group: 'detectors', text: 'turns without progress that warn' },
  wasteRunaway: { value: 15, group: 'detectors', text: 'turns without progress that report a runaway' },
};

const LAYER_ORDER = ['cli', 'session', 'profile', 'settings'];

/** whether `v` is a usable limit value */
export const validLimit = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** the layer a name's value comes from: 'cli', 'session', 'profile', 'settings' or 'default' */
export function limitSource(name, layers = {}) {
  if(!(name in LIMITS)) throw new Error(`unknown limit: ${name}`);

  return LAYER_ORDER.find(l => validLimit(layers?.[l]?.[name])) ?? 'default';
}

export function limitOf(name, layers = {}) {
  const src = limitSource(name, layers);

  return src === 'default' ? LIMITS[name].value : layers[src][name];
}

/*
 * limitsFor: a getter bound to a session's options and, optionally, the model profile.
 *
 *   const lim = limitsFor(opts, profileNow);  lim('stopGate')  // 2 on a profiled model
 *
 *   object    opts     opts.maxStale (command line) and opts.limits (session) are layers
 *   function  profile  returns the model profile or null, asked at every call
 */
export const limitsFor = (opts = {}, profile = () => null) => name =>
  limitOf(name, {
    cli: opts.maxStale != null ? { ...opts.limitsCli, maxStale: opts.maxStale } : opts.limitsCli,
    session: opts.limits,
    profile: profile(),
    settings: opts.limitsSettings,
  });
