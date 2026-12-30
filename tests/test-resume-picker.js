/* test-resume-picker.js: -r/--resume [ID]: parsing, restart arguments, finding a session, the picker's screen and keys */
import './own-cache.js';
import { ResumePicker, sizeText } from '../lib/tui/resume-picker.js';
import { findSession } from '../lib/boot/resume-id.js';
import { parseArgs, withoutOptions } from '../lib/cli/parse-args.js';
import { open } from 'std';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-resume-picker: ${what}`);
};
const strip = s => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

check('-r alone', parseArgs(['-r']).resume === '');
check('-r before a flag', parseArgs(['--resume', '--yes']).resume === '' && parseArgs(['--resume', '--yes']).mode === 'auto');
check('-r ID', parseArgs(['-r', 'work']).resume === 'work');
check('no -r', parseArgs([]).resume === undefined);
check('restart drops it', withoutOptions(['-r', '--yes', '--name', 'a'], ['-r', '--resume', '--name']).join() === '--yes');
check('restart drops the value', withoutOptions(['--resume', 'x', '--yes'], ['-r', '--resume']).join() === '--yes');

const sessions = [
  { key: 'a-1', name: 'alpha', title: 'fix the parser', root: '/nowhere/a', at: 0 },
  { key: 'b-2', name: 'beta', title: 'write docs', root: '/nowhere/b', at: 0 },
  { key: 'c-3', root: '/nowhere/a', at: 0 },
  { key: 'empty', root: '/nowhere/a', at: 0 },
];
check('find by key, by name', findSession('b-2', sessions).key === 'b-2' && findSession('alpha', sessions).key === 'a-1' && findSession('zz', sessions) === null);
check('size', sizeText(1041100) === '1016.7KB' && sizeText(2936013) === '2.8MB');

const out = open('/dev/null', 'w');
let done;
const removed = [];
const make = (o = {}) =>
  Object.assign(
    new ResumePicker({ sessions, root: '/nowhere/a', out, onDone: k => (done = k), size: k => (k === 'empty' ? 0 : 2048), live: k => (k === 'c-3' ? 77 : null), remove: k => removed.push(k), rename: (k, n) => ({ key: n }), ...o }),
    { cols: 100, rows: 30 },
  );

let p = make();
let screen = strip(p.lines(60e3).join('\n'));
check('this project first', screen.includes('(1 of 2)') && !screen.includes('beta') && !screen.includes('empty'));
check('entry', screen.includes('❯ alpha  fix the parser') && screen.includes('60s ago · /nowhere/a · 2KB') && screen.includes('● running in pid 77') && p.lines().join('').includes('\x1b[1;93m● running in pid 77'));
check('height', p.lines().length === 30);
p.key('\x01');
check('all projects', strip(p.lines().join('\n')).includes('beta'));

for(const c of 'docs') p.key(c);
check('search', p.shown.length === 1 && p.current.key === 'b-2');
p.key(' ');
check('space in a search', p.query === 'docs ');
p.key('\x1b');
check('esc clears', p.query === '' && done === undefined);
p.key('\x1b');
check('esc closes', done === null);

p = make();
p.key('\x1b[B');
p.key('\r');
check('a running one is refused', done === null && p.note.includes('pid 77'));
p.key('\x1b[A');
p.key('\r');
check('enter picks', done === 'a-1');

p = make();
p.key('\x12');
p.key('\x15');
for(let i = 0; i < 5; i++) p.key('\x7f');
for(const c of 'gamma') p.key(c);
p.key('\r');
check('rename', p.current.key === 'gamma' && p.current.name === 'gamma');
p.key('\x04');
p.key('n');
check('delete asks', removed.length === 0);
p.key('\x04');
p.key('y');
check('delete', removed[0] === 'gamma' && p.shown.length === 1);

check('nothing here: all', make({ root: '/elsewhere' }).all);
console.log('test-resume-picker: ok');
