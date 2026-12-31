/* test-keys-help.js: the keyboard table (lib/tui/keys-help.js) is well formed, /keys text fits, and the manual block
   is the table as markdown. UPDATE=1 qjsm tests/test-keys-help.js rewrites the manual block. */
import { loadFile, open } from 'std';
import { stringWidth, stripAnsi } from 'terminal';
import { KEY_SECTIONS, keySectionTitles, keysMarkdown, keysText, menuItems } from '../lib/tui/keys-help.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-keys-help: ${what}`);
};

/* the table */
check('sections', KEY_SECTIONS.length >= 6 && new Set(keySectionTitles()).size === KEY_SECTIONS.length);
check('rows are [keys, what, items?] with text', KEY_SECTIONS.every(([t, rows]) => t && rows.length && rows.every(r => (r.length === 2 || (r.length === 3 && Array.isArray(r[2]))) && r[0].trim() && r[1].trim())));
check('no key listed twice in a section', KEY_SECTIONS.every(([, rows]) => new Set(rows.map(r => r[0])).size === rows.length));
check('no pipe in a cell (it would break the markdown)', KEY_SECTIONS.every(([, rows]) => rows.every(r => !r[0].includes('|') && !r[1].includes('|'))));

/* no drift: every key chat-repl.js binds has its name here and in the table; a new binding fails until both have it */
const chat = loadFile(new URL('../lib/tui/chat-repl.js', import.meta.url).pathname);
const all = KEY_SECTIONS.flatMap(([, rows]) => rows.map(r => r[0])).join(' ');
const NAMES = {
  '\\x0f': 'Ctrl-O', '\\x17': 'Ctrl-W', '\\x13': 'Ctrl-S', '\\x18': 'Ctrl-X', '\\x1b[Z': 'Shift-Tab', '\\x1b\\t': 'Alt-Tab',
  '\\x1bOQ': 'F2', '\\x1b[12~': 'F2', '\\x1b[1;2Q': 'Shift-F2', '\\x1b[24~': 'Shift-F2',
  '\\x1b0': 'Alt-0', '\\x1b\\\\': 'Alt-\\', '\\x1bm': 'Alt-M',
  '\\x1b[5~': 'PgUp', '\\x1b[6~': 'PgDn', '\\x1b[5;5~': 'Ctrl-PgUp', '\\x1b[6;5~': 'Ctrl-PgDn',
  '\\x1b[5;3~': 'Alt-PgUp', '\\x1b\\x1b[5~': 'Alt-PgUp', '\\x1b[6;3~': 'Alt-PgDn', '\\x1b\\x1b[6~': 'Alt-PgDn',
  '\\x1b[1;3D': 'Alt-←', '\\x1b[1;3C': 'Alt-→',
  '\\x1b[1;4D': 'Alt-Shift-←', '\\x1b[1;4C': 'Alt-Shift-→',
  '\\x1b[1;3A': 'Alt-↑', '\\x1b\\x1b[A': 'Alt-↑',
  '\\x1b[1;3B': 'Alt-↓', '\\x1b\\x1b[B': 'Alt-↓',
  '\\x1b[1;4A': 'Alt-Shift-↑', '\\x1b\\x1b[1;2A': 'Alt-Shift-↑',
  '\\x1b[1;4B': 'Alt-Shift-↓', '\\x1b\\x1b[1;2B': 'Alt-Shift-↓',
  '\\x1bs': 'Alt-S', '\\x1bi': 'Alt-I',
  '\\x1br': 'Alt-R', '\\x1ba': 'Alt-A', '\\x1bw': 'Alt-W', '\\x1bc': 'Alt-C', '\\x1bh': 'Alt-H', '\\x1bv': 'Alt-V',
  '\\x1b[1;3H': 'Alt-Home', '\\x1b\\x1b[H': 'Alt-Home', '\\x1b[7;3~': 'Alt-Home', '\\x1b\\x1b[7~': 'Alt-Home',
  '\\x1b[1;3F': 'Alt-End', '\\x1b\\x1b[F': 'Alt-End', '\\x1b[8;3~': 'Alt-End', '\\x1b\\x1b[8~': 'Alt-End',
};
const bound = new Set();
for(const line of chat.split('\n')) {
  if(!/this\.commands\[/.test(line)) continue;
  /* `commands['x'] = ...` or `for(const k of ['x', 'y']) commands[k] = ...` */
  const list = /for\(const k of \[([^\]]*)\]\)/.exec(line)?.[1];
  const direct = /this\.commands\['((?:\\.|[^'])*)'\]\s*=/.exec(line)?.[1];
  for(const m of (list ?? '').matchAll(/'((?:\\.|[^'])*)'/g)) bound.add(m[1]);
  if(direct !== undefined) bound.add(direct);
}
check('the bindings were found', bound.size >= 18);
for(const key of bound) check(`${key} is bound in chat-repl.js and has no name in this test`, NAMES[key] !== undefined);
for(const key of bound) check(`${NAMES[key]} is bound but not in the table`, all.includes(NAMES[key]) || all.includes(`/ ${NAMES[key]}`));
/* the pane views on Alt-1 .. are one template */
const views = /\[('diff'[^\]]*)\]\.forEach/.exec(chat)?.[1].split(',').length;
check('Alt-1 to Alt-N names the pane views', all.includes(`Alt-1 to Alt-${views}`));

/* text */
const text = keysText();
check('text has every title and key', KEY_SECTIONS.every(([t, rows]) => text.includes(t) && rows.every(r => text.includes(r[0]))));
check('plain text has no escapes', stripAnsi(text) === text);
check('colour only adds escapes', stripAnsi(keysText({ color: true })) === text);
check('filter keeps the matching sections', keysText({ filter: 'SPLIT' }).startsWith('Split pane') && !keysText({ filter: 'split' }).includes('Input line'));
check('filter without a match is empty', keysText({ filter: 'nonesuch' }) === '');

/* wrapped to a width: nothing is lost, every line fits, a continuation sits under its description */
const narrow = keysText({ width: 60 });
check('wrapped lines fit', narrow.split('\n').every(l => stringWidth(l) <= 60));
check('wrapping keeps every word', narrow.replace(/\s+/g, ' ') === keysText({ width: 60 }).replace(/\s+/g, ' ') && KEY_SECTIONS.every(([, rows]) => rows.every(r => r[1].split(' ').every(w => narrow.includes(w)))));
check('a continuation is indented under the description', narrow.split('\n').some(l => /^ {20,}\S/.test(l)));

/* the context menu items: each has a label and an action (a "/" command or raw keys), a known `when`, no duplicates */
const items = menuItems();
check('menu has items', items.length >= 12 && items.every(it => it.group && it.label));
check('menu actions', items.every(it => (typeof it.run === 'string' ? /^\/\w/.test(it.run) : typeof it.run?.key === 'string' && it.run.key.length > 0)));
check('menu when', items.every(it => [undefined, 'running', 'text', 'raw', 'pane', 'onpane', 'nopane'].includes(it.when)));
check('menu area', items.every(it => ['request', 'view', 'pane', 'app'].includes(it.area)));
check('menu labels are unique', new Set(items.map(it => it.label)).size === items.length);
check('menu skips editing keys', !items.some(it => it.group === 'Input line'));

/* the manual block */
const readme = new URL('../doc/22_MANUAL.md', import.meta.url).pathname;
const src = loadFile(readme);
const [begin, end] = ['<!-- keys:begin -->', '<!-- keys:end -->'];
const a = src.indexOf(begin);
const b = src.indexOf(end);
check('manual has the markers', a >= 0 && b > a);

const want = `${begin}\n${keysMarkdown()}\n${end}`;
if(src.slice(a, b + end.length) !== want) {
  if(process.env.UPDATE) {
    const f = open(readme, 'w');
    f.puts(src.slice(0, a) + want + src.slice(b + end.length));
    f.close();
    console.log('test-keys-help: manual block rewritten');
  } else check('manual block differs from the table: run UPDATE=1 qjsm tests/test-keys-help.js', false);
}

console.log('test-keys-help: ok');
