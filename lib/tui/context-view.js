/**
 * context-view: the pure parts of /context and /log (message text, selections, the summary view and the
 * argument parsing of `/context [show|save|copy] SELECTION [FILE]`), kept out of repl.js so they have tests
 *
 * ```js
 * messageText(m, i);                       // one message in full, nothing cut
 * summarizeMessages(messages);             // one line per message
 * summarizeToolCalls(messages);             // one line per tool call and per tool result
 * parseContextArgs('/context save 1-3 out.txt');
 * // { verb: 'save', sel: '1-3', rest: ['out.txt'] }   verb null: not a /context subcommand
 * ```
 */
import { parseSelection } from '../session/context-selector.js';

/** one message in full: index, role, char count, then the content and its tool calls, nothing cut */
export function messageText(m, i) {
  const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
  const calls = (m.toolCalls ?? []).map(tc => `[called ${tc.name} ${JSON.stringify(tc.args ?? {})}]`);
  return `[${m.id ?? i}] ${m.role}${m.name ? ` ${m.name}` : ''} (${content.length} chars)\n${content}${calls.length ? `\n${calls.join('\n')}` : ''}`;
}

/* the messages as the pager's parts, a status label and the full text each */
export const messageParts = msgs => msgs.map((m, i) => ({ label: `msg ${m.id ?? i} · ${m.role}${m.name ? ` ${m.name}` : ''}`, text: messageText(m, i) }));

/** One line per message: index, role, char count, and a truncated preview (the non-debug view of /context and /log) */
export function summarizeMessages(msgs) {
  return msgs
    .map((m, i) => {
      const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
      const preview = content.replaceAll('\n', ' ').slice(0, 80);
      return `[${m.id ?? i}] ${m.role} (${content.length} chars): ${preview}${content.length > 80 ? '...' : ''}`;
    })
    .join('\n');
}

/** a tool message: assistant messages that carry tool calls and the tool results */
export const isToolMessage = m => m.role === 'tool' || (m.toolCalls?.length ?? 0) > 0;

/**
 * Only the tool traffic (`/context tools`, `/log tools`): one line per call of an assistant message and per tool
 * result, each with the number the message has in `msgs`; the chat turns are left out
 */
export function summarizeToolCalls(msgs) {
  const cut = (text, n = 80) => text.replaceAll('\n', ' ').slice(0, n) + (text.length > n ? '...' : '');
  const out = [];

  msgs.forEach((m, i) => {
    if(m.role === 'tool') {
      const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
      out.push(`[${m.id ?? i}] tool${m.name ? ` ${m.name}` : ''} (${content.length} chars): ${cut(content)}`);
    } else for(const tc of m.toolCalls ?? []) out.push(`[${m.id ?? i}] ${m.role} called ${tc.name} ${cut(JSON.stringify(tc.args ?? {}))}`);
  });

  return out.join('\n');
}

/**
 * the words after `/context`: the verb (show, save, copy; a bare selection means show), the selection text
 * (null when none was given and the verb is show) and the remaining words (the FILE of save).
 *
 * The selection is the longest run of words that reads as one, so a FILE may follow it.
 */
export function parseContextArgs(prompt) {
  const [first, ...rest] = prompt.slice('/context'.length).trim().split(/\s+/);
  const named = /^(show|save|copy)$/i.test(first);
  const words = named ? rest : [first, ...rest].filter(Boolean);
  const unlead = list => (list.length ? [list[0].replace(/^msg:/i, ''), ...list.slice(1)] : list);
  const args = unlead(words);

  let n = args.length;
  while(n && parseSelection(args.slice(0, n).join(' ')).error) n--;

  /* a bare "all" is the message list, not a verb; a misread one is shown */
  const bare = !named && ((n === 1 && args.length === 1 && /^all$/i.test(args[0])) || (!n && !/^(msg:|[#\d+~-]|since:|until:|last:)/i.test(words[0] ?? '')));

  if(bare) return { verb: null, sel: null, rest: [] };

  const verb = named ? first.toLowerCase() : 'show';

  /* show and copy take no FILE: everything must be the selection, and its error is told */
  if(verb !== 'save') return { verb, sel: args.length ? args.join(' ') : verb === 'copy' ? 'all' : null, rest: [] };

  return { verb, sel: n ? args.slice(0, n).join(' ') : 'all', rest: args.slice(n) };
}
