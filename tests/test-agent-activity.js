/* test-agent-activity.js: what the popup's pane is told about an agent */
import { activityOf, dropActivity, noteMessage, notePhase, noteReview } from '../lib/planner/activity.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-agent-activity: ${what}`);
};

check('unknown agent', activityOf('a') === null);
for(let i = 1; i <= 5; i++) noteMessage('a', i % 2 ? 'out' : 'in', `line\n ${i}`, i);
let a = activityOf('a');
check('counts each way', a.out.join() === '3,21' && a.in.join() === '2,14');
check('the last four, one line each', a.last.map(m => m.text).join() === 'line 2,line 3,line 4,line 5');
noteReview('a', { files: ['x.js'] });
notePhase('a', { phase: 'planner', since: 7, task: 'thinking' });
a = activityOf('a');
check('a running review and phase', a.review.files[0] === 'x.js' && a.phase === 'planner');
notePhase('a', null);
noteReview('a', null);
check('idle again', activityOf('a').phase === '' && activityOf('a').review === null);
dropActivity('a');
check('dropped', activityOf('a') === null);

console.log('test-agent-activity: ok');
