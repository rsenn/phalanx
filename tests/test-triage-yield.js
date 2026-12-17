/* test-triage-yield.js: tools/triage.js does not call a turn that ended in yield_control interrupted, says how many turns --since left out, and lists builds oldest first */
import * as std from 'std';
import * as os from 'quickjs:os';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-triage-yield: ${what}`);
    std.exit(1);
  }
};

const base = `${std.getenv('TMPDIR') || '/tmp'}/test-triage-yield-${Date.now()}`;
os.mkdir(base, 0o755);
os.mkdir(`${base}/sessions`, 0o755);

const put = (file, data) => {
  const f = std.open(file, 'w');
  f.puts(typeof data === 'string' ? data : JSON.stringify(data));
  f.close();
};

/* one turn: a read, then either yield_control or a plain answer; the prompt is logged at `at` */
function session(key, at, last) {
  const dir = `${base}/sessions/${key}`;
  os.mkdir(dir, 0o755);
  const messages = [
    { role: 'user', content: `task ${key}` },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'a.js' } }] },
    { role: 'tool', name: 'read_file', toolCallId: 'c1', content: 'text' },
  ];
  if(last === 'yield') messages.push({ role: 'assistant', content: '', toolCalls: [{ id: 'c2', name: 'yield_control', args: {} }] }, { role: 'tool', name: 'yield_control', toolCallId: 'c2', content: 'yielded: the user sees your summary and decides the next step' });
  else messages.push({ role: 'assistant', content: 'done' });
  put(`${dir}/session.json`, { messages });
  put(`${dir}/state.json`, { name: key, model: 'agnes-2.5-flash' });
  put(`${dir}/session.log`, `[${new Date(at).toISOString()}] YOU: task ${key}\n`);
}

const t1 = Date.parse('2026-12-14T10:00:00Z');
const t2 = Date.parse('2026-12-15T10:00:00Z');
session('old', t1, 'plain');
session('yielded', t2, 'yield');

/* usage rows: the old turn on build aaa1111, the new one on bbb2222 with an interrupted request inside it */
put(`${base}/usage.jsonl`, [
  { at: t1 + 1000, session: 'old', model: 'agnes-2.5-flash', build: 'aaa1111', usage: { prompt: 10, completion: 1 } },
  { at: t2 + 1000, session: 'yielded', model: 'agnes-2.5-flash', build: 'bbb2222', usage: { prompt: 10, completion: 1 } },
  { at: t2 + 5000, session: 'yielded', model: 'agnes-2.5-flash', build: 'bbb2222', error: 'interrupted' },
].map(r => JSON.stringify(r)).join('\n') + '\n');

const triage = args => {
  const out = `${base}/out.txt`;
  os.exec(['sh', '-c', `qjsm tools/triage.js --cache ${base} --all --max-chars -1 ${args} > ${out} 2>&1`]);
  return std.loadFile(out);
};

const all = triage('');
check('a yielded turn is not interrupted', !/interrupted/.test(all.replace(/failed = interrupt[^\n]*/, '')));
check('both builds are listed oldest first', all.indexOf('aaa1111:') > 0 && all.indexOf('aaa1111:') < all.indexOf('bbb2222:'));
check('a build line carries the failure rate', /aaa1111: 1 turnarounds, 0 failed \(0%\)/.test(all));

const since = triage('--since 2026-12-15');
check('--since says how many turns it left out', /1 turnarounds read \(1 before --since left out\)/.test(since));

os.exec(['rm', '-rf', base]);
console.log('test-triage-yield: ok');
