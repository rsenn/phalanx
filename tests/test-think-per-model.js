/* test-think-per-model.js: thinking is saved per model name (state.json thinkByModel) and read back on /think, model switch and resume */
import * as std from 'std';
import * as os from 'quickjs:os';
import { runtime } from '../lib/session/runtime.js';
import { loadSessionState, saveSessionState, thinkForModel } from '../lib/session/session-cache.js';
import { loadThinkByModel } from '../lib/config.js';
import { cmdThink } from '../lib/commands/view.js';
import { chatRound } from '../lib/agent/chat-round.js';
import { bootResume } from '../lib/boot/resume.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-think-per-model: ${what}`);
};

const tmp = `/tmp/phalanx-test-think-per-model-${os.getpid?.() ?? 0}`;
std.setenv('XDG_CACHE_HOME', tmp);
std.setenv('XDG_CONFIG_HOME', tmp);
const key = 'think-per-model';

const log = console.log;
console.log = () => {};
const main = async () => {
  try {
    /* (a) round trip */
    saveSessionState(key, { thinkByModel: { a: 'off', b: 'high' } });
    const st = loadSessionState(key);
    check('round trip', st.thinkByModel.a === 'off' && st.thinkByModel.b === 'high');

    /* (b) cmdThink sets the entry of the current model and keeps the others */
    let saved = 0;
    runtime.cacheKey = key;
    runtime.opts = { model: 'a', think: 'detect' };
    runtime.client = { model: 'a' };
    runtime.saveSession = () => { saved++; };
    await cmdThink('/think on');
    check('opts.think set', runtime.opts.think === true);
    check('entry of the model saved (global)', loadThinkByModel().a === 'on');
    check('session map no longer written', loadSessionState(key).thinkByModel.a === 'off');
    check('session saved', saved === 1);

    /* (c) switch: the new model's entry wins, a model without one keeps opts.think */
    const by = loadSessionState(key).thinkByModel;
    check('switch to b', thinkForModel(by, 'b', true) === 'high');
    check('switch to unknown keeps', thinkForModel(by, 'zzz', 'low') === 'low');
    check('false is an entry', thinkForModel({ a: false }, 'a', 'high') === false);
    const model = std.loadFile('lib/commands/model.js');
    check('model.js applies it', /thinkForModel\(loadSessionState\(cacheKey\)\.thinkByModel, arg, opts\.think\)/.test(model));

    /* (d) resume: the model entry wins over the legacy scalar */
    check('resume entry wins', thinkForModel({ a: 'off' }, 'a', 'high') === 'off');
    check('resume scalar fallback', thinkForModel(undefined, 'a', 'high') === 'high');
    check('resume.js applies it', /thinkForModel\(state\.thinkByModel, opts\.model, state\.think \?\? opts\.think\)/.test(std.loadFile('lib/boot/resume.js')));

    /* (f) what chatRound forwards follows the current model's setting */
    const seen = [];
    const client = { model: 'a', abort() {}, chat: async (m, o) => (seen.push(o.think), { content: 'ok' }) };
    const opts = { quiet: true, noFailover: true, stream: false, model: 'a', think: thinkForModel(by, 'a', 'detect') };
    await chatRound(client, [{ role: 'user', content: 'hi' }], opts, { current: null }, {});
    client.model = opts.model = 'b';
    opts.think = thinkForModel(by, 'b', opts.think);
    await chatRound(client, [{ role: 'user', content: 'hi' }], opts, { current: null }, {});
    check('a then b forwarded', (seen[0] === 'off' || seen[0] === false) && seen[1] === 'high');

    /* (g) resume after /restart: requests name the restored model, not the configured default */
    const resume = `${tmp}/resume.json`,
      f = std.open(resume, 'w');
    f.puts(JSON.stringify({ messages: [], model: 'picked' }));
    f.close();
    runtime.agent = { messages: [], resetFiles() {} };
    runtime.client = { model: 'default' };
    runtime.opts = { resume, provider: 'openai', model: 'default', root: tmp };
    await bootResume();
    check('client names the restored model', runtime.opts.model === 'picked' && runtime.client.model === 'picked');
  } finally {
    console.log = log;
    os.exec?.(['rm', '-rf', tmp]);
  }
};
main().then(() => console.log('test-think-per-model: ok'), e => { console.log(e.message); std.exit(1); });
