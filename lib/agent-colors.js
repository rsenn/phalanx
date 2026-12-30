/**
 * agent-colors: every sub-agent has a colour of its own, taken from a pastel rainbow by its number.
 *
 * ```js
 * agentColor(3);                        // '#d6c97a' (agent-3)
 * colorAgents('see agent-3 now', '');   // 'see \x1b[38;2;...magent-3\x1b[0m now'
 * ```
 *
 *   number  n     the agent number (agent-N), 1 and up
 *   string  text  text that may mention agent-N
 *   string  sgr   the colour in force where text starts, put back after each name ('')
 *
 *   returns  agentColor: '#rrggbb'; colorAgents: text with every whole-word agent-N in its colour, except
 *            on a background, where the colour could be the same as the one behind it
 */
import { fgSgr, piped } from './ansi.js';
import { sgrAfter } from './tui/rewrap.js';
import { hasViews, views } from './tui/views.js';

/* the rainbow in eight steps: red, orange, yellow, green, teal, blue, violet, pink; about 55% saturation, 66% light */
const HUES = [0, 28, 52, 125, 170, 205, 260, 310];

/** '#rrggbb' of an HSL colour (h degrees, s and l 0..1) */
function hsl(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = n => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return `#${[f(0), f(8), f(4)].map(x => x.toString(16).padStart(2, '0')).join('')}`;
}

export const agentColor = n => hsl(HUES[(Math.max(1, Math.floor(+n) || 1) - 1) % HUES.length], 0.55, 0.66);

/** the text colour that reads on an agent's colour used as a background */
export const AGENT_INK = '#000000';

/* a name starts after a non-word character, or right after an escape sequence (markdown paints the word's line first) */
export const AGENT_NAME = /(?<=^|[^\w-]|\x1b\[[\d;]*m)agent-(\d+)(?!\w)/g;

export function colorAgents(text, sgr = '') {
  if(!text.includes('agent-')) return text;

  return text.replace(AGENT_NAME, (m, n, at) => {
    const before = sgrAfter(text.slice(0, at), sgr);

    return before.includes('\x1b[48;') ? m : `${fgSgr(agentColor(n))}${m}\x1b[0m${before}`;
  });
}

/* the lines of a sub-agent in the transcript: a gutter in its colour, the main agent's lines have none.
 *
 * ```js
 * agentLines('agent-2', '● read_file a.c\n  ⎿ 3 lines', { tag: true });
 * // '▎agent-2 ● read_file a.c\n▎   ⎿ 3 lines'   (bar and name coloured)
 * // piped: '[agent-2] ● read_file a.c\n[agent-2]   ⎿ 3 lines'
 * ```
 *
 *   string   id    'agent-N'
 *   string   text  one or more lines
 *   boolean  tag   put the name after the bar on the first line (the call line)
 *
 *   returns  text with the gutter on every line
 */
export function agentLines(id, text, { tag = false } = {}) {
  const lines = String(text).split('\n');
  if(piped) return lines.map(l => `[${id}] ${l}`).join('\n');

  const c = fgSgr(agentColor(String(id).replace(/\D/g, '')));
  const bar = `${c}▎\x1b[0m`;
  return lines.map((l, i) => (tag && i === 0 ? `${bar}${c}${id}\x1b[0m ${l}` : `${bar} ${l}`)).join('\n');
}

/** a console whose log, warn and error carry the gutter of sub-agent `id`; the global console for no id */
export function agentConsole(id) {
  if(!id) return globalThis.console;
  /* with a TUI the lines go to its agents view, not into the conversation */
  const put = fn => (...a) => {
    const text = agentLines(id, a.join(' '));

    if(hasViews()) views.agents.add(text);
    else globalThis.console[fn](text);
  };
  return { log: put('log'), warn: put('warn'), error: put('error') };
}
