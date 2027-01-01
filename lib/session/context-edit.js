/**
 * context-edit: take the messages a selection names (lib/selector/
 * message.js) out of a conversation, and put them back
 *
 * ```js
 * const { picked } = pickMessages('since:2p', messages); // positions
 * const cut = withPairs(messages, picked); // whole tool calls
 * const removal = removeMessages(messages, cut); // changes `messages`
 * restoreMessages(messages, removal); // as before
 * ```
 */
import { loadFile, open as fopen } from 'std';
import { rename } from 'quickjs:os';
import { stripData } from '../attach/attachments.js';
import { parseSelection, formatSelection, selectMessages } from '../selector/message.js';
import { stampMessages } from './message-id.js';
import { hasToolCalls, isSystem, isToolResult, toolCallIdOf } from '../data/message.js';

/* how many removals /undo can still take back after a restart */
const KEEP = 10;

/* the messages a selection text names, numbering the new ones first.
 *
 *   returns  { sel: the text again, picked: [position] } or { error }
 */
export function pickMessages(text, messages) {
  stampMessages(messages);

  const parsed = parseSelection(text);
  if(parsed.error) return parsed;

  const picked = selectMessages(parsed, messages),
    sel = formatSelection(parsed);

  return picked.length ? { sel, picked } : { error: `no message matches: ${sel} (/context all lists them)` };
}

/* `picked` widened to whole tool exchanges, without the system prompt: a
 * provider refuses a call without its result and a result without its call.
 */
export function withPairs(messages, picked) {
  const out = new Set(picked);

  for(let i = 0; i < messages.length; i++) {
    const group = [i];

    if(hasToolCalls(messages[i])) while(isToolResult(messages[i + group.length])) group.push(i + group.length);
    /* a `!command`: the typed line and its output have no call between them */ else if(toolCallIdOf(messages[i + 1]) === '!-user') group.push(i + 1);

    if(group.length > 1 && group.some(k => out.has(k))) for(const k of group) out.add(k);
  }

  return [...out].filter(i => !isSystem(messages[i])).sort((a, b) => a - b);
}

/* take the messages at `picked` out of `messages`, optionally putting `put`
 * where the first one was.
 *
 *   number  base  agent.baseMessageCount, to count what went below it
 *
 *   returns  { removed: [{ after: id, msg }], added: [id], base: number,
 *              last: id }, what restoreMessages needs
 */
export function removeMessages(messages, picked, { base = 0, put = [] } = {}) {
  stampMessages(messages);

  const gone = new Set(picked),
    removed = picked.map(i => {
      let k = i - 1;
      while(gone.has(k)) k--;
      return { after: k < 0 ? null : messages[k].id, msg: messages[i] };
    });
  const last = Math.max(...messages.map(m => m.id));
  const kept = messages.filter((m, i) => !gone.has(i));

  if(put.length) kept.splice(picked[0], 0, ...put);
  messages.splice(0, messages.length, ...kept);
  stampMessages(messages);

  return { removed, added: put.map(m => m.id), base: picked.filter(i => i < base).length, last: Math.max(last, ...put.map(m => m.id)) };
}

export function restoreMessages(messages, { removed, added = [] }) {
  const kept = messages.filter(m => !added.includes(m.id));
  /* several removed after the same message go back in their old order */
  const tail = new Map();

  for(const { after, msg } of removed) {
    let at = after === null ? 0 : kept.findIndex(m => m.id === after) + 1;

    /* its neighbour is gone too (compacted since): before the newer ones */
    if(after !== null && !at) at = Math.max(0, kept.findIndex(m => m.id > msg.id));
    at += tail.get(after) ?? 0;
    tail.set(after, (tail.get(after) ?? 0) + 1);
    kept.splice(at, 0, msg);
  }

  messages.splice(0, messages.length, ...kept);
}

/* true while no message has been added since the removal */
export const isLatest = (messages, { last }) => messages.every(m => !(m.id > last));

/* the removals kept in `path`, newest last; [] when there is none */
export function loadRemovals(path) {
  try {
    const list = JSON.parse(loadFile(path) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch(e) {
    return [];
  }
}

/* keep the newest removals in `path`; false when it cannot be written */
export function saveRemovals(path, list) {
  const f = fopen(`${path}.tmp`, 'w');
  if(!f) return false;

  f.puts(JSON.stringify(list.slice(-KEEP).map(r => ({ ...r, removed: r.removed.map(x => ({ ...x, msg: stripData(x.msg) })) }))));
  f.close();
  return rename(`${path}.tmp`, path) === 0;
}
