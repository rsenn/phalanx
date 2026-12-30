/* watch: the reviewer's control over one worker run, while it runs.
 *
 * ```js
 * const watch = makeWatch({ spec, reviewer });
 * watch.guard(call);               // 'error: ...' instead of running it, or null
 * await watch.round(view);         // { steer } | { stop } | {}
 * await watch.finish(answer);      // { steer } sends the worker back, {} lets it end
 * ```
 *
 *   object  spec      the bounded prompt (files, create, tokenCap, goal), optional
 *   object  reviewer  { ask(prompt, timeoutMs) => Promise<string> }, optional: without
 *                     it only the checks that need no model run
 *   string  request   the task when there is no spec
 */
import { emit } from '../events.js';
import { WRITE_TOOLS } from './modes.js';
import { parseDecision, watchPrompt } from './supervisor.js';

/* what a request adds to a task's token cap: a cached prompt is the same
 * context sent again, so it does not count.
 *
 *   freshTokens({ total: 13000, cached: 12000 });   // 1000
 */
export const freshTokens = usage => Math.max(0, (usage?.total ?? 0) - (usage?.cached ?? 0));

const clean = p => String(p ?? '').replace(/^\.\//, '');
const failed = result => /^(error|\(declined)/.test(String(result ?? ''));
const sigOf = c => `${c.name} ${JSON.stringify(c.args ?? {})}`;

export function makeWatch({ spec = null, reviewer = null, request = '', every = 1, maxSteers = 6, maxCalls = 40, timeoutMs = 30000, minCap = 100000, repeatLimit = 3, errorStreak = 3 } = {}) {
  const allowed = spec?.files ? new Set([...spec.files, ...(spec.create ?? [])].map(clean)) : null;
  const seen = new Map();
  let errors = 0;
  let outside = 0;
  let quiet = 0;
  const since = []; /* rounds the reviewer has not been sent */

  const watch = {
    steers: 0,
    calls: 0,
    unread: 0,
    stop: '',
    lastSteer: '',
    amendments: [],

    guard(call) {
      if(spec?.tools && !spec.tools.includes(call.name) && call.name !== 'done' && call.name !== 'yield_control') return `error: ${call.name} is not allowed in this task (use: ${spec.tools.join(', ')})`;
      const path = call.args?.path ?? call.args?.file;
      if(!allowed || !WRITE_TOOLS.has(call.name) || path === undefined || allowed.has(clean(path))) return null;
      outside++;
      return `error: ${path} is outside this task (touch only: ${[...allowed].join(', ')})`;
    },

    tokens: 0,

    async round(view) {
      this.tokens = view.tokens ?? 0;
      since.push(view);
      if(since.length > 12) since.shift();
      let repeated = '';
      for(const c of view.calls ?? []) {
        const n = (seen.get(sigOf(c)) ?? 0) + 1;
        seen.set(sigOf(c), n);
        if(n >= repeatLimit) repeated = c.name;
        errors = failed(c.result) ? errors + 1 : 0;
        if(WRITE_TOOLS.has(c.name) && !failed(c.result)) seen.clear();
      }

      /* hard stops need no model */
      const cap = spec?.tokenCap && Math.max(spec.tokenCap, minCap);
      if(cap && view.tokens > cap) return this.halt(`token cap ${cap} passed`);
      if(repeated) return this.halt(`the same ${repeated} call ${repeatLimit} times`);
      if(outside >= repeatLimit) return this.halt(`${outside} writes outside the task's files`);

      const trigger = errors >= errorStreak || outside > 0;
      if(!trigger && ++quiet < every) return {};
      quiet = 0;

      return this.judge(view, trigger ? (outside ? 'wrote outside the task' : `${errors} failed calls in a row`) : '');
    },

    async finish(text) {
      since.push({ text });
      return this.judge({}, 'the worker says it is finished');
    },

    halt(reason) {
      this.stop = reason;
      return { stop: reason };
    },

    async judge(view, trigger) {
      if(!reviewer?.ask || this.calls >= maxCalls) return {};
      this.calls++;

      const sent = since.splice(0);
      const reply = await reviewer.ask(watchPrompt({ spec, request, trigger, lastSteer: this.lastSteer, amendments: this.amendments, ...view, rounds: sent }), timeoutMs);
      const d = parseDecision(reply);

      if(d.unread) {
        since.unshift(...sent);
        if(since.length > 12) since.splice(0, Math.max(0, since.length - 12));
        if(++this.unread === 1) emit('failover', reply.trim().slice(0, 120) || 'no answer', 'warn');
        return {};
      }

      if(d.action === 'interrupt' && d.text) return this.halt(d.text);
      if((d.action !== 'nudge' && d.action !== 'amend') || !d.text || d.text === this.lastSteer || this.steers >= maxSteers) return {}; /* said once: repeating it does not help */

      this.steers++;
      this.lastSteer = d.text;
      if(d.action === 'amend') this.amendments.push(d.text);

      return { steer: d.action === 'amend' ? `[reviewer] the task is amended: ${d.text}` : `[reviewer] ${d.text}` };
    },
  };

  return watch;
}
