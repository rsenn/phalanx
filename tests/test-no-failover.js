import './own-cache.js';
import { chatRound } from '../lib/agent/chat-round.js';
import { runtime } from '../lib/session/runtime.js';

/* --no-failover: a failing pinned model is not swapped for another one by any switch point */
const run = async noFailover => {
  let asked = 0;
  runtime.failoverHook = {
    failover: { next: async () => (asked++, null) },
    onSwitch() {},
  };
  const client = { model: 'm1', abort() {}, chat: async () => { throw Object.assign(new Error('upstream down'), { status: 503, code: 'upstream_error' }); } };
  const opts = { quiet: true, noFailover, stream: false };
  let thrown = false;
  try {
    await chatRound(client, [{ role: 'user', content: 'hi' }], opts, { current: null }, {});
  } catch(e) {
    thrown = true;
  }
  return { asked, thrown };
};

const on = await run(true);
const off = await run(false);
if(!on.thrown || on.asked !== 0) throw new Error(`test-no-failover: with the flag the failover was asked ${on.asked}x (thrown ${on.thrown})`);
if(!off.thrown || off.asked < 1) throw new Error(`test-no-failover: without the flag the failover was not asked (${JSON.stringify(off)})`);
console.log('ok');
