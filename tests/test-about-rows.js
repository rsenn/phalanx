/* test-about-rows.js: the banner rows of /about */
import { aboutRows } from '../lib/session/about-rows.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-about-rows: ${what}`);
};
const base = { opts: { provider: 'openai', model: 'm', mode: 'edits', name: 'n' }, commit: '', endpoint: 'h:1', gateway: null, remote: false, root: '~/p', logPath: '~/l', modeInfo: { edits: 'file changes run' }, file: s => `<${s}>` };
const rows = Object.fromEntries(aboutRows(base));

check('no commit, no gateway: missing', rows.version === null && rows.gateway === null && rows.failsafe === null);
check('model and mode', rows.model === 'openai/m' && rows.mode === 'edits - file changes run');
check('paths go through file()', rows.root === '<~/p>' && rows.log === '<~/l>');

const more = Object.fromEntries(aboutRows({ ...base, commit: 'abc', remote: true, gateway: { enabled: true, isBridge: true, tokenSource: 'env' }, opts: { ...base.opts, label: 'bridge', failsafe: true } }));
check('commit, remote, bridge, failsafe', more.version === 'qjs-lws abc' && more.session === 'n (remote control on)' && more.gateway === 'chat-bridge, dashboard via env' && more.model === 'bridge/m' && more.failsafe.startsWith('no system'));

const freellm = Object.fromEntries(aboutRows({ ...base, opts: { ...base.opts, label: 'freellm', model: 'freellm/agnes-2.5-flash' } }));
check('model already carrying the label is not doubled', freellm.model === 'freellm/agnes-2.5-flash');
const noPrefix = Object.fromEntries(aboutRows({ ...base, opts: { ...base.opts, label: 'freellm', model: 'auto' } }));
check('plain model still gets the label', noPrefix.model === 'freellm/auto');
console.log('ok');
