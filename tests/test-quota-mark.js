/* test-quota-mark.js: the tightest limit of a model and its "(45% rpd)" mark */
import { tightestLimit, quotaMark } from '../lib/gateway/availability.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-quota-mark: ${what}`);
};
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');

const av = {
  rate: new Map([
    ['a/m', { rpm: { used: 1, limit: 10 }, rpd: { used: 18, limit: 20 }, tpm: { used: 0, limit: 1000 } }],
    ['b/m', { rpm: { used: 5, limit: 10 }, rpd: { used: 2, limit: 20 } }],
  ]),
  budget: new Map([['b/m', { used: 30, budget: 100 }]]),
};

/* the row with the most room decides: b/m, tightest rpm 50%, next month 30% */
const q = tightestLimit(av, { rowKeys: ['a/m', 'b/m'] });
check('best row, tightest window', q.pct === 50 && q.what === 'rpm');
check('next window', q.next.pct === 30 && q.next.what === 'month');
check('a single full row is 90 percent rpd', tightestLimit(av, { rowKeys: ['a/m'] }).pct === 90);
check('no limits is null', tightestLimit(av, { rowKeys: ['x/y'] }) === null && quotaMark(null) === '');
check('mark text', strip(quotaMark(q)) === '(50% rpm)' && strip(quotaMark(q, true)) === '(50%)');
check('green to 50, red at 100', quotaMark({ pct: 50, what: 'x' }).includes('[34m') && quotaMark({ pct: 100, what: 'x' }).includes('[31m'));

{
  const { dualMeter } = await import('../lib/look.js');
  const cells = dualMeter(0.27, 0.05, 8, [1, 2, 3], [4, 5, 6]).split('\u2580').length - 1;
  check('dual meter has one cell per column', cells === 8);
  check('top row uses its colour, bottom its own', dualMeter(1, 1, 1, [1, 2, 3], [4, 5, 6]).includes('38;2;1;2;3;48;2;4;5;6'));
}

{
  const { requestsLeft } = await import('../lib/failover/standby.js');
  const av = { rate: new Map([['google/m', { rpd: { used: 17, limit: 20 } }], ['x/y', { rpm: { used: 1, limit: 2 } }]]) };
  check('requests left on the freest key', requestsLeft(av, 'google', 'm') === 3);
  check('no day limit is null', requestsLeft(av, 'x', 'y') === null && requestsLeft(av, 'a', 'b') === null);
}
