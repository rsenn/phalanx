/* test-triage-grep.js: tools/triage.js REGEX... keeps the failed calls whose name + arguments match */
import * as std from 'std';
import * as os from 'quickjs:os';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-triage-grep: ${what}`);
};

const base = `${std.getenv('TMPDIR') || '/tmp'}/test-triage-grep-${Date.now()}`;
const dir = `${base}/sessions/s1`;
for(const d of [base, `${base}/sessions`, dir]) os.mkdir(d, 0o755);

const call = (id, name, args) => ({ role: 'assistant', content: '', toolCalls: [{ id, name, args }] });
const result = (id, name, content) => ({ role: 'tool', name, toolCallId: id, content });
const messages = [
  { role: 'user', content: 'run the shish tests' },
  call('c1', 'run_command', { command: 'shish -c "echo hi"' }),
  result('c1', 'run_command', '(exit 2)\nshish: syntax error'),
  call('c2', 'run_command', { command: 'ls /nope' }),
  result('c2', 'run_command', '(exit 2)\nls: cannot access'),
  call('c3', 'run_command', { command: 'shish -c "true"' }),
  result('c3', 'run_command', '(exit 0)\n'),
  { role: 'assistant', content: 'done' },
  { role: 'user', content: 'unrelated' },
  call('c4', 'run_command', { command: 'ls' }),
  result('c4', 'run_command', '(exit 1)\nboom'),
  { role: 'assistant', content: 'done' },
];

const f = std.open(`${dir}/session.json`, 'w');
f.puts(JSON.stringify({ messages }));
f.close();
const g = std.open(`${dir}/state.json`, 'w');
g.puts(JSON.stringify({ model: 'some-model' }));
g.close();

const run = (...a) => {
  const p = std.popen(`qjsm tools/triage.js --cache ${base} --json ${a.join(' ')} 2>&1`, 'r');
  const out = p.readAsString();
  p.close();
  return JSON.parse(out);
};

const r = run("'run_command .*shish'");
check('one turnaround in scope', /1 in scope/.test(r.scope));
check('one failed shish call, the failed ls and the clean shish call are not incidents', r.incidents.length === 1 && r.incidents[0].call.args.command.startsWith('shish') && r.incidents[0].worst.kind === 'cmd-fail');
check('the other turnaround is out of scope', !r.incidents.some(i => i.request === 'unrelated'));

check('no match, nothing in scope', /0 in scope/.test(run('nomatchatall').scope));
check('case: -i matches', /1 in scope/.test(run('SHISH -i').scope) && /0 in scope/.test(run('SHISH').scope));

const text = (...a) => {
  const p = std.popen(`qjsm tools/triage.js --cache ${base} shish ${a.join(' ')} 2>&1`, 'r');
  const out = p.readAsString();
  p.close();
  return out;
};
check('a small --max-chars cuts the report', /cut at --max-chars 300/.test(text('--max-chars 300')));
for(const v of ['-1', '0', 'unlimited', 'abc']) check(`--max-chars ${v} is unlimited`, !/cut at --max-chars/.test(text('--max-chars', v)) && /<\/handoff>/.test(text('--max-chars', v)));

check('several regexes match when any does', /2 in scope/.test(run("'run_command .*shish'", "'run_command.*ls'").scope));
check('-- makes the rest regexes', /1 in scope/.test(run('--', "'run_command .*shish'").scope));
check('--grep is gone', /unknown option --grep/.test(std.popen(`qjsm tools/triage.js --cache ${base} --grep shish 2>&1`, 'r').readAsString()));

const bad = std.popen(`qjsm tools/triage.js --cache ${base} '(' 2>&1`, 'r');
const msg = bad.readAsString();
bad.close();
check('a bad regex is reported', /bad regular expression/.test(msg));

console.log('test-triage-grep: ok');
