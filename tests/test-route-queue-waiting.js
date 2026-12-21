/* test-route-queue-waiting.js: blocked rows with a known until are reported as `waiting`, without one as `limited` */
import { loadRouteQueue } from '../lib/gateway/route-queue.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-route-queue-waiting: ${what}`);
};

/* fake av: byRow entries are block lists with (or without) an until; byModel entries carry rowKeys/blocked */
const T = 1700000000000;
const av = {
  byModel: new Map([
    ['m', { rowKeys: ['a/m', 'b/m', 'c/m'], blocked: true }],
    ['n', { rowKeys: ['d/n', 'e/n'], blocked: false }],
  ]),
  byRow: new Map([
    ['a/m', [{ kind: 'cooldown', until: 1700000000000 }]],
    ['b/m', [{ kind: 'key' }]],
    ['c/m', []],
    ['d/n', []],
    ['e/n', []],
  ]),
  rate: new Map(),
  budget: new Map(),
};

const gateway = {
  api: path => {
    if(path === '/api/fallback/routing')
      return Promise.resolve({ scores: [
        { modelDbId: 1, enabled: true, score: 9, platform: 'a', modelId: 'm', displayName: 'A M' },
        { modelDbId: 2, enabled: true, score: 7, platform: 'b', modelId: 'm', displayName: 'B M' },
        { modelDbId: 3, enabled: true, score: 5, platform: 'd', modelId: 'n', displayName: 'D N' },
        { modelDbId: 4, enabled: true, score: 3, platform: 'e', modelId: 'n', displayName: 'E N' },
      ] });
    if(path === '/api/fallback')
      return Promise.resolve([
        { modelDbId: 1, modelId: 'm', canonicalId: 'm' },
        { modelDbId: 2, modelId: 'm', canonicalId: 'm' },
        { modelDbId: 3, modelId: 'n', canonicalId: 'n' },
        { modelDbId: 4, modelId: 'n', canonicalId: 'n' },
      ]);
    return Promise.resolve(null);
  },
};

/* (a)+(b): pinned model — blocked row with until is waiting, without one stays limited, the ready row comes first */
const rq = await loadRouteQueue(null, av, { model: 'm', n: 3 });
const byId = id => rq.queue.find(e => e.id === id);
check('blocked row with until is waiting', byId('a/m').state === 'waiting' && byId('a/m').until === T);
check('blocked row without until stays limited', byId('b/m').state === 'limited' && byId('b/m').until === null);
check('ready row stays ready with null until', byId('c/m').state === 'ready' && byId('c/m').until === null);
check('ready row precedes waiting and limited', rq.queue[0].id === 'c/m' && rq.queue[0].state === 'ready');

/* (c): auto queue — blocked scores with until report waiting, without report limited, ready stays ready */
const ra = await loadRouteQueue(gateway, av, { model: 'auto', n: 5 });
const q = id => ra.queue.find(e => e.id === id);
check('auto: blocked row with until is waiting', q('a/m').state === 'waiting' && q('a/m').until === T);
check('auto: blocked row without until is limited', q('b/m').state === 'limited' && q('b/m').until === null);
check('auto: ready rows stay ready', q('d/n').state === 'ready' && q('e/n').state === 'ready');

/* (d): ready rows still precede waiting and limited in both queues */
check('pinned: ready first', rq.queue.map(e => e.state).join(',') === 'ready,waiting,limited');
check('auto: ready first, the rest in the gateway order', ra.queue.map(e => e.id).join(',') === 'd/n,e/n,a/m,b/m');

/* (e): the route of a pinned model is still the first row, unaffected by the state names */
check('pinned route is the first row', rq.route?.routedVia === 'c/m' && rq.route?.platform === 'c');
check('auto route is still null', ra.route === null);

/* unknown model: empty queue, no route */
const rz = await loadRouteQueue(null, av, { model: 'zz' });
check('unknown model has no route and no queue', rz.route === null && rz.queue.length === 0);

console.log('test-route-queue-waiting: ok');
