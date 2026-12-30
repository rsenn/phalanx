/* spinner-demo: every spinner pattern animated, one per row, the colour sweeps
 * taking turns
 *
 *   qjsm tools/spinner-demo.js [COLOR] [SECONDS]     // default: all, 30 s
 *
 * pick one with /config set spinner NAME, /config set spinnerColor NAME
 */
import { out } from 'std';
import { sleep } from 'quickjs:os';
import { PATTERN_NAMES, COLOR_NAMES, spinnerFrame } from '../lib/tui/spinner-anim.js';

const [only, seconds = '30'] = process.argv.slice(2);
const frames = (Number(seconds) * 1000) / 120;
const colors = COLOR_NAMES.filter(c => c !== 'none');

for(let n = 0; n < frames; n++) {
  const color = only ?? colors[Math.floor(n / 25) % colors.length];

  for(const pattern of PATTERN_NAMES) out.puts(`  ${spinnerFrame(n, { pattern, color })}${' '.repeat(6)}\x1b[20G${pattern}\x1b[K\n`);
  out.puts(`  colour: ${color}\x1b[K\n`);
  out.flush();

  sleep(120);
  if(n + 1 < frames) out.puts(`\x1b[${PATTERN_NAMES.length + 1}A`);
}
