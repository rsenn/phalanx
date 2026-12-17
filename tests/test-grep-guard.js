/* test-grep-guard.js: which recursive greps get a time limit and a line cap */
import { guardGrep } from '../lib/agent/grep-guard.js';
import { executeTool } from '../lib/agent/tool-requests.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-grep-guard: ${what}`); process.exit(1); }
};

check('plain -rn', guardGrep('grep -rn foo .')?.command === 'timeout 15 grep -rn foo . | head -200');
check('-R and --recursive', !!guardGrep('grep -R foo lib') && !!guardGrep('grep --recursive foo lib'));
check('-ri combined', !!guardGrep('grep -nri foo .'));
for(const c of ['grep -rn foo . --include=*.js', 'grep -rn -m 3 foo .', 'grep -rl foo .', 'grep -rn foo . | head', 'grep -rn foo . && ls', 'grep foo file.c', 'ls -r', 'grep -rn foo . > out', 'cat a | grep -r x', 'grep -rn --exclude-dir=node_modules foo .'])
  check(`left alone: ${c}`, guardGrep(c) === null);

/* through run_command: output has the note and still finds the match */
const out = await executeTool('run_command', { command: 'grep -rn guardGrep lib/agent/grep-guard.js' }, '.', null, null, null, null, {});
check('executes with the note', /guardGrep/.test(out) && /recursive grep limited/.test(out));
const plain = await executeTool('run_command', { command: 'grep -n guardGrep lib/agent/grep-guard.js' }, '.', null, null, null, null, {});
check('plain grep untouched', !/recursive grep limited/.test(plain));
console.log('ok test-grep-guard');
