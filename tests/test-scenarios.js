/* test-scenarios.js: the scenario checks, with a scripted client */
import { SCENARIOS, numberBlocks, applyRef, scriptOf, lineRefs, runSandboxed, parseBenchArgs, BENCH_USAGE, sweepModels } from '../lib/project/scenarios.js';
import { exchangeView, colorXml, colorText } from '../lib/project/scenario-view.js';
import { stripAnsi } from 'terminal';
import { logOf, checkTriage, checkPick, checkRepair, checkMessage, checkReview, commitDiff } from '../lib/project/scenario-jobs.js';
import { handoffText } from '../lib/project/scenario-handoff.js';
import { searchTask, taskWords } from '../lib/project/task-search.js';
import { showMode } from '../lib/project/scenarios.js';
import { loadFile, popen } from 'std';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-scenarios: ${what}`);
};
const cases = name => JSON.parse(loadFile(`tools/scenarios/${name}.json`));
const fake = (...replies) => ({ chat: async () => replies.shift() ?? { content: 'done' } });
const call = (name, args) => ({ content: '', toolCalls: [{ id: name, name, args }] });

/* blocks and the refusals */
const { blocks, text } = numberBlocks('a.js\n```js\nx\n```\n<<<<<<< SEARCH\ny\n=======\nz\n>>>>>>> REPLACE');
check('three blocks', blocks.join() === 'x,y,z' && text.includes('[block 3]'));
const files = { 'a.js': 'x\nx\ny\n' };
const apply = (name, args) => applyRef(files, blocks, 'a.js', name, args);
check('ambiguous old', /exactly once/.test(apply('edit_file', { path: 'a.js', old: 1, new: 2 })));
check('unnamed path', /does not name/.test(apply('edit_file', { path: 'b.js', old: 2, new: 3 })));
check('bad number', /block numbers/.test(apply('edit_file', { path: 'a.js', old: 9, new: 3 })));
check('no overwrite', /exists/.test(apply('write_file', { path: 'a.js', content: 1 })));
check('edit', apply('edit_file', { path: 'a.js', old: 2, new: 3 }) === 'ok' && files['a.js'] === 'x\nx\nz\n');

/* edit: right and swapped references */
const prose = cases('edit')[0];
check('edit passes', (await SCENARIOS.edit(fake(call('edit_file', { path: 'lib/math.js', old: 1, new: 2 })), prose)).pass);
check('swapped fails', !(await SCENARIOS.edit(fake(call('edit_file', { path: 'lib/math.js', old: 2, new: 1 })), prose)).pass);

/* shell: every case is solvable, a wrong script fails, the box hides home */
const work = popen('mktemp -d', 'r').readAsString().trim();
const solutions = {
  'count-todo': "grep -r --include='*.c' TODO src | wc -l",
  'rename-ext': 'for f in *.jpeg; do mv -- "$f" "${f%.jpeg}.jpg"; done',
  'top-ip': "awk '{print $1}' access.log | sort | uniq -c | sort -rn | head -2 | awk '{print $1, $2}'",
  'bump-version': 'IFS=. read a b c < VERSION; echo "$a.$b.$((c+1))" | tee VERSION',
  dedupe: "awk '!s[$0]++' list.txt > t && mv t list.txt",
};
for(const c of cases('shell')) {
  const r = await SCENARIOS.shell(fake({ content: `\`\`\`bash\n${solutions[c.id]}\n\`\`\`` }), c, { work });
  check(`shell ${c.id}: ${r.note}`, r.pass);
}
/* one correction after the test run; OK keeps the script */
const block = s => ({ content: '```bash\n' + s + '\n```' });
const fixed = await SCENARIOS.shell(fake(block('echo 4'), block(solutions['count-todo'])), cases('shell')[0], { work });
check(`shell corrected: ${fixed.note}`, fixed.pass && fixed.note === 'corrected');
check('shell OK keeps it', (await SCENARIOS.shell(fake(block(solutions.dedupe), { content: 'OK' }), cases('shell')[4], { work })).pass);
check('wrong script', !(await SCENARIOS.shell(fake({ content: 'echo 4' }), cases('shell')[0], { work })).pass);
check('no home', runSandboxed('ls /home 2>/dev/null | wc -l', work).out === '0\n');
check('script of a reply', scriptOf('text\n```sh\nls\n```') === 'ls\n');

/* the search before the model: words, ranking, no look into the benchmark */
check('task words', taskWords('The files where run_command reads tokens').join() === 'run_command,token');
const found = await searchTask('.', 'run_command without a command says what is missing');
check('search finds the file', found.some(f => f.path === 'lib/agent/tool-requests.js') && found[0].hits.length > 0);
check('search skips its own files', !found.some(f => /scenario/.test(f.path)));

/* recon: facts and line references */
check('line refs', JSON.stringify(lineRefs('tests/test-scenarios.js:1 nope.js:3', '.')) === '{"refs":2,"valid":1}');
const c = cases('recon')[4];
const r = await SCENARIOS.recon(fake(call('grep', { pattern: 'placement', path: 'lib' }), { content: 'placement in lib/project/model-score.js:1' }), c, {});
check(`recon passes: ${r.note}`, r.pass);

/* command line */
const p = parseBenchArgs(['-v', '--model', 'm', '--repeat', '3', '--think', 'shell']);
check('options', p.opt.verbose && p.opt.think && p.opt.model === 'm' && p.opt.repeat === 3 && p.names.join() === 'shell');
for(const bad of [['--nope'], ['--verbose', 'nope'], ['--repeat', 'x'], ['--model'], ['--think', '--toString', '1']]) {
  let threw = false;
  try {
    parseBenchArgs(bad);
  } catch {
    threw = true;
  }
  check(`refused ${bad.join(' ')}`, threw);
}

/* the readable view */
const mode = (argv, tty) => showMode(parseBenchArgs(argv).opt, tty);
check('modes', [mode([], true), mode([], false), mode(['--pretty'], false), mode(['-q'], true), mode(['-v'], true)].join() === 'pretty,none,pretty,none,raw');
const view = exchangeView();
const msgs = [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hi' }];
const first = view('request', { messages: msgs });
check('sent marked', first.includes('▶ we send: system\n┃ be brief') && !first.includes('tools offered'));
const reply = view('response', { message: { content: 'a\x1b[2J', tool_calls: [{ function: { name: 'grep', arguments: { pattern: 'x' } } }] } });
check('reply marked and clean', reply.includes('◀ model replies: text\n┃ a\\x1b[2J') && reply.includes('tool call grep\n┃ {"pattern":"x"}') && !reply.includes('\x1b'));
const next = view('request', { messages: [...msgs, { role: 'assistant', content: 'a' }, { role: 'tool', tool_name: 'grep', content: Array(30).fill('l').join('\n') }] });
check('only the new, clipped', !next.includes('be brief') && next.includes('result of grep') && next.includes('10 more lines'));
check('new conversation', view('request', { messages: msgs }).includes('be brief'));

/* highlighting keeps the text */
const xml = '<a b="1">t &amp; x</a>\n<!-- c\nd -->';
check('xml', colorXml(xml).includes('\x1b[') && stripAnsi(colorXml(xml)) === xml);
for(const [s, how] of [['{"a": [1, true]}'], [xml], ['if(x) return "y"; // z', { code: true }]]) check(`colored ${s.slice(0, 9)}`, colorText(s, how).includes('\x1b[') && stripAnsi(colorText(s, how)) === s);
const lit = exchangeView({ highlight: true })('response', { message: { content: 'a\x1b[2J', tool_calls: [{ function: { name: 'grep', arguments: { pattern: 'x' } } }] } });
check('highlighted, model escapes still shown', !lit.includes('\x1b[2J') && stripAnsi(lit).includes('{"pattern":"x"}'));
check('--color', mode(['--color'], false) === 'pretty');

/* the one-answer jobs: a right answer passes, a wrong one does not */
const reply1 = content => fake({ content });
for(const k of cases('log')) {
  const line = k.log.find(l => new RegExp(k.error).test(l));
  const good = `TEST: ${k.test}\nAT: ${k.at}\nERROR: ${line}`;
  check(`log ${k.id}`, (await SCENARIOS.log(reply1(good), k)).pass);
}
const k0 = cases('log')[0];
check('log: made up line', checkTriage('TEST: test-rel-path\nAT: tests/test-rel-path.js:14\nERROR: the home dir not shortened!', k0, logOf(k0)).join() === 'line not in the log');
for(const k of cases('pick')) {
  const wanted = popen(`git show --format= --name-only ${k.commit} -- lib tools repl.js`, 'r').readAsString().trim();
  const r = await SCENARIOS.pick(reply1(wanted), k, {});
  check(`pick ${k.id}: ${r.note}`, r.pass);
}
check('pick: invented', !checkPick('lib/a.js\nlib/no.js', ['lib/a.js'], new Set(['lib/a.js'])).pass);
for(const k of cases('repair')) {
  const r = await SCENARIOS.repair(fake(call(k.expect.name, k.expect.args)), k);
  check(`repair ${k.id}: ${r.note}`, r.pass);
}
check('repair: string number', checkRepair({ name: 'r', args: { n: '1' } }, { name: 'r', args: { n: 1 } }) === 'wrong: n');
for(const k of cases('commit')) {
  check(`commit ${k.id} has a diff`, commitDiff('.', k.commit).includes('diff --git'));
  const files = popen(`git show --format= --name-only ${k.commit} -- lib tools repl.js`, 'r').readAsString().trim().split('\n');
  const r = await SCENARIOS.commit(reply1(`fix: it works\n\n${files.map(f => `* ${f}: changed.`).join('\n')}`), k, {});
  check(`commit ${k.id}: ${r.note}`, r.pass);
}
check('commit: bad', checkMessage('Fixed stuff', ['lib/a.js'], new Set()).join() === 'subject,not named: a.js');
for(const k of cases('review')) {
  const good = k.done ? 'VERDICT: done\nMISSING: nothing' : `VERDICT: not done\nMISSING: ${k.missing.join(' ')}`;
  check(`review ${k.id}`, (await SCENARIOS.review(reply1(good), k)).pass);
  check(`review ${k.id} flipped`, checkReview(`VERDICT: ${k.done ? 'not done' : 'done'}`, k) !== '');
}

check('help describes every scenario', Object.keys(SCENARIOS).every(n => new RegExp(`^  ${n} +\\w`, 'm').test(BENCH_USAGE)) && !BENCH_USAGE.includes('undefined'));

check('all', parseBenchArgs(['all']).names.join() === Object.keys(SCENARIOS).join());

/* the handoff: every case in the table, only failures with their exchange */
const run = (id, pass, out) => ({ name: 'repair', id, pass, note: pass ? '' : 'wrong: path', sent: [{ role: 'user', content: 'ask ' + id + ' ```x```' }], out });
const md = handoffText({ opt: parseBenchArgs(['--handoff', 'h.md', 'repair']).opt, runs: [run('good', true, 'fine'), run('bad', false, 'B'.repeat(9000)), run('bad', true, 'x')] });
check('handoff table', md.includes('| lfm3 | repair | good | 1/1 |  |') && md.includes('| lfm3 | repair | bad | 1/2 | wrong: path |'));
check('handoff failures only', md.includes('## repair bad lfm3: wrong: path') && !md.includes('## repair good'));
check('handoff clips and fences', md.includes('characters left out') && md.includes('````\n[user]\nask bad ```x```\n````') && md.length < 4000);

/* a sweep: by mask and by size, smallest first, cloud models left out */
const list = 'NAME ID SIZE MODIFIED\nqwen3:4b a 2.5 GB 1 day ago\nlfm3:latest b 1.1 GB 1 day ago\nbig:9b c 6.6 GB 1 day ago\nx:cloud d - 1 day ago\ntiny:latest e 300 MB 1 day ago';
const swept = (masks, max) => sweepModels(list, masks, max).map(m => m.name).join();
check('sweep by size', swept('', 4) === 'tiny:latest,lfm3:latest,qwen3:4b');
check('sweep by mask', swept('lfm3,q*') === 'lfm3:latest,qwen3:4b');
check('sweep by both', swept('*:latest', 1) === 'tiny:latest' && swept('nope') === '');
check('--max-size 4GB', parseBenchArgs(['--max-size', '4GB', 'log']).opt['max-size'] === 4);

/* a result line starts with the time of its run; port 1 loads no model */
const row = popen(`qjsm tools/scenario-bench.js --quiet --port 1 --timeout 5 --case trailing-comma --out '${work}/cli' repair`, 'r').readAsString();
check('result line has a time', /^\| \d\d:\d\d:\d\d \| lfm3 \| repair \|/m.test(row));

popen(`rm -rf '${work}'`, 'r').close();
console.log('test-scenarios: ok');
