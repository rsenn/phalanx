/* test-send-to.js: to=ID - the word is taken from the line, an unknown id stops before the work */
import { takeTo, readForm, writeForm, keptLine } from '../lib/commands/form-line.js';
import { sendResult } from '../lib/commands/send-to.js';
import { isTurn } from '../lib/commands/run-line.js';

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
console.log('test-send-to: ok');
