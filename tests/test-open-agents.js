/* test-open-agents.js: spawn_agent with an open agent's id puts the task into
 * that agent's chat and returns its reply; the tool names the open agents */
import * as std from 'std';
import { exit } from 'std';
import { exec, getpid, kill, sleep } from 'quickjs:os';
import { withOpenAgents } from '../lib/agent/open-agents.js';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  print(`FAIL test-open-agents: ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};

const tools = [
  { name: 'spawn_agent', description: 'Spawns.' },
  { name: 'grep', description: 'Searches.' },
];
eq('none open, unchanged', withOpenAgents(tools, new Map()) === tools && withOpenAgents(tools) === tools, true);
const named = withOpenAgents(tools, new Map([['agent-1', { model: 'bridge:gemini' }]]));
eq('the agent is named', named[0].description.includes('Open agents: agent-1 (bridge:gemini).'), true);
eq('only spawn_agent changes', named[1] === tools[1] && tools[0].description === 'Spawns.', true);

const dir = 'tests/.tmp-open-agents',
  port = 20000 + (getpid() % 20000),
  log = `${dir}/requests.log`;
const put = (path, text) => {
  const f = std.open(path, 'w');
  f.puts(text);
  f.close();
};
const ask = task => [{ name: 'spawn_agent', args: { task, model: 'agent-1' } }];

exec(['rm', '-rf', dir]);
exec(['mkdir', '-p', `${dir}/project`, `${dir}/cache`, `${dir}/config`]);
/* the worker asks twice in the same words, then an agent that is not open */
put(`${dir}/scenario.json`, JSON.stringify({ planner: ['BANANA', 'CHERRY'], worker: [[ask('name a fruit'), ask('name a fruit'), [{ name: 'spawn_agent', args: { task: 'x', model: 'agent-7' } }], 'told']] }));

const mock = exec(['qjsm', 'tests/e2e/planner-mock.js', `${dir}/scenario.json`, log, String(port)], { block: false });
sleep(1000);

put(`${dir}/input`, '/agent deepseek mode=auto\nTASK ask the agent\n');
exec([
  'sh',
  '-c',
  `env XDG_CONFIG_HOME=${dir}/config XDG_CACHE_HOME=${dir}/cache OPENAI_API_KEY=mock OPENAI_API_URL=http://127.0.0.1:${port}/v1 timeout 90 qjsm repl.js --provider openai --model worker --root ${dir}/project --yes --no-stream --no-tui --no-auto-proxy --no-takeover <${dir}/input >${dir}/out.txt 2>&1`,
]);
kill(mock, 9);

const requests = (std.loadFile(log) ?? '')
  .split('\n')
  .filter(Boolean)
  .map(l => JSON.parse(l));
const agent = requests.filter(r => r.model === 'deepseek'),
  results = requests.filter(r => r.model === 'worker' && r.role === 'tool').map(r => r.text);

eq('the task went as it is', agent.map(r => r.text), ['name a fruit', 'name a fruit']);
eq('into one chat that goes on', agent[1]?.messages - agent[0]?.messages, 2);
eq('the replies are the results', results.slice(0, 2), ['BANANA', 'CHERRY']);
eq('an unknown id is said', /no open agent agent-7/.test(results[2] ?? ''), true);

if(failed) print(std.loadFile(`${dir}/out.txt`));
exec(['rm', '-rf', dir]);
if(!failed) print('test-open-agents: ok');
exit(failed ? 1 : 0);
