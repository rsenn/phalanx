/* test-send-to.js: to=ID - the word is taken from the line, an unknown id stops before the work */
import { takeTo, readForm, writeForm, keptLine } from '../lib/form/index.js';
import { sendResult, reachesMain, targetsOf, takesTo, shows, captured, framed, fenceType } from '../lib/commands/send-to.js';
import { isTurn, runLineNow } from '../lib/commands/run-line.js';
import { eventsText } from '../lib/events.js';
import { isInstant } from '../lib/tui/instant-commands.js';

const check = (ok, what) => {
  if(!ok) throw new Error(`test-send-to: ${what}`);
};
const taken = line => JSON.stringify(Object.values(takeTo(line)));

check(taken('/brief recon to=agent-1') === '["/brief recon","agent-1"]', 'trailing word');
check(taken('/report to=a 3') === '["/report 3","a"]', 'word in the middle');
check(taken('/handoff keep "to=x" msg:to=y') === '["/handoff keep \\"to=x\\" msg:to=y",null]', 'quoted and msg: stay');
check(taken('/handoff don\'t drop it to=a') === '["/handoff don\'t drop it","a"]', 'apostrophe');

check(Object.keys(readForm('/brief recon to=a').faults).length === 0, 'brief form faults');
check(readForm('/handoff to=a size=6k keep this').values.text === 'keep this', 'handoff tail');
check(writeForm('/handoff to=a keep', 'size', '6000') === '/handoff to=a size=6000 keep', 'write keeps to=');
check(!keptLine('/brief recon to=a').includes('to='), 'to= is not remembered');

check(isTurn('/report to=agent-1') && !isTurn('/report 3'), 'isTurn');

const printed = [];
const log = console.log;
let made = 0;
console.log = s => printed.push(String(s));
await sendResult('nobody', null, async () => (made++, 'text'));
console.log = log;

check(made === 0 && printed.join('').replace(/\x1b\[[0-9;]*m/g, '').includes('no agent nobody'), 'unknown id runs nothing');
check(taken('/report to=@') === '["/report","@"]' && taken('/report to=*') === '["/report","*"]', '@ and * are targets');
check(targetsOf('main').join() === 'main' && targetsOf('@').join() === 'main', 'main and @');
check(targetsOf('*', () => ['a', 'b']).join() === 'main,a,b', '* is main and every agent');
check(targetsOf('a').join() === 'a', 'one agent');
check(reachesMain('*') && reachesMain('@') && !reachesMain('agent-1'), 'reachesMain');
check(isTurn('/report to=*'), 'to=* is a turn');

const got = [];
const how = {
  say: async (id, text, client, o) => got.push(`${id}:${text}:${o.brief}`),
  ask: async (text, client, o) => got.push(`main:${text}:${o.brief}`),
  agents: () => ['a', 'b'],
};

made = 0;
await sendResult('*', null, async () => (made++, 't'), { ...how, cmd: 'brief' });
const t = framed('brief', 't');
check(made === 1 && got.join() === `main:${t}:true,a:${t}:true,b:${t}:true`, `* sends once made text to all, got ${got}`);

got.length = 0;
await sendResult('@', null, async () => 'u', how);
check(got.join() === `main:${framed('', 'u')}:false`, '@ sends to main only');
for(const l of ['/brief show', '/diff', '/status', '/run git log -3', '/agent list', '/context tools', '/system']) check(takesTo(l), `takes to=: ${l}`);
for(const l of ['/clear', '/agent say a fix it', '/planner m goal', '/system be brief', '/js 1', '/runx']) check(!takesTo(l), `takes no to=: ${l}`);
check(shows('/diff') && !shows('/report'), 'report returns its own text');
check(isTurn('/diff to=@') && !isTurn('/diff') && !isTurn('/clear to=@'), 'a shown output sent is a turn');
check(isInstant('/brief show') && !isInstant('/brief show to=@'), 'with to= it waits its turn');

const shown = [];
const real = console.log;
console.log = s => shown.push(s);
const text = await captured(async () => console.log('\x1b[1mtwo\x1b[0m words'));
console.log = real;
check(text === 'two words' && shown.length === 1, `captured takes and still shows, got ${JSON.stringify(text)}`);

got.length = 0;
got.length = 0;
await sendResult('@', null, async () => 'v', { ...how, cmd: 'show', line: '/diff to=@' });
check(got.join() === `main:${framed('/diff to=@', 'v')}:true`, 'shown output is background');
const head = 'Output of a harness command the user ran: /x\n\n';
const diff = 'diff --git a/x b/x\n@@ -1 +1 @@\n- a\n+ b';
const md = '# Title\n\n- `a` one\n- **two**';

check(framed('/x', 'two plain words') === `${head}two plain words`, 'plain text has no fence');
check(fenceType('{"a": 1}') === 'json' && fenceType(diff) === 'diff' && fenceType(md) === 'markdown', 'json, diff, markdown');
check(fenceType("const a = 1;\nconst b = () => {\n};") === 'js', 'a language');
check(framed('/x', diff) === `${head}\`\`\`diff\n${diff}\n\`\`\``, 'fenced with its type');
check(framed('/x', `${md}\n\n\`\`\`js\na\n\`\`\``).includes('\n````markdown\n'), 'a longer fence around fences');
console.log = s => {};
const uptime = await captured(() => runLineNow('/uptime'));
console.log = real;
check(/^\S+ up .*pid \d+$/.test(uptime), `a real command is captured, got ${JSON.stringify(uptime)}`);
const events = eventsText({ filter: 'send', n: 50 }).replace(/\x1b\[[0-9;]*m/g, '');
check(events.includes('sent to main') && events.includes('sent to b'), `a send is an event, got ${events}`);
console.log('test-send-to: ok');
