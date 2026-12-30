/* test-restart-phalanxd.js: the install stops a server under runsv and leaves one started by hand */
import { exec, mkdir, sleep } from 'quickjs:os';
import { getenv, loadFile, open } from 'std';

const dir = `${getenv('TMPDIR') || '/tmp'}/test-restart-${Date.now()}`;
const script = new URL('../cmake/restart-phalanxd.sh', import.meta.url).pathname || 'cmake/restart-phalanxd.sh';
const check = (what, ok) => {
  if(!ok) throw new Error(`test-restart-phalanxd: ${what}`);
};
const write = (path, text) => {
  const f = open(path, 'w');
  f.puts(text);
  f.close();
};

mkdir(dir);
write(`${dir}/server.js`, `import { sleep } from 'quickjs:os';\nsleep(20000);\n`);
/* a stand-in supervisor: comm is "runsv", it records how its child ended */
write(`${dir}/runsv`, `#!/bin/sh\nqjsm ${dir}/server.js\necho ended > ${dir}/ended\n`);
exec(['chmod', '+x', `${dir}/runsv`]);

exec([`${dir}/runsv`], { block: false });
sleep(1000);
exec(['sh', script, `${dir}/server.js`]);
sleep(500);
check('a supervised server is stopped', loadFile(`${dir}/ended`) === 'ended\n');

const byHand = exec(['qjsm', `${dir}/server.js`], { block: false });
sleep(1000);
exec(['sh', script, `${dir}/server.js`]);
sleep(500);
check('a server started by hand keeps running', exec(['kill', '-0', `${byHand}`]) === 0);
exec(['kill', `${byHand}`]);
exec(['rm', '-rf', dir]);
console.log('test-restart-phalanxd: ok');
