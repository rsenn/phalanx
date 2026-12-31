/**
 * inspect: what the web console's right pane shows of a running session, as plain data (no ANSI) for the control
 * socket's `inspect` event. Pure: repl.js passes in its state.
 *
 * ```js
 * const next = inspectPayload({ messages, baseMessageCount, tools, window: 32000, compactAt: 80, last, changes, git, status, root });
 * const patch = changedKeys(prev, next);      // only what differs: { context: {...} }
 * ```
 *
 *   overview  { ctxPct, gitStat, root }
 *   status    string[]  the lines of the status pane
 *   diff      [{ title, at, text }]  file changes, newest first
 *   git       string  git diff --stat and diff
 *   context   { rows, total, window, lastPrompt, cached, messages: [{ i, role, name, chars, tokens, preview }] }
 */
import { contextUsage } from '../tui/context-usage.js';

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
export const plain = s => String(s ?? '').replace(ANSI, '');

const MAX_MESSAGES = 200;
const MAX_CHANGES = 20;
const MAX_TEXT = 20000;
const tok = chars => Math.round(chars / 3.5);
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} more chars)` : s);

/** the last line of `git diff --stat` ("3 files changed, 10 insertions(+)"), '' when there is none */
export const gitStat = git => plain(git).split('\n').find(l => /\d+ files? changed/.test(l))?.trim() ?? '';

export function inspectPayload({ messages = [], baseMessageCount = 0, tools = [], window = 0, compactAt = 0, last = null, changes = [], git = '', status = [], root = '', quota = null, queued = [], paused = false, previewChars = 80 }) {
  const used = contextUsage({ messages, baseMessageCount, tools, window, compactAt });
  const base = window || used.total || 1;

  return {
    overview: { ctxPct: window ? Math.min(100, Math.round((100 * used.total) / window)) : null, gitStat: gitStat(git), root },
    status,
    quota,
    queued: queued.map(t => cut(plain(t), 200)),
    paused,
    diff: changes.slice(-MAX_CHANGES).reverse().map(c => ({ title: plain(c.title), at: c.at, text: cut(plain(c.diff), MAX_TEXT) })),
    git: cut(plain(git), MAX_TEXT),
    context: {
      rows: used.rows.map(({ key, label, tokens }) => ({ key, label, tokens, percent: Math.round((1000 * tokens) / base) / 10 })),
      total: used.total,
      window: used.window,
      lastPrompt: last?.usage?.prompt ?? 0,
      cached: last?.usage?.cached ?? 0,
      messages: messages.slice(-MAX_MESSAGES).map((m, k) => {
        const i = messages.length - Math.min(messages.length, MAX_MESSAGES) + k;
        const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
        const chars = text.length + (m.toolCalls?.length ? JSON.stringify(m.toolCalls).length : 0);
        return { i: m.id ?? i, role: m.role, name: m.name, chars, tokens: tok(chars), base: i < baseMessageCount, preview: text.replace(/\s+/g, ' ').slice(0, previewChars) };
      }),
    },
  };
}

/** the entries of `next` that differ from `prev` (by their JSON), the patch to send; {} when nothing changed */
export function changedKeys(prev, next) {
  const out = {};
  for(const k of Object.keys(next)) if(JSON.stringify(next[k]) !== JSON.stringify(prev?.[k])) out[k] = next[k];
  return out;
}
