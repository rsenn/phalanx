/* test-sextant.js: the sextant generator (bit matrix to characters) and the spinner's patterns and colour sweeps */
import { stripAnsi, stringWidth } from 'terminal';
import { sextant, SextantMatrix } from '../lib/tui/sextant.js';
import { PATTERN_NAMES, COLOR_NAMES, spinnerFrame, spinnerWidth, snakeRun, BORED, SNAKE_UNTIL } from '../lib/tui/spinner-anim.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-sextant: ${what}`);
};

const all = Array.from({ length: 64 }, (_, v) => sextant(v));
check('64 different characters', new Set(all).size === 64);
check('all one column', all.every(c => stringWidth(c) === 1));
check('empty, halves, full', all[0] === ' ' && all[21] === '▌' && all[42] === '▐' && all[63] === '█');
check('both ends of the block', all[1] === '\u{1FB00}' && all[62] === '\u{1FB3B}');
check('around the gaps', all[20] === '\u{1FB13}' && all[22] === '\u{1FB14}' && all[41] === '\u{1FB27}' && all[43] === '\u{1FB28}');

const m = new SextantMatrix(2).set(0, 0).set(3, 2).set(4, 0).set(-1, 0);
check('pixels', m.toString() === '\u{1FB00}\u{1FB1E}');
check('has', m.has(0, 0) && m.has(3, 2) && !m.has(1, 0) && !m.has(4, 0));
check('clear', m.set(0, 0, false).toString() === ' \u{1FB1E}');
check('from rows', SextantMatrix.from(['#.', '..', '.#']).toString() === sextant(0b100001));
check('colour per cell, empty ones skipped', m.toString(c => [c, 2, 3]) === ' \x1b[38;2;1;2;3m\u{1FB1E}\x1b[39m');

const orbit = [0, 1, 2, 3, 4, 5].map(n => spinnerFrame(n, { pattern: 'orbit', color: null }));
check('orbit is the running light', orbit.join('') === '\u{1FB00}\u{1FB01}\u{1FB07}\u{1FB1E}\u{1FB0F}\u{1FB03}');

for(const pattern of PATTERN_NAMES)
  for(const color of COLOR_NAMES) {
    const frames = Array.from({ length: 48 }, (_, n) => spinnerFrame(n, { pattern, color }));
    if(pattern !== 'auto') check(`${pattern}/${color}: constant width`, frames.every(f => stringWidth(stripAnsi(f)) === spinnerWidth(pattern)));
    check(`${pattern}/${color}: moves`, new Set(frames).size > 1);
  }

const run = snakeRun();
const apart = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
check('snake: one step at a time', run.every((f, i) => !i || apart(f.body[0], run[i - 1].body[0]) <= 1));
check('snake: in one piece', run.every(f => f.body.every((p, i) => !i || apart(p, f.body[i - 1]) === 1)));
check('snake: never on itself', run.every(f => new Set(f.body.map(String)).size === f.body.length));
check('snake: inside', run.every(f => [...f.body, f.food].every(([x, y]) => x >= 0 && x < 10 && y >= 0 && y < 3)));
check('snake: grows and shrinks', new Set(run.map(f => f.body.length)).size >= 6);
check('snake: several cells', run.filter(f => new Set(f.body.map(([x]) => x >> 1)).size >= 2).length > 0.95 * run.length);
check('snake: varies', new Set(run.map(f => String(f.body))).size > 400);

const plain = n => spinnerFrame(n, { color: null });
const widths = Array.from({ length: SNAKE_UNTIL + 100 }, (_, n) => stringWidth(plain(n)));
check('auto: one cell at first', widths.slice(0, BORED + 1).every(w => w === 1));
check('auto: then grows a cell at a time to five', widths.every((w, n) => !n || w - widths[n - 1] === 0 || w - widths[n - 1] === 1) && widths.at(-1) === 5);
check('auto: the crawl ends where the snake starts', stringWidth(plain(BORED + 7)) === 5);
check('auto: then life', new Set(Array.from({ length: 40 }, (_, i) => plain(SNAKE_UNTIL + i))).size > 3);

/* two rows: the TUI's spinner, in the rule and in the prompt */
for(const pattern of PATTERN_NAMES) {
  const frames = Array.from({ length: 60 }, (_, n) => spinnerFrame(n, { pattern, color: null, rows: 2 }));
  /* a one-cell phase has no second row: the prompt keeps the model */
  const lines = n => (['orbit', 'comet'].includes(pattern) || (pattern === 'auto' && n <= BORED) ? 1 : 2);
  check(`${pattern}: as wide in two rows as in one`, frames.every((f, n) => f.length === lines(n) && f.every(l => stringWidth(l) === stringWidth(spinnerFrame(n, { pattern, color: null })))));
  check(`${pattern}: moves in two rows`, new Set(frames.map(String)).size > 1);
}
const tall = new SextantMatrix(1, 2).set(0, 0).set(1, 5);
check('a tall matrix', tall.toString() === `${sextant(1)}\n${sextant(32)}`);
check('both rows are as wide as the pattern is now', [0, BORED + 2].every(n => spinnerFrame(n, { color: null, rows: 2 }).map(stringWidth).every(w => w === stringWidth(plain(n)))));
check('one cell circles in the rule only', spinnerFrame(0, { color: null, rows: 2 }).join() === plain(0));
/* steps whose head lies beside the body behind its neck */
const hugging = run => run.filter(({ body: [h, ...rest] }) => rest.slice(1).some(p => Math.abs(p[0] - h[0]) + Math.abs(p[1] - h[1]) === 1)).length / run.length;
check('the snake mostly keeps off itself', [1, 2].every(rows => hugging(snakeRun(rows)) < 0.15));
check('the tall snake stays inside', snakeRun(2).every(f => f.body.every(([x, y]) => x >= 0 && x < 10 && y >= 0 && y < 6)));
check('the tall snake uses both rows', new Set(snakeRun(2).map(f => Math.floor(f.body[0][1] / 3))).size === 2);

check('rainbow changes colour', spinnerFrame(0, { pattern: 'orbit' }).split('m')[0] !== spinnerFrame(6, { pattern: 'orbit' }).split('m')[0]);
check('none is uncoloured', !spinnerFrame(0, { color: 'none' }).includes('\x1b'));
check('unknown names fall back', spinnerFrame(1, { pattern: 'nope', color: 'nope' }) === spinnerFrame(1));

console.log('test-sextant: ok');
