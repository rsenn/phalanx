/* test-replay.js: a resumed session's messages become transcript entries for the scrollback */
import { replayEntries, replayChunks } from '../lib/session/replay.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-replay: ${what}`);
};
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');

check('nothing saved: nothing shown', replayEntries([]).length === 0);
check('only a system prompt: nothing shown', replayEntries([{ role: 'system', content: 'x' }]).length === 0);

const msgs = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: '(automatic project scan at session start)\n\nlayout' },
  { role: 'assistant', content: "Got it - I have the project's layout" },
  { role: 'user', content: 'read a.txt' },
  { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'read_file', args: { path: 'a.txt' } }] },
  { role: 'tool', name: 'read_file', toolCallId: 't1', content: 'one\ntwo\nthree' },
  { role: 'assistant', content: 'It has three lines.' },
];

const e = replayEntries(msgs, { width: 80 });
const text = k => e.filter(x => x.kind === k).map(x => strip(x.text)).join('\n');

check('the scan and the system prompt are not drawn', !/layout|sys\b/.test(text(0)));
check('the prompt is drawn', text(0).includes('read a.txt'));
const att = replayEntries([{ role: 'user', content: 'do it\n\nFile: a.txt\n```\nsecret body\n```', request: 'do it' }], { width: 80 }).map(x => strip(x.text)).join('\n');
check('a prompt is drawn as typed, without the attached files', att.includes('do it') && !att.includes('secret body'));
check('the reply is drawn', text(0).includes('It has three lines.'));
check('the call is a line outside the verbose view', text(2).includes('read_file') && text(2).includes('path="a.txt"'));
check('the result is one summary line', text(2).includes('3 lines, 13 chars'));
check('the result is a panel in the verbose view', text(1).includes('read_file result') && text(1).includes('three'));
check('framed by two rules', strip(e[0].text).includes('earlier in this session') && strip(e.at(-1).text).includes('now'));

const long = [];
for(let i = 0; i < 10; i++) long.push({ role: 'user', content: `q${i}` }, { role: 'assistant', content: `a${i}` });
const cut = replayEntries(long, { max: 4 });
check('only the newest max messages', /q8/.test(strip(cut.map(x => x.text).join())) && !/q7/.test(strip(cut.map(x => x.text).join())));
check('the header says how many are shown', strip(cut[0].text).includes('the last 4 shown'));

const sum = replayEntries([{ role: 'user', content: '[compacted] The conversation outgrew' }, { role: 'assistant', content: 'Understood - I will continue' }, { role: 'user', content: 'next' }]);
check('a summary is one note, its ack is not drawn', strip(sum.map(x => x.text).join()).includes('summarized') && !/Understood/.test(strip(sum.map(x => x.text).join())));

/* chunks: the newest turns first, older ones on demand, whole turns, the "earlier" rule on the oldest chunk */
const turns = [];
for(let i = 1; i <= 30; i++) turns.push({ role: 'user', content: `question ${i}` }, { role: 'assistant', content: '', toolCalls: [{ id: `t${i}`, name: 'read_file', args: { path: `f${i}` } }] }, { role: 'tool', name: 'read_file', toolCallId: `t${i}`, content: 'x' }, { role: 'assistant', content: `answer ${i}` });
const plainOf = es => es.map(x => strip(x.text)).join('\n');
const rc = replayChunks(turns, { width: 80, lines: 20 });
const first = plainOf(rc.newest);
check('chunk: the newest turn is in the first chunk', first.includes('question 30') && first.includes('answer 30') && first.endsWith('── now ──'));
check('chunk: not everything at once', !first.includes('question 1\n') && !first.includes('earlier in this session'));
check('chunk: a call keeps its result (path shown)', first.includes('path="f30"'));
let next = rc.older(80);
check('chunk: the older chunk ends right before the newest', next && plainOf(next).includes('answer 2') && !plainOf(next).includes('question 30'));
let all = plainOf(rc.newest) + plainOf(next);
for(let k = 0; k < 20 && (next = rc.older(80)); k++) all = plainOf(next) + '\n' + all;
check('chunk: the oldest chunk starts with the earlier rule and nothing is lost', all.startsWith('── earlier in this session (120 messages') && all.includes('question 1\n') && rc.older(80) === null);
check('chunk: the turns are in order', all.indexOf('question 2\n') < all.indexOf('question 3\n') && all.indexOf('question 29') < all.indexOf('question 30'));
check('chunk: a short session is one chunk', replayChunks(msgs, { lines: 20 }).older(80) === null && plainOf(replayChunks(msgs, { lines: 20 }).newest).startsWith('── earlier'));
check('chunk: nothing saved', replayChunks([]).newest.length === 0 && replayChunks([]).older() === null);

console.log('test-replay: ok');
