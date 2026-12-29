/* test-brief-spec.js: the /brief spec, recon's filtering and grep, state exclusion, container roots, the fallback. */
import { getenv, setenv, open } from 'std';
import { runCommand } from '../lib/run-command.js';

const base = `${getenv('TMPDIR') || '/tmp'}/test-brief-spec-${Date.now()}`;
setenv('XDG_CONFIG_HOME', `${base}/cfg`);
const { parseBrief, isStateFile } = await import('../lib/project/brief-spec.js');
const { filterPaths, grepRefs, reconFacts, reconProject } = await import('../lib/project/brief-recon.js');
const { isContainerRoot, containerBrief } = await import('../lib/project/brief-container.js');
const { exploreProject } = await import('../lib/project/explore.js');
const { runBrief } = await import('../lib/project/brief-run.js');

const writeFile = (path, text) => {
  const f = open(path, 'w');
  f.puts(text);
  f.close();
};

const check = (what, ok) => {
  if(!ok) throw new Error(`test-brief-spec: ${what}`);
};

/* parser */
const d = parseBrief('');
check('default: no mode, no state, preload 3', d.mode === null && !d.state && d.preload === 3);
check('size and flags', parseBrief('recon 4000 only=tags,desc ctx=1').sections.join() === 'desc,tags' && parseBrief('4000').chars === 4000);
check('state=off wins', !parseBrief('only=state,desc state=off').state && parseBrief('only=state').state && parseBrief('state=on').state);
check('dashes are refused with the form to use', /name=value/.test(parseBrief('--ctx=1').error));
check('from FILE CHARS', parseBrief('from a b.txt 900').file === 'a b.txt' && parseBrief('from x 900').chars === 900);
for(const bad of ['typo', 'from', '--nope', 'only=xx', 'preload=a', 'state=maybe', 'explore now']) check(`"${bad}" is an error`, !!parseBrief(bad).error);
const foc = parseBrief('explore "the /agent command, state=off" 4000');
check('quoted focus', foc.focus === 'the /agent command, state=off' && foc.mode === 'explore' && foc.chars === 4000 && !foc.noState);
check('focus without a mode', parseBrief("'monitor role'").focus === 'monitor role' && parseBrief("'monitor role'").mode === null);
check('from keeps its quoted path', parseBrief('from "my docs.txt"').file === '"my docs.txt"' && parseBrief('from "my docs.txt"').focus === null);
check('focus is for explore and recon', /explore or recon/.test(parseBrief('condense "x"').error) && !!parseBrief('"a" "b"').error);
check('state files', ['TODO.md', 'doc/CHANGELOG.md', 'ChangeLog', 'STATUS.md', 'BUGS'].every(isStateFile) && !['src/status.c', 'changelog.js', 'README.md'].some(isStateFile));

/* filtering */
const paths = ['a.c', 'clock.c', 'Makefile', 'README', 'x.png', 'vendor/v.c', 'web/dist/d.js', 'node_modules/n.js', 'TODO.md', 'ChangeLog', 'package-lock.json', 'src/m.ts'];
check('extensions and directories', filterPaths(paths, d).join() === 'a.c,clock.c,Makefile,README,src/m.ts');
check('state on keeps TODO.md', filterPaths(paths, parseBrief('only=state')).includes('TODO.md'));

/* grep: merged windows, dedup, caps */
const text = ['one', 'see demo here', 'and demo again', 'four', 'https://x.example/a', 'six'].join('\n');
const g = grepRefs([['a.md', text], ['b.md', text]], ['demo'], { ctx: 1, times: 9 });
check('overlapping windows are one block', g.split('\n--\n').length === 1 && g.startsWith('a.md:1'));
check('a repeated snippet is not repeated', !g.includes('b.md'));
const many = [...Array(50)].map((_, i) => [`f${i}.md`, `line ${i} https://x.example/${i} ${'y'.repeat(100)}`]);
check('total budget', grepRefs(many, [], { ctx: 0, total: 500 }).length <= 520);
check('per file cap', grepRefs([['a', many.map(m => m[1]).join('\n')]], [], { ctx: 0, perFile: 300 }).length <= 300);

/* a project tree */
const root = `${base}/proj`;
await runCommand(`mkdir -p '${root}' && cd '${root}' && echo '# Demo' > README.md && echo 'int main(void){}' > main.c && echo 'secret task' > TODO.md && echo 'secret change' > CHANGELOG.md`);
const facts = reconFacts(root, ['README.md', 'main.c', 'TODO.md', 'CHANGELOG.md'], d, 8000).text;
check('no state: neither name nor content', !/TODO|CHANGELOG|secret/.test(facts) && facts.includes('# Demo'));

/* focus: its words pick lines for recon, and both prompts carry it */
writeFile(`${root}/notes.md`, 'alpha\nthe monitor watches the planner\nomega');
const focused = parseBrief('"the monitor role"');
check('recon: focus lines', reconFacts(root, ['README.md', 'notes.md'], focused, 8000).text.includes('Lines about "the monitor role":\nnotes.md:1'));
let prompts = null;
const about = await exploreProject(root, { size: 2000, spec: focused, preload: 0, client: { chat: async m => ((prompts ??= m.map(x => x.content)), { content: 'b' }) } });
check('explore: focus in the prompts and the header', prompts[0].includes('Focus on: the monitor role') && prompts[1].includes('It is about: the monitor role') && about.brief.includes('focus: the monitor role'));

/* explore: state files are not read, preloaded or listed */
let got = null;
let n = 0;
const reader = {
  chat: async m => {
    got = m;
    return n++ ? { content: 'the brief' } : { content: '', toolCalls: [{ id: 'r', name: 'read_file', args: { path: 'TODO.md' } }] };
  },
};
const e = await exploreProject(root, { size: 2000, client: reader });
check('explore: a brief', !!e && e.brief.includes('the brief'));
check('explore: state files hidden', !got.some(m => m.role === 'tool' && m.name === 'read_file' && /secret/.test(m.content)) && !e.brief.includes('CHANGELOG.md'));

/* explore: two rounds with nothing new force the round without tools */
let rounds = 0;
let lastHadTools = true;
const loop = {
  chat: async (m, o) => {
    rounds++;
    lastHadTools = !!o.tools;
    return o.tools ? { content: '', toolCalls: [{ id: `g${rounds}`, name: 'list_directory', args: { dir: '.' } }] } : { content: 'done' };
  },
};
await exploreProject(root, { size: 2000, client: loop, preload: 0 });
check(`stale cap (${rounds} rounds)`, rounds === 3 && !lastHadTools);

/* fallback: explore answers nothing, recon answers */
const flaky = { chat: async (m, o) => ({ content: /facts the harness|Use only the facts/.test(m[0].content) ? 'from recon' : '' }) };
const r = await runBrief(root, d, { size: 2000, client: flaky });
check('explore fails, recon answers', r?.how === 'recon' && r.brief.includes('from recon'));
check('explicit explore does not fall back', (await runBrief(root, parseBrief('explore'), { size: 2000, client: flaky })) === null);

const dead = { chat: async () => { throw Object.assign(new Error('no response - connection appears dead'), { timedOut: true }); } };
let asked = 0;
check('a dead server is not asked twice', (await runBrief(root, d, { size: 2000, client: { chat: (...a) => (asked++, dead.chat(...a)) } })) === null && asked === 1);

/* explore: grep does not find what is in a state file */
let found = null;
let step = 0;
const greper = {
  chat: async m => {
    found = m;
    return step++ ? { content: 'b' } : { content: '', toolCalls: [{ id: 'q', name: 'grep', args: { pattern: 'secret|Demo' } }, { id: 'q2', name: 'grep', args: { pattern: 'secret', path: 'TODO.md' } }, { id: 'q3', name: 'grep', args: { pattern: 'secret|Demo', context: 2 } }] };
  },
};
await exploreProject(root, { size: 2000, client: greper, preload: 0 });
const greps = found.filter(x => x.role === 'tool' && x.name === 'grep');
check('grep answers', greps.length === 3 && greps[0].content.includes('Demo'));
check('grep hides state files', greps.every(x => !/secret/.test(x.content)));

/* container root */
const box = `${base}/box`;
await runCommand(`mkdir -p '${box}' && cd '${box}' && for p in a b c d; do git init -q $p && echo "# proj $p" > $p/README.md && : > $p/Makefile && git -C $p add .; done; mkdir plain`);
check('container root found', isContainerRoot(box) && !isContainerRoot(root));
const list = await containerBrief(box, 4000);
check('one line per child', list.includes('4 git repositories') && list.includes('a/ (2 files): proj a') && list.includes('Makefile (4)'));
const short = await containerBrief(box, 190);
check('tight: every child stays named', ['a', 'b', 'c', 'd'].every(n => new RegExp(`\\b${n}\\b`).test(short.slice(short.indexOf('\n')))) && !short.includes('more'));
check('capped', /\+\d+ more$/.test(await containerBrief(box, 128)));
check('runBrief takes it without a model', (await runBrief(box, d, { size: 2000 })).how === 'container');

/* the pane names what is sent: the same files as in the message, also when the budget is tight */
const big = `${base}/big`;
await runCommand(`mkdir -p '${big}/d1' '${big}/d2' '${big}/d3'`);
const fill = (p, n, line) => writeFile(`${big}/${p}`, Array.from({ length: n }, (_, i) => line(i)).join('\n'));
for(const p of ['README.md', 'CLAUDE.md', 'Makefile', 'CMakeLists.txt', 'package.json']) fill(p, 300, i => `line ${i} of ${p}, see README.md`);
for(const i of [1, 2, 3]) fill(`d${i}/README.md`, 100, n => `about CLAUDE.md ${n} in d${i}`);
for(const size of [3000, 32768]) {
  const lines = [];
  let sent = '';
  const client = { capabilities: async () => ['completion', 'tools'], chat: async (m, o) => ((sent = m[1].content), { content: 'ok' }) };
  await reconProject(big, { spec: d, size, model: 'm', client, onProgress: l => lines.push(l) });

  const named = lines.flatMap(l => /^recon: head (\S+)/.exec(l)?.[1] ?? []).sort();
  const real = [...sent.matchAll(/^## (\S+)$/gm)].map(x => x[1]).sort();
  check(`heads listed = heads sent (${size}: ${named} / ${real})`, named.length && named.join() === real.join());
  const refs = lines.flatMap(l => /^recon: refs (\S+)/.exec(l)?.[1] ?? []);
  const after = sent.split('References and URLs:\n')[1] ?? '';
  check(`refs listed are in the message (${size})`, refs.every(p => after.includes(`${p}:`)));
  check('tool support and no tools offered', lines.some(l => l === 'recon: m can call tools; recon offers none: one call, it sees only the above'));
}
for(const [capabilities, word] of [[async () => ['completion'], 'cannot call tools'], [async () => null, 'tool support unknown'], [undefined, 'tool support unknown']]) {
  const lines = [];
  await exploreProject(root, { size: 2000, model: 'm', client: { capabilities, chat: async () => ({ content: 'x' }) }, onProgress: l => lines.push(l) });
  check(word, lines.some(l => l.startsWith(`explore: m ${word}; offered: list_directory, read_file, grep`)));
  check('preloads named', lines.some(l => /^explore: preloaded README\.md  \d+ chars$/.test(l)));
}

/* a doc too big for read_file is preloaded by its start, not by the refusal */
fill('README.md', 40000, i => `# big readme line ${i}`);
let first = null;
await exploreProject(big, { size: 2000, preload: 5, model: 'm', client: { chat: async m => ((first ??= m.map(x => x.content).join('\n')), { content: 'x' }) } });
check('big file: its start is sent', first.includes('# big readme line 0') && !/is too large/.test(first));

await runCommand(`rm -rf '${base}'`);
console.log('test-brief-spec: ok');
