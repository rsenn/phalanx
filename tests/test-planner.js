/* test-planner.js: the pure parts of the web planner (lib/planner/). */
import { providerPrefix } from '../lib/agent/provider-prefix.js';
import { parseAgent, parseMonitor, systemPrompt, resolveOptions, workerWatch, completeOption, agentSynopsis, expandModel, modelFault } from '../lib/planner/agent-options.js';
import { turnReport } from '../lib/planner/review-report.js';
import { parseAnchors, checkAnchor } from '../lib/planner/anchors.js';
import { fitReply } from '../lib/planner/fit-reply.js';
import { createRecon, projectRecon } from '../lib/planner/recon.js';
import { parseReply } from '../lib/planner/protocol.js';
import { listWithSubmodules } from '../lib/project/project-brief.js';
import { exit } from 'std';
import { exec, realpath as osRealpath, setTimeout } from 'os';
import { transcriptDir, transcriptName } from '../lib/planner/run.js';
import { cacheDir } from '../lib/session/session-cache.js';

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
eq('close without an id: the only agent', [parseAgent('close').ok, parseAgent('close').id], [true, null]);
eq('unknown, bad value, not name=value', parseAgent('m x=1 mode=slow word').errors.length, 3);
eq('only main is a target', parseAgent('m watches=agent-1').ok, false);
eq('drives excludes watches', parseAgent('m drives=main watches=main').ok, false);
eq('expand braced model', expandModel('bridge:{gemini,deepseek,qwen}'), ['bridge:gemini', 'bridge:deepseek', 'bridge:qwen']);
eq('plain model unchanged', expandModel('bridge:gemini'), ['bridge:gemini']);
eq('braced parses as start', parseAgent('bridge:{a,b} turns=60').action, 'start');
eq('chat= needs a bridge', parseAgent('ollama/qwen chat=new').ok, false);
eq('name starting with a subcommand word is accepted', parseAgent('ollama:lfm3 name=listener').ok, true);
eq('name starting with a subcommand word is accepted (onboard)', parseAgent('ollama:lfm3 name=onboard').ok, true);
eq('name that is a subcommand word is refused', parseAgent('ollama:lfm3 name=on').ok, false);
eq('name that is a subcommand word is refused (list)', parseAgent('ollama:lfm3 name=list').ok, false);
eq('name of 33 characters is refused', parseAgent('ollama:lfm3 name=' + 'a'.repeat(33)).ok, false);
eq('name of 32 characters is accepted', parseAgent('ollama:lfm3 name=' + 'a'.repeat(32)).ok, true);
eq('recommended', resolveOptions({}).mode, { value: 'manual', from: 'recommended' });

/* an on= that was said: reports in any mode */
const watched = (typed, mode = 'manual', kept = {}) => workerWatch(resolveOptions(typed, kept), mode);
eq('default on= watches in auto only', [watched({}), watched({}, 'auto')], [0, 4]);
eq('on=rounds:N watches in manual', [watched({ on: 'rounds:2' }), watched({}, 'manual', { on: 'rounds:7' })], [2, 7]);
eq('on=turn: trouble only', watched({ on: 'turn' }, 'auto'), Infinity);
eq('no interrupt, no watch', watched({ on: 'rounds:2', allow: 'explore' }), 0);
eq('on= implies monitor=on', [resolveOptions({ on: 'turn' }).monitor.value, resolveOptions({ on: 'turn', monitor: 'off' }).monitor.value, resolveOptions({}).monitor.value], ['on', 'off', 'off']);

/* modelFault: a word no list has is refused, with no list it is accepted */
const NO = 'not a model (/model list)';
eq('an unknown bridge is refused', modelFault('bridge:nosuchmodelxyz'), `bridge:nosuchmodelxyz: ${NO}`);
eq('a known bridge is fine', modelFault('bridge:gemini', { ollama: ['llama3'], remote: ['gpt-4'], local: true }), '');
eq('an unknown ollama: model is refused', modelFault('ollama:nosuchmodelxyz', { ollama: ['llama3'], remote: ['gpt-4'] }), `ollama:nosuchmodelxyz: ${NO}`);
eq('an unknown ollama/ model is refused', modelFault('ollama/nosuchmodelxyz', { ollama: ['llama3'], remote: ['gpt-4'] }), `ollama/nosuchmodelxyz: ${NO}`);
eq('a :latest name is accepted', modelFault('ollama:llama3', { ollama: ['llama3:latest'], remote: ['gpt-4'] }), '');
eq('an empty ollama list accepts', modelFault('ollama:nosuchmodelxyz', { ollama: [], remote: ['gpt-4'] }), '');
eq('an unknown freellm: model is refused', modelFault('freellm:nosuchmodelxyz', { remote: ['gpt-4'] }), `freellm:nosuchmodelxyz: ${NO}`);
eq('an unknown openai: model is refused', modelFault('openai:nosuchmodelxyz', { remote: ['gpt-4'] }), `openai:nosuchmodelxyz: ${NO}`);
eq('a known openai: model is fine', modelFault('openai:gpt-4', { remote: ['gpt-4'] }), '');
eq('an empty remote list accepts', modelFault('openai:nosuchmodelxyz', { remote: [] }), '');
eq('a bare word is looked up locally when local', modelFault('nosuchmodelxyz', { ollama: ['llama3'], remote: ['gpt-4'], local: true }), `nosuchmodelxyz: ${NO}`);
eq('a bare word is looked up remotely otherwise', modelFault('nosuchmodelxyz', { ollama: ['llama3'], remote: ['gpt-4'], local: false }), `nosuchmodelxyz: ${NO}`);
eq('a bare word is accepted locally', modelFault('llama3', { ollama: ['llama3'], remote: [], local: true }), '');
eq('no list accepts everything', modelFault('nosuchmodelxyz'), '');
eq('auto is always accepted', modelFault('auto', { remote: [] }), '');
eq('auto:... is always accepted', modelFault('auto:anything', { remote: ['gpt-4'] }), '');
eq('fusion is always accepted', modelFault('fusion', { ollama: [], remote: [], local: true }), '');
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

/* a file git ignores: not listed, read by its exact path only */
const ignored = { 'notes/a.md': 'status one', '.env': 'TOKEN=x', '.git/config': 'url', 'private/k.txt': 'x' },
  gated = createRecon({ root: '/p', files: [], hidden: p => p.startsWith('private/'), read: p => ignored[p] ?? null, realpath: p => p.replace('/p/notes/../', '/p/') }),
  got = async path => fitReply([await gated.call('file', { path })], 600).text;
eq('an ignored file by its path', (await got('notes/a.md')).includes('status one'), true);
eq('not listed, searched or opened otherwise', [gated.files, gated.open('notes/a.md'), (await gated.call('grep', { pattern: 'status' })).variants[0].text.includes('notes/')], [[], null, false]);
eq('never a secret, .git or never-send file', await Promise.all(['.env', 'notes/../.env', '.git/config', 'private/k.txt', 'notes/../private/k.txt'].map(async p => (await got(p)).includes('not available'))), [true, true, true, true, true]);

/* a range too long for one message: its first lines, not an outline */
const long = Array.from({ length: 300 }, (_, i) => `int v${i + 1};`).join('\n'),
  ranged = createRecon({ root: '/p', files: ['long.c'], read: () => long, realpath: p => p }),
  part = fitReply([await ranged.call('file', { path: 'long.c', from: 100, to: 250 })], 600).text;
eq('a long range comes as far as it fits', [part.includes('outline only'), part.includes('100: int v100;'), /\n\d+: int v\d+;\n\[cut:/.test(part), part.length <= 600], [false, true, true, true]);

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
  answer = async (name, args) => fitReply([await recon.call(name, args)], 4000).text;

const rootList = async args => (await answer('list', args)).replace(/^.*\n/, '');
eq('. and ./ are the root', [await rootList({ in: './' }), await rootList({ in: '.' })], [await rootList({}), await rootList({})]);
eq('a secret file is not listed', recon.files.includes('.env'), false);
eq('nor read', (await answer('file', { path: '.env' })).includes('not available'), true);
eq('nor found', (await answer('grep', { pattern: 'f-secret' })).includes('TOKEN'), false);
eq('a link out is not followed', [recon.open('link.txt'), (await answer('grep', { pattern: 'outside' })).includes('(no match)')], [null, true]);
eq('outside the project', recon.open('../x'), null);
eq('a key is blanked', [recon.open('src/a.js').includes('[redacted]'), recon.open('src/a.js').includes('sk-abc')], [true, false]);
eq('grep is sorted', (await answer('grep', { pattern: 'import' })).indexOf('src/b.js') < (await answer('grep', { pattern: 'import' })).indexOf('tests/'), true);
eq('grep takes the shell form', await answer('grep', { pattern: 'import src/' }), await answer('grep', { pattern: 'import', in: 'src/' }));
eq('words that name no path stay one pattern', (await answer('grep', { pattern: 'import nowhere/' })).includes('grep import nowhere/'), true);
eq('grep retries without case', (await answer('grep', { pattern: '\\bEXPORT FUNC\\b' })).includes('without case'), true);
eq('bad regexp is literal', (await answer('grep', { pattern: 'f(' })).includes('src/a.js'), true);
eq('imports both ways', (await answer('imports', { path: 'src/a.js' })).includes('imported by: src/b.js, tests/test-a.js'), true);
eq('heads', (await answer('heads')).includes('## part'), true);
eq('a tree too big is counted per entry', (await createRecon({ root: '/r', files: ['v/a/x/1.c', 'v/a/2.c', 'v/b/3.c', 'v/4.c'], read: () => '', realpath: p => p }).call('list', { in: 'v' })).variants[2].text, 'v/4.c\nv/a/ (2)\nv/b/ (1)');
eq('the index names root files and counts directories', createRecon({ root: '/r', files: ['a.js', 'junk.log', 'lib/x.js', 'lib/sub/y.js', 'out/z'], tracked: ['a.js', 'lib/x.js', 'lib/sub/y.js'], read: () => '', realpath: p => p }).index().variants.map(v => v.text), [
  'a.js\nlib/ (1)\nlib/sub/ (1)\n(2 untracked files not counted: list shows them)',
  'a.js\nlib/ (2)\n(2 untracked files not counted: list shows them)',
]);
const blocks = 'WRITE_FILE: `a.md`\n```\nx\n```\nEND_FILE';
eq('an accept beside file blocks is a patch', [parseReply(`{"accept": true}\n${blocks}`).kind, parseReply(`{"accept": true}\n${blocks}`).value], ['patch', [{ path: 'a.md', content: 'x\n' }]]);
eq('another kind beside them is not', parseReply(`{"done": "y"}\n${blocks}`).kind, null);
eq('unknown call', (await answer('constructor')).includes('no such call'), true);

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
    read = async (name, args) => (await sub.call(name, args)).variants[0].text;
  eq('submodule files', sub.files, ['.gitmodules', 't.c', 'third party/lib/.gitignore', 'third party/lib/a.c', 'third party/lib/new.c']);
  eq('the root leaves submodules out, and says so', [await read('list'), await read('grep', { pattern: 'needle' })], ['.gitmodules\nt.c\nthird party/lib/ (submodule, 3 files: give it as "in")', '(no match)\nthird party/lib/ (submodule, 3 files: give it as "in")']);
  eq('grep and file reach inside', [(await read('grep', { pattern: 'needle', in: 'third party' })).includes('a.c'), await read('file', { path: 'third party/lib/a.c' })], [true, '1: needle\n2: ']);
  exec(['rm', '-rf', tmp]);
}

/* a long search lets timers run, ends when stopped, and no key matches */
{
  const files = Array.from({ length: 400 }, (_, i) => `f${i}.c`),
    big = 'int x;\n'.repeat(3000) + 'word\n';
  let stop = false,
    ticks = 0;
  const slow = createRecon({ root: '/r', files, read: () => big, realpath: p => p, stopped: () => stop }),
    text = async args => (await slow.call('grep', args)).variants[0].text,
    tick = () => ((ticks++, on) && setTimeout(tick, 10));
  let on = true;
  setTimeout(tick, 10);
  const miss = await text({ pattern: 'zzq' });
  on = false;
  eq('a search lets timers run', [miss, ticks > 2], ['(no match)', true]);
  eq('many matches are counted only', (await slow.call('grep', { pattern: 'word|int' })).variants.map(v => v.note), ['1200400 matches, counts only']);
  stop = true;
  eq('a stopped search says so', await text({ pattern: 'zzq' }), '(stopped)');

  const key = `sk-${'q'.repeat(30)}`,
    held = createRecon({ root: '/r', files: ['k.js'], read: () => `const k = '${key}';\n`, realpath: p => p });
  eq('a match inside a key is none', (await held.call('grep', { pattern: 'qqqq' })).variants[0].text, '(no match)');
}

{
  const on = parseAgent('monitor agent-1 on monitor-tools=off'),
    bare = parseAgent('monitor agent-1');
  const bad = parseAgent('monitor agent-1 mode=auto');

  if(!on.ok || on.id !== 'agent-1' || on.values.monitor !== 'on' || on.values['monitor-tools'] !== 'off') throw new Error(`monitor on: ${JSON.stringify(on)}`);
  if(!bare.ok || Object.keys(bare.values).length) throw new Error(`bare monitor: ${JSON.stringify(bare)}`);
  if(bad.ok) throw new Error('monitor takes only its own options');

  const noId = parseAgent('monitor off');
  if(!noId.ok || noId.id !== null || noId.values.monitor !== 'off') throw new Error(`monitor without id: ${JSON.stringify(noId)}`);
  const set = parseAgent('monitor act=ask on=rounds:5');
  if(!set.ok || set.id !== null || set.values.act !== 'ask' || set.values.on !== 'rounds:5') throw new Error(`monitor act: ${JSON.stringify(set)}`);
  if(parseAgent('monitor agent-1 on=failure').ok || parseAgent('monitor agent-1 act=now').ok) throw new Error('monitor: unknown act or on');
  if(!parseAgent('show').ok || !parseAgent('close').ok || parseAgent('say').ok) throw new Error('only say needs an id');

  const same = (a, want) => JSON.stringify([parseMonitor(a).target, parseMonitor(a).values]) === JSON.stringify(want);
  if(!same('', [null, {}]) || !same('agent-1', ['agent-1', {}]) || !same('off', [null, { monitor: 'off' }])) throw new Error('/monitor: target');
  if(!same('ollama:lfm3 auto rounds:3', ['ollama:lfm3', { act: 'auto', on: 'rounds:3' }])) throw new Error('/monitor: act and on');
  if(!same('agent-1 tools', ['agent-1', { 'monitor-replies': 'off', 'monitor-tools': 'on' }])) throw new Error('/monitor: named channels only');
  if(!same('replies=600 tools=50 results=90 reasoning=0', [null, { 'monitor-reply-max': '600', 'monitor-args-max': '50', 'monitor-result-max': '90', 'monitor-reasoning-max': '0' }])) throw new Error('/monitor: sizes');
  for(const bad of ['replies=0', 'tools=x', 'results=', 'reasoning=-1', 'replies=1 replies=2']) if(parseMonitor(bad).ok) throw new Error(`/monitor accepts ${bad}`);
  const turn = [{ role: 'assistant', content: 'c'.repeat(50), reasoning: 'r'.repeat(50), toolCalls: [{ id: '1', name: 'run', args: { command: 'a'.repeat(50) } }] }, { role: 'tool', toolCallId: '1', content: 'o'.repeat(50) }];
  const cut = turnReport(turn, { max: { reply: 10, args: 11, result: 12, reasoning: 13 } });
  for(const [c, n] of [['c', 10], ['a', 11], ['o', 12], ['r', 13]]) if(!cut.includes(c.repeat(n - 1)) || cut.includes(c.repeat(n + 1))) throw new Error(`report size of ${c}: ${cut}`);
  if(turnReport(turn).includes('REASONING')) throw new Error('reasoning is sent only when sized');
  if(!same('system="answer in German" role=@r.md', [null, { system: 'answer in German', role: '@r.md' }])) throw new Error('/monitor: role and system');
  if(!same('agent-1 role="You watch a coder."', ['agent-1', { role: 'You watch a coder.' }])) throw new Error('/monitor: quoted role');
  for(const bad of ['role=monitr', 'system=', 'system="x', 'off system=x']) if(parseMonitor(bad).ok) throw new Error(`/monitor accepts ${bad}`);
  const read = f => ({ 'r.md': 'from a file\n' })[f] ?? null;
  if(systemPrompt('planner', undefined, read) !== '' || systemPrompt('@r.md', 'and this', read) !== 'from a file\n\nand this' || systemPrompt('r.md', '@r.md', read) !== 'from a file\n\nfrom a file') throw new Error('system prompt');
  let missing = '';
  if(parseAgent('bridge:deepseek role=\'"Try\'').errors.length || systemPrompt('"Try', undefined, read) !== 'Try' || systemPrompt('"Try it"', undefined, read) !== 'Try it') throw new Error('a quoted word is a role text');
  try { systemPrompt('monitor', '@gone', read); } catch(e) { missing = e.message; }
  if(missing !== 'system=: cannot read gone') throw new Error(`missing file: ${missing}`);
  for(const bad of ['agent-1 agent-2', 'show auto', 'agent-1 off auto', 'agent-1 rounds:0', 'agent-1 act=auto']) if(parseMonitor(bad).ok) throw new Error(`/monitor accepts ${bad}`);
}

{
  const real = osRealpath('.')[0].split('/').pop();
  eq('transcriptName for .', transcriptName('.', 5), `${real}-5.md`);
  eq('transcriptName for ./', transcriptName('./', 5), `${real}-5.md`);
  eq('transcriptName for /a/proj/', transcriptName('/a/proj/', 5), 'proj-5.md');
  eq('transcriptName for /', transcriptName('/', 5), 'root-5.md');
  eq('transcripts are in the cache', transcriptDir().endsWith('/phalanx/planner') && transcriptDir() === `${cacheDir()}/planner`, true);
}

/* J15: another provider's model is not checked against this one's list */
eq('gemini: from a gateway session', modelFault('gemini:x', { remote: ['a'], own: 'freellm', named: providerPrefix('gemini:x') }), '');
eq('freellm: from a groq session', modelFault('freellm:x', { remote: ['a'], own: 'groq', named: providerPrefix('freellm:x') }), '');
eq('the own provider is still checked', modelFault('freellm:x', { remote: ['a'], own: 'freellm', named: providerPrefix('freellm:x') }) !== '', true);

/* a chat page renders unfenced content, so the block is refused by name */
{
  const bare = 'WRITE_FILE: plan.md\nPlan\nSteps\nEND_FILE\nCHECK: test -f plan.md';
  const fenced = 'WRITE_FILE: a.md\n~~~~\n# a\n~~~~\nEND_FILE';

  eq('unfenced file block', [parseReply(bare).kind, parseReply(bare).error.includes('plan.md is not inside a code block')], [null, true]);
  eq('unfenced beside an accept', parseReply('```json\n{"accept": true}\n```\n' + bare).kind, null);
  eq('unfenced beside a fenced one', parseReply(fenced + '\n' + bare).kind, null);
  eq('a header only mentioned', parseReply('```json\n{"accept": true}\n```\nWRITE_FILE: a.md').kind, 'accept');
}

console.log(failed ? `${failed} failed` : 'planner: all ok');
exit(failed ? 1 : 0);
