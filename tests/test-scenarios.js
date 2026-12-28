/* test-scenarios.js: the scenario checks, with a scripted client */
import { SCENARIOS, numberBlocks, applyRef, scriptOf, lineRefs, runSandboxed, parseBenchArgs } from '../lib/project/scenarios.js';
import { exchangeView, colorXml, colorText } from '../lib/project/scenario-view.js';
import { stripAnsi } from 'terminal';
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
check('wrong script', !(await SCENARIOS.shell(fake({ content: 'echo 4' }), cases('shell')[0], { work })).pass);
check('no home', runSandboxed('ls /home 2>/dev/null | wc -l', work).out === '0\n');
check('script of a reply', scriptOf('text\n```sh\nls\n```') === 'ls\n');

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

popen(`rm -rf '${work}'`, 'r').close();
console.log('test-scenarios: ok');
