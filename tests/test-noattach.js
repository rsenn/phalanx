/* test-noattach.js: /noattach [on|off] flips opts.noAttach; the command is routed (lib/commands/view.js, index.js) */
import { cmdNoattach } from '../lib/commands/view.js';
import { runtime } from '../lib/session/runtime.js';
import { HELP_TEXT } from '../lib/commands/help-text.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-noattach: ${what}`);
};

runtime.opts = {};
const log = console.log;
console.log = () => {};
await cmdNoattach('/noattach');
const a = runtime.opts.noAttach;
await cmdNoattach('/noattach');
const b = runtime.opts.noAttach;
await cmdNoattach('/noattach on');
const c = runtime.opts.noAttach;
await cmdNoattach('/noattach off');
const d = runtime.opts.noAttach;
console.log = log;

check('toggle on', a === true);
check('toggle off', b === false);
check('on', c === true);
check('off', d === false);
check('in /help', /\/noattach/.test(HELP_TEXT));
console.log('ok test-noattach');
