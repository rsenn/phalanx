/* test-goal.js: /goal prompts turn after turn until a reply says GOAL MET */
import './own-cache.js';
import { cmdGoal, GOAL_MET, GOAL_TURNS } from '../lib/commands/goal.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-goal: ${what} ${JSON.stringify(got) ?? ''}`);
};

/* runs /goal against scripted replies; null is a turn that fails */
async function drive(replies, stopAt = 0) {
  const prompts = [];
  runtime.agent = { messages: [] };
  runtime.stopRequested = false;
  await cmdGoal('/goal all ticked', null, async p => {
    prompts.push(p);
    const r = replies(prompts.length);
    if(prompts.length === stopAt) runtime.stopRequested = true;
    if(r === null) return;
    runtime.agent.messages.push({ role: 'assistant', content: r });
    return true;
  });
  return prompts;
}

let p = await drive(n => (n < 3 ? `step ${n}` : 'all done.\n**GOAL MET**'));
check('runs until met', p.length === 3, p.length);
check('the first prompt names the goal', p[0].startsWith('Goal: all ticked'), p[0]);
check('the others are continues', p[1].startsWith('continue:') && p[1].includes('all ticked'), p[1]);
check('talking about it does not end it', !GOAL_MET.test('I will write GOAL MET when done'));
check('a failed turn ends it', (await drive(() => null)).length === 1);
check('Esc ends it', (await drive(n => `${n}`, 2)).length === 2);
check('a repeated reply ends it', (await drive(() => 'thinking')).length === 3);
check('the turns are bounded', (await drive(n => `${n}`)).length === GOAL_TURNS);

console.log('test-goal: ok');
process.exit(0);
