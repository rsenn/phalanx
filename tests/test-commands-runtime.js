/* every runtime name lib/ reads is assigned somewhere, and a file that reads it imports runtime */
import * as std from 'std';
import * as os from 'quickjs:os';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-commands-runtime: ${what}`);
    std.exit(1);
  }
};
const walk = d => os.readdir(d)[0].filter(x => x !== '.' && x !== '..').flatMap(x => {
  const p = `${d}/${x}`;
  return (os.stat(p)[0]?.mode & os.S_IFMT) === os.S_IFDIR ? walk(p) : p.endsWith('.js') ? [p] : [];
});
const files = [...walk('lib'), 'repl.js'].filter(f => !f.endsWith('session/runtime.js'));
const reads = new Map();
const assigned = new Set();
let n = 0;
for(const f of files) {
  const text = std.loadFile(f);
  const used = [...text.matchAll(/const \{([^}]*)\} = runtime;/g)].flatMap(m => m[1].split(',').map(s => s.trim().split(':')[0].trim()).filter(Boolean));
  const direct = [...text.matchAll(/(?<![/\w])runtime\.(?!js\b)(\w+)/g)].map(m => m[1]);
  if(used.length || direct.length) check(`${f} imports runtime`, /import \{ runtime \} from '[^']*runtime\.js';/.test(text));
  for(const name of [...used, ...direct]) { n++; if(!reads.has(name)) reads.set(name, f); }
  for(const m of text.matchAll(/(?<![/\w])runtime\.(\w+)\s*(?:=(?!=)|\+\+|--|\+=|-=)/g)) assigned.add(m[1]);
  for(const m of text.matchAll(/\(runtime\.(\w+) =/g)) assigned.add(m[1]);
}
for(const [name, f] of reads) check(`${f}: runtime.${name} is never assigned`, assigned.has(name));
check('some reads were checked', n > 100);
console.log(`test-commands-runtime: ok (${n} reads)`);
