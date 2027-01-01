/* test-planner-remember.js: /say ID opens a closed planner again with the
 * model and options the session last used for it; /agent on a held bridge
 * replaces its holder */
import { exit, setenv } from 'std';
import { exec } from 'quickjs:os';
import { runtime } from '../lib/session/runtime.js';
import { agentChats, agentNames, setOpen, rememberAgent, rememberSendAll, remembered, keepCursor, keptCursor } from '../lib/planner/remember.js';
import { parseAgent } from '../lib/planner/agent-options.js';
import { cmdSay, cmdAgent, cmdMonitor } from '../lib/planner/command.js';
import { sendResult } from '../lib/commands/send-to.js';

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
let published, names;
runtime.control = { update: p => ((published = p.chats), (names = p.agents)) };
rememberAgent('agent-7', 'bridge:kimi', { chat: 'https://kimi.com/chat/ab' });
setOpen('agent-7', true);
eq('the chats of open agents are published', published, [{ agent: 'agent-7', site: 'kimi', url: 'https://kimi.com/chat/ab', chat: '', monitor: false, tools: 'emulated', write: 'files', style: 'readable', role: 'planner', line: '/agent bridge:kimi chat=https://kimi.com/chat/ab name=agent-7' }]);
eq('and their names', names.at(-1), { name: 'agent-7', role: 'planner' });
setOpen('agent-7', false);
eq('a closed agent has none', [published, agentChats()], [[], []]);
delete runtime.control;

eq('a chat by title stays', (rememberAgent('agent-2', 'bridge:qwen', { chat: 'x' }), remembered('agent-2').values), { chat: 'x' });

rememberSendAll('agent-2');
eq('stop asking is kept', remembered('agent-2').sendAll, true);
eq('not for an unknown id', (rememberSendAll('agent-8'), remembered('agent-8')), undefined);

/* the cursor of a chat, and the chat a session had on a site */
keepCursor('qwen', 'remember', { chat: 'be5', cursor: 'c_6' });
eq('cursor: by the session', keptCursor('qwen', 'remember'), { chat: 'be5', cursor: 'c_6' });
eq('cursor: another chat or site', [keptCursor('qwen', 'remember', 'other'), keptCursor('gemini', 'remember')], [null, null]);
rememberAgent('agent-6', 'bridge:qwen', { role: 'monitor', chat: 'new' });
setOpen('agent-6', true);
eq('an agent without chat=URL is found by the chat id', agentChats(), [{ agent: 'agent-6', site: 'qwen', url: '', chat: 'be5', monitor: true, tools: 'emulated', write: 'files', style: 'readable', role: 'monitor', line: '/agent bridge:qwen role=monitor name=agent-6' }]);
runtime.control = { update: p => (published = p.chats) };
keepCursor('qwen', 'remember', { chat: 'f00', cursor: 'c_1' });
eq('a new chat is published', published.map(c => c.chat), ['f00']);
delete runtime.control;
setOpen('agent-6', false);
eq('replay args', [parseAgent('replay agent-1 2'), parseAgent('replay 3'), parseAgent('replay agent-1 x')].map(r => [r.ok, r.id, r.text]), [[true, 'agent-1', '2'], [true, null, '3'], [false, 'agent-1', 'x']]);

/* a brief sent with to= is said to be one, anything else is a goal */
const said = [];
for(const cmd of ['brief', 'handoff']) await sendResult('agent-4', null, async () => cmd, { cmd, say: async (id, text, client, how) => said.push([text.split('\n').at(-1), how.brief]) });
eq('to=: a brief is no goal', said, [['brief', true], ['handoff', false]]);

const lines = [],
  log = console.log;
console.log = (...a) => lines.push(a.join(' '));
await cmdSay('/say agent-4', null);
await cmdSay('/say agent-4', null);
await cmdSay('/say agent-9', null);
await cmdAgent('/agent auto', null);
await cmdAgent('/agent list', null);
/* no bridge behind it: opening a planner sends nothing */
setenv('PHALANX_BRIDGE_URL', 'http://127.0.0.1:1/v1');
await cmdAgent('/agent bridge:gemini chat=new mode=manual', null);
await cmdAgent('/agent bridge:gemini chat=new mode=auto', null);
const before = lines.length;
await cmdAgent('/agent list', null);
/* agent-4, 1 and 2 are open: no guessing */
await cmdAgent('/agent show', null);
await cmdAgent('/agent close agent-4', null);
await cmdAgent('/agent close agent-1', null);
await cmdAgent('/agent monitor on', null);
await cmdAgent('/agent monitor act=ask on=rounds:4', null);
await cmdAgent('/agent monitor', null);
const named = lines.length;
await cmdAgent('/agent auto name=critic', null);
await cmdAgent('/agent auto name=critic', null);
await cmdAgent('/agent bridge:gemini name=web', null);
await cmdAgent('/agent auto', null);
await cmdAgent('/agent list', null);
console.log = log;
const out = lines.join('\n');
eq('opened again', out.includes('agent-4: planner some-model'), true);
eq('then open', out.includes('agent-4: already open'), true);
eq('unknown id', out.includes('no agent agent-9'), true);
eq('a local agent has no web chat', /agent-4 closed\)?$/m.test(out), true);
eq('a new one takes the lowest free number', out.includes('agent-1: planner auto'), true);

const listed = lines.slice(before).join('\n');
eq('a held bridge is replaced under its id', out.includes('agent-2: replaced, planner bridge:gemini'), true);
eq('one agent holds it', listed.split('which agent?')[0].match(/bridge:gemini/g)?.length, 1);
eq('with the new options', remembered('agent-2').values.mode, 'auto');
eq('a new /agent asks again', remembered('agent-2').sendAll, undefined);
eq('several agents: id needed', listed.includes('which agent? agent-4, agent-1, agent-2'), true);
eq('one agent: id left out', listed.includes('agent-2: monitor on'), true);
eq('who monitors', listed.includes('agent-2  bridge:gemini  monitor on  ask rounds:4 replies tools'), true);

const tail = lines.slice(named).join('\n');
eq('a name is the id', tail.includes('critic: planner auto'), true);
eq('a name in use is refused', tail.includes('critic is open'), true);
eq('a name renames the holder', tail.includes('web: replaced, planner bridge:gemini'), true);
eq('the freed number is taken again', tail.includes('agent-1: planner auto'), true);
eq('the name is not an option', remembered('critic').values, {});

console.log = (...a) => lines.push(a.join(' '));
const worded = lines.length;
await cmdMonitor('/monitor critic auto rounds:2 tools', null);
await cmdMonitor('/monitor critic replies=600 reasoning=900', null);
await cmdMonitor('/monitor critic system="be brief"', null);
await cmdMonitor('/monitor critic system=@no-such-file', null);
await cmdMonitor('/monitor critic off', null);
await cmdMonitor('/monitor bridge:gemini ask', null);
await cmdMonitor('/monitor agent-9', null);
await cmdMonitor('/monitor', null);
await cmdMonitor('/monitor fusion', null);
console.log = log;
const words = lines.slice(worded).join('\n');
eq('/monitor on an agent', words.includes('critic: monitor on, auto rounds:2 tools'), true);
eq('sizes are listed', words.includes('critic: monitor on, auto rounds:2 tools replies=600 reasoning=900'), true);
eq('and kept', remembered('critic').values['monitor-reply-max'], '600');
eq('a prompt is set and kept', [words.includes('reasoning=900 own-prompt'), remembered('critic').values.system], [true, 'be brief']);
eq('a missing file is refused', words.includes('cannot read no-such-file'), true);
eq('and off', words.includes('critic: monitor off'), true);
eq('a model already open is that agent', words.includes('web: monitor on, ask'), true);
eq('an unknown id opens nothing', words.includes('no open agent agent-9'), true);
eq('a new model is opened monitoring', /fusion[^\n]*monitor on  show turn replies tools/.test(words), true);

exec(['rm', '-rf', dir]);
if(!failed) console.log('test-planner-remember: ok');
exit(failed ? 1 : 0);
