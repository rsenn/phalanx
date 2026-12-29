/* test-keep-loaded: an agent's local model is loaded once opened, kept by every chat request and
   handed back by the last agent only */
import { exit } from 'std';
import * as os from 'quickjs:os';
import { keepLoaded } from '../lib/planner/keep-loaded.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`test-keep-loaded: ${what}`);
    exit(1);
  }
};
const tick = () => new Promise(res => os.setTimeout(res, 20));
const calls = [],
  notes = [];
const client = name => ({ host: 'h', port: 1, model: 'm', load: async () => calls.push(`${name} load`), release: async () => calls.push(`${name} release`) });
const ui = { note: t => notes.push(t), warn: t => notes.push(t) };

const a = keepLoaded(client('a'), ui),
  b = keepLoaded(client('b'), ui);

await tick();
a();
a();
await tick();
check(`the model is still held (${calls})`, calls.join() === 'a load,b load');
b();
await tick();
check(`the last holder releases (${calls})`, calls.join() === 'a load,b load,b release');
check(`loaded is reported (${notes})`, notes.length === 2 && /stays loaded/.test(notes[0]));

keepLoaded({ host: 'h', port: 1, model: 'web' }, ui)();
check('a client without load() is left alone', notes.length === 2);

keepLoaded({ ...client('c'), load: async () => Promise.reject(new Error('no such model')) }, ui);
await tick();
check(`a failed load is reported (${notes[2]})`, /did not load: no such model/.test(notes[2]));

console.log('test-keep-loaded: ok');
exit(0);
