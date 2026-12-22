/* test-copy-visible.js: which rows are on screen and which blocks of them are copied (lib/tui/copy-visible.js). */
import { visibleSlice, extractBlocks, joinBlocks } from '../lib/tui/copy-visible.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-copy-visible: ${what}`);
};

const MARK = '≋≈☼ ';
const hist = ['user text', `\x1b[1m${MARK}\x1b[0mhello`, 'second line', '\x1b[2m● read_file path=a.js\x1b[0m', '  ⎿ 12 lines, 300 chars', '◌ reasoning', 'thinking a', 'thinking b', 'verbose only', `${MARK}wrapped start`, ' continues here', 'stray'];
const kinds = [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0];
const soft = [false, false, false, false, false, false, false, false, false, false, true, false];
const owner = [0, 0, 0, 0, 0, 7, 7, 7, 0, 0, 0, 0];

/* (a) the slice */
let s = visibleSlice(hist, kinds, soft, owner, 0, 4, false);
check('following the end: the last 4 shown rows', s.first === 7 && s.last === 11);
s = visibleSlice(hist, kinds, soft, owner, 3, 4, false);
check('scrolled up 3 rows', s.last === 7 && s.first === 4);
check('nothing shown', visibleSlice([], [], [], [], 0, 5, false) === null);
check('scrolled past the start', visibleSlice(hist, kinds, soft, owner, 50, 4, false) === null);

/* (b) blocks */
const all = extractBlocks(hist, kinds, soft, owner, 0, 11, { replyMark: MARK, verbose: false });
check('reply, toolcall, reasoning, reply', all.map(b => b.type).join() === 'reply,toolcall,reasoning,reply');
check('reply has its body, no ANSI', all[0].text === 'hello\nsecond line');
check('tool call line kept', all[1].text === '● read_file path=a.js');
check('tool result is not copied', !all.some(b => b.text.includes('⎿')));
check('reasoning body joined', all[2].text === '◌ reasoning\nthinking a\nthinking b');

/* (c) soft wrap */
check('soft-wrapped row is joined, the reply runs on to the next block', all[3].text === 'wrapped start continues here\nstray');

/* (d) join */
check('blocks joined with a blank line', joinBlocks([{ text: 'a' }, { text: 'b' }]) === 'a\n\nb');

/* (e) verbose */
const v = extractBlocks(hist, kinds, soft, owner, 0, 11, { replyMark: MARK, verbose: true });
check('verbose: kind 1 shows, kind 0 rows stay', v.length > 0 && visibleSlice(hist, kinds, soft, owner, 0, 99, true).first === 0);
check('compact: the verbose-only row never appears', !all.some(b => b.text.includes('verbose only')));

console.log('test-copy-visible: ok');
