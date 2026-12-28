/* scenario-view: the exchange with the model as readable text; what we send
 * is marked `▶` (cyan), what the model replies `◀` (green).
 *
 * ```js
 * const view = exchangeView({ color: true });
 * print(view('request', payload));  // only what this request adds
 * print(view('response', reply));
 * ```
 */
const RESULT_LINES = 20;
/* no escape sequence of a model or a file reaches the terminal */
const clean = s => String(s).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, c => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

export function exchangeView({ color = false } = {}) {
  const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  let shown = 0;
  let offered = '';

  const block = (mark, code, title, text = '') => {
    const lines = clean(text).replace(/\n$/, '').split('\n');
    return [paint(`1;${code}`, `${mark} ${title}`), ...(text ? lines.map(l => `${paint(code, '┃')} ${l}`) : [])].join('\n');
  };
  const sent = (title, text) => block('▶', 36, `we send: ${title}`, text);
  const got = (title, text) => block('◀', 32, `model replies: ${title}`, text);
  const call = c => `${c.function.name} ${JSON.stringify(c.function.arguments)}`;

  return (kind, data) => {
    const out = [];
    if(kind === 'request') {
      const messages = data.messages ?? [];
      /* a request no longer than the last one starts a new conversation */
      if(messages.length <= shown) [shown, offered] = [0, ''];
      const tools = (data.tools ?? []).map(t => t.function.name).join(', ') || 'none';
      if(tools !== offered && (offered || data.tools)) out.push(sent('tools offered', tools));
      offered = tools;
      for(const m of messages.slice(shown)) {
        /* the model's own turns come back in each request: shown as replies */
        if(m.role === 'assistant') continue;
        if(m.role !== 'tool') out.push(sent(m.role, m.content));
        else {
          const lines = String(m.content).split('\n');
          const more = lines.length - RESULT_LINES;
          out.push(sent(`result of ${m.tool_name}`, more > 0 ? `${lines.slice(0, RESULT_LINES).join('\n')}\n... ${more} more lines (-v shows all)` : m.content));
        }
      }
      shown = messages.length;
    } else {
      const m = data.message ?? {};
      if(m.thinking) out.push(block('◀', 90, 'model thinks', m.thinking));
      if(m.content) out.push(got('text', m.content));
      for(const c of m.tool_calls ?? []) out.push(got('tool call', call(c)));
      if(!m.content && !m.tool_calls?.length) out.push(got('nothing'));
      out.push(paint(90, `  ${data.eval_count ?? '?'} tokens out, ${data.prompt_eval_count ?? '?'} in, ${data.done_reason ?? '?'}`));
    }
    return out.join('\n');
  };
}
