/* scenario-view: the exchange with the model as readable text; what we send
 * is marked `▶` (cyan), what the model replies `◀` (green).
 *
 * With `highlight` the text itself is colored too: JSON, XML, markdown, code.
 *
 * ```js
 * const view = exchangeView({ color: true, highlight: true });
 * print(view('request', payload));  // only what this request adds
 * print(view('response', reply));
 * ```
 */
import { lexerFor } from 'lexers';
import { colorJson, colorContent, fg } from '../tui/rawcolor.js';
import { isMarkdown, formatOutput } from '../tui/markdown.js';
import { RAW_KEY, RAW_STRING, RAW_LITERAL, HINT } from '../palette.js';
import { isAssistant, isToolResult } from '../data/message.js';

const RESULT_LINES = 20;
/* no escape sequence of a model or a file reaches the terminal */
const clean = s => String(s).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, c => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

/* XML token type -> color; text between tags stays plain */
const XML_INK = { tagName: RAW_KEY, attrName: RAW_LITERAL, quoted: RAW_STRING, quotedSingle: RAW_STRING, comment: HINT };

export function colorXml(text) {
  let out = '';
  let at = 0;
  for(const { type, lexeme } of lexerFor('x.xml')(text, 'x.xml')) {
    const i = text.indexOf(lexeme, at);
    if(i < 0) continue;
    const ink = XML_INK[type];
    out += text.slice(at, i) + (ink ? lexeme.split('\n').map(l => `${fg(ink)}${l}\x1b[0m`).join('\n') : lexeme);
    at = i + lexeme.length;
  }
  return out + text.slice(at);
}

/* `text` colored by what it is; `code` says it is source */
export function colorText(text, { code = false, width = 100 } = {}) {
  const s = String(text);
  if(!code && /^\s*<[?!\w][\s\S]*>\s*$/.test(s)) return colorXml(s);
  return !code && isMarkdown(s) ? formatOutput(s, width) : colorContent(s, { code });
}

export function exchangeView({ color = false, highlight = false } = {}) {
  const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  let shown = 0;
  let offered = '';

  const block = (mark, code, title, text = '', how = {}) => {
    const safe = clean(text).replace(/\n$/, '');
    const lines = (highlight && text ? (how.json ? colorJson(safe) : colorText(safe, how)) : safe).replace(/\n$/, '').split('\n');
    return [paint(`1;${code}`, `${mark} ${title}`), ...(text ? lines.map(l => `${paint(code, '┃')} ${l}`) : [])].join('\n');
  };
  const sent = (title, text, how) => block('▶', 36, `we send: ${title}`, text, how);
  const got = (title, text, how) => block('◀', 32, `model replies: ${title}`, text, how);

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
        if(isAssistant(m)) continue;
        if(!isToolResult(m)) out.push(sent(m.role, m.content));
        else {
          const lines = String(m.content).split('\n');
          const more = lines.length - RESULT_LINES;
          out.push(sent(`result of ${m.tool_name}`, more > 0 ? `${lines.slice(0, RESULT_LINES).join('\n')}\n... ${more} more lines (-v shows all)` : m.content, { code: m.tool_name === 'read_file' }));
        }
      }
      shown = messages.length;
    } else {
      const m = data.message ?? {};
      if(m.thinking) out.push(block('◀', 90, 'model thinks', m.thinking));
      if(m.content) out.push(got('text', m.content));
      for(const c of m.tool_calls ?? []) out.push(got(`tool call ${c.function.name}`, JSON.stringify(c.function.arguments), { json: true }));
      if(!m.content && !m.tool_calls?.length) out.push(got('nothing'));
      out.push(paint(90, `  ${data.eval_count ?? '?'} tokens out, ${data.prompt_eval_count ?? '?'} in, ${data.done_reason ?? '?'}`));
    }
    return out.join('\n');
  };
}
