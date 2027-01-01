/* test-background-shells.js: the registry, the exit events, the model's wait, the idle wake-up */
import { isReport } from '../lib/commands/help-text.js';
import { BackgroundShells, procStat } from '../lib/agent/background-shells.js';
import { formatShellEvents, formatWait, deliverShellEvents, shellsStatus } from '../lib/agent/shell-events.js';
import { runtime } from '../lib/session/runtime.js';
import { bgShells } from '../lib/agent/state.js';
import { WAKE_LINE, wakeOnShellExit } from '../lib/agent/shell-turn.js';
import { cmdBg } from '../lib/commands/bg.js';
import { executeTool } from '../lib/agent/tool-requests.js';
import { harnessAvailable } from '../lib/agent/shell-ast.js';
import { getenv, loadFile, popen } from 'std';
import { waitpid } from 'os';
import { exitCode, scratchFile, spawnShell } from '../lib/run-command.js';

/* one foreground command, as run_command drives a job's life */
const executeFg = async (reg, cmd) => {
  const h = reg.beginFg(cmd, '/tmp');
  const fd = scratchFile();
  const pid = spawnShell(cmd, { cwd: '/tmp', fd });
  h.spawned(pid, fd);
  const [, st] = waitpid(pid, 0);
  h.end(exitCode(st), false);
};

const runCommand_ = async c => {
  const f = popen(c, 'r');
  const t = f.readAsString();
  f.close();
  return t;
};

const check = (what, ok) => {
  if(!ok) throw new Error(`test-background-shells: ${what}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, fn, ms = 6000) => {
  for(const t0 = Date.now(); !fn(); await sleep(20)) if(Date.now() - t0 > ms) throw new Error(`test-background-shells: timeout: ${what}`);
};

const dir = `${getenv('TMPDIR') || '/tmp'}/phalanx-test-shells-${Date.now()}`;
const sh = new BackgroundShells({ logDir: dir, tickMs: 20 });

/* start returns an id at once; list, logs, wait */
const t0 = Date.now();
const a = sh.start('echo one; sleep 0.3; echo two; exit 3', { cwd: '/tmp' });
check('start returns at once', Date.now() - t0 < 200 && a === 'bg-1');
check('listed as a running bg job', sh.list().length === 1 && sh.list()[0].kind === 'bg' && sh.list()[0].state === 'running');
await until('first line in the tail', () => sh.get(a).tailBuffer.includes('one'));
check('logs read the log on disk', sh.logs(a).startsWith('one\n'));
const [ra] = await sh.wait([a], { timeoutMs: 5000 });
check('wait: exit code, state, tail, log', ra.state === 'exited' && ra.exitCode === 3 && ra.tail.join() === 'one,two' && !ra.timedOut && ra.logPath.startsWith(dir));
check('full log on disk', sh.logs(a) === 'one\ntwo\n');
check('a waited job leaves no event to deliver twice', sh.pendingEvents() === 0);

/* wait times out and says what still runs; stop; killed event */
const b = sh.start('echo going; sleep 30', { cwd: '/tmp' });
const [rb] = await sh.wait([b], { timeoutMs: 300 });
check('timeout returns the still-running marker, no throw', rb.timedOut && rb.state === 'running' && sh.get(b).state === 'running');
check('stop an active job', sh.stop(b) === true && sh.stop('nope') === false);
const [rk] = await sh.wait([b], { timeoutMs: 5000 });
check('stopped job is killed', rk.state === 'killed' && !rk.timedOut);
check('active() is empty', sh.active().length === 0);

/* events: exit order, once, coalesced; a killed job and a spawn failure emit too */
const e1 = sh.start('sleep 0.4; echo slow', { cwd: '/tmp' });
const e2 = sh.start('echo fast', { cwd: '/tmp' });
const e3 = sh.start('echo x', { cwd: '/nonexistent-dir-xyz' });
await sh.waitAll({ ack: false, timeoutMs: 5000 });
const ev = sh.takeEvents();
check('events in exit order', ev.findIndex(e => e.id === e2) >= 0 && ev.findIndex(e => e.id === e2) < ev.findIndex(e => e.id === e1));
check('shape', ev.every(e => e.type === 'shell-exit' && e.kind === 'bg' && typeof e.logPath === 'string' && Array.isArray(e.tail) && typeof e.elapsedMs === 'number'));
check('exactly once', sh.takeEvents().length === 0);
const fast = ev.find(e => e.id === e2);
check('fast event: exited 0 with its tail', fast.state === 'exited' && fast.exitCode === 0 && fast.tail.join() === 'fast');
const bad = ev.find(e => e.id === e3);
check('a bad cwd is a failed or non-zero job with an event', bad && (bad.state === 'failed' || bad.exitCode !== 0));
const text = formatShellEvents(ev);
check('coalesced into one message', /^\[harness\] \d+ background shells exited:/.test(text) && text.includes(e1) && text.includes('log: ') && text.includes('fast'));
check('one event reads as one shell', /^\[harness\] background shell bg-\d+ exited:/.test(formatShellEvents([fast])));

/* output is bounded in memory but whole on disk */
const big = new BackgroundShells({ logDir: dir, tickMs: 20, tailBytes: 2000 });
const bj = big.start('i=0; while [ $i -lt 2000 ]; do echo line-$i; i=$((i+1)); done', { cwd: '/tmp' });
await big.wait([bj], { timeoutMs: 8000, ack: false });
check('tail is bounded', big.get(bj).tailBuffer.length <= 2000 && big.get(bj).tailBuffer.endsWith('line-1999\n'));
check('log is whole', big.logs(bj).includes('line-0\n') && big.logs(bj).includes('line-1999\n'));
check('event tail is lines', big.takeEvents()[0].tail.at(-1) === 'line-1999');

/* pending-approval: no process, no event until approved */
const gate = new BackgroundShells({ logDir: dir, tickMs: 20 });
let release;
const p1 = gate.start('echo approved', { cwd: '/tmp', approve: () => new Promise(r => (release = r)) });
await sleep(150);
check('pending-approval, no pid, no event', gate.get(p1).state === 'pending-approval' && !gate.get(p1).pid && gate.pendingEvents() === 0);
release(true);
await gate.wait([p1], { timeoutMs: 5000 });
check('runs after approval', gate.get(p1).state === 'exited' && gate.logs(p1) === 'approved\n');
const p2 = gate.start('echo never', { cwd: '/tmp', approve: async () => false });
await gate.wait([p2], { timeoutMs: 5000, ack: false });
check('declined: failed, never ran', gate.get(p2).state === 'failed' && !gate.get(p2).pid && /declined/.test(gate.get(p2).reason) && gate.takeEvents().some(e => e.id === p2 && e.state === 'failed'));
const p3 = gate.start('echo never', { cwd: '/tmp', approve: () => new Promise(() => {}) });
check('a stop ends a job still waiting for approval', gate.stop(p3) && gate.get(p3).state === 'killed');

/* foreground jobs are listed and stoppable */
const fg = sh.beginFg('sleep 30', '/tmp');
check('fg is listed as running', sh.list().some(j => j.id === fg.id && j.kind === 'fg' && j.state === 'running'));
const { runCommand } = await import('../lib/run-command.js');
const run = runCommand('sleep 30', { cwd: '/tmp', onSpawn: fg.spawned, isStopped: fg.isStopped });
await sleep(150);
check('stop an fg job', sh.stop(fg.id));
const r = await run;
fg.end(r.status, r.stopped);
check('fg ends killed, no event', sh.get(fg.id).state === 'killed' && r.stopped === true && !sh.takeEvents().some(e => e.id === fg.id));
const fg2 = sh.beginFg('echo hi', '/tmp');
const r2 = await runCommand('echo hi; sleep 0.2', { cwd: '/tmp', onSpawn: fg2.spawned, isStopped: fg2.isStopped });
fg2.end(r2.status, r2.stopped);
check('fg exits with its output in the tail', sh.get(fg2.id).state === 'exited' && sh.get(fg2.id).tailBuffer === 'hi\n');
check('prune forgets the ended ones', sh.prune() > 0 && sh.list().length === 0);

/* the user's /bg wait must not take the model's notification; a stop ends a wait; approved() opens with the answer */
{
  const w = new BackgroundShells({ logDir: dir, tickMs: 20 });
  const j = w.start('sleep 0.2; echo w', { cwd: '/tmp' });
  await w.wait([j], { timeoutMs: 5000, ack: false });
  check('wait with ack: false leaves the event queued', w.pendingEvents() === 1);

  const k = w.start('sleep 30', { cwd: '/tmp' });
  let stopped = false;
  setTimeout(() => (stopped = true), 300);
  const t1 = Date.now();
  const [r] = await w.wait([k], { timeoutMs: 20000, isStopped: () => stopped });
  check('isStopped ends the wait at once, the job goes on', Date.now() - t1 < 2000 && r.timedOut && w.get(k).state === 'running');
  w.stop(k);
  await w.wait([k], { timeoutMs: 5000 });

  let answer;
  const g = w.start('echo g', { cwd: '/tmp', approve: () => new Promise(r => (answer = r)) });
  let open = false;
  w.approved(g).then(() => (open = true));
  await sleep(100);
  check('approved() waits for the answer', !open);
  answer(false);
  await w.approved(g);
  check('approved() resolves on a decline', w.get(g).state === 'failed');

  for(let i = 0; i < 14; i++) w.beginFg(`echo ${i}`, '/tmp').end(0);
  check('ended foreground rows are capped at 10', w.list().filter(x => x.kind === 'fg').length === 10);
}

/* the production path: confirmAst is set, shish --ast-harness runs the script */
if(harnessAvailable()) {
  runtime.bgShells = bgShells;
  const asked = [];
  const confirmAst = async info => (asked.push(info), false);
  const res = await executeTool('run_command', { command: 'echo harness-out; sleep 0.3; echo more', background: true }, '/tmp', null, null, null, confirmAst, {});
  const hid = /(bg-\d+)/.exec(res)[1];
  await until('harness job output reaches the tail and the log', () => bgShells.get(hid).tailBuffer.includes('harness-out') && bgShells.logs(hid).includes('harness-out'));
  const [hr] = await bgShells.wait([hid], { timeoutMs: 8000, ack: false });
  check('harness job exits with its tail and an event', hr.state === 'exited' && hr.exitCode === 0 && hr.tail.join().includes('more') && bgShells.takeEvents().some(e => e.id === hid));

  const slowRes = await executeTool('run_command', { command: 'sleep 30', background: true }, '/tmp', null, null, null, confirmAst, {});
  const hs = /(bg-\d+)/.exec(slowRes)[1];
  await until('the harness job runs', () => bgShells.get(hs).pid > 0);
  const hpid = bgShells.get(hs).pid;
  bgShells.stop(hs);
  const [hk] = await bgShells.wait([hs], { timeoutMs: 8000 });
  check('stop ends a harness job', hk.state === 'killed');
  await sleep(200);
  const alive = (await runCommand_(`pgrep -g ${hpid} | wc -l`)).trim();
  check('nothing of its group survives the stop', alive === '0');
  bgShells.takeEvents();
} else console.log('test-background-shells: shish has no --ast-harness here, harness path skipped');

/* the model's tools: run_command background, wait_background, read the log */
runtime.bgShells = bgShells;
bgShells.setLogDir(dir);
const started = await executeTool('run_command', { command: 'sleep 0.4; echo tool-done; exit 2', background: true }, '/tmp', null, null, null, null, {});
const id = /background shell (bg-\d+)/.exec(started)?.[1];
check('run_command background returns the id and the log', !!id && started.includes(dir));
check('the prompt stays free: the call returned before the job ended', bgShells.get(id).state === 'running');
const waited = await executeTool('wait_background', { ids: [id], timeout_seconds: 10 }, '/tmp', null, null, null, null, {});
check('wait_background: exit code and tail', /exit code 2/.test(waited) && waited.includes('tool-done') && waited.includes('log: '));
const logPath = bgShells.get(id).logPath;
check('the model can read the log', (await executeTool('read_file', { path: logPath }, '/tmp', null, null, null, null, {})).includes('tool-done'));
check('the wait delivered it: no second notification', bgShells.pendingEvents() === 0);
const slow = await executeTool('run_command', { command: 'sleep 30', background: true }, '/tmp', null, null, null, null, {});
const sid = /(bg-\d+)/.exec(slow)[1];
const tw = await executeTool('wait_background', { timeout_seconds: 1 }, '/tmp', null, null, null, null, {});
check('wait_background times out with STILL RUNNING', /STILL RUNNING/.test(tw) && tw.includes(sid));
check('status text', shellsStatus(bgShells) === '1 bg');
bgShells.stop(sid);
await bgShells.wait([sid], { timeoutMs: 5000 });
bgShells.takeEvents();
check('no active shell: wait says so', /no background shell is running/.test(await executeTool('wait_background', {}, '/tmp', null, null, null, null, {})));

/* the slash command */
const lines = [];
const log = console.log;
console.log = (...a) => lines.push(a.join(' '));
const cid = bgShells.start('echo cmd-out; sleep 0.2', { cwd: '/tmp' });
await cmdBg('/bg list');
await cmdBg(`/bg wait ${cid} 5`);
await cmdBg(`/bg logs ${cid}`);
await cmdBg('/bg stop zzz');
console.log = log;
const out = lines.join('\n');
check('/bg list, wait, logs, stop', out.includes(cid) && /exit code 0/.test(out) && out.includes('cmd-out') && /not running/.test(out));
check('/bg wait leaves the model its notification', bgShells.pendingEvents() === 1);
bgShells.takeEvents();

/* completion starts a turn by itself when idle; during a turn it queues; one turn carries every pile-up */
const sent = [];
const client = {
  model: 'fake',
  async chat(messages) {
    sent.push(messages.map(m => ({ role: m.role, content: String(m.content ?? '') })));
    return { content: 'noted', toolCalls: [], usage: { prompt: 1, completion: 1 } };
  },
  abort() {},
};
runtime.agent = { messages: [{ role: 'system', content: 's' }], log: { prompt() {}, reply() {}, toolResults() {}, close() {} }, abortRef: { current: null }, stats: { last: () => null, records: [], totals: () => ({}) } };
runtime.opts = { maxRounds: 3, quiet: true, mode: 'auto', root: '/tmp', stream: false, provider: 'fake', model: 'fake', noTools: false };
runtime.saveSession = () => {};
runtime.stopRequested = false;

let busy = false;
const queue = [];
const repl = {
  restoreQueue(list) {
    for(const l of list) {
      if(busy) queue.push(l);
      else void run1(l);
    }
  },
};
const run1 = async l => {
  busy = true;
  try {
    await cmdBg(l, client);
  } finally {
    busy = false;
    if(queue.length) void run1(queue.shift());
  }
};
repl.queue = queue;
wakeOnShellExit(bgShells, repl);

bgShells.start('sleep 0.8; echo woke-up', { cwd: '/tmp' });
check('idle at the prompt: no turn yet', sent.length === 0);
await until('a turn starts with no user input', () => sent.length === 1, 5000);
const last = sent[0].at(-1);
check('the turn carries the shell-exit message', last.role === 'user' && last.content.includes('woke-up') && /exit code 0/.test(last.content) && last.content.includes('log: '));
await until('the turn ends', () => !busy);
check('delivered once', bgShells.pendingEvents() === 0);

/* a turn in flight is not preempted: the event waits, then drains */
busy = true;
bgShells.start('echo during-turn', { cwd: '/tmp' });
await sleep(500);
check('no turn started while one is in flight', sent.length === 1 && queue.length === 1 && queue[0] === WAKE_LINE);
busy = false;
void run1(queue.shift());
await until('drained between turns', () => sent.length === 2, 5000);
check('the second turn carries it', sent[1].at(-1).content.includes('during-turn'));
await until('idle again', () => !busy);

/* several that piled up are one message; a prompt turn takes them first */
busy = true;
bgShells.start('echo p1', { cwd: '/tmp' });
bgShells.start('echo p2', { cwd: '/tmp' });
await sleep(500);
const msgs = [];
check('pile-up is one queued wake', queue.length === 1 && bgShells.pendingEvents() === 2);
check('a prompt turn delivers them before its own message', deliverShellEvents(msgs, bgShells) && msgs.length === 1 && /2 background shells exited/.test(msgs[0].content) && bgShells.pendingEvents() === 0);
busy = false;
void run1(queue.shift());
await sleep(300);
check('the wake line then finds nothing and starts no turn', sent.length === 2);
check('the notice is not a task for the loop: request is empty', runtime.agent.messages.filter(m => m.shellExit).every(m => m.request === ''));

/* a cleared queue does not stop later wake-ups */
busy = true;
bgShells.start('echo before-clear', { cwd: '/tmp' });
await sleep(400);
queue.length = 0;
bgShells.start('echo after-clear', { cwd: '/tmp' });
await sleep(400);
check('after a /queue clear the next exit queues a wake line again', queue.length === 1 && queue[0] === WAKE_LINE);
busy = false;
void run1(queue.shift());
await until('drained', () => sent.length === 3 && !busy);

bgShells.killAll();
/* foreground jobs keep a log of their own, gone when the list forgets them */
const fgSh = new BackgroundShells({ logDir: dir, tickMs: 20 });
await executeFg(fgSh, 'echo kept');
const fg1 = fgSh.list()[0];
check('fg log on disk', fg1.logPath?.includes('/fg-') && loadFile(fg1.logPath) === 'kept\n');
for(let i = 0; i < 11; i++) await executeFg(fgSh, `echo ${i}`);
check('fg logs go with their jobs', loadFile(fg1.logPath) === null);

/* a restart: handover() lists what runs, adopt() follows it without waitpid */
const old = new BackgroundShells({ logDir: dir, tickMs: 20 });
old.start('echo before; sleep 0.6; echo after; exit 4', { cwd: '/tmp' });
old.start('sleep 30', { cwd: '/tmp' });
await until('both run', () => old.list().every(j => j.pid > 0) && old.logs('bg-1').includes('before'));

const carried = JSON.parse(JSON.stringify(old.handover()));
check('handover: pid and start time', carried.length === 2 && carried[0].start === procStat(carried[0].pid).start && old.detached);

const neu = new BackgroundShells({ logDir: dir, tickMs: 20 });
neu.adopt(carried);
check('adopted as running, ids kept', neu.active('bg').map(j => j.id).join() === 'bg-1,bg-2');
check('ids go on', neu.start('true', { cwd: '/tmp' }) === 'bg-3');

const [ad] = await neu.wait(['bg-1'], { timeoutMs: 5000 });
check('adopted: state, output', ad.state === 'exited' && ad.tail.join() === 'before,after');
/* this process still waits on the child in `old`, so the code may be reaped */
check('adopted: exit code or none', ad.exitCode === 4 || ad.exitCode === null);

neu.stop('bg-2');
const [ad2] = await neu.wait(['bg-2'], { timeoutMs: 5000 });
check('adopted job stops', ad2.state === 'killed' && !ad2.timedOut);

/* a harness job's output stays in a file once nothing tees it */
if(harnessAvailable()) {
  const hs = new BackgroundShells({ logDir: dir, tickMs: 20 });
  const id = hs.start('echo early; sleep 0.6; echo late', { cwd: '/tmp', confirmAst: async () => true });
  await until('harness job spawned', () => hs.get(id).pid > 0);
  hs.detach();
  const { logPath } = hs.get(id);
  await hs.wait([id], { timeoutMs: 5000 });
  check('detached harness log', logPath.endsWith('.out') && /early[^]*late/.test(loadFile(logPath) ?? ''));
}

check('/bg panels', isReport('/bg') && isReport('/bg list') && isReport('/bg logs bg-1 5') && !isReport('/bg --notify x') && !isReport('/bg wait') && isReport('/status'));

console.log('test-background-shells: ok');
