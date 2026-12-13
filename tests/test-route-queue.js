/* test-route-queue.js: the route of a pinned model and the queue behind it, known before the first request */
import { loadRouteQueue } from '../lib/gateway/route-queue.js';
import { requestsLeftOf } from '../lib/gateway/availability.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-route-queue: ${what}`);
};
const av = {
  byModel: new Map([['m', { rowKeys: ['a/m', 'b/m'], blocked: false }]]),
  byRow: new Map([['a/m', [{ kind: 'rpd' }]]]),
  rate: new Map([['a/m', { rpd: { used: 20, limit: 20 } }], ['b/m', { rpd: { used: 5, limit: 20 } }]]),
  budget: new Map(),
};

const rq = await loadRouteQueue(null, av, { model: 'm' });
check('the row with room is the route', rq.route.routedVia === 'b/m' && rq.route.platform === 'b');
check('the full row is last and limited', rq.queue[1].id === 'a/m' && rq.queue[1].state === 'limited');
check('requests left of the freest key', requestsLeftOf(av, av.byModel.get('m')) === 15);
check('unknown model has no route', (await loadRouteQueue(null, av, { model: 'zz' })).route === null);
console.log('test-route-queue: ok');
