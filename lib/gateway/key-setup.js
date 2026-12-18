/**
 * keySetup: add a provider key for the NO_KEY rows of /model health.
 *
 * ```js
 * const plan = noKeyPlan(av, ids);       // { platforms: Map, usable: [...] }
 * const r = await keySetup({ gateway, plan, ask, reload });
 * ```
 *
 *   noKeyPlan(av, ids)   which of the ids lack a key, grouped by provider
 *   keySetup(opts)       one secret prompt per provider, POST /api/keys
 *   redactKey(text, k)   text with every copy of the key removed
 *
 * The key is read by `ask` (masked, never put in the transcript or in an
 * event) and goes only to the gateway; every message made here names the
 * provider and the models, never the key.
 */

/** whether an availability entry is a NO_KEY row (the status model-status.js shows) */
export const isNoKey = e => !!e && !e.blocked && e.until == null && e.status === 'needsKey';

/* one provider per prompt: the first platform of the entry names it */
const platformOf = e => e?.platforms?.[0] ?? null;

/**
 * splits ids into the ones that need a key and the rest
 *
 *   object    av   availability (byModel: id -> entry)
 *   string[]  ids  the selected model ids
 *
 *   returns  { platforms: Map<provider, id[]>, usable: id[], orphans: id[] }
 *            usable: ids that have a key; orphans: NO_KEY without a provider
 */
export function noKeyPlan(av, ids) {
  const platforms = new Map();
  const usable = [];
  const orphans = [];

  for(const id of ids) {
    const e = av?.byModel?.get(id);

    if(!isNoKey(e)) usable.push(id);
    else if(!platformOf(e)) orphans.push(id);
    else {
      const p = platformOf(e);
      if(!platforms.has(p)) platforms.set(p, []);
      platforms.get(p).push(id);
    }
  }

  return { platforms, usable, orphans };
}

/** text without the key: 'bad key sk-1' -> 'bad key ***' */
export function redactKey(text, key) {
  const s = String(text ?? '');
  return key ? s.split(key).join('***') : s;
}

/**
 * asks for the key of every provider in the plan once and stores it
 *
 *   object    gateway  FreeLLM client (api(path, opts))
 *   object    plan     from noKeyPlan
 *   function  ask      (title) => Promise<string>, a masked prompt
 *   function  reload   () => Promise, the availability reloaded (fresh)
 *   function  log      (line) => void, optional
 *
 *   returns  { added: string[], failed: [provider, why][], skipped: string[] }
 */
export async function keySetup({ gateway, plan, ask, reload, log = () => {} }) {
  const added = [];
  const failed = [];
  const skipped = [];

  for(const [platform, models] of plan.platforms) {
    const n = models.length;
    let key = '';

    try {
      key = String((await ask(`API key for ${platform} (${n} model${n === 1 ? '' : 's'}; empty skips)`)) ?? '').trim();
      if(!key) {
        skipped.push(platform);
        continue;
      }
      await gateway.api('/api/keys', { method: 'POST', body: { platform, key, label: 'phalanx' } });
      added.push(platform);
      log(`key added for ${platform}: ${models.join(', ')}`);
    } catch(e) {
      const why = redactKey(String(e?.message ?? e).split('\n')[0].slice(0, 120), key);
      failed.push([platform, why]);
    }
    key = '';
  }

  if(added.length) await Promise.resolve(reload?.()).catch(() => {});
  return { added, failed, skipped };
}
