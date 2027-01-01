/**
 * cache-watch: says when a request cannot use the provider's prompt cache, has to be sent again, or came back
 * mostly uncached (doc/17_ARCHITECTURE.md, "Prompt cache").
 *
 * ```js
 * client.cacheWatch = createCacheWatch(text => emit('cache', text, 'warn'));
 * client.cacheWatch.sent(payload);   // the OpenAI-shaped request body, before it goes out
 * client.cacheWatch.answered(meta);  // the request's metadata, also of a failed one
 * ```
 *
 * Requests are compared within one conversation, told apart by its first prompt.
 */

import { isUser } from '../data/message.js';

/* below this a provider does not cache at all */
const MIN_TOKENS = 1024;
const IDLE_MS = 5 * 60e3;

const k = n => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`);

export function createCacheWatch(report, now = Date.now) {
  /* one entry per conversation, by its first prompt: a side request does not disturb the main one */
  const seen = new Map(); /* first -> { model, tools, messages, prompt, route, at } */
  let conv = null; /* the conversation of the request that is out */
  let told = false; /* this request's cause is already said */
  const reports = new Set(); /* routes that have reported cached tokens at least once */
  const silent = new Set(); /* routes already named for reporting none */

  /* why `next` does not continue `prev`, else null */
  const broken = (prev, next) => {
    if(prev.model !== next.model) return `model changed from ${prev.model} to ${next.model}`;
    if(prev.tools !== next.tools) return 'the tool list changed';

    const i = prev.messages.findIndex((m, j) => m !== next.messages[j]);
    if(i < 0) return null;

    const chars = prev.messages.slice(i).reduce((n, m) => n + m.length, 0);
    const what = next.messages[i] === undefined ? 'the history got shorter' : i === 0 ? 'the system prompt changed' : `message ${i} of the history changed`;
    return `${what}: ${k(chars)} chars are read again`;
  };

  return {
    sent(payload) {
      const messages = payload.messages.map(m => JSON.stringify(m));
      const first = messages[payload.messages.findIndex(m => isUser(m))] ?? messages[0];
      const prev = seen.get(first);
      const next = { model: payload.model, tools: JSON.stringify(payload.tools ?? []), messages, prompt: prev?.prompt ?? 0, route: prev?.route ?? null, at: prev?.at ?? 0 };
      const why = prev ? broken(prev, next) : seen.size ? `a new conversation, ${k(messages.reduce((n, m) => n + m.length, 0))} chars` : null;

      if(prev?.failed) report(`sending the request again after: ${prev.failed}${why ? ` (uncached: ${why})` : ''}`);
      else if(why) report(`uncached: ${why}`);
      told = !!why;
      next.failed = '';

      seen.delete(first);
      seen.set(first, (conv = next));
      if(seen.size > 8) seen.delete(seen.keys().next().value);
    },

    answered(meta) {
      if(!conv) return;
      if(meta.error) return void (conv.failed = String(meta.error).split('\n')[0].slice(0, 80));

      const u = meta.usage;
      const via = meta.routedVia ?? meta.model;
      const cached = u?.cached ?? 0;
      const { prompt: before, route: was, at } = conv;
      Object.assign(conv, { prompt: u?.prompt ?? 0, route: via, at: now() });
      if(cached > 0) reports.add(via);

      if(told || before < MIN_TOKENS || !u?.prompt || cached >= before / 2) return;

      const lost = `uncached: ${k(u.prompt - cached)} of ${k(u.prompt)} prompt tokens`;
      if(was !== via) report(`${lost}, the route changed from ${was} to ${via}`);
      else if(!reports.has(via)) {
        if(!silent.has(via)) report(`${lost}: ${via} reports no cached tokens`);
        silent.add(via);
      } else report(`${lost}, ${conv.at - at > IDLE_MS ? `after ${Math.round((conv.at - at) / 60e3)} idle minutes` : `${via} did not use its cache`}`);
    },
  };
}
