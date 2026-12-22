/* test-think-global.js: thinkByModel lives in settings.json keyed by the effective model name; routing templates are refused */
import * as std from 'std';
import * as os from 'quickjs:os';
import { runtime } from '../lib/session/runtime.js';
import { loadThinkByModel, setThinkByModel, unsetThinkByModel, thinkSetting, settingsPath } from '../lib/config.js';
import { cmdThink, effectiveModelName } from '../lib/commands/view.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-think-global: ${what}`);
};

const tmp = `/tmp/phalanx-test-think-global-${os.getpid?.() ?? 0}`;
std.setenv('XDG_CONFIG_HOME', tmp);
const log = console.log;
console.log = () => {};
const main = async () => {
  try {
    /* (a) persist and read back */
    check('set ok', setThinkByModel('qwen3.8-27b', 'off') === null);
    check('read back', loadThinkByModel()['qwen3.8-27b'] === 'off');
    check('runtime value', thinkSetting('qwen3.8-27b') === false);

    /* (b) routing templates refused, nothing written */
    const before = std.loadFile(settingsPath());
    for(const m of ['auto', 'auto:fast', 'qwen*', '']) check(`refuse ${m}`, typeof setThinkByModel(m, 'off') === 'string');
    check('nothing written', std.loadFile(settingsPath()) === before && !('auto' in loadThinkByModel()));

    /* (c) invalid value */
    check('refuse bogus', typeof setThinkByModel('m1', 'bogus') === 'string' && !('m1' in loadThinkByModel()));

    /* (d) unset */
    check('unset ok', unsetThinkByModel('qwen3.8-27b') === null && !('qwen3.8-27b' in loadThinkByModel()));
    check('unset missing', unsetThinkByModel('nope') === null);

    /* (e) effective model resolution */
    check('routed wins', effectiveModelName({ routedVia: 'kilo/x', model: 'auto' }, { model: 'auto' }, { model: 'auto' }) === 'kilo/x');
    check('auto and no reply', effectiveModelName(null, { model: 'auto' }, { model: 'auto' }) === '');
    check('opts model', effectiveModelName(null, null, { model: 'm2' }) === 'm2');

    /* (f) cmdThink stores under the routed name */
    runtime.opts = { model: 'auto', think: 'detect' };
    runtime.client = { model: 'auto' };
    runtime.agent = { stats: { last: () => ({ routedVia: 'kilo/dots', model: 'auto' }) } };
    runtime.saveSession = () => {};
    await cmdThink('/think on');
    check('stored under routed', loadThinkByModel()['kilo/dots'] === 'on' && !('auto' in loadThinkByModel()));
    runtime.agent = { stats: { last: () => null } };
    await cmdThink('/think high');
    check('auto fallback: opts only', runtime.opts.think === 'high' && Object.keys(loadThinkByModel()).length === 1);

    /* (g) model switch reads the global map */
    setThinkByModel('m3', 'low');
    check('switch reads global', thinkSetting('m3') === 'low' && thinkSetting('auto') === undefined);
    const model = std.loadFile('lib/commands/model.js');
    check('model.js uses it', /thinkSetting\(arg\)/.test(model));
  } finally {
    console.log = log;
    os.exec?.(['rm', '-rf', tmp]);
  }
};
main().then(() => console.log('test-think-global: ok'), e => { console.log(e.message); std.exit(1); });
