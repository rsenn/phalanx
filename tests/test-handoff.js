/* test-handoff.js: buildHandoff() with one long turn (no older turn to summarize) */
import { buildHandoff, buildKnowledge, knowledgeModel, modelFault, HANDOFF_MODEL, KNOWLEDGE_MODEL } from '../lib/failover/handoff.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-handoff: ${what}`);
};
const big = 'x'.repeat(5000);
const calls = n => ({ role: 'assistant', content: '', toolCalls: [{ id: `c${n}`, name: 'read_file', args: {} }] });
const msgs = [
  { role: 'system', content: 's' },
  { role: 'user', content: 'go' },
];
for(let i = 0; i < 11; i++) msgs.push(calls(i), { role: 'tool', name: 'read_file', content: big });

/* compaction: nothing older than the kept tail, so nothing to do and the tool results stay whole */
check('compact leaves a single turn alone', (await buildHandoff(msgs, 1, { reason: 'compact', clipAlone: false })) === null);
check(
  'input untouched',
  msgs.filter(m => m.role === 'tool').every(m => m.content.length === 5000),
);

/* failover to a smaller window still clips */
const h = await buildHandoff(msgs, 1, { reason: 'failover' });
check('failover clips', h && h.cut === 0 && h.messages.filter(m => m.role === 'tool').every(m => m.content.length < 700));

/* reads a later read covers are left out of the notes; ids repeat between rounds */
const read = (path, content, name = 'read_file') => [
  { role: 'assistant', content: '', toolCalls: [{ id: 'c0', name, args: { path } }] },
  { role: 'tool', name, toolCallId: 'c0', content },
];
const text = tag => `${tag}\n${'y'.repeat(600)}`;
const history = [
  ...read('a.c', `(lines 1-40 of 90)\n${text('inside')}`),
  ...read('a.c', `(lines 50-90 of 90)\n${text('outside')}`),
  ...read('a.c', `(lines 1-45 of 90)\n${text('later')}`),
  ...read('b.c', `(lines 1-40 of 90)\n${text('beforeedit')}`),
  ...read('b.c', `(lines 1-45 of 95)\n${text('afteredit')}`),
  ...read('d.c', `(lines 5-9 of 20)\n${text('slice')}`),
  ...read('d.c', text('whole')),
  ...read('d.c', text('grepped'), 'grep'),
];
const seen = [];
const lines = [];
const client = { chat: async m => (seen.push(m[1].content), { content: '- note' }), destroy() {} };
await buildKnowledge(history, 0, { client, onProgress: l => lines.push(l) });
const asked = tag => seen.some(s => s.includes(`${tag}\n`));
check('a covered slice is skipped', !asked('inside') && !asked('slice'));
check('the rest is read', ['outside', 'later', 'beforeedit', 'afteredit', 'whole', 'grepped'].every(asked));
check('the skip is said', lines.includes('handoff: 2 earlier reads skipped, a later read covers them'));
check('the line says it is an old call', lines.includes(`handoff: summarising old result 2/8 (read_file a.c, ${history[3].content.length} chars)`));

/* the model for /handoff's notes */
check('a chosen model wins', knowledgeModel('x', [KNOWLEDGE_MODEL]) === 'x');
check('the notes model when installed', knowledgeModel(undefined, [KNOWLEDGE_MODEL]) === KNOWLEDGE_MODEL);
check('else the small default', knowledgeModel(undefined, []) === HANDOFF_MODEL);
console.log('test-handoff: ok');
