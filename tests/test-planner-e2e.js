/* test-planner-e2e.js: a plan spec becomes a script that moves a fixture and keeps its output:
 * one top-level variable lifted to an argument, one shared state sent to its own file, one local helper copied */
import * as std from 'std';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-planner-e2e: ${what}`);
    std.exit(1);
  }
};
const sh = cmd => {
  const p = std.popen(cmd, 'r');
  const out = p.readAsString();
  p.close();
  return out;
};
const read = f => std.loadFile(f) ?? '';

const dir = 'tests/.tmp-planner';
sh(`rm -rf '${dir}'; mkdir -p '${dir}/lib'`);
const put = (name, text) => {
  const f = std.open(`${dir}/${name}`, 'w');
  f.puts(text);
  f.close();
};

put('src.js', `let counter = 0;
const cfg = { step: 2 };
const label = "n=";
function host() {
  const help = v => v * 2;
  function inner(a) {
    return help(a) + 1;
  }
  return inner(5);
}
function bump(n) {
  counter = counter + n * cfg.step;
  return counter;
}
function reset() {
  counter = 0;
}
function show() {
  return label + counter;
}
console.log(host());
console.log(show());
bump(3);
console.log(show());
reset();
console.log(show());
`);
const expected = sh(`bun ${dir}/src.js`);
check('the fixture runs', expected === '11\\nn=0\\nn=6\\nn=0\\n'.replace(/\\n/g, '\n'));

const spec = {
  source: `${dir}/src.js`,
  steps: [
    { names: ['inner'], dest: `${dir}/lib/inner.js` },
    { names: ['bump'], dest: `${dir}/lib/bump.js` },
    { names: ['show'], dest: `${dir}/lib/show.js` },
  ],
  decls: { counter: { mode: 'move', dest: `${dir}/lib/counter.js` }, cfg: { mode: 'arg' } },
};
put('spec.json', JSON.stringify(spec));
const plan = sh(`bun tools/extract-js.js ${dir}/src.js --no-semantic --no-color --plan-spec=${dir}/spec.json --plan-out=${dir}/plan.sh --allow-dirty 2>&1`);
check('the spec resolves without errors', !/ERROR/.test(plan) && /wrote migration script/.test(plan));
const report = plan.slice(plan.indexOf('Plan from'));
check('the shared state gets its own step before its first user', /state\s+counter/.test(report) && report.indexOf('counter') < report.indexOf('function bump'));
check('the lifted variable is a parameter of its user', /arg bump: cfg/.test(report));

const run = sh(`sh ${dir}/plan.sh 2>&1`);
check('the script ran', /Migration complete: 4\/4/.test(run));
check('the script ends with one result line', /MIGRATION-RESULT: ok 4\/4\s*$/.test(run));
check('the spec is kept in the state dir', std.loadFile(`${dir}/.migration-state/plan-spec.json`) !== null);
const src = read(`${dir}/src.js`);
check('the helper was copied with the function', /const help = v => v \* 2/.test(read(`${dir}/lib/inner.js`)));
check('the state file has the variable and its setter', /export let counter/.test(read(`${dir}/lib/counter.js`)) && /export function setCounter/.test(read(`${dir}/lib/counter.js`)));
check('writes in the source became setter calls', /setCounter\(0\)/.test(src));
check('the lifted variable stays in the source and is passed', /const cfg/.test(src) && /bump\(3, cfg\)/.test(src));
check('the function got the parameter', /function bump\(n, cfg\)/.test(read(`${dir}/lib/bump.js`)));
check('the program prints the same after the whole plan', sh(`bun ${dir}/src.js`) === expected);

/* a state file of another plan (no PLAN_ID: an earlier run) must stop the script, not skip its steps */
sh(`sed -i '/^PLAN_ID=/d' '${dir}/.migration-state/state.env'`);
check('a state file of another plan is refused', /belongs to another plan/.test(sh(`sh ${dir}/plan.sh 2>&1`)));

sh(`rm -rf '${dir}'`);
console.log('ok test-planner-e2e');
