import fs from 'fs';
import { renderBoundedPrompt } from '../lib/agent/bounded-prompt.js';
import { composeBoundedTask, RUNTIME_NUDGE, createBoundedInterceptor } from '../lib/agent/loop-control.js';

/* a throw after a top-level await is swallowed by qjsm (exit 0, no output), so fail loudly */
const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-bounded-task: ${what}`);
    process.exit(1);
  }
};

// 1. composeBoundedTask contains all 5 section headers + all 6 rule strings
const spec = {
  task: 'Add bounded guard',
  target: 'lib/agent/loop-control.js',
  edits: [{ file: 'lib/agent/loop-control.js', lines: '1-10', replace: 'a', with: 'b' }],
  verify: 'set -e; REPO="$PWD"; bun "$REPO/tests/test-bounded-task.js"; git diff --stat',
};
const rendered = composeBoundedTask(spec);
for(const header of [
  'TASK:',
  'TARGET FILE:',
  'STRICT HARNESS RULES',
  'BOUNDED EDITS:',
  'EXACT VERIFICATION COMMAND:',
]) {
  check(`missing header ${header}`, rendered.includes(header));
}
for(const rule of [
  'Do NOT call `read_file` without `start`/`end`, and do NOT read >1500 lines total (at most 400 per call).',
  'Do NOT probe `package.json`, `which`, or `node --input-type=module`.',
  'Use `command` (not `cmd`) in `run_command`.',
  'Round 1: verify anchors only if needed (or go straight to `edit_file`).',
  'Round 2: apply all edits via `edit_file`.',
  'Round 3: run the EXACT verification block below in one `run_command` call.',
]) {
  check(`missing rule ${rule}`, rendered.includes(rule));
}

// 2. Runtime nudge + systemNotes wiring (lib/agent/state.js, tool-loop.js)
check('RUNTIME_NUDGE enforces qjsm only', RUNTIME_NUDGE.includes('qjsm only (never node, never bun)') && RUNTIME_NUDGE.includes('No package.json'));
const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url).pathname, 'utf8');
check('lib/agent/state.js appends RUNTIME_NUDGE in systemNotes', read('lib/agent/state.js').includes('RUNTIME_NUDGE') && read('lib/agent/tool-loop.js').includes('createBoundedInterceptor'));

// 3. tool-requests.js schema check (direct import under qjsm; pure-JS fallback if lws.so isn't built)
const trUrl = new URL('../lib/agent/tool-requests.js', import.meta.url);
try {
  const { TOOLS } = await import(trUrl.href);
  const rf = TOOLS.find(t => t.name === 'read_file');
  check('tool-requests.js requires start and end', rf.parameters.required.includes('start') && rf.parameters.required.includes('end'));
} catch(err) {
  if(/lws\.so|Cannot find module/i.test(String(err))) {
    const trSrc = fs.readFileSync(trUrl.pathname, 'utf8');
    check('tool-requests.js requires start and end', trSrc.includes("required: ['path', 'start', 'end']"));
  } else {
    throw err;
  }
}

// 4. Interceptor clips unbounded read_file, caps >120 lines, normalizes cmd -> command
const intercept = createBoundedInterceptor();
const unbounded = createBoundedInterceptor()({ name: 'read_file', args: { path: 'repl.js' } }, 0);
check('clips an unbounded read_file to the first 400 lines and says so', unbounded.allow === true && unbounded.args.start === 1 && unbounded.args.end === 400 && /showing lines 1-400/.test(unbounded.note) && /start=401/.test(unbounded.note));

const overCap = intercept({ name: 'read_file', args: { path: 'repl.js', start: 1, end: 600 } }, 0);
check('refuses >400 line read_file', overCap.allow === false && overCap.nudge.includes('read limit reached'));

const boundedRead = intercept({ name: 'read_file', args: { path: 'repl.js', start: 1, end: 60 } }, 0);
check('allows <=120 line read_file', boundedRead.allow === true);

const cmdNorm = intercept({ name: 'run_command', args: { cmd: 'git diff --stat' } }, 2);
check('normalizes cmd -> command', cmdNorm.allow === true && cmdNorm.args.command === 'git diff --stat' && cmdNorm.args.cmd === undefined);

// 5. /tmp guard fires on bare /tmp path and allows $REPO
const badTmp = intercept({ name: 'run_command', args: { command: 'node /tmp/foo.js' } }, 2);
check('/tmp guard fires on bare /tmp path', badTmp.allow === false);

const okRepo = intercept({ name: 'run_command', args: { command: 'bun "$REPO/tests/test-bounded-task.js"' } }, 2);
check('/tmp guard allows $REPO command', okRepo.allow === true);

// 6. a test file is always readable, and an edit gives the read budget back
const i2 = createBoundedInterceptor();
for(let i = 0; i < 4; i++) i2({ name: 'read_file', args: { path: 'repl.js', start: 1 + i * 375, end: 375 + i * 375 } }, 0);
check('budget used up (1500 lines a turn)', i2({ name: 'read_file', args: { path: 'repl.js', start: 1500, end: 1510 } }, 0).allow === false);
check('tests/ file exempt from budget', i2({ name: 'read_file', args: { path: 'tests/test-x.js', start: 1, end: 100 } }, 0).allow === true);
i2({ name: 'edit_file', args: { path: 'repl.js' } }, 1);
check('edit resets the read budget', i2({ name: 'read_file', args: { path: 'repl.js', start: 200, end: 210 } }, 2).allow === true);

// 7. a worker without run_command is told the harness runs the gate, not the worker
const noRun = renderBoundedPrompt({ id: 'x', goal: 'g', files: ['a.js'], tools: ['edit_file'], gate: 'qjsm tests/t.js', tokenCap: 10000 });
check('gate says the harness runs it when run_command is absent', noRun.includes('harness') && noRun.includes('runs') && !noRun.includes('result of the gate'));
const withRun = renderBoundedPrompt({ id: 'x', goal: 'g', files: ['a.js'], tools: ['edit_file', 'run_command'], gate: 'qjsm tests/t.js', tokenCap: 10000 });
check('gate asks for its result when run_command is present', withRun.includes('result of the gate') && !withRun.includes('harness runs'));
console.log('test-bounded-task: ok');
