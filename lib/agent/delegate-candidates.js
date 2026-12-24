/** models that may take a delegated job, best discovered first (cached 10 minutes): the gateway's reliable and fast ones, or the installed Ollama or listed Gemini models that are no stronger than the primary */

import { ollamaModels } from '../clients/ollama-client.js';
import { loadAvailability } from '../gateway/availability.js';
import { modelStrength } from '../gateway/rating.js';
import { discoverGateway } from './delegates.js';
import { runtime } from '../session/runtime.js';
import { STANDBY_TTL_MS } from '../gateway/state.js';

export async function delegateCandidates(opts) {
  const { gatewayRef, statsRef } = runtime;
  if(Date.now() - runtime.delegateCache.at < STANDBY_TTL_MS && runtime.delegateCache.provider === opts.provider) return runtime.delegateCache.ids;

  let ids = [];
  const exclude = [opts.model, statsRef?.last()?.routedVia, statsRef?.last()?.model].filter(Boolean);

  try {
    if(opts.provider === "openai" && gatewayRef?.enabled) {
      if(gatewayRef.hasLimits) runtime.availability = await loadAvailability(gatewayRef).catch(() => runtime.availability);
      ids = await discoverGateway(gatewayRef, gatewayRef.hasLimits ? runtime.availability : null, { exclude });
    } else if(opts.provider === "ollama") {
      const mine = modelStrength(opts.model).tier;
      ids = (ollamaModels() ?? []).filter(m => m !== opts.model && !/embed/i.test(m) && modelStrength(m).tier >= mine);
    } else if(opts.provider === "gemini") {
      const mine = modelStrength(opts.model).tier;
      const listed = (await runtime.client.listModels()).map(m => m.name);
      /* text models only */
      ids = listed.filter(m => m !== opts.model && !/embed|image|tts|audio|live/i.test(m) && modelStrength(m).tier >= mine);
    }
  } catch(e) {}

  runtime.delegateCache = { at: Date.now(), provider: opts.provider, ids };
  return ids;
}

/* whether `name` is asked of the local server although the session's provider
   is not ollama: the endpoint does not list it and Ollama has it. Holds with
   the gateway unreachable too, its list is then empty */
export const onlyLocal = (name, { local = [], gateway = [] }) => !gateway.includes(name) && (local.includes(name) || local.includes(`${name}:latest`));

/* the delegate key `freellm:NAME` or `ollama:NAME` as it is shown, with
   `ollama/` for a model that runs on the local server */
export function shownDelegate(key, have) {
  const id = key.replace(/^(ollama|freellm|openai|gemini|bridge):/, '');
  const onOllama = key.startsWith('ollama:') || (/^(freellm|openai):/.test(key) && onlyLocal(id, have));
  return onOllama ? `ollama/${id}` : id;
}
