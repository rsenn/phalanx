/* apply-reply: run the WRITE_FILE: / PATCH_FILE: blocks of a chat reply by
 * hand
 *
 * ```js
 * planReply(reply, path => files[path] ?? null);
 * // { files: Map { 'a.js' => 'new text' }, errors: [] }
 * ```
 */
import { fileBlocks } from './file-blocks.js';
import { makeOutbound } from './outbound.js';

/* a path below the working directory */
const inside = path => !!path && !path.startsWith('/') && !path.split('/').includes('..');

/* what a reply would write, nothing is written here
 *
 *   string    reply  the reply's markdown
 *   function  read   path -> text, or null for no such file
 *
 *   returns  { files, errors }; `files` is path -> new text, without any
 *            file one of whose edits failed
 */
export function planReply(reply, read) {
  const { edits, cut, bare, stray } = fileBlocks(reply),
    outbound = makeOutbound({}),
    files = new Map(),
    errors = [],
    failed = new Set();

  if(stray) return { files, errors: ['a block content holds the fence that closed it, use a longer one'] };
  if(cut) errors.push('a block has no END_FILE line');
  if(bare && !edits.length) errors.push(`${bare}: the content is not inside a code block`);
  else if(!edits.length && !cut) errors.push('no WRITE_FILE: or PATCH_FILE: block');

  for(const { path, old, new: to, content } of edits) {
    const rel = path.replace(/^\.\//, ''),
      text = files.get(rel) ?? (inside(rel) ? read(rel) : null),
      before = errors.length;

    if(!inside(rel)) errors.push(`${rel}: outside the working directory`);
    else if(content != null) {
      if(text != null) errors.push(`${rel}: the file exists, patch it`);
      else files.set(rel, content);
    } else if(text == null) errors.push(`${rel}: no such file`);
    else if(!old) errors.push(`${rel}: nothing to replace`);
    else {
      const r = outbound.matchMasked(text, old, to);

      if(r.error) errors.push(`${rel}: ${r.error}`);
      else files.set(rel, r.text);
    }

    if(errors.length > before) failed.add(rel);
  }

  for(const rel of failed) files.delete(rel);

  return { files, errors };
}

/* the newest assistant reply with a block in a chat-bridge items list, which
 * is newest first; null if none has one
 */
export function lastBlockReply(items) {
  for(const item of items) {
    if(item.role !== 'assistant' || item.complete === false) continue;

    const text = (item.content ?? []).map(part => part.text ?? '').join(''),
      { edits, cut } = fileBlocks(text);

    if(edits.length || cut) return text;
  }

  return null;
}
