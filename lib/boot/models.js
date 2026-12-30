/* provider failover: a route that refuses (bad key), is out of quota or down is cooled down and the request
   retried on the next provider, finally the local Ollama model (only with --local-model) (chatRound, lib/clients/provider-fallback.js) */

import { failoverAllowed, mayFailover } from '../failover/failover-mask.js';
import { ProviderFallback } from '../clients/provider-fallback.js';
import { OllamaClient, ollamaModels } from '../clients/ollama-client.js';
import { loadCooldowns, loadAvailability } from '../gateway/availability.js';
import { bridgeHeaders } from '../gateway/gateway-headers.js';
import { exit, popen, out as stdout } from 'std';
import { getpid } from 'quickjs:os';
import { startupCdp } from '../gateway/cdp-token.js';
import { pickModel } from '../gateway/bridge-process.js';
import { PrintError } from '../tui/chat-repl.js';
import { Gateway } from '../gateway/freellm.js';
import { refreshStandby } from '../failover/standby.js';
import { Exploration } from '../gateway/exploration.js';
import { trimLogs } from '../session/persist.js';
import { Ratings } from '../gateway/rating.js';
import { note } from '../look.js';
import { red } from '../ansi.js';
import { loadProxy } from '../gateway/auto-proxy.js';
import { watchNet } from '../tui/session-ui.js';
import { runtime } from '../session/runtime.js';
import { standby } from '../gateway/state.js';

export async function bootModels() {
  const { agent, bridgeProc, client, gatewayHeaders, opts } = runtime; /* repl, tui come later */
{
let local = null; /* the local candidate, built on first use */
const endpointOf = c => c.baseUrl ?? `ollama://${c.host}:${c.port}`;
const labelOf = c => `${c instanceof OllamaClient ? "ollama" : (opts.label ?? opts.provider)}/${c.model}`;

const localCandidate = () => {
  if(local !== null) return local;
  local = false;
  /* opt-in: no local model unless --local-model NAME names one that is installed */
  if(!opts.localModel) return local;

  const model = (ollamaModels() ?? []).includes(opts.localModel) ? opts.localModel : null;
  if(!model) return local;

  const c = watchNet(new OllamaClient({ ...opts, model }), "local fallback");
  /* the status line and /usage follow the route that answers: the local client reports like the main one (not logged as gateway traffic) */
  c.onMeta = meta => (agent.stats.add(meta), runtime.tui?.drawStatus());
  local = { key: `${endpointOf(c)}/${model}`, label: `ollama/${model}`, client: c };
  return local;
};

runtime.providerHook = {
  pf: new ProviderFallback(() => {
    const c = failoverAllowed(opts) && localCandidate();
    return c && mayFailover(opts, c.client.model) ? [c] : [];
  }),
  keys: c => [endpointOf(c), `${endpointOf(c)}/${c.model}`],
  label: labelOf,
  next: tried => runtime.providerHook.pf.next(tried),
  announce: (from, reason, to, o) => {
    const line = `${from} ${reason} -> ${to.label}`;
    runtime.control?.event({ type: "failover", from, to: to.label, reason });
    if(o.quiet || runtime.providerNoted === line) return;
    runtime.providerNoted = line;
    console.log(note(line, "skip"));
    runtime.repl?.setPromptName?.(to.client.model);
    runtime.control?.update({ model: to.client.model });
  },
};
}

if(opts.provider === "openai") {
runtime.gateway = runtime.gatewayRef = new Gateway(client);
runtime.ratings ??= new Ratings(runtime.gateway.origin);
trimLogs();
runtime.exploration ??= new Exploration(runtime.gateway.origin); /* its cached results of earlier runs show in the lists at once */

await runtime.gateway.detect();
loadCooldowns(runtime.gateway.enabled ? runtime.gateway.provider : (opts.label ?? opts.provider), runtime.gateway.origin);

if(runtime.gateway.enabled && runtime.gateway.isBridge) {
  /* a chat-bridge: usage, health and limits per site, auto and auto:AXIS routing, no named profiles, dashboard or proxy */
  opts.sessionId ??= `phalanx-${Date.now().toString(36)}-${getpid().toString(36)}`;
  client.extraHeaders = bridgeHeaders(opts);
  await runtime.gateway.refresh(true);
  if(runtime.gateway.hasLimits) runtime.availability = await loadAvailability(runtime.gateway).catch(() => null);
  if(opts.standby) {
    standby.on = true;
    refreshStandby().catch(() => {});
  }
} else if(runtime.gateway.enabled) {
  if(!opts.modelGiven) opts.model = client.model = "auto";
  /* sticky routing and the gateway's context handoff are keyed by this id: it lives as long as the
     conversation (kept over /restart), not as long as the process */
  opts.sessionId ??= `phalanx-${Date.now().toString(36)}-${getpid().toString(36)}`;
  client.extraHeaders = gatewayHeaders(opts.sessionId);
  if(await runtime.gateway.login({ cdp: startupCdp(opts) })) await loadProxy(true);
  await runtime.gateway.refresh(true);
  if(opts.standby) {
    standby.on = true;
    refreshStandby().catch(() => {});
  }
} else if(opts.label === "freellm" && !runtime.gateway.enabled) console.log(note(`${client.baseUrl} does not answer /v1/usage - no freellmapi gateway there, /gateway is off`));
}

/* a plain OpenAI-compatible endpoint (a chat-bridge): its model names for Tab completion */
if(opts.provider === "openai" && !runtime.gateway?.enabled)
client
  .listModels()
  .then(r => (runtime.modelNamesCache = r.filter(m => m.available !== false).map(m => m.name)))
  .catch(() => {});

if(bridgeProc && opts.model === undefined) {
const models = await client.listModels().catch(() => []);
opts.model = models.some(m => m.name === "auto") ? "auto" : pickModel(models);

if(!opts.model) {
  console.log(red("error: no model available on the bridge right now (all rate limited?), try again later"));
  bridgeProc.stop();
  exit(1);
}

client.model = opts.model;
}

if(opts.model === "list") {
if(opts.provider === "ollama") {
  const pipe = popen("ollama list", "r");
  if(!pipe) {
    console.log(red('error: cannot run "ollama list"'));
    exit(1);
  }

  stdout.puts(pipe.readAsString());
  stdout.flush();
  client.destroy();
  exit(pipe.close() === 0 ? 0 : 1);
}

if(opts.provider !== "gemini" && opts.provider !== "openai") {
  console.log(red(`error: --model list is only implemented for --provider gemini, openai and ollama (not ${opts.provider})`));
  exit(1);
}

try {
  for(const m of await client.listModels())
    console.log(`${m.name.padEnd(44)} ${String(m.inputTokenLimit ?? "").padStart(8)} in ${String(m.outputTokenLimit ?? "").padStart(6)} out  ${m.displayName ?? ""}`);
} catch(e) {
  PrintError(e);
  bridgeProc?.stop();
  exit(1);
}

client.destroy();
bridgeProc?.stop();
exit(0);
}
}
