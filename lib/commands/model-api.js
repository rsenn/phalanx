/* /model api and /model direct: the provider's own API for a model, and the
 * move of a gateway model to direct use (doc/15_DESIGNATORS.md). */
import { getenv, setenv } from 'std';
import { apiText, apiWords, envName, findTarget, providerApi } from '../gateway/api-query.js';
import { groupId } from '../gateway/availability.js';
import { loadKeyData } from '../gateway/key-models.js';
import { resolveProvider } from '../clients/openai-client.js';
import { writeEnvRecord } from '../session/session-env.js';
import { restartHook } from '../session/restart.js';
import { routeMeta } from '../gateway/state.js';
import { runtime } from '../session/runtime.js';
import { note, waveNote } from '../look.js';
import { red } from '../ansi.js';

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta';

/* what the session itself talks to, when it is no gateway */
export function ownTarget(opts, client, model) {
  if(opts.provider === 'ollama') return { platform: 'ollama', model, base: `http://${client.host}:${client.port}`, dialect: 'ollama' };
  if(opts.provider === 'gemini') return { platform: 'gemini', model, base: GEMINI_URL, dialect: 'google', variable: 'GEMINI_API_KEY' };
  return { platform: opts.label ?? opts.provider, model, base: client.baseUrl, keyless: opts.label === 'bridge' || opts.provider === 'bridge', variable: opts.apiKeyEnv ?? 'OPENAI_API_KEY' };
}

/* how to run a gateway target directly: the --provider value and the variables */
export function directPlan(target) {
  if(target.platform === 'google') return { provider: 'gemini', model: target.model, keyName: 'GEMINI_API_KEY', altName: 'GOOGLE_API_KEY' };
  const { apiKeyEnv, apiUrlEnv } = resolveProvider(`openai:${target.platform}`);
  return { provider: `openai:${target.platform}`, model: target.model, keyName: apiKeyEnv, urlName: apiUrlEnv };
}

const current = () => routeMeta()?.model || runtime.opts.model;

export async function modelApi(words, client) {
  const { gatewayRef, opts } = runtime;
  const { format, arg } = apiWords(words);

  if(opts.label !== 'freellm') return void console.log(providerApi(ownTarget(opts, client, arg ?? opts.model), format));

  try {
    console.log(apiText(words, await loadKeyData(gatewayRef), groupId, current()));
  } catch(e) {
    console.log(red(`error: ${e.message.split('\n')[0]}`));
  }
}

/* the key of a gateway target: the environment's, else revealed by the gateway */
async function keyOf(target, plan) {
  const { gatewayRef } = runtime;
  const own = getenv(plan.keyName) || (plan.altName && getenv(plan.altName)) || getenv(envName(target.platform));
  if(own) return own;
  if(target.keyless) return 'keyless';

  const password = getenv('FREELLMAPI_PASSWORD');
  const answer = await gatewayRef.api(`/api/keys/${target.keyId}/reveal`, { method: 'POST', secret: true, headers: password ? { 'x-reauth-password': password } : {} });
  return answer.key;
}

export async function modelDirect(name) {
  const { opts } = runtime;
  if(opts.label !== 'freellm') return void console.log(note(`already direct: ${opts.label ?? opts.provider}`));

  try {
    const { first, error } = findTarget(name ?? current(), await loadKeyData(runtime.gatewayRef), groupId);
    if(error) return void console.log(red(`error: ${error}`));

    const plan = directPlan(first);
    let key;
    try {
      key = await keyOf(first, plan);
    } catch(e) {
      return void console.log(red(`error: the gateway did not give out the ${first.platform} key (${e.detail ?? e.message.split('\n')[0]}): export ${plan.keyName}=..., or FREELLMAPI_PASSWORD, and start again`));
    }

    const vars = { [plan.keyName]: key, ...(plan.urlName ? { [plan.urlName]: first.base } : {}) };
    for(const [n, v] of Object.entries(vars)) setenv(n, v);
    /* a restart through the first process does not get this process's environment */
    if(!writeEnvRecord(runtime.cacheKey, vars)) return void console.log(red('error: cannot write the session environment record'));

    console.log(waveNote(`restarting on ${first.platform} directly (${first.base}) with ${first.model}; /provider freellm goes back`));
    console.log(red(await restartHook({ provider: plan.provider, model: plan.model })));
  } catch(e) {
    console.log(red(`error: ${e.message.split('\n')[0]}`));
  }
}
