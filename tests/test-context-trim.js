/* test-context-trim.js: old tool results become stubs at a new prompt and when the history is over the budget */
import { elideOldTurns, elideToBudget, isStub, wholeReadBytes } from '../lib/agent/context-trim.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-context-trim: ${what}`);
};
const big = n => 'x'.repeat(n);
const tool = (n, id) => ({ role: 'tool', name: 'read_file', toolCallId: id, content: big(n) });

/* a new prompt: results before the last completed turn go, the last turn's stay */
const msgs = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: '(automatic project scan at session start)\n\n' + big(5000) },
  { role: 'assistant', content: "Got it" },
  { role: 'user', content: 'turn 1' },
  tool(3000, 'a'),
  tool(50, 'small'),
  { role: 'assistant', content: 'done 1' },
  { role: 'user', content: 'turn 2' },
  tool(4000, 'b'),
  { role: 'assistant', content: 'done 2' },
];
check('two old results are cut', elideOldTurns(msgs) === 1);
check('the result of turn 1 is a stub', isStub(msgs[4]) && msgs[4].content.includes('3000 chars'));
check('a short result stays', msgs[5].content.length === 50);
check('the last turn stays', msgs[8].content.length === 4000);
check('the project scan stays (a user message)', msgs[1].content.length > 5000);
check('running it again cuts nothing more', elideOldTurns(msgs) === 0);

/* the budget: oldest first, the newest 4 stay, cut down to 70% */
const hist = [{ role: 'user', content: 'go' }];
for(let i = 0; i < 12; i++) hist.push({ role: 'assistant', content: 'a' }, tool(10000, `t${i}`));
check('under the budget: nothing', elideToBudget([{ role: 'user', content: 'hi' }, tool(300, 'z')], 1000000) === 0);
const cut = elideToBudget(hist, 1000000);
check('over the budget: some are cut', cut > 0 && cut <= 8);
check('the oldest go first', isStub(hist[2]) && !isStub(hist[hist.length - 1]));
check('the newest 4 stay', hist.slice(-8).filter(m => m.role === 'tool').every(m => !isStub(m)));
check('cut down to 70% of 24k tokens', hist.reduce((n, m) => n + m.content.length, 0) <= 24000 * 2.5 * 0.7 + 10000);
check('a small window wins over the absolute budget', elideToBudget([{ role: 'user', content: 'u' }, tool(9000, 'q'), tool(9000, 'r'), tool(9000, 's'), tool(9000, 't'), tool(9000, 'v'), tool(9000, 'w')], 8000) > 0);

/* the fixed load (system prompt, attached files, skills) does not use up the budget */
const loaded = [{ role: 'system', content: big(20000) }, { role: 'user', content: big(56000) }, { role: 'tool', name: 'load_skill', toolCallId: 's', content: big(31000) }];
for(let i = 0; i < 6; i++) loaded.push(tool(5000, `f${i}`));
check('a big task file and skill: results under the budget stay', elideToBudget(loaded, 1000000) === 0);
for(let i = 6; i < 14; i++) loaded.push(tool(5000, `f${i}`));
check('over the budget: results are cut, the skill stays', elideToBudget(loaded, 1000000) > 0 && !isStub(loaded[2]) && isStub(loaded[3]));
check('the window still counts the fixed load', elideToBudget([{ role: 'user', content: big(56000) }, ...[0, 1, 2, 3, 4, 5].map(i => tool(5000, `w${i}`))], 32000) === 2);

/* the stub names the call, the lines and the first line */
const dm = [
  { role: 'user', content: 'turn 1' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'r1', name: 'read_file', args: { path: 'src/a.c', start: 200, end: 280 } }] },
  { role: 'tool', name: 'read_file', toolCallId: 'r1', content: 'static int tar_next(void)\n' + 'line\n'.repeat(60) },
  { role: 'user', content: 'turn 2' },
];
elideOldTurns(dm);
check('digest names the call', dm[2].content.includes('read_file src/a.c 200-280'));
check('digest has the line count and first line', dm[2].content.includes('61 lines') && dm[2].content.includes('starts "static int tar_next(void)"'));
check('digest is still a stub', isStub(dm[2]));

/* a whole-file read is a quarter of the window, never the 160000 that overflows 32k */
check('32k window: 20480 bytes', wholeReadBytes(32768) === 20480);
check('big window: capped at 160000', wholeReadBytes(1000000) === 160000);
check('no window: 160000', wholeReadBytes(undefined) === 160000);

console.log('test-context-trim: ok');
