/* test-diff.js: /diff in a plain directory says so, in a repository it shows the change */
import { exec } from 'os';
import { runtime } from '../lib/session/runtime.js';
import { cmdDiff } from '../lib/commands/session.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-diff: ${what}`);
    process.exit(1);
  }
};
const dir = `/tmp/phalanx-test-diff-${Date.now()}`;
exec(['mkdir', '-p', `${dir}/plain`, `${dir}/repo`]);
exec(['sh', '-c', `cd ${dir}/repo && git init -q && echo a >f && git add f && echo b >f`]);

const log = console.log;
const diffIn = async root => {
  const lines = [];
  runtime.opts = { root };
  console.log = s => lines.push(String(s));
  await cmdDiff('/diff');
  console.log = log;
  return lines.join('\n');
};

const plain = await diffIn(`${dir}/plain`);
check(`one line in a plain directory: ${plain.slice(0, 200)}`, plain.split('\n').length === 1 && plain.includes('no git repository'));
check('the change in a repository', (await diffIn(`${dir}/repo`)).includes('+b'));

exec(['rm', '-rf', dir]);
console.log('test-diff: ok');
process.exit(0);
