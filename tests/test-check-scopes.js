/* test-check-scopes.js: check-scopes.cjs finds a name used outside its scope; lib/, repl.js and ctl.js are clean */
import { runCommand } from '../lib/run-command.js';
import { out as stdout, open } from 'std';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-check-scopes: ${what}`);
};
const node = files => runCommand(`node --expose-internals check-scopes.cjs ${files}`);

/* the shape of the statusPane crash: `rest` declared in a neighbour, used here */
const dir = `/mnt/data/tmp/phalanx-scopes-${Date.now()}`;
await runCommand(`mkdir -p ${dir}`);
const put = (name, text) => { const f = open(`${dir}/${name}`, 'w'); f.puts(text); f.close(); };
put('bad.js', 'function a(){ const [x, ...rest] = [1]; return rest; }\nfunction b(){ return rest; }\n');
put('good.js', 'import { q } from "x";\nlet n = 1;\nfunction a(p = n, { r, ...s } = {}){ for(const i of [q]) { try { n += i; } catch(e) { n = e; } } return [p, r, s, a, arguments]; }\nclass C { m(z){ return z + C.name; } }\nexport const o = { n, a, C };\n');

const bad = await node(`${dir}/bad.js`);
check('finds rest outside its function', bad.status !== 0 && /bad\.js:2: rest/.test(bad.output) && !/bad\.js:1:/.test(bad.output));
const good = await node(`${dir}/good.js`);
check('a clean file passes', good.status === 0);
await runCommand(`rm -rf ${dir}`);

const tree = await runCommand("node --expose-internals check-scopes.cjs repl.js ctl.js $(find lib tools -name '*.js')");
check(`the tree is clean:\n${tree.output}`, tree.status === 0);
console.log('ok test-check-scopes');
