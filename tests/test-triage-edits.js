/* test-triage-edits.js: tools/triage.js --min-edits / --max-edits keep whole sessions by their write calls, --sort orders them */
import * as std from 'std';
import * as os from 'quickjs:os';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-triage-edits: ${what}`);
};

const base = `${std.getenv('TMPDIR') || '/tmp'}/test-triage-edits-${Date.now()}`;
os.mkdir(base, 0o755);
os.mkdir(`${base}/sessions`, 0o755);

const call = (id, name, args) => ({ role: 'assistant', content: '', toolCalls: [{ id, name, args }] });
const result = (id, name, content) => ({ role: 'tool', name, toolCallId: id, content });

/* a session with n edits, each answered by an error so the turnaround fails */
function session(key, n) {
  const dir = `${base}/sessions/${key}`;
  os.mkdir(dir, 0o755);
  const messages = [{ role: 'user', content: `change ${key}` }];
  for(let i = 0; i < n; i++) messages.push(call(`c${i}`, 'edit_file', { path: `f${i}` }), result(`c${i}`, 'edit_file', 'error: identical text'));
  messages.push({ role: 'assistant', content: 'done' });
  for(const [file, data] of [['session.json', { messages }], ['state.json', { name: key, model: 'agnes-2.5-flash' }]]) {
    const f = std.open(`${dir}/${file}`, 'w');
    f.puts(JSON.stringify(data));
    f.close();
  }
}

session('none', 0);
session('few', 2);
session('many', 5);

const triage = args => {
  const out = `${base}/out.txt`;
  os.exec(['sh', '-c', `qjsm tools/triage.js --cache ${base} ${args} > ${out} 2>&1`]);
  return std.loadFile(out);
};
const names = text => [...text.matchAll(/^\s*\d+ edits .*?  (none|few|many)  /gm)].map(m => m[1]).join();

check('sessions are listed most edits first', names(triage('--sort edits')) === 'many,few,none');
check('-edits lists the fewest first', names(triage('--sort -edits')) === 'none,few,many');
check('--min-edits 2 drops the session with none', names(triage('--min-edits 2')) === 'many,few');
check('--max-edits 2 keeps the small ones', names(triage('--max-edits 2')) === 'few,none');
check('--max-edits 0 keeps the sessions that changed nothing', names(triage('--max-edits 0')) === 'none');
check('--json carries the edits', JSON.parse(triage('--json --min-edits 5')).incidents[0].edits === 5);
check('a bad --sort is refused', /--sort is edits/.test(triage('--sort bogus')));

os.exec(['rm', '-rf', base]);
console.log('test-triage-edits: ok');
