import { exit } from 'std';
import { startBridge } from '../gateway/bridge-process.js';
import { PrintError } from '../tui/chat-repl.js';
import { catalogId } from '../gateway/key-models.js';
import { OllamaClient } from '../clients/ollama-client.js';
import { GeminiClient } from '../clients/gemini-client.js';
import { OpenAIClient } from '../clients/openai-client.js';
import { estimateCost } from '../clients/pricing.js';
import { UsageStats } from '../session/usage-stats.js';
import { emit } from '../events.js';
import { createCacheWatch } from '../clients/cache-watch.js';
import { logUsage } from '../session/persist.js';
import { rateOf } from '../gateway/rating.js';
import { spentModels, spentPlatforms, TRAIL_SKIP_MS } from '../failover/fallback-trail.js';
import { skipSummary } from '../failover/skip-summary.js';
import { routeBreaker } from '../failover/breaker.js';
import { proxied } from '../gateway/proxy-probe.js';
import { isHarnessError } from '../agent/harness-error.js';
import { watchNet, setPhase } from '../tui/session-ui.js';
import { skipModel } from '../gateway/model-pick.js';
import { runtime } from '../session/runtime.js';
import { proxyInfo, standby } from '../gateway/state.js';

export async function bootBridge() {
  const { opts } = runtime;
if(opts.provider === "bridge") {
try {
  runtime.bridgeProc = await startBridge({ scriptPath: scriptArgs[0], cdpHost: opts.cdpHost, cdpPort: opts.cdpPort, allowPaid: opts.allowPaid, onMove: url => {
    opts.baseUrl = url;
    if(runtime.client) runtime.client.baseUrl = url;
  } });
} catch(e) {
  PrintError(e);
  exit(1);
}

opts.provider = "openai";
opts.label = "bridge";
opts.baseUrl = runtime.bridgeProc.url;
opts.apiKey = "bridge";
opts.streamUsage = false; // the bridge emulates OpenAI, extra fields are not checked there
}
}

export async function bootClient() {
  const { agent, cacheKey, opts } = runtime;
await bootBridge();


try {
runtime.client = opts.provider === "gemini" ? new GeminiClient(opts) : opts.provider === "openai" ? new OpenAIClient(opts) : new OllamaClient(opts);
} catch(e) {
PrintError(e);
exit(1);
}

/* every request's route and tokens, for /usage, /last and the status line */
agent.stats = runtime.statsRef = new UsageStats();
runtime.paneAgent = agent;
runtime.paneOpts = opts;
/* context window of the model that answered last, for the status line */

if("onPhase" in runtime.client) runtime.client.onPhase = (name, meta) => setPhase(name, { meta });
watchNet(runtime.client, "main");
runtime.client.cacheWatch = createCacheWatch(text => emit("cache", text, "warn"));

if("onMeta" in runtime.client)
runtime.client.onMeta = meta => {
  /* made by later boot phases or changed per request: read on each reply */
  const { availability, gateway, gatewayRef, ratings, standbyHook, tui, usageAttempt } = runtime;
  meta.proxied = proxied(proxyInfo.settings, meta.platform);
  meta.attempt = usageAttempt;
  meta.costEst = meta.usage?.cost == null ? estimateCost(opts.label ?? opts.provider, meta.model, meta.usage) : undefined;
  /* the hops that ran out before this answer: the client's own picks (standby, /model skip) leave them alone for a while */
  const spentHops = spentModels(meta.trail, meta.routedVia).filter(m => skipModel(m, "ran out in the gateway chain", TRAIL_SKIP_MS, true));
  if(spentHops.length === 1) emit("failover", `${spentHops[0]} skipped for ${Math.ceil(TRAIL_SKIP_MS / 60000)} min: ran out in the gateway chain`, "warn");
  else if(spentHops.length > 1) emit("failover", skipSummary({ providers: spentHops, count: spentHops.length, ms: TRAIL_SKIP_MS, reason: "ran out in the gateway chain" }), "warn");
  /* a platform whose every key ran out for one model: its models that no other platform serves go too, not one by one */
  const dry = spentPlatforms(meta.trail, meta.routedVia, p => availability?.keyCounts?.get(p) ?? 0);
  if(dry.length) {
    let gone = 0;
    for(const [m, e] of availability?.byModel ?? []) if(e.platforms?.length && e.platforms.every(p => dry.includes(p)) && skipModel(m, `every key of ${dry.join(", ")} ran out`, TRAIL_SKIP_MS, true)) gone++;
    if(gone) emit("failover", skipSummary({ providers: dry, count: gone, ms: TRAIL_SKIP_MS, reason: "every key ran out", keys: dry.reduce((n, p) => n + (availability?.keyCounts?.get(p) ?? 0), 0) }), "warn");
  }
  agent.stats.add(meta);
  logUsage(runtime.client, cacheKey, agent.stats.last());
  /* a model that mostly fails or is very slow leaves the route for a while */
  const trip = meta.model && !/^auto(:|$)/.test(meta.model) ? routeBreaker.record(meta.model, meta) : null;
  if(trip) skipModel(meta.model, trip.reason, trip.ms);
  /* a failure that no route answered (no routedVia: the gateway had nothing to try, so auto or the pinned name would take the blame
     of the whole pool) and an exception of our own code say nothing about a model: they are not rated */
  if(ratings && gatewayRef?.enabled && !(meta.error && (!meta.routedVia || isHarnessError(meta.error)))) {
    const rid = catalogId(meta.routedVia ?? meta.requested ?? opts.model);
    ratings.recordResult(rid, { ok: !meta.error, ms: meta.ms, error: meta.error, ttfbMs: meta.ttfbMs });
    if(meta.error && !/rate.?limit|429|quota|cooldown|exhaust|too many|credit|limited/i.test(String(meta.error?.message ?? meta.error)))
      emit(
        "rating",
        `${rid} failed a request (${String(meta.error?.message ?? meta.error)
              .split("\n")[0]
              .slice(0, 80)}): its rating goes down, now ${rateOf(rid) ?? "-"}`,
        "warn",
      );
  }
  if(standby.on && standbyHook) standbyHook.refresh().catch(() => {});
  tui?.drawStatus();

  /* the gateway's quota counters moved, and the model that answered may have another window */
  gateway?.refresh().then(async () => {
    if(!meta.error) runtime.ctxWindowNow = agent.ctxWindow = (await gateway.effectiveContext(meta, opts.model)) ?? agent.ctxWindow;
    tui?.drawStatus();
  });
};
}
