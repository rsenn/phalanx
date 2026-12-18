import { EMPTY, flushNotice, formatQueue, parseQueueArg, pickNotice } from './prompt-queue.js';

/**
 * queueCommand: runs `/queue ARG` on a ChatREPL and says what to print.
 *
 *   ChatREPL  repl  the session's REPL (queue, clearQueue, dropQueued, flushQueue, pickQueued)
 *   string    arg   the text after `/queue`
 *
 *   returns  { text, kind }  kind: 'plain' (the list), 'dim' (a notice) or 'error'
 */
export function queueCommand(repl, arg) {
  const op = parseQueueArg(arg);
  const bad = n => ({ text: `error: no queued prompt ${n}`, kind: 'error' });

  if(op.op === 'clear') return { text: `dropped ${repl.clearQueue()} queued prompt(s)`, kind: 'dim' };
  if(op.op === 'drop') {
    const gone = repl.dropQueued(op.n);
    return gone === undefined ? bad(op.n) : { text: `dropped: ${gone.slice(0, 60)}`, kind: 'dim' };
  }
  if(op.op === 'flush') {
    const n = repl.flushQueue();
    return { text: n ? flushNotice(n) : EMPTY, kind: 'dim' };
  }
  if(op.op === 'next') {
    if(!repl.queue.length) return { text: EMPTY, kind: 'dim' };
    const got = repl.pickQueued(1);
    return { text: `sent next: ${got.slice(0, 60)}; ${Math.max(0, repl.queue.length - (repl.busy ? 1 : 0))} still queued`, kind: 'dim' };
  }
  if(op.op === 'pick') {
    const got = repl.pickQueued(op.n);
    return got === undefined ? bad(op.n) : { text: pickNotice(op.n, repl.queue.length), kind: 'dim' };
  }
  if(op.op === 'usage') return { text: 'usage: /queue [list|next|clear|drop N|flush|pick N]', kind: 'plain' };
  return { text: formatQueue(repl.queue), kind: 'plain' };
}