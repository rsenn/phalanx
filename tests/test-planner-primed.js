/* test-planner-primed.js: a chat that has the planner's rules is not sent them again */
import { chatPrimed, chatState, rulesInForce, RULES_START, MOVED } from '../lib/planner/primed.js';
import { primingText, dirRules } from '../lib/planner/protocol.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-planner-primed: ${what}`);
};

check('the sentence is the one the rules start with', primingText({ goal: 'g', index: '', maxChars: 1000 }).startsWith(RULES_START));

const first = primingText({ goal: `${'g'.repeat(100)}\nsecond`, index: '', maxChars: 1000, readable: true });

check('the header only starts the goal', first.startsWith(`» Goal: ${'g'.repeat(80)}…\n`) && first.endsWith(`${'g'.repeat(100)}\nsecond`));
check('calls are READ: lines, not tool calls', first.includes('READ: grep') && !first.includes('"tool"'));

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

const here = { root: '/src/c-utils', scratch: '/tmp/s/2' },
  rulesFor = (root, scratch) => turn('user', primingText({ goal: 'g', index: '', maxChars: 1000, dirs: dirRules({ root, scratch }) }));
const stateOf = items => chatState({ ...where, get: bridge(items) }, here);

let s = await stateOf([rulesFor('/src/c-utils', '/tmp/s/2')]);
check('the same project', s.primed && s.project === 'same' && !s.newScratch);
s = await stateOf([rulesFor('/src/c-utils', '/tmp/s/1')]);
check('the same project from another session', s.project === 'same' && s.newScratch);
s = await stateOf([rulesFor('/src/sublime-decomp', '/tmp/s/1'), turn('user', 'NEXT GOAL\ny')]);
check('another project', s.primed && s.project === 'other');
check('the newest directories count', (await stateOf([rulesFor('/src/sublime-decomp'), rulesFor('/src/c-utils', '/tmp/s/2')])).project === 'same');
check('a reply that quotes them does not', (await stateOf([rulesFor('/src/c-utils'), turn('assistant', '- project: /x  (relative paths start here)')])).project === 'same');
check('rules without directories', (await stateOf([rules])).project === 'unknown');
check('a plain chat', (await stateOf([turn('user', 'hello')])).project === 'none');
check('the notice leaves the rules in force', rulesInForce([turn('user', `${MOVED.other}\n\n${RULES_START} …`)]) === 'planner');

check('the rules ask for a next step beside prose', [false, true].every(shellLook => primingText({ goal: 'g', index: '', maxChars: 1000, shellLook }).includes('a report alone is not read')));

console.log('test-planner-primed: ok');
