/* test-planner-reopen.js: the agents open when a session is left are open again in the next process, with their
 * monitor setting; a closed one and a replaced holder are not */
import * as std from 'std';
import { exit, setenv } from 'std';
import { exec } from 'quickjs:os';
import { runtime } from '../lib/session/runtime.js';
import { openAgents } from '../lib/planner/remember.js';
import { cmdAgent, reopenAgents } from '../lib/planner/command.js';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  print(`FAIL test-planner-reopen: ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};

const dir = 'tests/.tmp-reopen',
  second = scriptArgs[1] === 'second';

if(!second) {
  exec(['rm', '-rf', dir]);
  exec(['mkdir', '-p', `${dir}/cache`, `${dir}/config`]);
  setenv('XDG_CACHE_HOME', `${dir}/cache`);
  setenv('XDG_CONFIG_HOME', `${dir}/config`);
}
/* no bridge behind it: opening a planner sends nothing */
setenv('PHALANX_BRIDGE_URL', 'http://127.0.0.1:1/v1');
Object.assign(runtime, { cacheKey: 'reopen', agent: { messages: [] }, opts: { root: '.', name: 'reopen', provider: 'ollama' } });

const lines = [],
  print = console.log;
const said = async fn => {
  lines.length = 0;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    await fn();
  } finally {
    console.log = print;
  }
  return lines.join('\n');
};

if(!second) {
  await said(async () => {
    await cmdAgent('/agent bridge:gemini chat=new', null);
    await cmdAgent('/agent bridge:qwen chat=new name=critic', null);
    await cmdAgent('/agent bridge:deepseek chat=new', null);
    await cmdAgent('/agent monitor critic on act=ask', null);
    await cmdAgent('/agent close agent-2', null);
    await cmdAgent('/agent bridge:gemini chat=new name=web', null);
  });
  eq('open ids', openAgents(), ['critic', 'web']);
  exit(exec(['qjsm', 'tests/test-planner-reopen.js', 'second']) || failed ? 1 : 0);
}

await said(() => reopenAgents(null));
const list = await said(() => cmdAgent('/agent list', null));
eq('both are back', list.replace(/^\(|\)$/g, '').split('\n').map(l => l.split(/\s+/).slice(0, 2).join(' ')), ['critic bridge:qwen', 'web bridge:gemini']);
eq('still monitoring', /critic[^\n]*monitor/.test(list), true);
eq('the other does not', /web[^\n]*monitor/.test(list), false);

exec(['rm', '-rf', dir]);
if(!failed) print('test-planner-reopen: ok');
exit(failed ? 1 : 0);
