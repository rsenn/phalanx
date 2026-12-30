/* test-planner-reopen.js: the agents open when a session is left are open again in the next process, with their
 * monitor setting; a closed one and a replaced holder are not. An API planner goes on with its conversation,
 * until it is closed */
import * as std from 'std';
import { exit, setenv } from 'std';
import { exec, getpid, kill, sleep } from 'quickjs:os';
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

/* three runs of phalanx against the scripted planner: each sends what the
 * earlier ones said; a close forgets it */
const put = (path, text) => {
  const f = std.open(path, 'w');
  f.puts(text);
  f.close();
};
const port = 20000 + (getpid() % 20000),
  work = `${dir}/api`,
  log = `${work}/requests.log`;

exec(['mkdir', '-p', `${work}/project`, `${work}/cache`, `${work}/config`]);
put(`${work}/scenario.json`, JSON.stringify({ planner: [{ done: 'one' }, { done: 'two' }, { done: 'three' }], worker: [] }));

const mock = exec(['qjsm', 'tests/e2e/planner-mock.js', `${work}/scenario.json`, log, String(port)], { block: false });
sleep(1000);

const phalanx = input => {
  put(`${work}/input`, input);
  exec([
    'sh',
    '-c',
    `env XDG_CONFIG_HOME=${work}/config XDG_CACHE_HOME=${work}/cache OPENAI_API_KEY=mock OPENAI_API_URL=http://127.0.0.1:${port}/v1 timeout 90 qjsm repl.js --provider openai --model worker --root ${work}/project --yes --no-stream --no-tui --no-auto-proxy --no-takeover <${work}/input >>${work}/out.txt 2>&1`,
  ]);
};
const sent = () =>
  (std.loadFile(log) ?? '')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l))
    .filter(r => r.model === 'deepseek')
    .map(r => r.messages);

phalanx('/agent deepseek mode=auto\n/agent say agent-1 remember PAPAYA\n');
phalanx('/agent say agent-1 which word\n');
phalanx('/agent say agent-1 once more\n/agent close agent-1\n');
/* "stop asking", answered once, holds in the next run */
phalanx('/agent deepseek\n/agent say agent-1 first\n2\n');
const asked = () => (std.loadFile(`${work}/out.txt`) ?? '').split('Send this to the planner?').length - 1,
  once = asked(),
  count = sent().length;
phalanx('/agent say agent-1 second\n/agent close agent-1\n');
put(`${work}/scenario.json`, '');
eq('asked in the first run', once > 0, true);
eq('not asked again', asked(), once);
eq('and the message went out', sent().length > count, true);
const [a, b, c] = sent();
eq('the second run sends the first exchange too', b, a + 2);
eq('and the third both', c, a + 4);
eq('a close forgets it', exec(['sh', '-c', `ls ${work}/cache/*/sessions/*/planner-agent-1.json 2>/dev/null`]), 2);

kill(mock, 9);
if(failed) print(std.loadFile(`${work}/out.txt`));
exec(['rm', '-rf', dir]);
if(!failed) print('test-planner-reopen: ok');
exit(failed ? 1 : 0);
