/* test-queue-interrupt.js: Ctrl-C / Esc keep the prompt queue, /queue next, Up pulls the newest queued prompt */
import { ChatREPL } from '../lib/tui/chat-repl.js';
import { parseQueueArg } from '../lib/tui/prompt-queue.js';
import { queueCommand } from '../lib/tui/queue-command.js';
import { isInstant } from '../lib/tui/instant-commands.js';
import { pendingText } from '../lib/tui/pending-text.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-queue-interrupt: ${what}`);
};
const tick = () => new Promise(r => setTimeout(r, 5));

check('parse next', parseQueueArg('next').op === 'next');
check('pendingText ignores queued', pendingText({ queued: 3 }) === '');

const ran = [];
const done = [];
const mk = () => {
  const repl = new ChatREPL('m', t => new Promise(r => done.push(() => (ran.push(t), r()))), '/tmp', () => true, `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-qi-${Date.now()}.hist`);
  repl.piped = true;
  return repl;
};
const finish = async () => (done.shift()(), await tick());

/* Ctrl-C: the turn ends, the queue stays and nothing is sent */
let repl = mk();
repl.handleCmd('one');
repl.handleCmd('two');
repl.handleCmd('three');
check('two queued', repl.queue.length === 2);
repl.sigintHandler();
await finish();
check('interrupted: queue kept', repl.queue.join() === 'two,three' && ran.join() === 'one' && !repl.busy);
check('paused', repl.paused);

/* a new prompt resumes the drain once it completes normally */
repl.handleCmd('continue');
check('continue runs, queue intact', repl.busy && repl.queue.length === 2);
await finish();
check('queue drains after continue', repl.busy && repl.queue.join() === 'three' && ran.at(-1) === 'continue');
await finish();
await finish();
check('all ran', ran.join() === 'one,continue,two,three' && !repl.busy);

/* /queue next: aborts the running turn and starts the front item */
ran.length = 0;
repl = mk();
check('next on empty', queueCommand(repl, 'next').text === 'queue is empty');
repl.handleCmd('a');
repl.handleCmd('b');
repl.handleCmd('c');
repl.sigintHandler();
check('next result', /sent next: b/.test(queueCommand(repl, 'next').text) && repl.queue.join() === 'b,c');
await finish();
check('b runs after the abort, c waits', repl.busy && repl.queue.join() === 'c' && ran.join() === 'a');

/* a sender is told what becomes of its queued line */
ran.length = 0;
done.length = 0;
repl = mk();
const fates = [];
const tell = id => (fate, n) => fates.push(`${id}:${fate}${n ? `@${n}` : ''}`);
repl.handleCmd('now', 'remote', tell('now'));
check('a line run at once reports nothing', fates.length === 0);
for(const id of ['q1', 'q2', 'q3']) repl.handleCmd(id, 'remote', tell(id));
check('queued with position', fates.join() === 'q1:queued@1,q2:queued@2,q3:queued@3');
fates.length = 0;
repl.dropQueued(2);
await tick();
check('dropped', fates.join() === 'q2:dropped');
await finish();
check('read when the turn before ends, and not dropped', fates.join() === 'q2:dropped,q1:dequeued');
fates.length = 0;
repl.sendNow('steer', 'remote', undefined, tell('s'));
check('steered goes first', fates.join() === 's:queued@1');
repl.clearQueue();
await tick();
check('cleared', fates.includes('q3:dropped') && fates.includes('s:dropped'));
done.length = 0;

/* Up at an empty prompt pulls the newest queued prompt */
repl = mk();
repl.handleCmd('x');
repl.handleCmd('y');
repl.handleCmd('z');
repl.tui = { active: true, drawStatus() {}, write() {}, scrollOff: 0 };
repl.handleKey('\x1b[A');
check('Up pulled z', repl.cmd === 'z' && repl.queue.join() === 'y' && repl.cursorPos === 1);
/* /stop takes its line out of the editor, busy or not */
for(const busy of [false, true]) {
  repl = mk();
  if(busy) repl.handleCmd('work');
  repl.cmd = '/stop';
  repl.cursorPos = 5;
  repl.handleCmd('/stop');
  check(`/stop clears the line (busy ${busy})`, repl.cmd === '' && repl.cursorPos === 0);
  done.length = 0;
}

/* a client's /stop is answered, or it waits for ever */
const stopped = [];
repl = mk();
repl.handleCmd('/stop', 'remote', Object.assign(fate => stopped.push(fate), { reply: e => stopped.push(e.text.trim()) }));
check('/stop with nothing to stop answers its sender', stopped.join() === 'nothing to stop,ran');

/* /config typed while a turn runs: run at once, never queued */
const now = [];
repl = mk();
repl.immediate = isInstant;
repl.onImmediate = line => now.push(line);
repl.handleCmd('work');
repl.handleCmd('/config session noFailover on');
repl.handleCmd('/config ?');
check('/config runs while busy', now.join() === '/config session noFailover on,/config ?' && !repl.queue.length && repl.busy);
done.length = 0;

/* a line run beside the turn tells its sender when its reply is made */
const told = [];
repl = mk();
repl.immediate = isInstant;
let replied;
repl.onImmediate = line => (line === '/gateway' ? new Promise(r => (replied = r)) : undefined);
repl.handleCmd('work');
for(const line of ['/report', '/gateway']) repl.handleCmd(line, 'remote', Object.assign(fate => told.push(`${line} ${fate}`), { reply() {} }));
await tick();
check('ran is told', told.join() === '/report ran');
replied();
await tick();
check('a /gateway view: after its reply', told.join() === '/report ran,/gateway ran', told);
done.length = 0;

/* /restart force names itself as what cancelled the request */
done.length = 0;
repl = mk();
repl.handleCmd('work');
repl.handleCmd('/restart force');
check('restart force is the abort source', repl.abortSource === '/restart force');
done.length = 0;

/* a dialog is open: a remote command does not answer it, a number does */
let picked = null;
repl = new ChatREPL('m', async () => void (picked = await repl.choose('export?', ['Copy', 'Save'])), '/tmp', () => true, `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-qi-dlg-${Date.now()}.hist`);
/* only a TUI has dialogs: this one draws nothing */
repl.tui = new Proxy({ active: true, rows: 50, cols: 80, width: 80, top: 40 }, { get: (o, k) => (k in o ? o[k] : k === 'clickText' ? s => s : () => {}) });
repl.handleCmd('/export');
await tick();
repl.handleCmd('/theme', 'remote');
await tick();
check('a remote command leaves the dialog open', picked === null && repl.queue.join() === '/theme');
repl.clearQueue?.();
repl.handleCmd('1', 'remote');
await tick();
check('a remote answer picks', picked === 0);

console.log('test-queue-interrupt: ok');
