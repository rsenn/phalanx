/* test-planner-remember.js: /say ID opens a closed planner again with the
 * model and options the session last used for it; /agent on a held bridge
 * replaces its holder */
import { exit, setenv } from 'std';
import { exec } from 'quickjs:os';
import { runtime } from '../lib/session/runtime.js';
import { rememberAgent, remembered, lastAgentNumber } from '../lib/planner/remember.js';
import { cmdSay, cmdAgent } from '../lib/planner/command.js';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};

const dir = 'tests/.tmp-remember';
exec(['rm', '-rf', dir]);
setenv('XDG_CACHE_HOME', `${dir}/cache`);
setenv('XDG_CONFIG_HOME', `${dir}/config`);
exec(['mkdir', '-p', `${dir}/cache`, `${dir}/config`]);

eq('no session, nothing kept', (rememberAgent('agent-1', 'm', {}), remembered('agent-1')), undefined);

Object.assign(runtime, { cacheKey: 'remember', agent: { messages: [] }, opts: { root: '.', name: 'remember', provider: 'ollama' } });
rememberAgent('agent-4', 'some-model', { mode: 'auto', chat: 'new' });
eq('kept, without chat=new', remembered('agent-4'), { model: 'some-model', values: { mode: 'auto' } });
eq('a chat by title stays', (rememberAgent('agent-2', 'bridge:qwen', { chat: 'x' }), remembered('agent-2').values), { chat: 'x' });
eq('highest number', lastAgentNumber(), 4);

const lines = [],
  log = console.log;
console.log = (...a) => lines.push(a.join(' '));
await cmdSay('/say agent-4', null);
await cmdSay('/say agent-4', null);
await cmdSay('/say agent-9', null);
await cmdAgent('/agent some-model', null);
await cmdAgent('/agent list', null);
/* no bridge behind it: opening a planner sends nothing */
setenv('PHALANX_BRIDGE_URL', 'http://127.0.0.1:1/v1');
await cmdAgent('/agent bridge:gemini chat=new mode=manual', null);
await cmdAgent('/agent bridge:gemini chat=new mode=auto', null);
const before = lines.length;
await cmdAgent('/agent list', null);
console.log = log;

const out = lines.join('\n');
eq('opened again', out.includes('agent-4: planner some-model'), true);
eq('then open', out.includes('agent-4: already open'), true);
eq('unknown id', out.includes('no agent agent-9'), true);
eq('a new one comes after', out.includes('agent-5: planner some-model'), true);

const listed = lines.slice(before).join('\n');
eq('a held bridge is replaced under its id', out.includes('agent-6: replaced, planner bridge:gemini'), true);
eq('one agent holds it', listed.match(/bridge:gemini/g)?.length, 1);
eq('with the new options', remembered('agent-6').values.mode, 'auto');

exec(['rm', '-rf', dir]);
if(!failed) console.log('test-planner-remember: ok');
exit(failed ? 1 : 0);
