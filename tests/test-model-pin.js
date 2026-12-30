/* test-model-pin.js: a model chosen by name is asked again on the next turn after failover moved the last one (lib/failover/pin.js). */
import './own-cache.js';
import { pinModel, noteDisplaced, pinRestore } from '../lib/failover/pin.js';
import { chatRound } from '../lib/agent/chat-round.js';
import { Failover } from '../lib/failover/failover.js';
import { baseName, matchesMask, failoverAllowed, mayFailover } from '../lib/failover/failover-mask.js';
import { pickSettings, applySettings } from '../lib/session/session-cache.js';
import { runtime } from '../lib/session/runtime.js';
import { modelPin } from '../lib/commands/model-pin.js';
import { formatModelWhenDoesItComeBack } from '../lib/gateway/command-views.js';
import { cmdModel } from '../lib/commands/model.js';
import { markedCommand } from '../lib/commands/model-skip.js';
import { modelScope } from '../lib/gateway/state.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-model-pin: ${what}`);
};

check('marked rows are a model list', markedCommand(['a', 'b'], false) === '/model a,b');
check('pinned rows are a pin mask', markedCommand(['a'], true) === '/model pin a');

const o = { model: 'gemini' };
check('no pin: nothing to restore', pinRestore(o) === null);
pinModel(o, 'gemini');
check('pinned, not displaced', pinRestore(o) === null);

noteDisplaced(o, 'gemini', 'qwen');
o.model = 'qwen';
check('failover moved off the pin: restore it', pinRestore(o) === 'gemini');

noteDisplaced(o, 'qwen', 'glm'); /* a second hop */
o.model = 'glm';
check('chained failover still restores the pin', pinRestore(o) === 'gemini');

o.model = 'other'; /* the user switched meanwhile (/model next) */
check('a later user switch cancels the restore', pinRestore(o) === null);

pinModel(o, 'a');
noteDisplaced(o, 'x', 'y'); /* a round that never started on the pin */
o.model = 'y';
check('unrelated hop does not restore', pinRestore(o) === null);

noteDisplaced(o, 'a', 'a');
check('no move, no note', pinRestore(o) === null);
/* /model pin: which models an automatic switch may pick, and that the switch paths ask */
check('base name', baseName('kilo/qwen/Qwen3.8-27b:free') === 'qwen3.8-27b');
check('ollama tag stays', baseName('qwen3:8b') === 'qwen3:8b');
check('same name elsewhere', matchesMask('qwen3.8-27b', 'qwen/qwen3.8-27b:free'));
check('not a longer name', !matchesMask('qwen3', 'qwen3.8-27b'));
check('glob', matchesMask('qwen*', 'openai/qwen3.8-27b') && !matchesMask('qwen*', 'openai/gpt-oss-20b'));
check('no mask', mayFailover({}, 'x') && failoverAllowed({}));
check('off', !failoverAllowed({ noFailover: true }));
check('mask beats off', failoverAllowed({ noFailover: true, failoverMask: 'a' }));
check('auto never matches', !mayFailover({ failoverMask: '*' }, 'auto:smart') && !mayFailover({ failoverMask: '*' }, 'fusion'));

/* the bridge failover path, with the real Failover picking */
const run = async (opts, models) => {
  const switched = [];
  runtime.failoverHook = {
    failover: new Failover({ listModels: async () => models.map(name => ({ name, available: true })) }),
    onSwitch: to => (switched.push(to), (client.model = to)),
  };
  const client = {
    model: 'a/m1',
    abort() {},
    chat: async () => {
      if(client.model === 'a/m1') throw Object.assign(new Error('upstream down'), { status: 503, code: 'upstream_error' });
      return { content: 'ok' };
    },
  };
  let thrown = false;
  try {
    await chatRound(client, [{ role: 'user', content: 'hi' }], { quiet: true, stream: false, noHandoff: true, ...opts }, { current: null }, {});
  } catch(e) {
    thrown = true;
  }
  return { switched: switched.join(), thrown };
};

let r = await run({ failoverMask: 'm1' }, ['other', 'b/m1']);
check(`pinned picks the same name (${r.switched})`, r.switched === 'b/m1' && !r.thrown);
r = await run({ failoverMask: 'm1', noFailover: true }, ['other', 'b/m1']);
check(`pinned picks with --no-failover (${r.switched})`, r.switched === 'b/m1');
r = await run({ failoverMask: 'm1' }, ['other']);
check(`nothing matches: no switch, the error ends the round (${r.switched})`, r.switched === '' && r.thrown);

/* /model pin right after a failover means the model the user chose, not the replacement */
runtime.opts = { model: 'b/repl', pin: { model: 'a/m1', displacedTo: 'b/repl' } };
runtime.saveSession = () => {};
runtime.tui = null;
await modelPin('pin', {});
check(`displaced pin (${runtime.opts.failoverMask})`, runtime.opts.failoverMask === 'm1');
check('the choice stays to be restored', pinRestore(runtime.opts) === 'a/m1');

/* saved with the session; an unpin leaves nothing behind */
const saved = pickSettings({ noFailover: false, failoverMask: 'qwen*' });
const opts = {};
applySettings(opts, saved);
check('round trip', opts.failoverMask === 'qwen*' && opts.noFailover === false);
check('unpinned', !('failoverMask' in pickSettings({ failoverMask: undefined })));

/* a comma list: any item matches; each is checked and PROVIDER/ is read off */
check('list', matchesMask('a, qwen*', 'x/qwen3') && matchesMask('a,qwen*', 'a') && !matchesMask('a,qwen*', 'b'));
runtime.availability = { byModel: new Map([['lightning', { platforms: ['kilo'] }], ['ultra', { platforms: ['groq'] }], ['other', { platforms: ['kilo'] }]]) };
runtime.opts = { model: 'ultra' };
const listed = { known: ['lightning', 'ultra', 'other'] };
await modelPin('pin "kilo/lightning, other"', listed);
check(`quoted list pinned (${runtime.opts.failoverMask})`, runtime.opts.failoverMask === 'kilo/lightning,other');
await modelPin('pin kilo/lightning,ultra', listed);
check('the provider covers the whole list', runtime.opts.failoverMask === 'kilo/lightning,other');
await modelPin('pin lightning,ultra', listed);
await modelPin('pin lightning,typo', listed);
check('a typo refuses the whole list', runtime.opts.failoverMask === 'lightning,ultra');
await modelPin('pin groq/lightning', listed);
check('wrong provider refused', runtime.opts.failoverMask === 'lightning,ultra');

/* a model without native tool calling: pinned by its full name, not picked for a glob */
runtime.opts = { provider: 'openai', model: 'ultra' };
runtime.availability = null;
const plain = { remote: [{ name: 'flash-1017', tools: false, available: true }, { name: 'flash-2', available: true }] };
const offers = { listModels: async () => plain.remote };
let target = await modelPin('pin flash-1017', { ...plain, client: offers });
check(`full name pins a model without tools (${target})`, target === 'flash-1017' && runtime.opts.failoverMask === 'flash-1017');
runtime.opts = { provider: 'openai', model: 'ultra' };
target = await modelPin('pin flash*', { ...plain, client: offers });
check(`a glob takes the one with tools (${target})`, target === 'flash-2');

/* /model a,b: ':' in a list, the model in use stays */
runtime.opts = { provider: 'openai', model: 'ultra' };
runtime.cacheKey = 'test-model-pin';
runtime.gatewayRef = null;
runtime.tui = null;
await cmdModel('/model lightning, ultra, x:free', { listModels: async () => ['lightning', 'ultra', 'x:free'].map(name => ({ name, available: true })) });
check(`model list set (${modelScope.names})`, modelScope.names.join() === 'lightning,ultra,x:free');

/* a bare pin takes the whole list, a model off the list only itself */
await modelPin('pin', {});
check(`bare pin takes the list (${runtime.opts.failoverMask})`, runtime.opts.failoverMask === 'lightning,ultra,x');
runtime.opts = { model: 'other' };
await modelPin('pin', {});
check(`off the list (${runtime.opts.failoverMask})`, runtime.opts.failoverMask === 'other');

/* /model when a,b: any item */
const back = formatModelWhenDoesItComeBack({ at: Date.now(), byModel: new Map(['lightning', 'ultra', 'other'].map(n => [n, { blocked: true, permanent: true, kinds: [], until: null }])) }, 'light, ultra');
check('when list', back.includes('lightning') && back.includes('ultra') && !back.includes('other'));

console.log('test-model-pin: ok');
