/**
 * context-usage: the numbers and the picture of `/context usage` (where the model's window goes)
 *
 * ```js
 * const u = contextUsage({ messages, baseMessageCount, tools, window: 32768, compactAt: 80 });
 * // u.rows: [{ key: 'system', label: 'system prompt', tokens, cells }, ...], u.total, u.window
 * renderContextUsage(u, { cols: 100, lastPrompt: 11200 });   // text with colours, one string
 * ```
 *
 *   messages          the whole context, as sent
 *   baseMessageCount  how many leading messages are system prompt and project scan
 *   tools             the tool definitions the mode offers (JSON-measured), or []
 *   window            tokens the model takes, or 0/undefined when unknown
 *   compactAt         percent of the window where /compact fires on its own
 *
 * Tokens are characters / 3.5, the estimate of `estimateTokens` in repl.js.
 */

import { stringWidth } from 'terminal';
import { isAssistant, isSystem, isToolResult } from '../data/message.js';

const CELLS = 100;
const tok = chars => Math.round(chars / 3.5);
const len = v => (typeof v === 'string' ? v.length : v == null || v.length === 0 ? 0 : JSON.stringify(v).length);

export const CATEGORIES = [
  { key: 'system', label: 'system prompt', glyph: '⛁', color: 75 },
  { key: 'scan', label: 'project scan', glyph: '⛁', color: 141 },
  { key: 'tools', label: 'tool schemas', glyph: '⛁', color: 179 },
  { key: 'user', label: 'user', glyph: '⛁', color: 114 },
  { key: 'assistant', label: 'assistant', glyph: '⛁', color: 213 },
  { key: 'results', label: 'tool results', glyph: '⛁', color: 209 },
  { key: 'free', label: 'free space', glyph: '⛶', color: 244 },
  { key: 'buffer', label: 'compaction buffer', glyph: '⛝', color: 240 },
];

/** tokens per category; `free` and `buffer` only when the window is known */
export function contextUsage({ messages = [], baseMessageCount = 0, tools = [], window = 0, compactAt = 0 }) {
  const t = Object.fromEntries(CATEGORIES.map(c => [c.key, 0]));

  messages.forEach((m, i) => {
    const chars = len(m.content) + len(m.toolCalls);
    if(i < baseMessageCount) t[isSystem(m) && i == 0 ? 'system' : 'scan'] += chars;
    else if(isToolResult(m)) t.results += chars;
    else if(isAssistant(m)) t.assistant += chars;
    else t.user += chars;
  });
  for(const k of Object.keys(t)) t[k] = tok(t[k]);
  t.tools = tok(len(tools));

  const total = CATEGORIES.slice(0, 6).reduce((n, c) => n + t[c.key], 0);
  if(window) {
    t.buffer = compactAt > 0 && compactAt < 100 ? Math.round((window * (100 - compactAt)) / 100) : 0;
    t.free = Math.max(0, window - total - t.buffer);
  }

  const base = window || total || 1;
  const rows = CATEGORIES.filter(c => t[c.key] > 0).map(c => ({ ...c, tokens: t[c.key], percent: (100 * t[c.key]) / base }));
  allocate(rows, base);
  return { rows, total, window: window || 0 };
}

/* cells per row: one per 1% of the window, largest remainder, a row with tokens keeps at least one; the cells of
   `free` absorb the rounding so the grid is always full */
function allocate(rows, base) {
  for(const r of rows) r.cells = Math.max(1, Math.floor((r.tokens * CELLS) / base));
  let left = CELLS - rows.reduce((n, r) => n + r.cells, 0);
  const byRemainder = [...rows].sort((a, b) => ((b.tokens * CELLS) / base) % 1 - ((a.tokens * CELLS) / base) % 1);
  for(let i = 0; left > 0 && byRemainder.length; i = (i + 1) % byRemainder.length, left--) byRemainder[i].cells++;
  const trim = [...rows].reverse().filter(r => r.key != 'buffer');
  for(let i = 0; left < 0 && trim.length; i = (i + 1) % trim.length) if(trim[i].cells > 1) (trim[i].cells--, left++);
}

const fmt = n => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const paint = (c, s) => `\x1b[38;5;${c}m${s}\x1b[39m`;

/** the grid (10 lines) and the table, side by side from 64 columns up, else one under the other */
export function renderContextUsage(u, { cols = 80, lastPrompt = 0, model = '' } = {}) {
  const table = [];
  if(model) table.push(`\x1b[1m${model}\x1b[22m`);
  table.push(u.window ? `${fmt(u.total)}/${fmt(u.window)} tokens (${Math.round((100 * u.total) / u.window)}%)` : `${fmt(u.total)} tokens (window unknown)`);
  table.push('');
  table.push('\x1b[3mestimated usage by category\x1b[23m');
  for(const r of u.rows) table.push(`${paint(r.color, r.glyph)} ${r.label}: ${fmt(r.tokens)} tokens (${r.percent.toFixed(1)}%)`);
  if(lastPrompt) table.push('', `last reply: ${fmt(lastPrompt)} prompt tokens`);

  if(!u.window) return table.join('\n');

  const cells = u.rows.flatMap(r => Array(r.cells).fill(r));
  const grid = Array.from({ length: 10 }, (_, y) => cells.slice(y * 10, y * 10 + 10).map(r => paint(r.color, r.glyph)).join(' '));
  if(cols < 64) return [...grid, '', ...table].join('\n');

  const n = Math.max(grid.length, table.length);
  const pad = ' '.repeat(19);
  return Array.from({ length: n }, (_, i) => `${grid[i] ?? pad}   ${table[i] ?? ''}`.trimEnd()).join('\n');
}

/** pure breakdown of one context window into parts: drops zero-token parts, keeps the caller-assembled rows (the caller
    makes free space and compaction buffer fill the window). `pct` is used/window rounded; `share` is tokens/window. No
    I/O, no colour, no Date.now. */
export function contextBreakdown({ used = 0, window = 0, parts = [] } = {}) {
  const rows = parts.filter(p => (p.tokens ?? 0) > 0).map(p => ({
    name: p.name,
    tokens: p.tokens,
    share: window ? Math.min(1, p.tokens / window) : 0,
  }));
  return {
    pct: window ? Math.round((100 * used) / window) : 0,
    used,
    window,
    rows,
    free: rows.find(r => r.name === 'free space')?.tokens ?? 0,
    buffer: rows.find(r => r.name === 'compaction buffer')?.tokens ?? 0,
  };
}

const ROW_COLORS = {
  'system prompt': 75,
  tools: 179,
  skills: 141,
  brief: 141,
  files: 141,
  messages: 114,
  reasoning: 209,
  'free space': 244,
  'compaction buffer': 240,
};

/** one stacked bar line: one cell per whole percent of the window per row, largest remainder, in the row's colour */
function stackedBar(rows, width) {
  if(!width || width < 1 || !rows.length) return '';
  const cell = Array.from({ length: width }, () => null);
  const cells = rows.map(r => Math.floor(r.share * width));
  let left = width - cells.reduce((a, b) => a + b, 0);
  const byRemainder = [...rows].sort((a, b) => (b.share * width) % 1 - (a.share * width) % 1);
  for(let i = 0; left > 0 && byRemainder.length; i = (i + 1) % byRemainder.length, left--) cells[i]++;
  let at = 0;
  rows.forEach((r, i) => {
    for(let j = 0; j < cells[i]; j++) cell[at++] = r;
  });
  return cell.map(r => (r ? paint(r.color ?? ROW_COLORS[r.name] ?? 244, '█') : ' ')).join('');
}

/** the Context block for the Status pane: header `13% used 67.4K / 500K`, a stacked bar, one line per non-zero row
    `name tokens share%`. No line exceeds `width`; at most 9 row lines plus the header and bar. */
export function contextBreakdownLines(b, width) {
  const out = [`\x1b[1mcontext\x1b[0m ${b.pct}% used ${fmt(b.used)} / ${fmt(b.window)}`];
  if(b.window) out.push(stackedBar(b.rows, width));
  const labelW = Math.min(16, Math.max(0, ...b.rows.map(r => stringWidth(r.name))));
  for(const r of b.rows) out.push(`${r.name.padEnd(labelW)} ${fmt(r.tokens)} ${Math.round(100 * r.share)}%`);
  return out;
}
