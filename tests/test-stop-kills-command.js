/* test-stop-kills-command.js: the whole-loop stop (/stop, Ctrl-C x2, Esc x3) kills a running run_command */
import './own-cache.js';
import { loadFile } from 'std';
import { executeTool } from '../lib/agent/tool-requests.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-stop-kills-command: ${what} ${JSON.stringify(got) ?? ''}`);
};

const dir = `${process.env.TMPDIR ?? '/tmp'}/phalanx-stopkill-${Date.now()}`;
await executeTool('run_command', { command: `mkdir -p ${dir}` }, '/tmp', async () => true, null);

runtime.stopRequested = false;
setTimeout(() => (runtime.stopRequested = true), 700);
const t0 = Date.now();
const out = await executeTool('run_command', { command: `sleep 8; echo late > ${dir}/late` }, '/tmp', async () => true, null);

check('returns at the stop, not after the command', Date.now() - t0 < 5000, Date.now() - t0);
check('says it was stopped', /stopped by the user/.test(String(out)), out);
await new Promise(r => setTimeout(r, 8500 - (Date.now() - t0)));
check('the command did not go on', !loadFile(`${dir}/late`));

console.log('test-stop-kills-command: ok');
process.exit(0);
