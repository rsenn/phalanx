/* test-role-block.js: the role block of the Status pane, and the planner=/reviewer= names */
import { roleLines } from '../lib/tui/role-block.js';
import { parseRoles } from '../lib/agent/tandem.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-role-block: ${what} ${JSON.stringify(got) ?? ''}`);
};
const plain = l => l.map(s => s.replace(/\x1b\[[0-9;]*m/g, ''));
const triad = { architectModel: 'big', workerModel: 'small', supervisorModel: 'mid' };

check('no tandem, no block', !roleLines(null).length && !roleLines({ mode: 'solo' }).length);
let l = plain(roleLines(triad, null));
check('idle roles', l.length === 5 && l[1].includes('planner') && l[1].includes('big') && l.slice(1, 4).every(x => x.endsWith('idle')), l);
l = plain(roleLines(triad, { active: 'planner', since: 0 }, { now: 38000 }));
check('the planner plans', /● planner.*planning 38/.test(l[1]), l);
l = plain(roleLines(triad, { active: 'worker', since: 0, task: 't1: fix', tokens: 12000, prompt: 3400, window: 10000 }, { now: 1000, width: 80 }));
check('the worker works, the reviewer watches', /● worker.*working.*tokens · 34% ctx/.test(l[2]) && /◐ reviewer.*watching/.test(l[3]) && l[4].includes('t1: fix'), l);
check('a tandem shows its two', roleLines({ workerModel: 'w', supervisorModel: 's' }, null).length === 4);

const r = parseRoles('planner=a worker=b reviewer=c');
check('planner and reviewer are names for the roles', r.architect === 'a' && r.supervisor === 'c' && !r.errors.length, r);

console.log('test-role-block: ok');
