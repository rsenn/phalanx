/* the real phalanx against a scripted planner and worker, on a throwaway
 * project (tests/e2e/). needs git and a free local port; about a minute
 */
import { exec } from 'os';
import { exit, loadFile, popen } from 'std';

const here = import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '') || './';
let failed = 0;

const ok = (name, cond) => {
  if(cond) return;
  failed++;
  console.log(`FAIL ${name}`);
};

function scenario(file, options = 'mode=auto', more = '') {
  const p = popen(`ANSWERS='${more}' '${here}e2e/planner-run.sh' '${here}e2e/${file}' '' '${options}'`, 'r');
  const work = p.readAsString().trim().split('\n').pop();
  p.close();
  /* a profiling build may leave gmon.out in the project; keep it out of git status */
  popen(`printf 'gmon.out\n' >> '${work}/project/.git/info/exclude'`, 'r').close();

  return {
    work,
    out: (loadFile(`${work}/out.txt`) ?? '').replace(/\x1b\[[0-9;]*m/g, ''),
    requests: loadFile(`${work}/requests.log`) ?? '',
    read: f => loadFile(`${work}/project/${f}`),
    sh: cmd => {
      const q = popen(`cd '${work}/project' && ${cmd}`, 'r'),
        text = q.readAsString();
      q.close();
      return text.trim();
    },
    drop: () => exec(['rm', '-rf', work]),
  };
}

{
  const r = scenario('planner-happy.json', 'mode=auto may=commit,testsuite', '/say agent-1 99\\n');

  ok('happy: done', r.out.includes('agent-1: done after'));
  ok('happy: /say N without that panel', r.out.includes('agent-1: no /view 99'));
  ok('happy: fixed after redo', r.read('greet.js').includes("'hello ' + name"));
  ok('happy: committed', r.sh('git log -1 --format=%s') === 'planner: greet() takes a name');
  ok('happy: clean', r.sh('git status --short') === '');
  ok('happy: no hidden text out', !r.requests.includes('PRIVATE-WORDS'));
  /* the directory rules name two paths, nothing else may */
  const others = r.requests.replace(/- (project|scratch): [^\\\n]*/g, '');
  ok('happy: the rules name the project', r.requests.includes('- project: '));
  ok('happy: no other paths out', !others.split('\n').some(l => l.includes('"model":"deepseek"') && l.includes(r.work)));
  if(!failed) r.drop();
  else console.log(`  kept ${r.work}`);
}
{
  const before = failed,
    r = scenario('planner-rough.json');

  ok('rough: garbage retried', r.out.includes('Your reply was not usable'));
  ok('rough: 429 waited', r.out.includes('planner is busy'));
  ok('rough: stale anchor', r.out.includes('no line reads "no such line"'));
  ok('rough: push refused', r.out.includes('check: push is not permitted'));
  ok('rough: probe is read only', r.out.includes('this run changes nothing'));
  ok('rough: hidden write refused', r.out.includes('private/notes.txt may not be touched') && r.read('private/notes.txt') === 'PRIVATE-WORDS\n');
  ok('rough: question answered', r.out.includes('The planner answered: Look only at test.js.'));
  ok('rough: stopped mid-run', r.out.includes('the worker was stopped: STOP IT NOW'));
  ok('rough: red task reported', r.out.includes('did not pass its check: t2'));
  ok('rough: readme', r.read('README.md').includes('It takes a name.'));
  if(failed === before) r.drop();
  else console.log(`  kept ${r.work}`);
}

{
  const before = failed,
    r = scenario('planner-happy.json', 'mode=auto may=commit,testsuite monitor=on', 'what does greet do\\n/agent monitor agent-1\\nand test.js\\n');

  ok('monitor: the turn was sent', r.requests.split('\n').some(l => l.includes('"model":"deepseek"') && l.includes('What the main model just did') && l.includes('what does greet do')));
  ok('monitor: switched off again', r.out.includes('agent-1: monitor off') && !r.requests.split('\n').some(l => l.includes('"model":"deepseek"') && l.includes('and test.js')));
  ok('monitor: only the main turn', !r.requests.includes('USER: /planner'));
  if(failed === before) r.drop();
  else console.log(`  kept ${r.work}`);
}

{
  const before = failed,
    r = scenario('planner-rolling.json', 'mode=auto role=reviewer', 'what does greet do\\n');
  const laps = r.requests.split('\n').filter(l => l.includes('"model":"deepseek"') && l.includes('» Lap '));

  ok('reviewer: the turn is lap 1, with the rules', !!laps[0]?.includes('You follow this work lap by lap') && laps[0].includes('what does greet do'));
  ok('reviewer: its nudge reaches the main model', r.requests.split('\n').some(l => l.includes('"model":"worker"') && l.includes('[monitor agent-1] run the test now')));
  ok('reviewer: the next turn is lap 2, without them', !!laps[1]?.includes('» Lap 2') && r.out.includes('agent-1 ✓ lap 2'));
  if(failed === before) r.drop();
  else console.log(`  kept ${r.work}`);
}

{
  const before = failed,
    r = scenario('planner-monitor.json', 'mode=auto monitor=on act=auto', 'what does greet do\\n');

  ok('act=auto: the advice is shown', r.out.includes('add a test for greet'));
  ok('act=auto: it becomes a prompt', r.requests.split('\n').some(l => l.includes('"model":"worker"') && l.includes('[monitor agent-1] add a test for greet')));
  ok('act=auto: ok is one line', r.out.includes('agent-1 ✓ report 2'));
  if(failed === before) r.drop();
  else console.log(`  kept ${r.work}`);
}

console.log(failed ? `planner e2e: ${failed} failed` : 'planner e2e: all ok');
exit(failed ? 1 : 0);
