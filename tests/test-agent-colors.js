/* test-agent-colors.js: every sub-agent has its own pastel colour; agent-N is coloured wherever it is written */
import { open, loadFile } from 'std';
import { agentColor, colorAgents } from '../lib/agent-colors.js';
import { Tui } from '../lib/tui/tui.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-agent-colors: ${what}`);
};
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

/* the colours */
const eight = [1, 2, 3, 4, 5, 6, 7, 8].map(agentColor);
check('eight distinct colours', new Set(eight).size === 8);
check('the ninth wraps to the first', agentColor(9) === agentColor(1) && agentColor(0) === agentColor(1));
check('pastel, not pale and not dark', eight.every(h => { const [r, g, b] = rgb(h); const max = Math.max(r, g, b), min = Math.min(r, g, b); return max >= 190 && min >= 90 && max - min >= 40; }));

/* the text */
const c = colorAgents('see agent-3 now', '');
check('the name is wrapped in its colour and reset', c.includes(`\x1b[38;2;${rgb(agentColor(3)).join(';')}magent-3\x1b[0m`) && strip(c) === 'see agent-3 now');
check('the colour in force comes back after the name', colorAgents('\x1b[34mblue agent-2 still blue\x1b[0m', '').includes('agent-2\x1b[0m\x1b[34m still blue'));
check('the starting colour comes back too', colorAgents('agent-1 x', '\x1b[1m').endsWith('agent-1\x1b[0m\x1b[1m x'));
check('only whole words', colorAgents('reagent-1 agent-1x agent-', '') === 'reagent-1 agent-1x agent-');
check('right after an escape sequence', !colorAgents('\x1b[38;2;1;2;3magent-2 done.\x1b[0m', '').includes('3magent-2') && strip(colorAgents('\x1b[38;2;1;2;3magent-2 done.\x1b[0m', '')) === strip('\x1b[38;2;1;2;3magent-2 done.\x1b[0m') && colorAgents('\x1b[1magent-2 x', '').includes(`\x1b[38;2;${rgb(agentColor(2)).join(';')}magent-2`));
check('every one in a line', (colorAgents('agent-1, agent-2 and agent-14', '').match(/\x1b\[0m/g) ?? []).length === 3);
check('nothing to do: the same string', colorAgents('plain text', '') === 'plain text');

/* the terminal: a streamed name arrives in pieces */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const path = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-agents-${Date.now()}.out`;
const out = open(path, 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();
const fresh = () => (out.flush(), loadFile(path));
const col = `\x1b[38;2;${rgb(agentColor(12)).join(';')}m`;

tui.write('whole agent-5 in one write\n');
tui.write('split: agent');
tui.write('-');
tui.write('12 done\n');
await sleep(120);
let all = fresh();
check('a whole name in one write is coloured', all.includes(`\x1b[38;2;${rgb(agentColor(5)).join(';')}magent-5`));
check('a name streamed in three pieces is coloured as one', all.includes(`${col}agent-12\x1b[0m`));
check('the text is intact', strip(all).includes('agent-12 done') && strip(all).includes('split: '));

tui.write('the last word is agent');
const early = fresh();
await sleep(120);
const late = fresh().slice(early.length);
check('a held tail is not written at once', !early.slice(all.length).includes('agent') && strip(early).includes('the last word is '));
check('it is written after a short wait, not coloured', strip(late).includes('agent') && !late.includes('agent\x1b[0m'));
tui.close();

console.log('test-agent-colors: ok');
