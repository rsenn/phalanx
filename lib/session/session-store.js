/**
 * Persists the conversation (`messages`, plus the `/reset` baseline
 * `baseMessageCount`) to `session.json` of the session's cache directory
 * (lib/session/session-cache.js) before each request and after a turn, so a
 * killed or restarted REPL can pick a session back up via load() instead
 * of starting cold; `session.log` and `diffs/` sit beside it.
 *
 * The file is `{ version: 1, updatedAt, messages, baseMessageCount }`,
 * written to `session.json.tmp` and renamed, so a crash leaves the old file
 * whole. A file that cannot be read is renamed to `session.json.corrupt`
 * (load() returns null and `corrupt` says where it went).
 */
import { loadFile, open as fopen } from 'std';
import { rename } from 'quickjs:os';

import { stripData } from '../attach/attachments.js';
import { stampMessages } from './message-id.js';

export const SESSION_VERSION = 1;

export class SessionStore {
  #path;

  /** where an unreadable file was put by the last load(), else null */
  corrupt = null;

  /** @param {string} path  the session file */
  constructor(path) {
    this.#path = path;
  }

  get path() {
    return this.#path;
  }

  /** the session directory was renamed under it */
  set path(path) {
    this.#path = path;
  }

  /** @returns {{ messages: object[], baseMessageCount: number, updatedAt?: string }|null} null if there's nothing (valid) to resume. */
  load() {
    this.corrupt = null;
    const text = loadFile(this.#path);
    if(text == null) return null;

    let data;
    try {
      data = JSON.parse(text);
    } catch(e) {
      return this.#setAside();
    }

    if(!Array.isArray(data?.messages)) return this.#setAside();

    /* saved before ids existed: numbered by position, times unknown */
    stampMessages(data.messages, { at: null });

    return {
      messages: data.messages,
      baseMessageCount: Number.isInteger(data.baseMessageCount) ? data.baseMessageCount : 0,
      updatedAt: data.updatedAt,
    };
  }

  #setAside() {
    const to = `${this.#path}.corrupt`;
    if(rename(this.#path, to) === 0) this.corrupt = to;
    return null;
  }

  /** The prompt queue is not saved: it lives in memory only, a restart starts idle.
   @returns {boolean} whether the file was written */
  save(messages, baseMessageCount) {
    stampMessages(messages);
    const tmp = `${this.#path}.tmp`;
    const f = fopen(tmp, 'w');
    if(!f) return false;

    f.puts(JSON.stringify({ version: SESSION_VERSION, updatedAt: new Date().toISOString(), messages: messages.map(stripData), baseMessageCount }, null, 2));
    f.close();
    return rename(tmp, this.#path) === 0;
  }
}
