/* test-ctl-kill.js: killSession ends a session process and removes its control files */
import { loadFile, open } from 'std';
import { kill, mkdir } from 'quickjs:os';
import { killSession, listSessions } from '../lib/agent/control-socket.js';
import { runCommand } from '../lib/run-command.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-ctl-kill: ${what}`); process.exit(1); }
};

const dir = `/mnt/data/tmp/phalanx-ctl-test-${Date.now()}`;
mkdir('/mnt/data/tmp', 0o755);
mkdir(dir, 0o755);

async function fake(cmd) {
  const { output } = await runCommand(`( ${cmd} ) >/dev/null 2>&1 </dev/null & echo $!`);
  const pid = +output.trim();
  const sock = `${dir}/o${pid}.s`;
  for(const [p, t] of [[sock, ''], [`${dir}/${pid}.json`, JSON.stringify({ pid, sock, name: 'fake', model: 'x' })]]) {
    const f = open(p, 'w');
    f.puts(t);
    f.close();
  }
  return { pid, sock, name: 'fake' };
}

let s = await fake('exec sleep 30');
check('listed while alive', listSessions(dir).some(x => x.pid === s.pid));
check('SIGTERM is enough', killSession(s, { dir }) === 'term' && kill(s.pid, 0) !== 0);
check('files removed', loadFile(s.sock) === null && loadFile(`${dir}/${s.pid}.json`) === null);

/* a process that ignores SIGTERM needs SIGKILL */
s = await fake("trap '' TERM; while :; do sleep 1; done");
await runCommand('sleep 0.2');
check('SIGKILL after the grace time', killSession(s, { dir, graceMs: 300 }) === 'kill');
await runCommand('sleep 0.2');
check('it is gone', kill(s.pid, 0) !== 0);

check('already gone', killSession(s, { dir }) === 'gone');
await runCommand(`rm -rf '${dir}'`);
console.log('ok test-ctl-kill');
