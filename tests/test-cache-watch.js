/* test-cache-watch.js: a request that cannot use the prompt cache is said, a continuation is not */
import { exit } from 'std';
import { createCacheWatch } from '../lib/clients/cache-watch.js';
import { elideToBudget, isStub } from '../lib/agent/context-trim.js';

let failed = 0;
const check = (name, ok) => (console.log(`${ok ? 'ok' : 'FAIL'} ${name}`), ok || failed++);

const said = [];
const w = createCacheWatch(t => said.push(t), () => 0);
const sys = { role: 'system', content: 's' };
const user = { role: 'user', content: 'do it' };
const tools = [{ name: 'a' }];
const send = (messages, extra = {}) => (said.splice(0), w.sent({ model: 'm', tools, messages, ...extra }));
const answer = (prompt, cached, more = {}) => (said.splice(0), w.answered({ routedVia: 'p/m', usage: { prompt, cached }, ...more }));

send([sys, user]);
check('first request: quiet', !said.length);
answer(5000, 0);
check('first answer: quiet', !said.length);

const h = [sys, user, { role: 'assistant', content: 'x' }];
send(h);
answer(6000, 4900);
check('a cached continuation: quiet', !said.length);

send([sys, user, { role: 'assistant', content: 'cut' }]);
check('a changed message is said', /message 2 of the history changed/.test(said[0]));
answer(6000, 0);
check('and only once', !said.length);

send([sys, user, { role: 'assistant', content: 'cut' }], { tools: [] });
check('a changed tool list is said', /tool list changed/.test(said[0]));
answer(6000, 6000);

const same = [sys, user, { role: 'assistant', content: 'cut' }];
send(same);
answer(6000, 6000);
send(same);
answer(6100, 0);
check('a cache miss on an unchanged prefix is said', /did not use its cache/.test(said[0]));
send(same);
answer(6100, 0, { routedVia: 'q/m' });
check('a route change is said', /route changed from p\/m to q\/m/.test(said[0]));
send(same);
answer(6100, 0, { routedVia: 'q/m' });
check('a route without cache is named', /reports no cached tokens/.test(said[0]));
send(same);
answer(6100, 0, { routedVia: 'q/m' });
check('once', !said.length);

send(same);
w.answered({ error: 'stream stalled' });
send(same);
check('a resend after an error is said', /again after: stream stalled/.test(said[0]));

send([sys, { role: 'user', content: 'side question' }]);
check('another conversation is said', /a new conversation/.test(said[0]));
send(same);
check('and the first one goes on quietly', !said.length);

/* old results stay while the history fits, and go first once it does not */
const res = (id, n) => ({ role: 'tool', toolCallId: id, content: 'x'.repeat(n) });
const msgs = [sys, { role: 'user', content: 'one' }, res('1', 3000), { role: 'user', content: 'two' }, res('2', 3000), { role: 'user', content: 'three' }];
check('under budget: nothing cut', elideToBudget(msgs, 100000, 100000, 4) === 0 && !isStub(msgs[2]));
check('over budget: the old turn is cut', elideToBudget(msgs, 100000, 2000, 4) === 1 && isStub(msgs[2]) && !isStub(msgs[4]));

exit(failed ? 1 : 0);
