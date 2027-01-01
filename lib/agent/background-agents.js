/**
 * BackgroundAgents: sub-agents that run while the parent keeps working.
 *
 * ```js
 * const bg = new BackgroundAgents();
 * const id = bg.start('summarise lib/', 'summary', () => runIt());   // 'agent-1', returns at once
 * bg.running();            // 1
 * bg.stopAll();           // ['agent-1'], now failed (/stop)
 * await bg.waitAny();      // resolves when one finishes
 * bg.takeDone();           // [{ id, task, kind, ok, text, ms }], each only once
 * ```
 *
 * A run that throws, or answers `Sub-agent not run ...` / `Sub-agent
 * failed ...` (a lock in the way), is recorded as `ok: false`; it never
 * rejects `waitAny()`. `run` gets the id, the one the file lock uses too.
 */

import { note } from '../look.js';
import { runtime } from '../session/runtime.js';
import { userMessage } from '../data/message.js';

/** what spawnAgent answers when it did not run the task */
const REFUSED = /^Sub-agent (not run|failed)/;

export class BackgroundAgents {
  #all = new Map(); /* id -> { id, task, kind, state, ok, text, ms, t0, taken, promise } */
  #seq = 0;

  /** the next free agent id; foreground sub-agents take theirs here too, so a name is never used twice */
  nextId() {
    return `agent-${++this.#seq}`;
  }

  /** starts `run(id)` (async, returns the result text) and returns its id at once */
  start(task, kind, run) {
    const id = this.nextId();
    const rec = { id, task, kind, state: 'running', ok: false, text: '', ms: 0, t0: Date.now(), taken: false };

    /* stopAll() settles the record at once; the run behind it may linger until its request dies, its result is dropped */
    const stopped = new Promise(res => (rec.stop = () => res('Sub-agent failed: stopped')));

    rec.promise = Promise.race([Promise.resolve().then(() => run(id)), stopped])
      .then(
        text => Object.assign(rec, { state: 'done', ok: !REFUSED.test(String(text ?? '')), text: String(text ?? '') }),
        e => Object.assign(rec, { state: 'done', ok: false, text: `failed: ${e?.message ?? e}` })
      )
      .then(() => {
        rec.ms = Date.now() - rec.t0;
      });
    this.#all.set(id, rec);
    return id;
  }

  /** ends every running agent now as failed ("stopped"); returns their ids, so the caller can free what they hold */
  stopAll() {
    const live = [...this.#all.values()].filter(r => r.state === 'running');
    for(const r of live) r.stop();
    return live.map(r => r.id);
  }

  running() {
    return [...this.#all.values()].filter(r => r.state === 'running').length;
  }

  /** finished agents whose result was not handed over yet; each comes back once */
  takeDone() {
    const out = [...this.#all.values()].filter(r => r.state === 'done' && !r.taken);
    for(const r of out) r.taken = true;
    return out.map(({ id, task, kind, ok, text, ms }) => ({ id, task, kind, ok, text, ms }));
  }

  /** resolves when any running agent finishes; at once when none runs */
  async waitAny() {
    const live = [...this.#all.values()].filter(r => r.state === 'running');
    if(live.length) await Promise.race(live.map(r => r.promise));
  }

  /** one agent with its result text, or undefined: { id, kind, task, state, ok, text, ms } */
  get(id) {
    const r = this.#all.get(id);
    return r && { id: r.id, kind: r.kind, task: r.task, state: r.state, ok: r.ok, text: r.text, ms: r.state === 'running' ? Date.now() - r.t0 : r.ms };
  }

  /** every agent, newest last, for a listing: { id, kind, task, state, ok, ms } */
  list() {
    return [...this.#all.values()].map(r => ({ id: r.id, kind: r.kind, task: r.task, state: r.state, ok: r.ok, ms: r.state === 'running' ? Date.now() - r.t0 : r.ms }));
  }
}

/** puts the results of finished background sub-agents into the conversation as one user message; true when it added one */
export function deliverBackground(messages, spawnable, opts) {
  if(!spawnable) return false;

  const done = runtime.bgAgents.takeDone();
  if(!done.length) return false;

  const text = done
    .map(r => `[harness] background sub-agent ${r.id} (${r.kind}, ${(r.ms / 1000).toFixed(0)}s) ${r.ok ? "finished" : "did not finish"} the task "${r.task.slice(0, 80)}":\n\n${r.text}`)
    .join("\n\n");
  messages.push(userMessage(text));
  if(!opts.quiet) console.log(note(`${done.length} background sub-agent result${done.length === 1 ? "" : "s"} delivered`));
  return true;
}
