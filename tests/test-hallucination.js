/* test-hallucination.js: the worker's report against its round log */
import { unbacked } from '../lib/agent/hallucination.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-hallucination: ${what} ${JSON.stringify(got) ?? ''}`);
};
const run = (name, args, content) => [{ role: 'assistant', toolCalls: [{ id: 'a', name, args }] }, { role: 'tool', toolCallId: 'a', content }];
const spec = { files: ['lib/x.js'] };
const exists = p => p === 'lib/x.js';
const edited = run('edit_file', { path: 'lib/x.js' }, 'ok, 1 replacement');

let got = unbacked({ report: 'Fixed lib/x.js.', messages: edited, spec, exists });
check('a backed report', !got.length, got);
got = unbacked({ report: 'I fixed the bug.', messages: [], spec, exists });
check('a change claimed, nothing written', got.join() === 'claims a change, nothing was written', got);
got = unbacked({ report: 'I could not have fixed it.', messages: [], spec, exists });
check('a denial is no claim', !got.length, got);
got = unbacked({ report: 'Changed it.', messages: run('edit_file', { path: 'lib/x.js' }, 'error: old_string not found'), spec, exists });
check('a failed edit is told', got.length === 2 && got[0].includes('edit_file of lib/x.js failed'), got);
got = unbacked({ report: 'See lib/helpers.js for the rest.', messages: edited, spec, exists });
check('a made-up file', got.length === 1 && got[0].includes('lib/helpers.js'), got);
got = unbacked({ report: 'See other/y.js.', messages: run('grep', { pattern: 'x' }, 'other/y.js:1: x'), spec: {}, exists });
check('a file a call returned is backed', !got.length, got);

got = unbacked({ report: 'Needs Node.js to run.', messages: edited, spec, exists });
check('a product name is no file', !got.length, got);
got = unbacked({ report: 'Fixed it.', messages: run('run_command', { command: "sed -i s/a/b/ lib/x.js" }, '(exit 0)'), spec, exists });
check('a command may have written', !got.length, got);
got = unbacked({ report: 'Fixed it.', messages: run('run_command', { command: 'make test' }, '(exit 0)'), spec: { ...spec, gate: 'make test' }, exists });
check('the gate run is not a write', got.length === 1, got);

console.log('test-hallucination: ok');
