/* test-last-color.js: /last is coloured like the verbose view's request panel, the words unchanged */
import { formatMeta } from '../lib/session/usage-stats.js';
import { colorMeta } from '../lib/tui/rawcolor.js';

const meta = { requested: 'auto', model: 'm', status: 200, usage: { prompt: 10, completion: 2, total: 12 }, ms: 5, ttfbMs: 2 };
const plain = formatMeta(meta);
const colored = colorMeta(plain);

if(!/\x1b\[/.test(colored) || colored.replace(/\x1b\[[0-9;]*m/g, '') !== plain) throw new Error(`FAIL test-last-color: ${JSON.stringify(colored)}`);

console.log('test-last-color: ok');
