/* test-triage-rumination.js: tools/triage.js marks doubt phrasing in assistant prose as rumination and keeps it out of failure */
import * as std from 'std';
import * as os from 'quickjs:os';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-triage-rumination: ${what}`);
    std.exit(1);
  }
};

const base = `${std.getenv('TMPDIR') || '/tmp'}/test-triage-rumination-${Date.now()}`;
os.mkdir(base, 0o755);
os.mkdir(`${base}/sessions`, 0o755);

const put = (file, data) => {
  const f = std.open(file, 'w');
  f.puts(typeof data === 'string' ? data : JSON.stringify(data));
  f.close();
};

/* one turn of a read and an answer; `prose` is what the assistant says before the read */
function session(key, at, prose, extra = []) {
  const dir = `${base}/sessions/${key}`;
  os.mkdir(dir, 0o755);
  const messages = [
    { role: 'user', content: `task ${key}` },
    { role: 'assistant', content: prose, toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'a.js' } }] },
    { role: 'tool', name: 'read_file', toolCallId: 'c1', content: 'text' },
    ...extra,
    { role: 'assistant', content: 'done' },
  ];
  put(`${dir}/session.json`, { messages });
  put(`${dir}/state.json`, { name: key, model: 'agnes-2.5-flash' });
  put(`${dir}/session.log`, `[${new Date(at).toISOString()}] YOU: task ${key}\n`);
}

const t1 = Date.parse('2026-12-14T10:00:00Z');
session('doubt', t1, 'Turns out the file is longer than I expected, not sure yet');
session('plain', t1 + 86400000, 'reading a.js');
session('args', t1 + 2 * 86400000, 'reading a.js'); /* phrase only in tool-call args */

const out = `${base}/out.json`;
os.exec(['sh', '-c', `qjsm tools/triage.js --cache ${base} --all --max-chars -1 --json > ${out} 2>&1`]);
const json = std.loadFile(out);

check('one turn is marked rumination', /rumination 1\b/.test(json));
check('rumination alone does not fail a turn', /agnes FAILED \|[^\n]*\n[^]*turnarounds\s+\|\s+3 \|\s+0 \|/.test(json) || /"failed":0/.test(json));
