/* test-restart-note.js: /restart shows its note at once, not when the check before the restart is over: a
   restart that works never returns, so captured output would never be seen */
import { out as stdout, exit } from 'std';
import { reportLine } from '../lib/tui/session-ui.js';
import { stripAnsi } from 'terminal';
import { runtime } from '../lib/session/runtime.js';
import { setRestartHook } from '../lib/session/restart.js';
import { harness } from '../lib/agent/state.js';
import { setTimeout } from 'quickjs:os';

runtime.opts = {};
harness.target = '.';
runtime.tui = { active: true, width: 80, rows: 30, write() {} };

/* the check is still running: the hook does not return */
let asked = false;
setRestartHook(() => ((asked = true), new Promise(() => {})));

const puts = stdout.puts;
let text = '';
stdout.puts = s => ((text += s), true);
reportLine('/restart');
await new Promise(r => setTimeout(r, 20));
stdout.puts = puts;
text = stripAnsi(text);

const check = (what, ok) => {
  if(!ok) {
    console.log(`test-restart-note: ${what}: ${JSON.stringify(text)}`);
    exit(1);
  }
};

check('the restart was asked for', asked);
check('the note is out while the check runs', text.includes('restarting with the current session state'));
check('it names the check', text.includes('smoke.sh'));
console.log('ok test-restart-note');
exit(0);
