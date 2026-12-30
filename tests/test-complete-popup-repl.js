/* test-complete-popup-repl.js: Tab twice on an empty line opens the bounded box instead of printing the list;
   Tab moves, Enter takes, Esc closes. Headless: the Tui draws into a file. */
import { open } from 'std';
import { ChatREPL } from '../lib/tui/chat-repl.js';
import { Tui } from '../lib/tui/tui.js';
import { completeArgs } from '../lib/tui/complete-args.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-complete-popup-repl: ${what}`);
};

const path = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-cpr-${Date.now()}.out`;
const repl = new ChatREPL('m', () => {}, '/tmp', () => false, `${path}.hist`);
const tui = new Tui({ status: () => 'status', out: open(path, 'w'), mouse: false });
tui.start();
repl.tui = tui;

repl.handleKey('\t');
repl.handleKey('\t');
check('the box is open', repl.compOpen);
check('the overlay is bounded', tui.overlay.lines.length <= 12);

repl.handleKey('\t');
repl.handleKey('\x1b');
check('Esc closes it', !repl.compOpen && repl.cmd === '');

repl.handleKey('\t');
repl.handleKey('\t');
repl.handleKey('\r');
check('Enter takes the candidate', !repl.compOpen && repl.cmd.length > 0);

/* a typed fragment is replaced, by Tab alone and from the box */
repl.argCompleter = (cmd, args, word) => ['kilo/qwen3', 'groq/llama', 'kilo/glm', 'groq/glm'];
const type = text => {
  repl.cmd = text;
  repl.cursorPos = text.length;
  repl.lastFun = null;
};
type('/model qwe');
repl.handleKey('\t');
check(`one match replaces the fragment (${repl.cmd})`, repl.cmd === '/model kilo/qwen3 ');
type('/model lm');
repl.handleKey('\t');
check('several: the box', repl.compOpen && repl.cmd === '/model lm');
repl.handleKey('\r');
check(`taken from the box (${repl.cmd})`, repl.cmd === '/model kilo/glm ');

/* /model lists through the real Tab path, spaces around the comma included */
runtime.gatewayRef = null;
runtime.modelNamesCache = ['lightning', 'ultra'];
runtime.availability = { byModel: new Map([['ultra', { platforms: ['kilo'] }]]) };
repl.argCompleter = completeArgs;
for(const [text, want] of [
  ['/model pin lightning ,ul', '/model pin lightning ,ultra '],
  ['/model pin lightning, ul', '/model pin lightning, ultra '],
  ['/model skip lightning ,kilo/u', '/model skip lightning ,kilo/ultra '],
  ['/model lightning ,ul', '/model lightning ,ultra '],
  ['/model lightning, ul', '/model lightning, ultra '],
]) {
  type(text);
  repl.handleKey('\t');
  check(`${text} -> ${repl.cmd}`, repl.cmd === want);
}

/* a selector's +cap/-cap: for a word starting with + or -, the cap words with that sign */
for(const [word, has] of [
  ['/model pin +t', true], ['/model pin -t', true], ['/model skip +i', true], ['/model unskip -e', true],
  ['/model pin +zz', false], ['/model pin -zz', false], ['/model lightning +zz', false],
]) {
  const out = completeArgs('/model', word.split(' ').slice(1, -1), word.split(' ').at(-1));
  const ok = Array.isArray(out) && out.every(w => w.startsWith(word.split(' ').at(-1).slice(0, -1)));
  check(`caps for ${word}`, Array.isArray(out) && (has ? ok && out.length > 0 : out.length === 0));
}

/* a model list keeps what is before the comma: the last provider or model completes */
runtime.gatewayRef = null;
runtime.modelNamesCache = ['ultra', 'lightning'];
runtime.availability = { byModel: new Map([['ultra', { platforms: ['kilo', 'groq'] }]]) };
for(const [text, want] of [
  ['/model pin kilo/qwen*,groq/u', '/model pin kilo/qwen*,groq/ultra '],
  ['/model pin kilo/qwen*,kilo/u', '/model pin kilo/qwen*,kilo/ultra '],
]) {
  type(text);
  repl.handleKey('\t');
  check(`${text} -> ${repl.cmd}`, repl.cmd === want);
}
/* /view without a number: the box starts at the panel shown last */
repl.argCompleter = () => ['1', '2', '3'];
type('/view ');
repl.handleKey('\t');
repl.handleKey('\t');
check('the box starts at the last panel', repl.compOpen && tui.overlay.lines[0].includes(' 3/3 '));
repl.handleKey('\r');
check(`Enter takes it (${repl.cmd})`, repl.cmd === '/view 3 ');

/* /copy and /say ID take several panels */
for(const cmd of ['/copy ', '/say agent-1 ']) {
  repl.argCompleter = () => ['1', '2', '3', '4'];
  type(cmd);
  repl.handleKey('\t');
  repl.handleKey('\t');
  repl.handleKey('\x1b[1;2A');
  repl.handleKey('\x1b[1;2A');
  check(`${cmd}Shift-Up marks a range`, repl.compOpen && tui.overlay.lines[0].includes('3 marked'));
  repl.handleKey('\x1b[1;2B');
  check(`${cmd}Shift-Down shrinks it`, tui.overlay.lines[0].includes('2 marked'));
  repl.handleKey('\x1b[A');
  repl.handleKey('\x1b[A');
  repl.handleKey(' ');
  check(`${cmd}Space adds one`, tui.overlay.lines[0].includes('3 marked'));
  repl.handleKey('\x1b[2~');
  repl.handleKey('\x1b[2~');
  repl.handleKey('\r');
  check(`${cmd}Enter takes the marked (${repl.cmd})`, repl.cmd === `${cmd}1 3 4 `);
}
type('/view ');
repl.handleKey('\t');
repl.handleKey('\t');
repl.handleKey(' ');
check('/view takes one: Space closes the box and is typed', !repl.compOpen && repl.cmd === '/view  ');

console.log('test-complete-popup-repl: ok');
