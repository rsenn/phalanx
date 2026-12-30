/* test-export.js: /export - prints the transcript without a dialog; a dismissed dialog writes nothing */
import { cmdExport } from '../lib/commands/session.js';
import { runtime } from '../lib/session/runtime.js';
import { readdir, getcwd } from 'quickjs:os';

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
await cmdExport('/export');

console.log = log;

const check = (ok, what) => {
  if(!ok) throw new Error(`test-export: ${what}`);
};
check(askedForPrint === 0, '/export - asked');
check(whole.includes('first question') && whole.includes('the answer'), `whole transcript: ${whole}`);
check(picked.includes('the answer') && !picked.includes('first question'), `msg:1: ${picked}`);
check(asked === 1 && files() === before, 'a dismissed dialog wrote a file');
console.log('ok test-export');
