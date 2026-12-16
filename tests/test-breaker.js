import { createBreaker } from '../lib/failover/breaker.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-breaker: ${what}`);
};

let b = createBreaker();
for(let i = 0; i < 20; i++) check('healthy never trips', b.record('a', { status: 200, ms: 1000 }) === null);
for(let i = 0; i < 3; i++) check('a few errors in a long run stay', b.record('a', { status: 502, ms: 1000 }) === null);

b = createBreaker();
let trip = null;
for(let i = 0; i < 10 && !trip; i++) trip = b.record('x', { status: i % 2 ? 429 : 200, ms: 100 });
check('half failing trips once the minimum is there', trip && /failed/.test(trip.reason) && trip.ms === 600000);
check('samples are dropped after a trip', b.record('x', { status: 502 }) === null);
check('400 is not the model\'s fault', (() => { const c = createBreaker(); for(let i = 0; i < 20; i++) if(c.record('y', { status: 400 })) return false; return true; })());

b = createBreaker();
trip = null;
for(let i = 0; i < 10 && !trip; i++) trip = b.record('slow', { status: 200, ms: 65000 });
check('slow median trips', trip && /median 65 s/.test(trip.reason));
check('too few samples: no verdict', createBreaker().record('z', { status: 502 }) === null);

console.log('test-breaker: ok');
