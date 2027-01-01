/* test-ctl.js: ctl.js against a control socket in this process; runs as `qjsm` or `bun tests/test-ctl.js`, the
   client runs on the same runtime */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { ControlSocket, doingOf, sessionStatus } from '../lib/agent/control-socket.js';

const check = (what, ok, got) => {
  if(!ok) {
    console.log(`FAIL test-ctl: ${what}`, got ?? '');
    process.exit(1);
  }
};

const dir = `/tmp/pctl${process.pid}`;
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { mode: 0o700 });
process.env.XDG_RUNTIME_DIR = dir;

const bin = process.versions.bun ? process.execPath : 'qjsm';

/* exit status and output of `ctl.js ARGS` */
async function ctl(...args) {
  const p = Bun.spawn([bin, 'ctl.js', ...args], { env: { ...process.env, XDG_RUNTIME_DIR: dir }, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);

  return { out, err, code };
}

const big = 'aü€'.repeat(300000);
const lines = [];
const replies = [];
const prompt = { type: 'ask_open', promptId: 'p1-1', kind: 'confirm', title: 'sure?', options: ['yes', 'no'] };
let open = false;

const cs = new ControlSocket(
  { name: 't', model: 'm', provider: 'x', root: '.' },
  (line, now, files, tell) => {
    lines.push({ line, now, files });
    if(line.startsWith('wait ')) {
      /* a busy session: the running turn prints, asks and ends before the queued line is read or dropped */
      tell('queued', 1);
      cs.event({ type: 'output', text: 'other turn\n' });
      cs.event({ type: 'waiting', kind: 'confirm', text: 'sure?' });
      cs.event({ type: 'ready' });
      return void setTimeout(() => {
        if(line === 'wait drop') return tell('dropped');
        tell('dequeued');
        cs.event({ type: 'output', text: 'my reply\n' });
        cs.event({ type: 'ready' });
      }, 500);
    }
    if(line === '/image usage') return void setTimeout(() => (tell.reply({ type: 'job_done', id: null, ok: false, error: 'usage' }), cs.event({ type: 'ready' })), 20);
    /* /image: the sender hears of its job, which ends after the line was handled */
    if(line.startsWith('/image ')) {
      const ok = line !== '/image fail';
      tell.reply({ type: 'job', id: 1, label: line });
      cs.event({ type: 'output', text: 'making\n' });
      cs.event({ type: 'ready' });
      return void setTimeout(() => {
        cs.event({ type: 'output', text: 'another turn\n' });
        tell.reply({ type: 'job_done', id: 1, ok, ...(ok ? { path: '/p/a.png', image: 'ab12', version: 3 } : { error: 'quota' }) });
      }, 300);
    }
    setTimeout(() => {
      if(line === 'ask') {
        open = true;
        cs.event({ type: 'waiting', kind: 'confirm', text: 'sure?' });
        return cs.event(prompt);
      }
      cs.event({ type: 'output', text: line === 'big' ? big : `did ${line}\n` });
      cs.event({ type: 'ready' });
    }, 20);
  },
  () => false,
  `${dir}/t.s`,
  {
    pending: () => (open ? [prompt] : []),
    reply(msg) {
      replies.push(msg);
      open = false;
      cs.event({ type: 'ask_resolved', promptId: msg.promptId, by: msg.by, choice: msg.choice });
      return { ok: true };
    },
  },
);
cs.start();

let r = await ctl('list');
check('list', r.code === 0 && /^t\t\d+\tx\/m\t\.\t.*\tidle\n$/.test(r.out), r.out + r.err);

r = await ctl('-s', 't', 'send', 'hi');
check('send', r.code === 0 && r.out === 'did hi\n', r.out + r.err);

r = await ctl('-s', 't', 'send', '/image a car');
check('send waits for the picture and names it', r.code === 0 && r.out === 'making\njob 1 done: /p/a.png ab12:3\n', r.out + r.err);

r = await ctl('-s', 't', 'send', '/image fail');
check('a failed job exits 1', r.code === 1 && r.out === 'making\n' && r.err === 'job 1 failed: quota\n', r.out + r.err);

r = await ctl('-s', 't', 'send', '/image usage');
check('a line that fails before its job exits 1', r.code === 1 && r.err === 'image failed: usage\n', r.out + r.err);

/* queued: ctl sits out the running turn's output, question and end */
r = await ctl('send', 'wait read');
check('a queued send waits until read', r.code === 0 && r.out === 'my reply\n' && /queued at position 1/.test(r.err), `${r.code} ${r.out}${r.err}`);

r = await ctl('send', 'wait drop');
check('a dropped send fails', r.code === 1 && r.out === '' && /dropped from the queue/.test(r.err), `${r.code} ${r.out}${r.err}`);

r = await ctl('send', 'big');
check('large output through a pipe', r.code === 0 && r.out === big, `${r.out.length} of ${big.length}`);

r = await ctl('send', '--attach', 'README.md', 'look');
check('attach', r.code === 0 && lines.at(-1).files?.[0]?.endsWith('/README.md'), r.err);

r = await ctl('send', '--attach', 'no-such-file', 'look');
check('attach a missing file', r.code === 1 && /no such file/.test(r.err), r.err);

r = await ctl('steer', 'turn');
check('steer', r.code === 0 && lines.at(-1).now === true, r.err);

r = await ctl('ping', '{"a":1}');
check('ping', r.code === 0 && r.out === 'ping acknowledged {"a":1}\n', r.out + r.err);

r = await ctl('asks');
check('asks, none', r.code === 0 && r.out === '(no open prompts)\n', r.out + r.err);

r = await ctl('send', 'ask');
check('send stops at a prompt', r.code === 3 && /answer: phalanx-ctl reply p1-1/.test(r.err), r.err);

r = await ctl('asks');
check('asks, one', r.code === 0 && r.out === '? p1-1\tconfirm\tsure?\t0=yes | 1=no\n', r.out + r.err);

r = await ctl('reply', 'p1-1', 'no');
check('reply', r.code === 0 && replies[0]?.choice === 1 && replies[0].by === 'ctl', r.out + r.err);

r = await ctl('-t', '1', 'monitor');
check('monitor with a timeout ends', r.code === 0, r.err);

r = await ctl('-t', '1', 'send', 'ask');
check('a waiting send exits 3, not 124', r.code === 3, r.err);

const watching = ctl('watch');
await new Promise(res => setTimeout(res, 700));
cs.event({ type: 'output', text: 'seen\n' });
{
  const got = [doingOf('toolcall', { name: 'grep' }), doingOf('answer'), doingOf('idle'), doingOf('note')];
  const said = [sessionStatus(false, false, 'grep'), sessionStatus(false, true, 'grep'), sessionStatus(false, true, ''), sessionStatus(true, true, 'grep')];

  if(JSON.stringify([got, said]) !== JSON.stringify([['grep', 'responding', '', undefined], ['idle', 'grep', 'busy', 'waiting for you']])) {
    console.log(`FAIL session status ${JSON.stringify([got, said])}`);
    process.exit(1);
  }
}

cs.close();
r = await watching;
check('watch ends with the session', r.code === 0 && r.out.endsWith('seen\n') && /closed the connection/.test(r.err), r.out + r.err);

/* a live session published without a model must not break -s NAME */
writeFileSync(`${dir}/phalanx/${process.pid}.json`, JSON.stringify({ pid: process.pid, name: 'bare' }));
r = await ctl('-s', 'other', '-t', '1', 'ping');
check('-s past a session without a model', r.code === 124 && /gave up waiting/.test(r.err), `${r.code} ${r.err}`);

rmSync(dir, { recursive: true, force: true });
console.log('ok test-ctl');
process.exit(0);
