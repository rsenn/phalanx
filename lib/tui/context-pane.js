/**
 * context-pane: the lines of the context pane (/split context, Alt-6): where
 * the model's window goes, then the messages in it.
 *
 * ```js
 * contextPaneLines(width, inspectPayload({ messages, ... }).context)
 * // ['6.6k tokens in use of 104.9k', 'system prompt  ▏····  783 · 0.7%', ..., 'messages', '0 system  783  You are ...']
 * ```
 *
 *   number  width  cells of the pane
 *   object  c      the `context` entry of lib/agent/inspect.js inspectPayload
 *   object  pick   { selected: Set, cursor, spec, find } of context-select.js
 *
 *   returns  the lines; .rows [{ id, line }] of the messages, .specLine the
 *            line that shows the specifier, -1 without one
 */
import { shareBar } from '../look.js';
import { ACCENT, NUMBERS, TOKENS, TOOL_COLORS } from '../palette.js';
import { style } from 'terminal/style';

const dim = s => `\x1b[2m${s}\x1b[0m`;
const k = n => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n ?? 0));
const clip = (s, n) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);

export function contextPaneLines(width, c, pick = {}) {
  const { selected = new Set(), cursor = null, spec = '', find = '' } = pick;
  const done = (out, rows = [], specLine = -1) => Object.assign(out, { rows, specLine });

  if(!c) return done(['\x1b[1mcontext\x1b[0m', '', dim('(no data yet)')]);

  const label = Math.max(0, ...c.rows.map(r => r.label.length));
  const bar = Math.max(6, Math.min(24, width - label - 14));
  const out = [`${k(c.total)} tokens in use${c.window ? ` of ${k(c.window)}` : ''}`];

  for(const r of c.rows) out.push(`${r.label.padEnd(label)} ${shareBar(Math.min(1, r.percent / 100), bar)} ${k(r.tokens)} ${dim(`${r.percent}%`)}`);

  if(c.lastPrompt) out.push(dim(`last prompt ${k(c.lastPrompt)}: ${k(c.cached)} cached (${Math.round((100 * c.cached) / c.lastPrompt)}%)`));

  out.push('', '\x1b[1mmessages\x1b[0m');
  if(find) out.push(clip(`find ${find}: ${c.messages.length} (/context find clears)`, width));

  let specLine = -1;
  if(spec) {
    specLine = out.length;
    out.push(`\x1b[1m${clip(`selected ${spec}`, width - 8)}\x1b[0m ${dim('Alt-I')}`);
  }
  const rows = [];

  /* the role/name column is as wide as the longest one (at most a third of the pane), so sizes and previews line up */
  const whoText = m => `${m.role}${m.name ? ` ${m.name}` : ''}`;
  const whoW = Math.min(Math.max(10, ...c.messages.map(m => whoText(m).length)), Math.max(10, Math.floor(width / 3)));

  for(const m of c.messages) {
    /* the index in the NUMBERS colour, a tool's name in its log colour, the size in TOKENS; widths count the plain text */
    const name = m.name ? clip(m.name, Math.max(1, whoW - m.role.length - 1)) : '';
    const pad = ' '.repeat(Math.max(0, whoW - m.role.length - (name ? name.length + 1 : 0)));
    const who = `${m.role}${name ? ` ${style(name, { fg: TOOL_COLORS[m.name] ?? ACCENT, bold: true })}` : ''}${pad}`;
    const size = k(m.tokens).padStart(5);
    const plainLen = 3 + 1 + whoW + 1 + 5 + 1;
    const head = `${style(String(m.i).padStart(3), { fg: NUMBERS })} ${who} ${style(size, { fg: TOKENS })} `;
    const line = `${m.base ? dim(head) : head}${dim(clip(m.preview, Math.max(0, width - plainLen)))}`;
    rows.push({ id: m.i, line: out.length });

    /* picked: the whole row in reverse video, the cursor's underlined too */
    const mark = `${selected.has(m.i) ? '\x1b[7m' : ''}${m.i === cursor ? '\x1b[4m' : ''}`;
    out.push(mark ? `${mark}${line.replace(/\x1b\[[0-9;]*m/g, '')}\x1b[0m` : line);
  }

  return done(out, rows, specLine);
}
