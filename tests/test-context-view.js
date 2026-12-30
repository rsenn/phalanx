/* context-view: the pure parts of /context and /log */
import { messageText, messageSelection, summarizeMessages, summarizeToolCalls, isToolMessage, parseContextArgs } from '../lib/tui/context-view.js';

const same = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-context-view: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

const three = [{}, {}, {}];
same(messageSelection('all', three), [0, 1, 2], 'all');
same(messageSelection('#2', three), [2], '#2');
same(messageSelection('1-2', three), [1, 2], 'range');
same(messageSelection('0,2,2', three), [0, 2], 'list without duplicates');
same(messageSelection('3', three), null, 'past the end');
same(messageSelection('2-1', three), null, 'backwards range');
same(messageSelection('x', three), null, 'not a number');

/* after a compaction: a summary (id 9) before the kept turns */
const gaps = [{ id: 0 }, { id: 9 }, { id: 5 }, { id: 6 }];
same(messageSelection('9', gaps), [1], 'by id, not by position');
same(messageSelection('1-6', gaps), [2, 3], 'a range spans removed numbers');
same(messageSelection('1', gaps), null, 'a removed number');
same(messageText({ id: 9, role: 'user', content: 'hi' }, 1), '[9] user (2 chars)\nhi', 'the id is the number shown');

same(messageText({ role: 'user', content: 'hi' }, 0), '[0] user (2 chars)\nhi', 'plain message');
same(messageText({ role: 'tool', name: 'ls', content: 'x', toolCalls: [{ name: 'ls', args: { a: 1 } }] }, 4), '[4] tool ls (1 chars)\nx\n[called ls {"a":1}]', 'tool message with call');
same(messageText({ role: 'assistant', content: [{ a: 1 }] }, 1), '[1] assistant (9 chars)\n[{"a":1}]', 'structured content');

const long = 'a'.repeat(100);
same(summarizeMessages([{ role: 'user', content: 'a\nb' }, { role: 'assistant', content: long }]),
  `[0] user (3 chars): a b\n[1] assistant (100 chars): ${'a'.repeat(80)}...`, 'summary');

same(parseContextArgs('/context show 1-3'), { verb: 'show', sel: '1-3', rest: [] }, 'show');
same(parseContextArgs('/context 2'), { verb: 'show', sel: '2', rest: [] }, 'bare selection is show');
same(parseContextArgs('/context all'), { verb: null, sel: null, rest: [] }, 'bare all is the list, not a verb');
same(parseContextArgs('/context show all'), { verb: 'show', sel: 'all', rest: [] }, 'show all');
same(parseContextArgs('/context show'), { verb: 'show', sel: null, rest: [] }, 'show without selection');
same(parseContextArgs('/context save'), { verb: 'save', sel: 'all', rest: [] }, 'save defaults to all');
same(parseContextArgs('/context save 1,4 out.txt'), { verb: 'save', sel: '1,4', rest: ['out.txt'] }, 'save with file');
same(parseContextArgs('/context save out.txt'), { verb: 'save', sel: 'all', rest: ['out.txt'] }, 'save file only');
same(parseContextArgs('/context copy #1'), { verb: 'copy', sel: '#1', rest: [] }, 'copy');
same(parseContextArgs('/context bogus'), { verb: null, sel: null, rest: [] }, 'unknown verb');

/* tool calls and results only, with the numbers of the full list */
const history = [
  { role: 'user', content: 'list it' },
  { role: 'assistant', content: '', toolCalls: [{ name: 'ls', args: { dir: '.' } }, { name: 'cat', args: { f: 'a' } }] },
  { role: 'tool', name: 'ls', content: 'a\nb' },
  { role: 'tool', name: 'cat', content: 'x'.repeat(100) },
  { role: 'assistant', content: 'done' },
];
same(history.filter(isToolMessage).length, 3, 'tool messages');
same(summarizeToolCalls(history), `[1] assistant called ls {"dir":"."}\n[1] assistant called cat {"f":"a"}\n[2] tool ls (3 chars): a b\n[3] tool cat (100 chars): ${'x'.repeat(80)}...`, 'tool view');
same(summarizeToolCalls([{ role: 'user', content: 'hi' }]), '', 'no tool traffic');
