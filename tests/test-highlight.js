/* the shell and C line painters: colours by token, characters unchanged */
import * as os from 'os';
import { exit } from 'std';
import { isShell, shPainter } from '../lib/tui/highlight-sh.js';
import { toolCallLine } from '../lib/look.js';
import { isC } from '../lib/tui/highlight-c.js';

let failed = 0;
const check = (name, ok) => ok || (failed++, console.log(`FAIL ${name}`));
const plain = s => s.replace(/\x1b\[[\d;]*m/g, '');
/* '31:if|33:x' of the coloured spans */
const spans = s => [...s.matchAll(/\x1b\[1;(\d+)m(.*?)\x1b\[22;39m/g)].map(m => `${m[1]}:${m[2]}`).join('|');
const one = (line, want) => {
  const out = shPainter()(line);
  check(`${line}: unchanged`, plain(out) === line);
  check(`${line}: ${spans(out)}`, spans(out) === want);
};

one('if [ -e "$1" ]; then', '31:if|36:[|36:-|33:e|36:"$1"|36:];|31:then');
one('local dir=`dirname "$1"` && ls 2>x', '33:local|33:dir|36:=|35:`dirname "$1"`|36:&&|33:ls|34:2|36:>|33:x');
one('echo ${#a} $# a#b # it\'s', "33:echo|33:${#a}|33:$#|33:a|36:#|33:b|32:# it's");
one('add-cond-include() {', '33:add-cond-include|36:()|36:{');
one('echo \\" done', '33:echo|36:\\"|31:done');

const run = lines => lines.map(shPainter());
const q = run(['x="a', 'b # c', 'd" y']);
check('an open string runs on', spans(q[1]) === '36:b # c' && spans(q[2]) === '36:d"|33:y');
const h = run(["cat <<'END' >f", "don't", 'END', 'fi']);
check('a here-document is a string up to its word', spans(h[1]) === "36:don't" && spans(h[2]) === '33:END' && spans(h[3]) === '31:fi');
check('<< in a string or <<< opens none', spans(run(['echo "<<X" <<<y', 'fi'])[1]) === '31:fi');
check('fence words', isShell('bash') && isShell('sh') && !isShell('js') && !isC('sh'));

/* in a tool call's arguments the colours are paler 24-bit ones */
const call = toolCallLine('run_command', { command: 'if x; then ls; fi' }, 80);
check('argument text is unchanged', plain(call).includes('command="if x; then ls; fi"'));
check('arguments are muted 24-bit', !os.isatty(1) || call.includes('38;2;181;99;106m') && !/\x1b\[1;3\dm/.test(call));

console.log(failed ? `test-highlight: ${failed} failed` : 'test-highlight: ok');
exit(failed ? 1 : 0);
