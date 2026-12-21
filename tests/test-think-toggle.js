/* test-think-toggle.js: /think and /set think MODE set opts.think and save the session */
import { runtime } from '../lib/session/runtime.js';
import { cmdThink } from '../lib/commands/view.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-think-toggle: ${what}`);
};
const plain = s => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

let saved = 0;
const out = [];
const log = console.log;
console.log = (...a) => out.push(plain(a.join(' ')));
const run = async p => { out.length = 0; await cmdThink(p); return out.join('\n'); };

runtime.opts = { think: 'detect' };
runtime.client = { think: 'detect' };
runtime.saveSession = () => { saved++; };

const main = async () => {
  try {
    for(const [arg, want] of [['on', true], ['true', true], ['off', false], ['false', false], ['detect', 'detect'], ['auto', 'auto'], ['low', 'low'], ['medium', 'medium'], ['high', 'high']]) {
      await run(`/think ${arg}`);
      check(`${arg} -> ${want}`, runtime.opts.think === want && runtime.client.think === want);
    }
    runtime.opts.think = 'low';
    const bad = await run('/think bogus');
    check('invalid prints error', bad.includes('error'));
    check('invalid leaves opts.think', runtime.opts.think === 'low');
    check('invalid does not save', saved === 9);
    runtime.opts.think = false;
    check('no arg prints current', (await run('/think')).includes('think: false'));
    saved = 0;
    await run('/think off');
    check('/think off sets false', runtime.opts.think === false);
    check('/think off saves once', saved === 1);
    runtime.opts.think = 'high';
    await run('/set think off');
    check('/set think off sets false', runtime.opts.think === false);
    check('/set think off saves once', saved === 2);
    runtime.client = {};
    await run('/think on');
    check('client without think untouched', runtime.opts.think === true && runtime.client.think === undefined);
  } finally {
    console.log = log;
  }
};
main().then(() => console.log('test-think-toggle: ok'), e => { console.log(e.message); process.exit(1); });
