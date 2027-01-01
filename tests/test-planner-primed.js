/* test-planner-primed.js: a chat that has the planner's rules is not sent them again */
import { chatPrimed, rulesInForce, RULES_START } from '../lib/planner/primed.js';
import { primingText } from '../lib/planner/protocol.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-planner-primed: ${what}`);
};

check('the sentence is the one the rules start with', primingText({ goal: 'g', index: '', maxChars: 1000 }).startsWith(RULES_START));

const first = primingText({ goal: `${'g'.repeat(100)}\nsecond`, index: '', maxChars: 1000, readable: true });

check('the header only starts the goal', first.startsWith(`» Goal: ${'g'.repeat(80)}…\n`) && first.endsWith(`${'g'.repeat(100)}\nsecond`));
check('calls are keyed read, not tool', first.includes('{"read": "grep"') && !first.includes('"tool"'));

const asked = [],
  bridge = items => async url => (asked.push(url), url.endsWith('/items') ? { data: items } : { id: 'conv_1' });
const turn = (role, text) => ({ role, content: [{ text }] });
const where = { bridgeUrl: 'http://b/v1', site: 'qwen', chat: 'https://chat.qwen.ai/c/abc-1?x=1' };

check('rules sent by the user turn', await chatPrimed({ ...where, get: bridge([turn('assistant', 'ok'), turn('user', `» Goal: x\n\n${RULES_START} …`)]) }));
check('asked by the chat id', asked.join() === 'http://b/v1/conversations/abc-1?model=qwen,http://b/v1/conversations/conv_1/items');
check('a quote in a reply does not count', !(await chatPrimed({ ...where, get: bridge([turn('assistant', RULES_START)]) })));
check('an unknown chat', !(await chatPrimed({ ...where, get: async () => null })));
check('no bridge', !(await chatPrimed({ ...where, get: async () => { throw new Error('refused'); } })));

const review = '» Review the changes of this session\n\nYou review ...',
  rules = turn('user', `» Goal: x\n\n${RULES_START} …`);

check('a review replaces the rules', !(await chatPrimed({ ...where, get: bridge([rules, turn('user', review), turn('assistant', 'ok')]) })));
check('and so does a monitor report', rulesInForce([rules, turn('user', '» What the main model just did\n\nYou watch')]) === 'other');
check('rules sent after it hold', rulesInForce([turn('user', review), rules, turn('user', 'NEXT GOAL\ny')]) === 'planner');
check('a file that quotes the review is none', rulesInForce([rules, turn('user', 'const ASK = `» Review the changes of this session')]) === 'planner');
check('plain text content, as a session keeps it', rulesInForce([{ role: 'user', content: review }]) === 'other');

console.log('test-planner-primed: ok');
