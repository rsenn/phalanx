/* test-model-health-key.js: the NO_KEY rows of /model health get a key flow */
import { noKeyPlan, keySetup, redactKey, isNoKey } from '../lib/gateway/key-setup.js';
import { PromptBroker } from '../lib/agent/prompt-broker.js';
import { modelStatusTable } from '../lib/gateway/model-status.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-model-health-key: ${what}`);
};
const ent = (status, platforms, extra = {}) => ({ blocked: false, status, until: null, approx: false, kinds: [], permanent: false, blocks: [], rows: 1, platforms, intelligence: 0.5, ...extra });
const mk = () => ({ at: Date.now(), byModel: new Map([
  ['a', ent('needsKey', ['voidai'])],
  ['b', ent('needsKey', ['voidai', 'puter'])],
  ['c', ent('needsKey', ['puter'])],
  ['d', ent('ready', ['x'])],
  ['e', ent('needsKey', [])],
  ['f', ent('needsKey', ['y'], { blocked: true })],
]) });

let av = mk();
check('NO_KEY entry', isNoKey(av.byModel.get('a')) && !isNoKey(av.byModel.get('d')) && !isNoKey(av.byModel.get('f')));

/* the table still shows NO_KEY with the add-a-key text */
const { rows } = modelStatusTable(av);
check('row says add a key', rows.find(r => r[0] === 'a')[5].includes('add a key'));

/* grouping: marked rows of one provider make one prompt */
const plan = noKeyPlan(av, ['a', 'b', 'c', 'd', 'e']);
check('providers', JSON.stringify([...plan.platforms]) === JSON.stringify([['voidai', ['a', 'b']], ['puter', ['c']]]));
check('keyed row not in plan', plan.usable.join() === 'd' && !plan.platforms.has('x'));
check('orphan', plan.orphans.join() === 'e');
check('keyed only: empty plan', noKeyPlan(av, ['d']).platforms.size === 0);

/* the flow: one prompt per provider, key only in the POST body */
const SECRET = 'sk-test-SECRET-123';
const posts = [];
const asked = [];
const logs = [];
const gateway = { api: async (path, o) => { posts.push([path, o]); if(o.body.platform === 'puter') throw new Error(`rejected ${o.body.key}`); return {}; } };
let reloads = 0;
const r = await keySetup({ gateway, plan, ask: async t => (asked.push(t), SECRET), reload: async () => { reloads++; av = mk(); av.byModel.get('a').status = 'ready'; }, log: l => logs.push(l) });
check('asked once per provider', asked.length === 2);
check('posted', posts[0][0] === '/api/keys' && posts[0][1].method === 'POST' && posts[0][1].body.platform === 'voidai' && posts[0][1].body.key === SECRET);
check('result', r.added.join() === 'voidai' && r.failed.length === 1 && r.failed[0][0] === 'puter');
const out = JSON.stringify([asked, logs, r]);
check('no key in prompts, logs or result', !out.includes(SECRET));
check('reload after add', reloads === 1 && !isNoKey(av.byModel.get('a')));

/* empty answer skips, nothing posted, no reload */
posts.length = 0;
const r2 = await keySetup({ gateway, plan: noKeyPlan(mk(), ['a']), ask: async () => '  ', reload: async () => { reloads++; } });
check('empty skips', r2.skipped.join() === 'voidai' && !posts.length && reloads === 1);

check('redact', redactKey('bad sk-1 and sk-1', 'sk-1') === 'bad *** and ***' && redactKey('x', '') === 'x');

/* a secret prompt never puts the answer in ask_resolved */
const ev = [];
const b = new PromptBroker(e => ev.push(e));
let got = null;
const id = b.open({ kind: 'ask', title: 'key?', secret: true }, x => (got = x));
b.reply(id, { text: SECRET });
check('settle gets the text', got.text === SECRET);
check('events carry no key', !JSON.stringify(ev).includes(SECRET) && ev[0].secret === true);
const id2 = b.open({ kind: 'ask', title: 'name?' }, () => {});
b.reply(id2, { text: 'bob' });
check('plain ask still carries text', ev.at(-1).text === 'bob');
console.log('ok');
