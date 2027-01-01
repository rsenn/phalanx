/**
 * Agent: the state of one conversation, apart from the state the whole
 * process shares (gateway, routing, terminal).
 *
 * ```js
 * const agent = new Agent();
 * agent.resetFiles(model, root, diffsDir);
 * agent.messages = [{ role: 'system', content }];
 * agent.abortRef.current = () => client.abort();   // set while a request runs
 * ```
 *
 * `doc/00_J1-STATE.md` sorts every variable of `repl.js`; the ones here are
 * the per-conversation part that is moved so far. One agent per process
 * today, several after J1 step 4.
 *
 *   Array   messages          the conversation, system prompt first
 *   number  baseMessageCount  messages before the first user turn (the project scan)
 *   object  abortRef          `{ current }`: the abort() of the request in flight, null otherwise;
 *                             Ctrl-C calls it instead of quitting when there is something to cancel
 *   Set     allowedAlways     tools the user approved "always" in this conversation
 *   boolean selfAllowed       edits of phalanx's own source were approved
 *   boolean compacting        a compaction is running
 *   WeakMap compactedAt       message array -> length when it was last compacted
 *   object  lastCompact       the receipt of the last compaction (when, why, who wrote it, what was cut, a summary excerpt), null until one ran
 *   object  sentFiles         files already sent to the model (`SentFiles`)
 *   object  fileExchange      the diffs of `File:` blocks (`FileExchange`)
 *   Array   rootsList         project roots visited (addRoot)
 *   object  stats, log, store UsageStats, SessionLog, SessionStore of this conversation
 *   number  ctxWindow         context window of the model, tokens
 *   string  stateSig, envSig  what was last persisted (skip identical writes)
 *   string  prevRoot          the root before the last /cd
 */
import { Conversation } from '../data/conversation.js';
import { SentFiles } from '../project/sent-files.js';
import { FileExchange } from '../project/file-exchange.js';

export class Agent {
  conversation = new Conversation();
  abortRef = { current: null };
  allowedAlways = new Set();
  selfAllowed = false;
  compacting = false;
  compactedAt = new WeakMap();
  lastCompact = null; /* the receipt of the last compaction: { when, reason, by, cut, before, after, excerpt }, null until one ran */
  sentFiles = null;
  fileExchange = null;
  rootsList = []; /* the project roots visited, see addRoot() */
  stats = null; /* UsageStats of this conversation */
  ctxWindow = undefined; /* the model's context window in tokens, once known */
  log = null; /* SessionLog */
  store = null; /* SessionStore: session.json */
  stateSig = ''; /* signature of the state last written to the session cache */
  envSig = ''; /* the same for the environment record */
  prevRoot = null; /* the root before the last /cd */

  get messages() {
    return this.conversation.messages;
  }

  set messages(messages) {
    this.conversation.messages = messages;
  }

  get baseMessageCount() {
    return this.conversation.base;
  }

  set baseMessageCount(n) {
    this.conversation.base = n;
  }

  /** a new model or root gets fresh file bookkeeping */
  resetFiles(model, root, diffsDir) {
    this.sentFiles = new SentFiles(model, root);
    this.fileExchange = new FileExchange(model, root, diffsDir);
  }
}
