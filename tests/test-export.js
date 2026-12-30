/* test-export.js: /export - prints the transcript without a dialog; a dismissed dialog writes nothing */
import { cmdExport, cmdHandoff } from '../lib/commands/session.js';
import { runtime } from '../lib/session/runtime.js';
import { readdir, getcwd, remove } from 'quickjs:os';
import { loadFile } from 'std';

runtime.agent = { messages: [{ role: 'user', content: 'first question' }, { role: 'assistant', content: 'the answer' }], baseMessageCount: 0 };
runtime.opts = { name: 'test-export' };

let asked = 0,
  answer = -1;
runtime.repl = { choose: async () => (asked++, answer) };

const printed = [];
const log = console.log;
console.log = s => printed.push(String(s));

const files = () => readdir(getcwd()[0])[0].filter(f => f.endsWith('-test-export.txt')).length;
const before = files();

await cmdExport('/export -');
const whole = printed.join('\n');
printed.length = 0;
await cmdExport('/export - msg:1');
const picked = printed.join('\n');
const askedForPrint = asked;
const sent = await cmdExport('/export', true);
const askedForSend = asked - askedForPrint;
await cmdExport('/export');
const target = `/tmp/test-export-${Date.now()}.md`;
await cmdExport(`/export ${target}`);
const saved = loadFile(target) ?? '';
await cmdExport(`/export "${target}" msg:1`);
const savedOne = loadFile(target) ?? '';
remove(target);

console.log = log;

const check = (ok, what) => {
  if(!ok) throw new Error(`test-export: ${what}`);
};
check(askedForPrint === 0, '/export - asked');
check(askedForSend === 0 && sent.includes('first question'), '/export to=ID asked or returned nothing');
check(whole.includes('first question') && whole.includes('the answer'), `whole transcript: ${whole}`);
check(picked.includes('the answer') && !picked.includes('first question'), `msg:1: ${picked}`);
check(asked === 1 && files() === before, 'a dismissed dialog wrote a file');
check(saved.includes('first question') && saved.includes('the answer'), `FILE: ${saved}`);
check(savedOne.includes('the answer') && !savedOne.includes('first question'), `FILE msg:1: ${savedOne}`);
check(asked === 1, 'FILE asked');
/* /export tools and /handoff for=planner */
runtime.agent = {
  baseMessageCount: 0,
  messages: [
    { role: 'user', content: 'go' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'run_command', args: { command: 'grep -n foo lib/a.js' } }, { id: 'b', name: 'read_file', args: { path: 'x.js' } }] },
    { role: 'tool', name: 'run_command', toolCallId: 'a', content: '3: foo' },
    { role: 'tool', name: 'read_file', toolCallId: 'b', content: 'body of x' },
  ],
};
console.log = s => printed.push(String(s));
const take = async line => (printed.length = 0, await cmdExport(line), printed.join('\n'));
const all = await take('/export tools -');
const last = await take('/export tools 1 -');
const wire = JSON.parse(await take('/export tools as=openai -'));

runtime.opts = { name: 'test-export', root: getcwd()[0], model: 'no-such-model' };
printed.length = 0;
await cmdHandoff('/handoff for=planner out=- make the tests pass');
const handoff = printed.join('\n');
console.log = log;

const checkTools = (ok, what) => {
  if(!ok) throw new Error(`test-export: ${what}`);
};
checkTools(all === '=== run_command grep -n foo lib/a.js ===\n3: foo\n\n=== read_file x.js ===\nbody of x', `tools: ${all}`);
checkTools(last === '=== read_file x.js ===\nbody of x', `tools 1: ${last}`);
checkTools(wire.length === 4 && wire[1].tool_call_id === 'a' && wire[0].tool_calls[0].function.name === 'run_command', 'tools as=openai');
checkTools(handoff.includes('make the tests pass') && handoff.includes('## Project') && handoff.includes('lib/') && handoff.includes('Start with recon'), `handoff: ${handoff.slice(0, 600)}`);
console.log('ok test-export');
