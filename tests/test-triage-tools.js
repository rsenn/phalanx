/* test-triage-tools.js: tools/triage.js --tools and the shell diagnostics section */
import * as std from 'std';
import * as os from 'quickjs:os';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-triage-tools: ${what}`);
};
const base = `${std.getenv('TMPDIR') || '/tmp'}/test-triage-tools-${Date.now()}`;
const dir = `${base}/sessions/s1`;
for(const d of [base, `${base}/sessions`, dir]) os.mkdir(d, 0o755);

const call = (id, name, args) => ({ role: 'assistant', content: '', toolCalls: [{ id, name, args }] });
const result = (id, name, content) => ({ role: 'tool', name, toolCallId: id, content });
const put = (f, t) => {
  const h = std.open(`${dir}/${f}`, 'w');
  h.puts(t);
  h.close();
};
put('session.json', JSON.stringify({ messages: [
  { role: 'user', content: 'do things' },
  call('c1', 'run_command', { command: 'nosuch' }),
  result('c1', 'run_command', '(exit 127)\nsh: 1: nosuch: not found'),
  call('c2', 'read_file', { path: 'x' }),
  result('c2', 'read_file', '(not found: x)'),
  { role: 'assistant', content: 'done' },
] }));
put('state.json', JSON.stringify({ model: 'some-model' }));
const row = (tool, command, exit, kind, line) => JSON.stringify({ at: '2026-12-22T10:00:00.000Z', tool, command, exit, diag: kind ? [{ kind, line }] : [], tail: [line] });
put('shell.jsonl', `${row('run_command', 'nosuch', 127, 'not-found', 'sh: 1: nosuch: not found')}\n${row('grep', 'grep -rn (', 2, 'syntax', 'Syntax error: ( unexpected')}\n`);

const run = (...a) => {
  const p = std.popen(`qjsm tools/triage.js --cache ${base} --all ${a.join(' ')} 2>&1`, 'r');
  const out = p.readAsString();
  p.close();
  return out;
};

const all = run('--json');
const j = JSON.parse(all);
check('both shell rows by default', j.shell.length === 2);
check('text section lists them', /Shell diagnostics/.test(run()) && /not-found: sh: 1: nosuch/.test(run()));

const only = JSON.parse(run('--tools', 'grep', '--json'));
check('--tools grep: no turn calls grep, nothing in scope', /0 in scope/.test(only.scope));

const rc = JSON.parse(run('--tools', 'run_command', '--json'));
check('--tools run_command: its row only', rc.shell.length === 1 && rc.shell[0].tool === 'run_command');
check('--tools run_command: the read_file mark is gone', rc.incidents.every(i => i.call?.name === 'run_command'));
check('--tools all is the default', JSON.parse(run('--tools', 'all', '--json')).shell.length === 2);

/* traced rows: missing commands and the slowest ones */
const tr = { wall: 0.6, missing: [{ name: 'rg', loc: '<string>:1:1' }], unsupported: [], slow: [{ name: 'sleep', argv: '["sleep", "0.5"]', at: 0.01, ms: 500, status: 0, loc: '<string>:1:5' }] };
put('shell.jsonl', `${JSON.stringify({ at: '2026-12-22T10:00:00.000Z', tool: 'run_command', command: 'rg x; sleep 0.5', exit: 0, diag: [], tail: [], trace: tr })}\n`);
const tt = run();
check('trace section: missing and slow', /1 traced runs/.test(tt) && /commands not found: rg x1/.test(tt) && /sleep 500\/1\/500/.test(tt) && /500 ms  exit 0  sleep 0\.5/.test(tt));

console.log('test-triage-tools: ok');
