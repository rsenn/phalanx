/* test-shared-spinner.js: concurrent requests share one spinner */
import { watchNet } from '../lib/tui/session-ui.js';
import { runtime } from '../lib/session/runtime.js';
import { phase } from '../lib/session/state.js';
import { shareSpinner } from '../lib/tui/shared-spinner.js';
import { SPINNER_FRAMES } from '../lib/session/state.js';
import { stringWidth } from 'terminal';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-shared-spinner: ${what}`);
};

let made = 0;
let stopped = 0;
const start = shareSpinner(() => {
  made++;
  return () => stopped++;
});

const a = start();
check('first starts one', made === 1 && stopped === 0);
const b = start();
const c = start();
check('later ones do not start another', made === 1);
a();
check('still running while one is left', stopped === 0);
a();
check('stopping twice counts once', stopped === 0);
b();
check('two of three stopped: still running', stopped === 0);
c();
check('the last stop stops it', stopped === 1);
c();
check('and only once', stopped === 1);

const d = start();
check('a new one after that starts again', made === 2);
d();
check('and stops', stopped === 2);

/* the first label is the one the spinner is made with */
const labels = [];
const s2 = shareSpinner(l => (labels.push(l), () => {}));
const x = s2('one');
const y = s2('two');
check('first label wins', labels.join() === 'one');
x();
y();

/* six different sextants, each one column, so the line does not jitter */
check('six frames', new Set(SPINNER_FRAMES).size === 6);
check(
  'sextants of one column',
  SPINNER_FRAMES.every(f => f.codePointAt(0) >= 0x1fb00 && f.codePointAt(0) <= 0x1fb3b && stringWidth(f) === 1),
);

/* a background probe (exploration, standby) starts no spinner; a command's own request does, until it is idle */
let said = '';
Object.assign(runtime, { tui: { active: true, setActivity: t => (said = t), drawStatus: () => {}, drawPane: () => {} }, split: { mode: null } });

for(const label of ['explore', 'standby']) {
  const client = { onPhase: null };
  watchNet(client, label);
  client.onPhase('waiting', {});
  check(`${label}: no spinner, no phase`, said === '' && phase.name === 'idle');
}

const client = { onPhase: null };
const meta = {};
watchNet(client, 'brief');
client.onPhase('waiting', meta);
check('brief: spinner while it waits', said !== '' && phase.name === 'waiting');
client.onPhase('idle', meta);
check('brief: gone when done', said === '' && phase.name === 'idle');

console.log('test-shared-spinner: ok');
