/* test-explore.js: the exploration loop with a scripted client; LIVE=1 also runs qwen3:4b-instruct on this project */
import { getenv, open } from 'std';
import { mkdir } from 'quickjs:os';
import { exploreProject, MIN_READS } from '../lib/project/explore.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-explore: ${what}`);
};
const root = '.';

/* a client that plays `script`: each entry is a reply, a function of the messages is also allowed */
const fake = script => {
  const seen = [];
  return {
    seen,
    async chat(messages, { tools } = {}) {
      seen.push({ n: messages.length, tools: (tools ?? []).map(t => t.name), last: messages[messages.length - 1] });
      const r = script[Math.min(seen.length - 1, script.length - 1)];
      return typeof r === 'function' ? r(messages) : r;
    },
    destroy() {},
  };
};
const read = path => ({ content: '', toolCalls: [{ id: `read_file#${path}`, name: 'read_file', args: { path } }] });

/* 1. answers at once: nudged twice, then taken */
{
  const c = fake([{ content: 'it is a thing' }]);
  const r = await exploreProject(root, { size: 4000, client: c, preload: 0 });
  check('lazy model: nudged twice, answer then taken', r && c.seen.length === 3 && /read at least/.test(c.seen[1].last.content) && r.brief.endsWith('it is a thing'));
  check('only the read-only tools are offered', c.seen[0].tools.join() === 'list_directory,read_file,grep');
  check('the harness listed the root first', c.seen[0].n === 4);
  check('the listing ends with what the docs refer to', /Files the docs refer to[^]*\nlib\//.test(c.seen[0].last.content));
  check('brief has the harness tree', /Layout:\n/.test(r.brief) && /lib\//.test(r.brief));
  check('no reads counted', r.reads === 0);
}

/* 2. reads three files, then answers: no nudge */
{
  const c = fake([read('README.md'), read('CLAUDE.md'), read('TODO.md'), { content: 'final answer' }]);
  const r = await exploreProject(root, { size: 4000, client: c, preload: 0 });
  check('enough reads: answer taken at once', r && r.brief.endsWith('final answer') && r.reads === MIN_READS && c.seen.length === 4);
  check('rounds are the model calls, not the harness listing', r.rounds === 4);
  check('a read result is a tool message with content', c.seen[1].last.role === 'tool' && c.seen[1].last.content.length > 0);
}

/* 3. a tool outside the read-only set is refused, the loop goes on */
{
  const c = fake([{ content: '', toolCalls: [{ id: 'x#0', name: 'write_file', args: { path: 'x', content: 'y' } }] }, read('README.md'), read('TODO.md'), read('BUGS'), { content: 'ok' }]);
  const r = await exploreProject(root, { size: 4000, client: c, preload: 0 });
  check('write_file refused', /not available/.test(c.seen[1].last.content) && r?.brief.endsWith('ok'));
}

/* 4. endless tool calls: the last round has no tools and asks for the answer; a throwing client gives null */
{
  const c = fake([read('README.md')]);
  const r = await exploreProject(root, { size: 4000, client: c, preload: 0 });
  check('the same read again and again: the round after two stale ones has no tools, an empty answer is null', r === null && c.seen.length === 4 && c.seen[3].tools.length === 0 && /Write the brief now/.test(c.seen[3].last.content));
  let k = 0;
  const c3 = fake([() => read(`no-such-${k++}`)]);
  await exploreProject(root, { size: 4000, client: c3, preload: 0 });
  check('round cap: the sixth round has no tools', c3.seen.length === 6 && c3.seen[5].tools.length === 0);
  const c2 = fake([(m) => (m[m.length - 1].content?.startsWith('Enough') ? { content: 'forced answer' } : read('README.md'))]);
  const r2 = await exploreProject(root, { size: 4000, client: c2, preload: 0 });
  check('round cap: the forced answer is used', r2?.brief.endsWith('forced answer'));
  const bad = { async chat() { throw new Error('down'); }, destroy() {} };
  check('client error: null', (await exploreProject(root, { size: 4000, client: bad })) === null);
}

/* 5. a long answer is cut to the size */
{
  const c = fake([read('README.md'), read('TODO.md'), read('BUGS'), { content: 'x'.repeat(9000) }]);
  const r = await exploreProject(root, { size: 1500, client: c, preload: 0 });
  check('answer cut to size', r.brief.length < 1500 + 1500 && r.brief.endsWith('...'));
}

/* 6. preload: the harness reads the top docs first, so the model may answer at once */
{
  const c = fake([{ content: 'pre answer' }]);
  const r = await exploreProject(root, { size: 4000, client: c, preload: 3 });
  check('preload 3: counted as reads, no nudge', r?.brief.endsWith('pre answer') && r.reads === 3 && c.seen.length === 1);
  check('preload is no round', r.rounds === 1);
}

/* 7. a guessed directory: the file of that name is read, and the model is told */
{
  const dir = `${getenv('TMPDIR') || '/tmp'}/test-explore-${Date.now()}`;
  for(const d of [dir, `${dir}/ex`]) mkdir(d, 0o755);
  const f = open(`${dir}/ex/app.c`, 'w');
  f.puts('int app;\n');
  f.close();
  const c = fake([read('usb/app.c'), { content: 'done' }, { content: 'done' }, { content: 'done' }]);
  const r = await exploreProject(dir, { size: 4000, client: c, preload: 0 });
  check('the redirected read counts', r.reads === 1);
  const got = c.seen[1].last.content;
  check('a guessed path reads the real file', /^\(usb\/app\.c does not exist; this is ex\/app\.c\)/.test(got) && got.includes('int app;'));
}

if(getenv('LIVE') === '1') {
  const t0 = Date.now();
  const r = await exploreProject('.', { size: 6000, onProgress: l => console.log(l) });
  check('live: a brief', r && r.reads >= MIN_READS && r.brief.length > 500);
  console.log(`live: ${r.rounds} rounds, ${r.reads} files read, ${r.tokens} tokens, ${((Date.now() - t0) / 1000).toFixed(0)}s\n${r.brief.slice(r.brief.indexOf('\n\n', 200))}`);
}

console.log('test-explore: ok');
