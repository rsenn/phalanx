/**
 * config: phalanx's global configuration, `~/.config/phalanx/`
 * (`$XDG_CONFIG_HOME/phalanx/` when set):
 *
 *   settings.json    defaults for command-line options, written by /config set
 *   env              KEY=VALUE lines (FREELLMAPI_URL, FREELLMAPI_KEY, ...) put in the
 *                    environment at startup; a variable already set wins
 *   system.md        replaces the built-in system prompt when present
 *   delegates.json   which sub-agent models did well (lib/agent/delegates.js)
 *
 * ```js
 * const opts = { provider: 'ollama', ...globalSettings() };   // then the command line on top
 * setSetting('provider', 'freellm');                           // /config set provider freellm
 * ```
 *
 * A command-line option always wins over settings.json. Only the options in
 * SETTINGS can be set; a wrong type in the file is ignored, not fatal.
 */
import { getenv, loadFile, open, setenv } from 'std';
import { mkdir, rename } from 'quickjs:os';
import { cleanLimits } from './agent/limits.js';
import { parseAmount } from './count-arg.js';
import { PATTERN_NAMES, COLOR_NAMES } from './tui/spinner-anim.js';

/** option name (as in opts) -> type; the command-line spelling is --kebab-case of it */
export const SETTINGS = {
  provider: 'string',
  model: 'string',
  mode: 'string',
  stream: 'boolean',
  docStream: 'boolean',
  compactAt: 'number',
  standby: 'boolean',
  noDelegate: 'boolean',
  noFailover: 'boolean',
  noHandoff: 'boolean',
  noTakeover: 'boolean',
  noAutoProxy: 'boolean',
  fallbackModel: 'string',
  handoffTurns: 'number',
  handoffModel: 'string',
  numCtx: 'number',
  temperature: 'number',
  maxRounds: 'number',
  cdpHost: 'string',
  cdpPort: 'number',
  quips: 'boolean', // the spinner's lines, off: the plain phase
  spinner: 'string', // its pattern, one of CHOICES.spinner
  spinnerColor: 'string', // its colour sweep
  dialogs: 'boolean', // off: a bare /agent, /brief, ... opens no form
  attachRoots: 'string', // dirs outside the project whose files `@/path` may attach, `:` between them
};

/* the settings that take one of a few words */
export const CHOICES = { spinner: PATTERN_NAMES, spinnerColor: COLOR_NAMES };

export const configDir = () => `${getenv('XDG_CONFIG_HOME') || `${getenv('HOME')}/.config`}/phalanx`;
export const settingsPath = () => `${configDir()}/settings.json`;

function mkdirs(dir) {
  const at = dir.lastIndexOf('/');
  if(at > 0) mkdirs(dir.slice(0, at));
  mkdir(dir, 0o755);
}

/* `/config set dialogs false`: no forms or dialogs, the help instead */
export const dialogsOn = () => globalSettings().dialogs !== false;

/** atomically writes text to path, creating the directory; returns whether it worked */
export function writeConfigFile(path, text) {
  mkdirs(path.slice(0, path.lastIndexOf('/')));
  const f = open(`${path}.tmp`, 'w');
  if(!f) return false;
  f.puts(text);
  f.close();
  return rename(`${path}.tmp`, path) === 0;
}

/** puts the KEY=VALUE lines of `env` in the environment, keeping variables already set; returns how many were added */
export function loadEnvFile() {
  let n = 0;

  for(const line of (loadFile(`${configDir()}/env`) ?? '').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
    if(!m || getenv(m[1]) !== undefined) continue;
    setenv(m[1], m[2].replace(/^(["'])(.*)\1$/, '$2'));
    n++;
  }
  return n;
}

/** the text of system.md, null when there is none */
export function userSystemPrompt() {
  const text = loadFile(`${configDir()}/system.md`);
  return text?.trim() ? text.trim() : null;
}

/* the file as saved: known options of the right type, `limits` cleaned */
function savedSettings() {
  let data;

  try {
    data = JSON.parse(loadFile(settingsPath()) ?? '{}');
  } catch(e) {
    return {};
  }

  const out = {};
  for(const [k, v] of Object.entries(data ?? {})) if(SETTINGS[k] && typeof v === SETTINGS[k]) out[k] = v;
  const limits = cleanLimits(data?.limits);
  if(Object.keys(limits).length) out.limits = limits;
  const by = data?.thinkByModel;
  if(by && typeof by === 'object' && !Array.isArray(by)) {
    const clean = {};
    for(const [m, v] of Object.entries(by)) if(concreteModel(m) && THINK_MODES.includes(v)) clean[m] = v;
    if(Object.keys(clean).length) out.thinkByModel = clean;
  }
  return out;
}

/**
 * The saved settings that are known options of the right type. The `limits` object comes back as
 * `limitsSettings` (the settings layer of lib/agent/limits.js), so it never mixes with `opts.limits`.
 */
export function globalSettings() {
  const { limits, thinkByModel, ...out } = savedSettings();
  if(limits) out.limitsSettings = limits;
  return out;
}

/** saves limit `name` as a default for every session (value undefined removes it); returns an error or null */
export function setLimitSetting(name, value) {
  const all = savedSettings();
  const limits = { ...all.limits };

  if(value === undefined) delete limits[name];
  else limits[name] = value;

  if(Object.keys(limits).length) all.limits = limits;
  else delete all.limits;

  return save(all);
}

/**
 * Parses text as the type of option `key` and saves it.
 *
 * @returns {string|null} an error message, null when saved
 */
export function setSetting(key, text) {
  const type = SETTINGS[key];
  if(!type) return `unknown setting "${key}" (${Object.keys(SETTINGS).join(', ')})`;

  let v = text;
  if(type === 'number') v = Number.isNaN(parseAmount(text)) ? Number(text) : parseAmount(text);
  if(type === 'boolean') v = text === 'true' || text === 'on' || text === '1' ? true : text === 'false' || text === 'off' || text === '0' ? false : null;
  if(v === null || (type === 'number' && !Number.isFinite(v)) || v === '' || v === undefined) return `${key} takes a ${type}`;

  if(CHOICES[key] && !CHOICES[key].includes(v)) return `${key} takes one of: ${CHOICES[key].join(', ')}`;

  return save({ ...savedSettings(), [key]: v });
}

/* think modes as saved in settings.json (on/off are strings there) */
export const THINK_MODES = ['detect', 'on', 'off', 'auto', 'low', 'medium', 'high'];

/* a real model name: not empty, not a routing template (auto, auto:*, glob) */
export const concreteModel = m => typeof m === 'string' && m !== '' && !/^auto(:|$)/.test(m) && !m.includes('*');

/* the saved thinkByModel map (model name -> mode), {} when none */
export function loadThinkByModel() {
  return { ...savedSettings().thinkByModel };
}

/* the saved mode of `model` as opts.think takes it (on -> true, off -> false), else undefined */
export function thinkSetting(model) {
  const v = concreteModel(model) ? loadThinkByModel()[model] : undefined;
  return v === 'on' ? true : v === 'off' ? false : v;
}

/* saves think `value` for model name `model`; returns an error or null */
export function setThinkByModel(model, value) {
  if(!concreteModel(model)) return `think: "${model}" is not a concrete model name`;
  if(!THINK_MODES.includes(value)) return `think takes ${THINK_MODES.join('|')}`;
  const all = savedSettings();
  all.thinkByModel = { ...all.thinkByModel, [model]: value };
  return save(all);
}

/* removes the saved think entry of `model` (no-op when missing) */
export function unsetThinkByModel(model) {
  const all = savedSettings();
  if(!all.thinkByModel || !(model in all.thinkByModel)) return null;
  delete all.thinkByModel[model];
  if(!Object.keys(all.thinkByModel).length) delete all.thinkByModel;
  return save(all);
}

export function unsetSetting(key) {
  const all = savedSettings();
  delete all[key];
  return save(all);
}

const save = all => (writeConfigFile(settingsPath(), JSON.stringify(all, null, 2) + '\n') ? null : `cannot write ${settingsPath()}`);

/**
 * how long a probe request waits for an answer, ms: PHALANX_PROBE_TIMEOUT seconds, default 150. The gateway sits behind
 * an anon/onion proxy, so the first token of a healthy model can take a minute; a timeout is "unknown", not "failed".
 */
export const probeTimeoutMs = () => (+getenv('PHALANX_PROBE_TIMEOUT') || 150) * 1000;
