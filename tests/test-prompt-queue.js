/* test-prompt-queue.js: the waiting prompts of a ChatREPL, driven through fake callbacks */
import { PromptQueue } from '../lib/tui/prompt-queue.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-prompt-queue: ${what}`);
};

let busy = false;
const log = [];
const q = new PromptQueue({
  busy: () => busy,
  interrupt: () => log.push('interrupt'),
  run: line => (log.push(`run ${line}`), (busy = true)),
  changed: () => log.push('changed'),
});

q.push('a');
q.push('b');
q.unshift('z');
check('push and unshift', q.items.join() === 'z,a,b' && q.length === 3);
check('items is a copy', (q.items.pop(), q.length === 3));
check('shift and pop', q.shift() === 'z' && q.pop() === 'b' && q.items.join() === 'a');
check('drop', q.drop(1) === 'a' && q.drop(1) === undefined);

q.push('a');
check('clear', q.clear() === 1 && q.clear() === 0);
check('flush on empty', q.flush() === 0);

q.push('a');
q.push('b');
log.length = 0;
check('flush idle runs the first', q.flush() === 2 && log.join() === 'run a,changed' && q.items.join() === 'b');
log.length = 0;
check('flush busy interrupts and keeps all', q.flush() === 1 && log.join() === 'interrupt' && q.items.join() === 'b');

q.push('c');
log.length = 0;
check('pick', q.pick(2) === 'c' && q.items.join() === 'c,b' && log.join() === 'interrupt,changed');
check('pick a bad n', q.pick(9) === undefined);

q.clear();
busy = false;
log.length = 0;
q.restore(['x', 'y']);
check('restore runs the first, the rest wait', log.join() === 'run x,changed' && q.items.join() === 'y');

/* a watched line: handed out by take(), or told it was dropped */
const fates = [];
q.watch('y', f => fates.push(`y:${f}`));
q.drop(1);
await new Promise(r => setTimeout(r, 5));
check('dropped', fates.join() === 'y:dropped');

const tell = () => {};
q.push('w');
q.watch('w', tell);
check('take', q.take('w') === tell && q.take('w') === undefined);

console.log('test-prompt-queue: ok');
