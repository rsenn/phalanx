/* which files are still in the conversation, and unchanged since.
 *
 * ```js
 * const inContext = contextFiles(agent.messages);   // Map path -> fp
 * fingerprint('abc');                               // "3:1a2b3c"
 * ```
 */

import { isUser } from '../data/message.js';

/* length and 32-bit FNV-1a of the text: equal text, equal result */
export function fingerprint(text) {
  let h = 0x811c9dc5;
  for(let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}:${(h >>> 0).toString(36)}`;
}

/* path -> fp of every file a user message still in `messages` carries;
 * a later message wins (the newest copy is what the model sees last).
 *
 *   Array  messages  agent.messages
 *
 *   returns  Map
 */
export function contextFiles(messages) {
  const map = new Map();
  for(const m of messages ?? []) if(isUser(m)) for(const f of m.attachedFiles ?? []) map.set(f.path, f.fp);
  return map;
}

/* the line that tells the model what was left out */
export function unchangedNote(paths) {
  return paths.length ? `Already in this conversation, unchanged: ${paths.join(', ')}` : '';
}