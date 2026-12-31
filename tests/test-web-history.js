/* test-web-history.js: the saved history of a session is found by its name, else by its project (a model or branch name is no key) */
import fs from 'fs';
import { rmSync } from 'fs';
import { utimes } from 'quickjs:os';
import { historyDir, loadHistory, fitFrame, FRAME_MAX, TEXT_MAX } from '../web/history.js';
import { Transcript } from '../lib/session/transcript.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-web-history: ${what}`);
};

const tmp = `/tmp/phalanx-test-history-${Date.now()}`;
const sess = `${tmp}/phalanx/sessions`;
const put = (key, root, messages, mtime) => {
  fs.mkdirSync(`${sess}/${key}`, { recursive: true });
  fs.writeFileSync(`${sess}/${key}/session.json`, JSON.stringify({ messages }));
  fs.writeFileSync(`${sess}/${key}/state.json`, JSON.stringify({ root, settings: { verbose: true } }));
  utimes(`${sess}/${key}/session.json`, mtime * 1000, mtime * 1000);
};
const proj = `${tmp}/myproj`;
fs.mkdirSync(proj, { recursive: true });
process.env.XDG_CACHE_HOME = tmp;

put('myproj-aaa', fs.realpathSync(proj), [{ role: 'user', content: 'old' }], 1000);
put('myproj-bbb', fs.realpathSync(proj), [{ role: 'user', content: 'new' }], 2000);
put('myproj-ccc', '/elsewhere', [{ role: 'user', content: 'other project' }], 3000);
put('work', '/x', [{ role: 'user', content: 'named' }], 500);

check('a name finds its own directory', historyDir({ name: 'work', root: proj }).endsWith('/work'));
check('a branch name finds the newest of the project', historyDir({ name: 'feature/x', root: proj }).endsWith('/myproj-bbb'));
check('another project is not taken', !historyDir({ name: 'm', root: proj }).endsWith('/myproj-ccc'));
check('nothing for an unknown project', historyDir({ name: 'm', root: `${tmp}/nope` }) === '');

put('fresh', fs.realpathSync(proj), [{ role: 'system', content: 's' }], 4000);
check('a fresh named session falls back to the project', historyDir({ name: 'fresh', root: proj }).endsWith('/myproj-bbb'));
check('root "." is taken relative to cwd', historyDir({ name: 'm', root: '.', cwd: proj }).endsWith('/myproj-bbb'));

const h = loadHistory({ name: 'qwen3', root: proj });
check('messages and verbose', h.total === 1 && h.data[0].content === 'new' && h.verbose === true);
check('null when there is none', loadHistory({ name: 'q', root: `${tmp}/nope` }) === null);

const dir = historyDir({ name: 'work', root: proj });
fs.writeFileSync(`${dir}/session.json`, JSON.stringify({ messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'u1\nu2' }] }));
fs.writeFileSync(`${dir}/transcript.jsonl`, [
  { n: 1, id: 'p1', title: 'reasoning', text: 'a' },
  { n: 1, note: true, text: 'noted' },
  { n: 1, id: 'p1', title: 'reasoning', text: 'ab' },
].map(e => JSON.stringify(e)).join('\n') + '\nnot json\n');

const w = loadHistory({ name: 'work', root: proj });
check('system message is kept with its index', w.data[0].role === 'system' && w.data[0].i === 0 && w.data[1].i === 1);
check('a later line of the same id replaces the earlier', w.log.length === 2 && w.log[0].text === 'ab');
check('a bad line is skipped, the note kept', w.log[1].note === true);

/* a frame over 2 MiB is dropped by the ws transport, with every frame after it: the history stays under FRAME_MAX */
const big = 'x'.repeat(90000);
const fat = fitFrame({
  total: 300,
  data: Array.from({ length: 200 }, (_, i) => ({ i, role: 'tool', content: big })),
  log: Array.from({ length: 400 }, (_, i) => ({ n: i, title: 't', text: big })),
  verbose: null,
});
check('a fat history fits one frame', JSON.stringify(fat).length <= FRAME_MAX);
check('texts are cut with a note', fat.data.every(m => m.content.length < TEXT_MAX + 100) && fat.data.at(-1).content.includes('more characters not shown'));
check('the newest messages are kept', fat.data.at(-1).i === 199 && fat.total === 300);

/* /clear: the log lines of the conversation before it are not drawn among the new messages */
fs.writeFileSync(`${dir}/transcript.jsonl`, [
  { n: 120, note: true, text: 'old work' },
  { n: 121, note: true, text: '/clear' },
  { n: 3, note: true, text: 'new prompt' },
  { n: 4, id: 'r', title: 'reasoning', text: 'new' },
].map(e => JSON.stringify(e)).join('\n') + '\n');
const cl = loadHistory({ name: 'work', root: proj });
check('lines from before /clear are dropped', cl.log.map(e => e.text).join() === 'new prompt,new');

/* L2: every line has an id, a stored reply is not drawn a second time, a live panel keeps its first time */
const journal = new Transcript(`${sess}/work/transcript.jsonl`);
journal.add({ n: 1, note: true, text: 'a note' });
journal.add({ n: 2, reply: true, text: 'a reply' });
journal.add({ n: 3, at: 5, id: 'p1', title: 't', text: 'b' });
journal.close();
const kept = loadHistory({ name: 'work', root: proj }).log;
check('replies are left out', kept.map(e => e.text).join() === 'a note,b');
check('ids and times', kept[0].id?.startsWith('t') && kept[1].id === 'p1' && kept[1].at === 5);

rmSync(tmp, { recursive: true, force: true });
console.log('test-web-history: ok');
