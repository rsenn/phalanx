/* test-panel-type.js: look.js panel({ type }) draws what the type's mode says (needs a tty: look.js only colours on one,
   run as `script -qec "qjsm tests/test-panel-type.js" /dev/null`) */
import { exit } from 'std';
import { piped } from '../lib/ansi.js';
import { panel } from '../lib/look.js';
import { getPanelMode, loadTheme, setPanelMode } from '../lib/palette.js';

if(piped) {
  console.log('test-panel-type: SKIP, stdout is not a tty (run under script -qec)');
  exit(0);
}

const check = (what, ok) => {
  if(!ok) throw new Error(`test-panel-type: ${what}`);
};
const strip = s => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const drawn = (type, opts = {}) => panel('title', 'body text', 40, { type, ...opts });
const hasBox = s => /[╭╰│]/.test(strip(s));
const hasBg = s => /\x1b\[[0-9;]*48;2;/.test(s);

loadTheme({});

setPanelMode('info', 'border');
let out = drawn('info');
check('border mode draws a box', strip(out).includes('╭') && strip(out).includes('╰'));
check('border mode has no background', !hasBg(out));

setPanelMode('info', 'fill');
out = drawn('info');
check('fill mode draws no box', !hasBox(out));
check('fill mode paints a background', hasBg(out));

setPanelMode('info', 'both');
out = drawn('info');
check('both mode draws a box on a background', hasBox(out) && hasBg(out));

setPanelMode('info', 'border');
check('an explicit background wins over the type', hasBg(drawn('info', { background: '#336699' })));
check('an explicit kind wins over the type', !hasBox(drawn('info', { kind: 'plain', background: '#336699' })));
check('an explicit border wins over the type', hasBox(drawn('info', { border: '#336699' })));

/* an unknown type: panelStyle() gives {}, so widgets.panel uses its own defaults; it must not throw and must look like the info look (a bordered box) */
out = drawn('no-such-type');
check('an unknown type draws a box, as info does', hasBox(out) && strip(out).includes('body text'));
check('no type at all is the info look', strip(drawn(undefined)) === strip(drawn('info')));

/* a TAB is padded to its stop, so every row of the box is as wide as the others */
const rows = strip(panel('title', '-\tindented line\nplain', 60)).split('\n');
check('TABs keep the right border in line', !rows.join('').includes('\t') && new Set(rows.map(l => [...l].length)).size === 1);

loadTheme({});
check('the default mode is back', getPanelMode('info') === 'border');
console.log('test-panel-type: ok');
