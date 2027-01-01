/* test-agent-sync.js: what an agent missed, live mode changes, shell looks. */
import { parseAgent, parseMonitor } from '../lib/planner/agent-options.js';
import { makeOutbound } from '../lib/planner/outbound.js';
import { createPlanSession } from '../lib/planner/session.js';
import { heredocWrites, shellBlock, shellFault, shellOutside, withScratch } from '../lib/planner/shell-recon.js';
import { takeTo } from '../lib/form.js';
import { cmdApply, writeFiles } from '../lib/commands/apply.js';
import { runtime } from '../lib/session/runtime.js';
import * as os from 'os';
import { exit, loadFile, getenv } from 'std';
import { behindLine, markAt, markOf, messagesSince, recapText, syncText } from '../lib/planner/sync.js';
import { plannerLines } from '../lib/planner/pane.js';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};
const has = (name, text, part) => eq(`${name}: has ${JSON.stringify(part)}`, String(text).includes(part) || String(text).slice(0, 600), true);

/* the mark */
const messages = [
  { role: 'system', content: 's' },
  { role: 'user', content: 'a' },
  { role: 'assistant', content: 'b' },
];
eq('nothing since no mark', messagesSince(messages, null).length, 2);
const mark = markOf(messages);
eq('in sync', messagesSince(messages, mark).length, 0);
messages.push({ role: 'user', content: 'c' });
eq('one behind', messagesSince(messages, mark).map(m => m.content), ['c']);
eq('mark at a time before all', markAt(messages, 1), null);
eq('states', [null, 0, 1, 3].map(syncText), ['never synced', 'in sync', '1 message behind', '3 messages behind']);
has('gap line', behindLine(3), '3 messages came in');
has('recap keeps the rules', recapText(`RULES\n\nmore rules\n\n${'x'.repeat(50)}END`, 2, 40), 'more rules');
eq('recap of nothing', recapText('', 0, 10), '');
has('pane', plannerLines(new Map([['agent-1', { id: 'agent-1', model: 'm', status: null, behind: 2 }]])).join('\n'), '2 messages behind');

/* the words */
eq('/agent set', (({ ok, action, id, values }) => [ok, action, id, values])(parseAgent('set agent-1 style=terse tools=recon')), [true, 'set', 'agent-1', { style: 'terse', tools: 'recon' }]);
eq('/agent set without id', (({ ok, id, values }) => [ok, id, values])(parseAgent('set style=readable')), [true, null, { style: 'readable' }]);
eq('/agent set refuses', [parseAgent('set agent-1').ok, parseAgent('set agent-1 tools=native').ok, parseAgent('set agent-1 mode=auto').ok], [false, false, false]);
eq('/monitor recap', (({ ok, target, recap }) => [ok, target, recap])(parseMonitor('agent-1 recap')), [true, 'agent-1', true]);
eq('/monitor off goes alone', parseMonitor('agent-1 off recap').ok, false);

/* shell looks */
eq('clipboard tail goes', shellBlock("x\n```sh\n{ cat a.js; grep -n 'a|b' c.js; } 2>&1 | xclip -selection clipboard\n```"), "{ cat a.js; grep -n 'a|b' c.js; }");
eq('no block', shellBlock('```json\n{}\n```'), null);
/* DeepSeek as read off the page: the block's header as text, the fence bare */
eq('header read as text', shellBlock('sh\nCopy\nDownload\n```\ngit status --short\n```'), 'git status --short');
eq('a word before a bare fence stays', shellBlock('sh\n```\nls\n```'), null);
const out = s => shellOutside(s, ['/p', '/tmp/s']);
eq('inside', ["{ cat a.js; grep -n 'a|b' c.js; } 2>&1", 'grep -rn x lib 2>/dev/null', 'cat /p/a.js /tmp/s/x', "printf 'a\n' | build/x -r - | head"].map(out), ['', '', '', '']);
eq('outside', ['cat ~/.ssh/id_rsa', 'cat /etc/passwd', 'cat ../x', 'cat "$HOME/x"', 'ls > /tmp/x', 'git diff --output=/tmp/o', 'cc -o/tmp/x a.c'].map(out), ['~/.ssh/id_rsa', '/etc/passwd', '../x', '$HOME/x', '/tmp/x', '/tmp/o', '/tmp/x']);
eq('scratch by name', withScratch('ls > $SCRATCH/a ${SCRATCH}/b $SCRATCHY', '/tmp/s'), 'ls > /tmp/s/a /tmp/s/b $SCRATCHY');
eq('only a never-send file is refused', ['rm a', 'cat .env', 'cat /etc/passwd'].map(s => shellFault(s, p => p === '.env')), ['', '.env is never sent', '']);

/* a session told of a mode change with the next message */
const json = v => '```json\n' + JSON.stringify(v) + '\n```';
const sent = [],
  ran = [];
const replies = [json({ done: 'one' }), '```sh\ncat a.js\n```', '```sh\nrm a.js\n```', json({ done: 'two' }), 'ok', 'ok'];
const session = createPlanSession({
  transport: async m => (sent.push(m.at(-1).content), replies.shift()),
  recon: { call: async () => '' },
  outbound: makeOutbound({ neverSend: [] }),
  read: () => null,
  shell: async s => (ran.push(s), '(exit 0)\nthe content'),
  readable: true,
  dirs: { root: '/home/u/p', scratch: '/tmp/s/scratchpad' },
});

await session.run('look', { index: '' });
has('the rules name the project', sent[0], 'project: /home/u/p');
has('and the scratch directory', sent[0], 'scratch: /tmp/s/scratchpad');
eq('no notice at the start', sent[0].includes('From here on'), false);
session.setModes({ readable: false, shellLook: true });
await session.run('again');
has('notice goes first', sent[1].slice(0, 40), '» From here on');
has('terse', sent[1], 'no prose');
has('shell offered', sent[1], '```sh');
has('with the directories again', sent[1], 'writable by sh blocks');
has('and how to name scratch', sent[1], 'write it as $SCRATCH');
has('its output goes back', sent[2], 'the content');
has('the output of a change goes back too', sent[3], 'the content');
eq('both went to the question', ran.length, 2);
session.setModes({ shellLook: false });
session.setModes({ shellLook: true });
await session.observe('report');
eq('switched back and forth: nothing to tell', sent.at(-1), 'report');
session.setModes({ shellLook: false });
session.announce('» gap');
await session.observe('report 2');
has('mode first, then the rest', sent.at(-1), 'nothing else is writable\n» gap\n\nreport 2');

/* here-documents are the write call of shell recon */
const doc = (head, body = 'hi', end = 'EOF') => `${head}\n${body}\n${end}`;
eq('a here-document', heredocWrites(doc("cat > a.txt <<'EOF'", "x $HOME | xclip")), [{ path: 'a.txt', content: 'x $HOME | xclip\n' }]);
eq('two, with mkdir and braces', heredocWrites(`{\n# new\nmkdir -p d\n${doc("cat <<'EOF' > ./d/a")}\n${doc('cat > "b c" <<END', 'y', 'END')}\n} 2>&1 | xclip -selection clipboard`)?.map(f => f.path), ['d/a', 'b c']);
eq(
  'not a plain write',
  [doc("cat >> a <<'EOF'"), doc("cat > /etc/x <<'EOF'"), doc("cat > ../x <<'EOF'"), doc("cat > .git/config <<'EOF'"), doc('cat > a <<EOF', '$(id)'), doc("cat > a <<'EOF'") + '\nrm b', "cat > a <<'EOF'\nopen", 'cat a.js'].map(heredocWrites),
  Array(8).fill(null),
);

const wrote = [],
  back = [];
const answers = ["```sh\ncat > n.txt <<'EOF'\nnew\nEOF\n```", json({ done: 'ok' })];
const writer = createPlanSession({
  transport: async m => (back.push(m.at(-1).content), answers.shift()),
  recon: { call: async () => '' },
  outbound: makeOutbound({ neverSend: [] }),
  read: () => null,
  shellLook: true,
  writeHeredocs: async files => (wrote.push(...files), 'write_file n.txt\nwrote n.txt'),
});
await writer.run('make it');
eq('the file is written', wrote, [{ path: 'n.txt', content: 'new\n' }]);
has('and told', back[1], 'wrote n.txt');

/* write= is switched like the rest */
eq('/agent set write=', (({ ok, values }) => [ok, values])(parseAgent('set agent-1 write=heredoc')), [true, { write: 'heredoc' }]);
const got = [],
  said = [];
const next = [json({ done: 'a' }), "```sh\ncat > h.txt <<'EOF'\nh\nEOF\n```", json({ done: 'b' })];
const switched = createPlanSession({
  transport: async m => (said.push(m.at(-1).content), next.shift()),
  recon: { call: async () => '' },
  outbound: makeOutbound({ neverSend: [] }),
  read: () => null,
  writeHeredocs: async files => (got.push(...files.map(f => f.path)), 'wrote'),
});
await switched.run('one');
switched.setModes({ shellWrite: true });
await switched.run('two');
has('told to use here-documents', said[1], 'here-documents');
eq('and its block is taken', got, ['h.txt']);

/* /apply to=ID: a pasted reply */
eq('to= first', takeTo('/apply to=agent-1 cat > a <<EOF\nx to=2\nEOF'), { line: '/apply cat > a <<EOF\nx to=2\nEOF', to: 'agent-1' });
eq('to= in a paste stays', takeTo('/apply echo to=x'), { line: '/apply echo to=x', to: null });

const dir = `${getenv('TMPDIR') || '/tmp'}/agent-sync-${os.getpid()}`;
os.mkdir(dir, 0o700);
let choice = 1;
runtime.opts = { ...runtime.opts, root: dir };
runtime.scratchPadDir = dir;
runtime.repl = { choose: async () => choice };
eq('declined writes nothing', [await writeFiles([{ path: 'n.txt', content: 'new\n' }], 'agent-1'), loadFile(`${dir}/n.txt`)], [undefined, null]);
choice = 0;
has('written and reported', await writeFiles([{ path: 'n.txt', content: 'new\n' }], 'agent-1'), 'n.txt');
eq('on disk', loadFile(`${dir}/n.txt`), 'new\n');
has('a one line paste with to=', await cmdApply('/apply cat n.txt', null, true), 'new');
os.remove(`${dir}/n.txt`);
os.remove(`${dir}/paste.sh`);
os.remove(dir);

console.log(failed ? `${failed} FAILED` : 'test-agent-sync: ok');
exit(failed ? 1 : 0);
