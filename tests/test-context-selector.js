/* context-selector: which messages a text names */
import { completeArgs } from '../lib/tui/complete-args.js';
import { MessageSelector, selectionCandidates, selectionOfIds, parseSelection, formatSelection, selectMessages } from '../lib/selector/message.js';

const same = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-context-selector: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

const now = new Date(2026, 11, 30, 12, 0).getTime();
const min = n => now - n * 60000;
const msgs = [
  { id: 0, role: 'system', content: 'you are' },
  { id: 1, role: 'user', content: 'the disk full problem' },
  { id: 2, role: 'assistant', content: '', toolCalls: [{ name: 'ls', args: {} }], at: min(90) },
  { id: 3, role: 'tool', name: 'ls', content: 'a\nb', at: min(90) },
  { id: 9, role: 'assistant', content: '```js\nconst a = 1;\n```', at: min(20) },
  { id: 5, role: 'user', content: 'thanks', at: min(5) },
];
const pick = text => {
  const sel = parseSelection(text);
  if(sel.error) throw new Error(`test-context-selector: ${text}: ${sel.error}`);
  return selectMessages(sel, msgs, { now }).map(i => msgs[i].id);
};

same(pick('all'), [0, 1, 2, 3, 9, 5], 'all');
same(pick('3,5-9'), [3, 9, 5], 'by id, in list order');
same(pick('#3-'), [3, 9, 5], 'N-');
same(pick('last:2'), [9, 5], 'last');
same(pick('user/all'), [1, 5], 'a role');
same(pick('user,assistant/last:2'), [9, 5], 'last among the roles');
same(pick('tool:l*/all'), [3], 'a tool by mask');
same(pick('all +tools'), [2, 3], 'tool traffic');
same(pick('all +code'), [9], 'code');
same(pick('all +js'), [9], 'a language');
same(pick('all -tools -code'), [0, 1, 5], 'without');
same(pick('all ~"DISK FULL"'), [1], 'text, any case');
same(pick('all ~ls'), [2], 'text in a call');
same(pick('all since:10m'), [0, 1, 5], 'undated messages are included');
same(pick('all until:1h'), [0, 1, 2, 3], 'until a while ago');
same(pick('all since:11:30'), [0, 1, 9, 5], 'since a clock time');
same(pick('99'), [], 'no such message');
same(pick('since:1h'), [0, 1, 9, 5], 'filters alone: every message');
same(pick('user/since:1h'), [1, 5], 'a filter right after the roles');
same(pick('since:11:30am'), [0, 1, 9, 5], '12-hour clock');
same(pick('since:11:00pm until:11:50'), [0, 1, 2, 3, 9], 'a clock time later than now is yesterday');
same(pick('~"const*= 1"'), [9], 'a pattern');
same(pick('~pro?lem'), [1], 'one character');

for(const bad of ['', '  ', 'user/', 'since:13pm', 'since:8', 'x', '3-1', 'last:0', 'bob/all', 'all +nothing', 'all since:soon', 'all +code 4', '/3', '~'])
  same(typeof parseSelection(bad).error, 'string', `refused: "${bad}"`);

same(formatSelection(parseSelection('since:8pm +code')), 'since:8pm +code', 'filters alone, back');
same(formatSelection(parseSelection('user/since:2h')), 'user/all since:2h', 'roles with filters, back');

/* by prompts: two typed, a harness note between them */
const talk = [{ id: 0, role: 'system' }, { id: 1, role: 'user', content: 'a', request: 'a' }, { id: 2, role: 'assistant' },
  { id: 3, role: 'user', content: 'go on' }, { id: 4, role: 'user', content: '!ls', typed: true }, { id: 5, role: 'assistant' }];
const byPrompt = text => selectMessages(parseSelection(text), talk).map(i => talk[i].id);
same(byPrompt('since:1p'), [4, 5], 'from the last prompt on');
same(byPrompt('since:2p'), [1, 2, 3, 4, 5], 'a note is no prompt');
same(byPrompt('until:1p'), [0, 1, 2, 3], 'before the last prompt');
same(byPrompt('since:9p'), [1, 2, 3, 4, 5], 'fewer prompts than asked');
same(byPrompt('since:2p until:1p'), [1, 2, 3], 'one turn');
same(typeof parseSelection('since:0p').error, 'string', 'refused: since:0p');
same(pick('since:1p'), [5], 'no prompt marked: every user message counts');

const text = 'user,tool:ls/2,5-7,last:3 -code since:10m ~"a b"';
same(formatSelection(parseSelection(text)), text, 'writes it back');
same(selectionOfIds([7, 2, 5, 6, 2]), '2,5-7', 'condensed');
same(selectionOfIds([1, 2, 4]), '1,2,4', 'two stay a list');

/* completion of the filters */
const complete = (cmd, args, word) => completeArgs(cmd, args, word) ?? [];
same(complete('/view', ['msg:user/all'], '-di').join(), '-diff', 'a kind after msg:');
same(complete('/copy', [], 'msg:+js').join(), 'msg:+json,msg:+js', 'glued to msg:');
same(complete('/context', ['find'], 'since:1').slice(0, 3).join(), 'since:10m,since:1h,since:1d', 'times in /context find');
same(complete('/context', [], 'sh').includes('show'), true, '/context words stay');
same(complete('/view', [], '-di').includes('-diff'), false, 'no filters without msg:');

console.log('test-context-selector: ok');
