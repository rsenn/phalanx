/* qjsm tests/test-plan-take.js */
import { exit } from 'std';
import { asksFor, takeReply } from '../lib/planner/take.js';
import { takeSource } from '../lib/commands/plan-take.js';

let failed = 0;
function eq(name, got, want) {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
}

const json = v => '```json\n' + JSON.stringify(v) + '\n```';
const read = p => (p === 'a.js' ? 'one\ntwo\n' : null);

eq('tasks', takeReply(json({ tasks: [{ goal: 'fix it', files: ['a.js'], check: 'true' }] }), read), ['1 task', '1. fix it', '   a.js; check: true']);
eq('calls', takeReply(json({ calls: [{ read: 'read_file', path: 'a.js' }] }), read), ['1. read_file a.js']);
eq('a new file', takeReply('WRITE_FILE: b.js\n~~~~\nx\n~~~~\nEND_FILE', read), ['new b.js, 1 lines']);
eq('a block that does not apply', takeReply('WRITE_FILE: a.js\n~~~~\nx\n~~~~\nEND_FILE', read), ['not applicable: a.js: the file exists, patch it']);
eq('no block', takeReply('hello', read), ['no ```text block that starts with a keyword line']);

eq('asks nothing', [asksFor('hello', read), asksFor(json({ done: 'x' }), read)], [[], []]);
eq('asks for calls', asksFor(json({ calls: [{ tool: 'read_file', path: 'a.js' }] }), read), ['1. read_file a.js']);
const shell = '```sh\ngrep -n x a.js\n```';
eq('a shell block asks only in shell recon', [asksFor(shell, read), asksFor(shell, read, { shell: true })], [[], ['shell block:', 'grep -n x a.js']]);

eq('pasted', takeSource(' {"accept": true}'), { reply: '{"accept": true}' });
eq('a file', takeSource(' r.md', () => 'text'), { reply: 'text' });
eq('a missing file', takeSource(' r.md', () => null), { error: 'r.md: cannot read' });
eq('empty clipboard', takeSource('', null, () => ''), { error: 'the clipboard holds no text' });

console.log(failed ? `test-plan-take: ${failed} failed` : 'test-plan-take: ok');
exit(failed ? 1 : 0);
