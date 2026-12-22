/* test-context-breakdown.js: the per-part Context breakdown block (I7) */
import { contextBreakdown, contextBreakdownLines } from '../lib/tui/context-usage.js';
import { contextParts } from '../lib/tui/session-ui.js';
import { stringWidth } from 'terminal';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-context-breakdown: ${what}`);
};

/* (a) used 67.4K of 500K -> pct 13, rows sum to 500K */
const parts = [
  { name: 'system prompt', tokens: 12000 },
  { name: 'tools', tokens: 8000 },
  { name: 'messages', tokens: 34000 },
  { name: 'reasoning', tokens: 13400 },
  { name: 'free space', tokens: 332600 },
  { name: 'compaction buffer', tokens: 100000 },
];
const b = contextBreakdown({ used: 67400, window: 500000, parts });
check('pct 13', b.pct === 13);
check('rows sum to window', b.rows.reduce((n, r) => n + r.tokens, 0) === 500000);
check('rows have share in 0..1', b.rows.every(r => r.share >= 0 && r.share <= 1));

/* (b) a zero-token part is dropped */
const dropB = contextBreakdown({ used: 100, window: 1000, parts: [
  { name: 'tools', tokens: 50 },
  { name: 'skills', tokens: 0 },
  { name: 'free space', tokens: 950 },
] });
check('zero-token part dropped', dropB.rows.every(r => r.name !== 'skills'));

/* (c) free space + compaction buffer fill window minus used */
check('free+buffer fill window-used', b.free + b.buffer === 500000 - 67400);

/* (d) contextParts is deterministic */
const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'hello' }];
const last = { usage: { prompt: 100, completion: 40, reasoning: 5 } };
const a1 = contextParts({}, messages, last, 5000);
const a2 = contextParts({}, messages, last, 5000);
check('contextParts stable', JSON.stringify(a1) === JSON.stringify(a2));
check('nine rows in TODO order', a1.length === 9 && a1[0].name === 'system prompt' && a1[8].name === 'compaction buffer');

/* (e) rendered block: at most 10 lines, no line exceeds the width */
const bb = contextBreakdown({ used: 67400, window: 500000, parts });
for(const width of [60, 100]) {
  const lines = contextBreakdownLines(bb, width).map(l => l.replace(/\x1b\[[0-9;]*m/g, ''));
  check(`width ${width}: at most 10 lines`, lines.length <= 10);
  check(`width ${width}: no line exceeds width`, lines.every(l => stringWidth(l) <= width));
  check(`width ${width}: header has pct and sizes`, /13% used 67\.4k \/ 500\.0k/.test(lines[0]));
}
console.log('test-context-breakdown: ok');
