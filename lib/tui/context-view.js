/**
 * context-view: the pure parts of /context and /log (message text, selections, the summary view and the
 * argument parsing of `/context [show|save|copy] SELECTION [FILE]`), kept out of repl.js so they have tests
 *
 * ```js
 * messageText(m, i);                       // one message in full, nothing cut
 * messageSelection('1-3,5', messages);     // positions of those ids | null
 * summarizeMessages(messages);             // one line per message
 * summarizeToolCalls(messages);             // one line per tool call and per tool result
 * parseContextArgs('/context save 1-3 out.txt');
 * // { verb: 'save', sel: '1-3', rest: ['out.txt'] }   verb null: not a /context subcommand
 * ```
 */

/** one message in full: index, role, char count, then the content and its tool calls, nothing cut */
export function messageText(m, i) {
  const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
  const calls = (m.toolCalls ?? []).map(tc => `[called ${tc.name} ${JSON.stringify(tc.args ?? {})}]`);
  return `[${m.id ?? i}] ${m.role}${m.name ? ` ${m.name}` : ''} (${content.length} chars)\n${content}${calls.length ? `\n${calls.join('\n')}` : ''}`;
}

/* positions in `msgs` of the message ids in "3", "#3", "1-4", "1,3,5" or
 * "all"; null when a single number or a whole range matches nothing.
 *
 * A message without an id counts as numbered by its position.
 */
export function messageSelection(text, msgs) {
  if(/^all$/i.test(text)) return msgs.map((m, i) => i);

  const out = [];

  for(const part of text.split(/[\s,]+/).filter(Boolean)) {
    const m = /^#?(\d+)(?:-#?(\d+))?$/.exec(part);
    if(!m) return null;

    const [a, b] = [+m[1], m[2] === undefined ? +m[1] : +m[2]];
    let found = false;

    /* a range may span removed numbers */
    msgs.forEach((msg, i) => {
      const id = msg.id ?? i;
      if(id < a || id > b) return;
      found = true;
      if(!out.includes(i)) out.push(i);
    });

    if(!found) return null;
  }

  return out.length ? out : null;
}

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
 * (null when none was given and the verb is show) and the remaining words (the FILE of save)
 */
export function parseContextArgs(prompt) {
  const [first, ...rest] = prompt.slice('/context'.length).trim().split(/\s+/);
  const verb = /^(show|save|copy)$/i.test(first) ? first.toLowerCase() : /^#?\d/i.test(first) ? 'show' : null;
  const args = verb === 'show' && first.toLowerCase() !== 'show' ? [first, ...rest] : rest;

  if(!verb) return { verb: null, sel: null, rest: [] };

  const sel = args.length && /^(#?\d+([-,]#?\d+)*|all)$/i.test(args[0]) ? args.shift() : verb === 'show' ? null : 'all';
  return { verb, sel, rest: args };
}
