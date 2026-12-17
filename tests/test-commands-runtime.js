/* test-commands-runtime.js: every name a command reads from `runtime` is in the expose() table of repl.js, and every
   command module imports runtime from lib/session/runtime.js (a name missing there is a ReferenceError-like undefined at
   the first use of the command, which smoke does not run) */
import * as std from 'std';
import * as os from 'os';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-commands-runtime: ${what}`);
    std.exit(1);
  }
};
const repl = std.loadFile('repl.js');
const table = /expose\(\{([\s\S]*?)\n  \}\);/.exec(repl)?.[1] ?? '';
const exposed = new Set([...table.matchAll(/(\w+): \[\(\) =>/g)].map(m => m[1]));
check('the expose table is found and not empty', exposed.size > 40);

const walk = d => os.readdir(d)[0].filter(x => x !== '.' && x !== '..').flatMap(x => {
  const p = `${d}/${x}`;
  return (os.stat(p)[0]?.mode & os.S_IFMT) === os.S_IFDIR ? walk(p) : p.endsWith('.js') ? [p] : [];
});
const list = walk('lib').filter(f => !f.endsWith('session/runtime.js') && /\bruntime\b/.test(std.loadFile(f)));
let n = 0;
for(const f of list) {
  const text = std.loadFile(f);
  const used = [...text.matchAll(/const \{([^}]*)\} = runtime;/g)].flatMap(m => m[1].split(',').map(s => s.trim()).filter(Boolean));
  const direct = [...text.matchAll(/(?<![/\w])runtime\.(?!js\b)(\w+)/g)].map(m => m[1]);
  if(used.length || direct.length) check(`${f} imports runtime`, /import \{ runtime \} from '(\.\.\/session|\.)\/runtime\.js';/.test(text));
  for(const name of [...used, ...direct]) {
    n++;
    check(`${f}: ${name} is exposed by repl.js`, exposed.has(name));
  }
}
check('some reads were checked', n > 100);
console.log(`test-commands-runtime: ok (${n} reads)`);
