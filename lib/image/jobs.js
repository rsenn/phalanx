/**
 * image/jobs: the picture requests that run now, so that they can be listed
 * and cancelled, and their sender told how they ended.
 *
 * ```js
 * const job = startJob('make a red car', reply);   // reply: null without a client
 * job.abort = () => client.abort();
 * cancelJob(job.id);                               // true
 * endJob(job, { error: 'cancelled' });             // reply gets job_done
 * ```
 */

const running = new Map();
let count = 0;

/* a new job; `reply` is told its number.
 *
 *   string    label  what it makes, for /image jobs
 *   function  reply  sends an event to the client that asked, or null
 *
 *   returns  { id, label, since, reply, abort, cancelled }
 */
export function startJob(label, reply = null) {
  const job = { id: ++count, label, since: Date.now(), reply, abort: null, cancelled: false };
  running.set(job.id, job);
  reply?.({ type: 'job', id: job.id, label });
  return job;
}

/* takes the job off the list and reports `result`, { path, image?, version? }
 * or { error } */
export function endJob(job, result) {
  running.delete(job.id);
  job.reply?.({ type: 'job_done', id: job.id, ok: !result.error, ...result });
}

export const runningJobs = () => [...running.values()];

/* false when no job of that number runs */
export function cancelJob(id) {
  const job = running.get(id);
  if(!job) return false;
  job.cancelled = true;
  job.abort?.();
  return true;
}
