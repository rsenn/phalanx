/* test-planner.js: the pure parts of the web planner (lib/planner/). */
import { parseAgent, resolveOptions, completeOption, agentSynopsis, expandModel } from '../lib/planner/agent-options.js';
import { parseAnchors, checkAnchor } from '../lib/planner/anchors.js';
import { fitReply } from '../lib/planner/fit-reply.js';
import { createRecon, projectRecon } from '../lib/planner/recon.js';
import { listWithSubmodules } from '../lib/project/project-brief.js';
import { exit } from 'std';
import { exec } from 'os';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};

/* options */
eq('bare /agent opens the dialog', parseAgent('').action, 'dialog');
eq('start', parseAgent('bridge:deepseek role=planner feed=brief,turns:4 system="be short"').values, { role: 'planner', feed: 'brief,turns:4', system: 'be short' });
eq('say', (({ id, text }) => [id, text])(parseAgent('say agent-1 look again')), ['agent-1', 'look again']);
eq('close needs an id', parseAgent('close').ok, false);
eq('unknown, bad value, not name=value', parseAgent('m x=1 mode=slow word').errors.length, 3);
eq('only main is a target', parseAgent('m watches=agent-1').ok, false);
eq('drives excludes watches', parseAgent('m drives=main watches=main').ok, false);
eq('expand braced model', expandModel('bridge:{gemini,deepseek,qwen}'), ['bridge:gemini', 'bridge:deepseek', 'bridge:qwen']);
eq('plain model unchanged', expandModel('bridge:gemini'), ['bridge:gemini']);
eq('braced parses as start', parseAgent('bridge:{a,b} turns=60').action, 'start');
eq('chat= needs a bridge', parseAgent('ollama/qwen chat=new').ok, false);
eq('recommended', resolveOptions({}).mode, { value: 'manual', from: 'recommended' });
eq('typed beats remembered', resolveOptions({ mode: 'manual' }, { mode: 'auto' }).mode.from, 'typed');
eq('remembered', resolveOptions({}, { mode: 'auto' }).mode, { value: 'auto', from: 'remembered' });
eq('stale remembered value is dropped', resolveOptions({}, { mode: 'turbo' }).mode.from, 'recommended');
eq('a watcher drives nothing', resolveOptions({ watches: 'main' }).drives, undefined);
eq('complete a name', completeOption('ro'), ['role=', 'rounds=']);
eq('complete a value', completeOption('mode=a'), ['mode=auto']);
eq('complete in a list', completeOption('feed=brief,i'), ['feed=brief,index']);
eq('synopsis', agentSynopsis().startsWith('/agent MODEL [tools=emulated|recon|native|none]'), true);

eq('say keeps quotes and spacing', parseAgent("say agent-1 don't  guess \"here\"").text, 'don\'t  guess "here"');
eq('open quote', parseAgent('m system="be short').ok, false);
eq('model missing', parseAgent('role=monitor').ok, false);
eq('typed drives drops a remembered watches', resolveOptions({ drives: 'main' }, { watches: 'main' }).watches, undefined);
eq('a monitor watches', [resolveOptions({ role: 'monitor' }).watches?.value, resolveOptions({ role: 'monitor' }).drives], ['main', undefined]);
eq('no chat= without a bridge', resolveOptions({}, {}, 'ollama/qwen').chat, undefined);

/* anchors */
const files = { 'a.js': 'one\nfunction f(x) {\n  return x;\n}\nfunction g() {\n  return 1;\n}\n' },
  check = s => checkAnchor(parseAnchors('anchor: ' + s)[0], p => files[p] ?? null);

eq('several anchors', parseAnchors('do this\nanchor: a.js:2\n- anchor: `a.js  function g()`\n').length, 2);
eq('by line', check('a.js:2').text, 'function f(x) {');
eq('moved line', [check('a.js:1 | function g()').line, check('a.js:1 | function g()').moved], [5, true]);
eq('by signature', check('a.js   function   f(x)').line, 2);
eq('ambiguous', check('a.js return').ok, false);
eq('gone', check('a.js function h()').ok, false);
eq('text without a bar', check('a.js:1 function g()').line, 5);
eq('bare line is unverified', check('a.js:2').unverified, true);
eq('backticks in the text stay', parseAnchors('anchor: a.js:3 | const s = `x`;')[0].text, 'const s = `x`;');
eq('no file', check('b.js:1').error, 'no such file');
eq('outside', check('../a.js:1').ok, false);
eq('past the end', check('a.js:99').ok, false);

/* fitting */
const v = (n, note) => ({ text: 'x'.repeat(n), note }),
  item = (title, sizes, start = 0) => ({ title, variants: sizes.map(n => v(n)), start });

let r = fitReply([item('a', [50]), item('b', [900, 300, 40])], 500);
eq('narrows the large one', r.used, [0, 1]);
r = fitReply([item('a', [400, 100], 1)], 500);
eq('widens when there is room', r.used, [0]);
r = fitReply([item('a', [20]), item('b', [2000])], 500);
eq('cuts when nothing narrower is left', [r.text.length <= 500, r.text.includes('x'.repeat(20)), r.text.includes('[cut:')], [true, true, true]);
eq('same input, same message', fitReply([item('a', [20]), item('b', [2000])], 500).text, r.text);

/* recon: an in-memory project; link.txt resolves to outside */
const project = {
    'src/b.js': "import { f } from './a.js';\nf();\n",
    'src/a.js': 'export function f() {}\nconst k = "sk-abcdefghijklmnopqrstuvwx";\n',
    'tests/test-a.js': "import { f } from '../src/a.js';\n",
    '.env': 'TOKEN=f-secret\n',
    'link.txt': 'f outside\n',
    'README.md': '# title\ntext\n## part\n',
  },
  recon = createRecon({ root: '/p', files: Object.keys(project), read: p => project[p] ?? null, realpath: p => (p.endsWith('link.txt') ? '/etc/passwd' : p) }),
  answer = (name, args) => fitReply([recon.call(name, args)], 4000).text;

const rootList = args => answer('list', args).replace(/^.*\n/, '');
eq('. and ./ are the root', [rootList({ in: './' }), rootList({ in: '.' })], [rootList({}), rootList({})]);
eq('a secret file is not listed', recon.files.includes('.env'), false);
eq('nor read', answer('file', { path: '.env' }).includes('not available'), true);
eq('nor found', answer('grep', { pattern: 'f-secret' }).includes('TOKEN'), false);
eq('a link out is not followed', [recon.open('link.txt'), answer('grep', { pattern: 'outside' }).includes('(no match)')], [null, true]);
eq('outside the project', recon.open('../x'), null);
eq('a key is blanked', [recon.open('src/a.js').includes('[redacted]'), recon.open('src/a.js').includes('sk-abc')], [true, false]);
eq('grep is sorted', answer('grep', { pattern: 'import' }).indexOf('src/b.js') < answer('grep', { pattern: 'import' }).indexOf('tests/'), true);
eq('grep retries without case', answer('grep', { pattern: '\\bEXPORT FUNC\\b' }).includes('without case'), true);
eq('bad regexp is literal', answer('grep', { pattern: 'f(' }).includes('src/a.js'), true);
eq('imports both ways', answer('imports', { path: 'src/a.js' }).includes('imported by: src/b.js, tests/test-a.js'), true);
eq('heads', answer('heads').includes('## part'), true);
eq('a tree too big is counted per entry', createRecon({ root: '/r', files: ['v/a/x/1.c', 'v/a/2.c', 'v/b/3.c', 'v/4.c'], read: () => '', realpath: p => p }).call('list', { in: 'v' }).variants[2].text, 'v/4.c\nv/a/ (2)\nv/b/ (1)');
eq('unknown call', answer('constructor').includes('no such call'), true);

/* a new file is listed before its commit, an ignored one is not */
{
  const dir = `/tmp/phalanx-test-list-${Date.now()}`;
  exec(['sh', '-c', `git init -q ${dir} && cd ${dir} && echo '*.o' >.gitignore && touch new.c skip.o`]);
  eq('project list', (await listWithSubmodules(dir)).files.sort(), ['.gitignore', 'new.c']);
  exec(['rm', '-rf', dir]);
}

/* a submodule's files are listed, searched and read like the project's own */
{
  const tmp = `/tmp/phalanx-test-sub-${Date.now()}`;
  exec(['sh', '-c', `git init -q ${tmp}/lib && cd ${tmp}/lib && echo needle >a.c && echo k >.env && echo '*.o' >.gitignore && git add -f . && git -c user.email=a@b -c user.name=a commit -qm a && git init -q ${tmp}/top && cd ${tmp}/top && git -c protocol.file.allow=always submodule --quiet add ../lib 'third party/lib' && touch 'third party/lib/new.c' 'third party/lib/skip.o' t.c`]);
  const sub = await projectRecon(`${tmp}/top`),
    read = (name, args) => sub.call(name, args).variants[0].text;
  eq('submodule files', sub.files, ['.gitmodules', 't.c', 'third party/lib/.gitignore', 'third party/lib/a.c', 'third party/lib/new.c']);
  eq('the root leaves submodules out, and says so', [read('list'), read('grep', { pattern: 'needle' })], ['.gitmodules\nt.c\nthird party/lib/ (submodule, 3 files: give it as "in")', '(no match)\nthird party/lib/ (submodule, 3 files: give it as "in")']);
  eq('grep and file reach inside', [read('grep', { pattern: 'needle', in: 'third party' }).includes('a.c'), read('file', { path: 'third party/lib/a.c' })], [true, '1: needle\n2: ']);
  exec(['rm', '-rf', tmp]);
}

console.log(failed ? `${failed} failed` : 'planner: all ok');
exit(failed ? 1 : 0);
