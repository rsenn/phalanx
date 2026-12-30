/**
 * openMessage: a message of the log in the pager, as /view msg: shows it
 *
 * ```js
 * openMessage('assistant', reply); // 'msg 7 · assistant', the whole text
 * ```
 *
 *   string  role  'user', 'assistant' or 'tool'
 *   string  text  what the log showed; shown as it is when no message of the
 *                 context matches (cleared, compacted)
 */
import { runtime } from '../session/runtime.js';
import { messageText } from './context-view.js';

/* the click action of a message of the log; `text` may be a function, for one
 * still streaming in */
export function messageClick(role, text) {
  const read = typeof text === 'function' ? text : () => text;

  return Object.assign(() => openMessage(role, read()), { target: { kind: role, text: () => String(read()).trim() } });
}

export function openMessage(role, text) {
  const messages = runtime.agent?.messages ?? [];
  const want = String(text).trim();
  const i = messages.findLastIndex(m => m.role === role && String(m.request ?? m.content ?? '').trim() === want);

  if(i < 0) return runtime.repl.openPager(role, want);

  runtime.repl.openPager(`msg ${messages[i].id ?? i} · ${role}`, messageText(messages[i], i));
}
