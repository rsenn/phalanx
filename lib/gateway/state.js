import { fmtMs, formatTable } from '../session/usage-stats.js';
import { proxied } from './proxy-probe.js';
import { proxyLatency } from '../session/usage-baseline.js';
import { readUsage } from '../session/persist.js';
import { memoTtl } from '../memo.js';
import { likelyModelsNow, ratingOf, getFilteredModelsNow } from './model-pick.js';
import { timed } from '../lag.js';
import { modelStrength, setRater, setProviderRater } from './rating.js';
import { modelGlobRe } from '../match.js';
import { loadAvailability } from './availability.js';
import { isExhaustedError } from '../failover/gateway-errors.js';
import { releaseRecovered } from './skips.js';
import { routeFailure as routeFailureText, makeModelName } from '../tui/transcript-text.js';
import { piped, dim } from '../ansi.js';
import { fgHex } from '../tui/rawcolor.js';
import { hopLine, hopStyle } from '../failover/hop-line.js';
import { runtime } from '../session/runtime.js';

/**
 * One chat() or chatStream() call, printed the same way either way -
 * shows a spinner (startSpinner() above) until the first sign of a reply
 * (the first token, or the whole reply for non-streaming), then a
 * quip-and-time line ("Made it so in 3.2s", lib/tui/quips.js) once it's completely done. `abortRef.current` is
 * set to the active client's abort() for the duration of the call (and
 * cleared after) - see main()'s ChatREPL construction below, whose Ctrl-C
 * handler calls it to cancel the in-flight request instead of quitting.
 * The reply line (`<provider>> ...`) is only printed when there's actual
 * text content - a tool-only turn (see runToolLoop() below) has none, and
 * printing an empty "<provider>> " line for it would just be noise.
 * `chatOptions` (`{ tools, toolChoice }` - see doc/17_ARCHITECTURE.md section 8) is passed straight
 * through to client.chat()/chatStream().
 * @returns {Promise<{content: string, toolCalls?: object[]}>}
 */
/* set by main() when the endpoint is a chat-bridge: { failover, handoff, onSwitch }; used for a pinned site only */
runtime.failoverHook = null;

/* set by main(): { client(), skip(error) }. A gateway that ran out of models ("All models exhausted") makes the
   round run /model skip itself and ask again, up to AUTO_SKIPS times a round; skipError is the error that command
   works from (the stats may not hold it yet) */
runtime.autoSkipHook = null;

runtime.siblingHook = null;

/* set by main(): { client(), pick(model, tried), switchTo(id) } */
runtime.skipError = null;

runtime.skipRetryMs = null;

/* how long the gateway says it stays dry, from skipError's Retry-After / retryAtMs */
export const AUTO_SKIPS = 8;

/* the gateway's upstream proxy: settings (dashboard), last measure(), whether one runs */
export const proxyInfo = { settings: null, probe: null, measuring: false, exits: [] };

/** the /proxy report: settings, the last measurement, time to first byte per platform */
export function proxyText(stats) {
  const p = proxyInfo.settings;
  if(!p) return "(proxy settings need a dashboard session: /gateway login)";

  const out = [
    `proxy:     ${p.url || "(none)"} ${p.active ? "active" : p.enabled ? "enabled, not active" : "off"}${p.mode && p.mode !== "forward" ? ` (${p.mode})` : ""}`,
    `bypassed:  ${p.bypass.length ? p.bypass.join(", ") : "(no platform, all go through it)"}`,
  ];

  if(p.keyProxies.size) out.push(`own proxy: ${[...p.keyProxies].map(([k, u]) => `${k} ${u}`).join(", ")}`);
  if(proxyInfo.exits.length) out.push(`exit:      ${proxyInfo.exits.join(" -> ")}`);

  const m = proxyInfo.probe;
  if(m) {
    const row = (name, t) => [name, ...(t ? [fmtMs(t.connect), fmtMs(t.tls), fmtMs(t.ttfb), fmtMs(t.total)] : ["failed", "", "", ""])];
    out.push(
      "",
      `measured ${new Date(m.at).toTimeString().slice(0, 8)} against ${m.url}:`,
      formatTable([["", "connect", "tls", "first byte", "total"], row("direct", m.direct), row("proxy", m.proxy)]),
    );
    if(m.overhead != null) out.push(`overhead:  ${signedMs(m.overhead)} to the first byte of each request (proxy connect is the hop to the proxy, the circuit shows in tls)`);
  } else out.push("", proxyInfo.measuring ? "(measuring...)" : "(not measured yet: /proxy probe)");

  /* what the requests of this session saw, per platform */
  const groups = new Map();
  for(const r of stats.records) if(r.platform && r.ttfbMs != null) (groups.get(r.platform) ?? groups.set(r.platform, []).get(r.platform)).push(r);
  if(groups.size) {
    out.push("", "this session, time to the response headers:");
    out.push(
      formatTable([
        ["platform", "proxied", "requests", "median", "max"],
        ...[...groups].map(([k, rs]) => [k, proxied(p, k) ? "yes" : "no", rs.length, fmtMs(median(rs.map(r => r.ttfbMs))), fmtMs(Math.max(...rs.map(r => r.ttfbMs)))]),
      ]),
    );
  }

  /* what the proxy added, from the usage of the last 7 days: the same platform proxied and direct */
  try {
    const cost = proxyLatency(readUsage({ origin: runtime.gatewayRef?.enabled ? runtime.gatewayRef.origin : undefined, sinceMs: Date.now() - 7 * 86400e3 }));
    if(cost.length)
      out.push(
        "",
        "what the proxy adds per platform (usage of the last 7 days, median time to the response headers):",
        formatTable([["platform", "direct", "proxied", "added", "requests"], ...cost.map(c => [c.platform, fmtMs(c.direct), fmtMs(c.proxied), signedMs(c.added), `${c.nDirect} / ${c.nProxied}`])]),
      );
  } catch(e) {}

  return out.join("\n");
}

export const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** 520 -> '+520ms', -90 -> '-90ms' */
export const signedMs = ms => (ms < 0 ? "-" : "+") + fmtMs(Math.abs(ms));

/* where the next request goes and who comes after (lib/gateway/route-queue.js), refreshed in the background */
runtime.routeQueue = null;

/** the route the status views use: the last request's, else the one the gateway is expected to use for the pinned model */
export const routeMeta = () => runtime.statsRef?.last() ?? (runtime.routeQueue?.route ? { platform: runtime.routeQueue.route.platform, routedVia: runtime.routeQueue.route.routedVia, model: runtime.routeQueue.model } : null);

/**
 * the day's request window of the routed model: { used, limit, route }, null when the route has no request limit (then
 * the guard and the attach-first rule below stay off)
 */
export function requestWindow() {
  const last = routeMeta();
  const q = runtime.gatewayRef?.enabled && last ? runtime.gatewayRef.modelQuota(last) : null;
  return q?.rpd?.limit > 0 ? { used: q.rpd.used, limit: q.rpd.limit, route: last.routedVia ?? last.model } : null;
}

/* main()'s repl.choose, for the request guard in the tool loop */

/* the direct trials of keyless providers (main()'s map), for the status pane */
runtime.directTrials = null;

/**
 * the models most likely to work now, best first: the warm standby, then the ones with a high rating that passed the
 * exploration lately (or answered in this session). `list` are getFilteredModels() entries that are usable now.
 *
 * @returns {{name: string, label: string}[]}
 */
/**
 * the picks of /model next and /model skip: warm standby first, then by rating; the short list (default) holds the
 * models rated well or verified lately, `all` every candidate (the chooser scrolls)
 */
export const likelyMemo = memoTtl(
  (...args) => likelyModelsNow(...args),
  (list, limit = 8, now, all = false, reserve = 3) => [list.map(m => m.name).join("\n"), limit, all, reserve, runtime.availability, runtime.exploration, standby.id, standby.state],
  1500,
);

export const likelyModels = (...args) => timed("likelyModels", () => likelyMemo(...args).slice());

/* set by main(): { keys(client), label(client), pf: ProviderFallback, next(tried), switched(candidate) }, see lib/clients/provider-fallback.js */
runtime.providerHook = null;

runtime.providerNoted = "";

/* waits between the retries of a round whose every route failed; Esc / Ctrl-C ends the wait, false then */
export const BACKOFF_SECS = [30, 45, 60];

/* how a freellmapi gateway reads the `model` of a request (server/src/services/router.ts, resolveRoutingChain):
   auto = its active fallback chain, auto:AXIS = every enabled model sorted by one axis, auto:NAME = a named
   profile (chain), anything else = that one model, pinned */
export const ROUTE_AXES = [
  ["smart", "most capable first (intelligence)"],
  ["fast", "fastest first (latency, tokens/s)"],
  ["cheap", "budget-leaning, all of it is free tier anyway"],
  ["reliable", "models that fail least first"],
  ["balanced", "a blend of all axes"],
];

/* Skipped models: Map<modelName, { until: timestamp, reason: string }>
   Models in this map are excluded from auto-selection and marked in /model list. */
export const skippedModels = new Map();

/** the strength tier of a model id as /model list has it: the gateway's intelligence score when it has one, else the name */
export const tierOf = id => modelStrength(id, runtime.availability?.byModel.get(id)?.intelligence).tier;

/* paints model names: `provider/` dim, the model in its strength colour, one
 * without a score or known name stays plain.
 * a served name that contains the scored model asked for takes its score
 *
 *   object  meta  the reply's route metadata (requested)
 *
 *   returns  (route, max, model) => text; max cuts what is shown, model is
 *            the id to take the colour from when route is a display name
 */
export function routePainter(meta) {
  const scored = runtime.availability?.byModel.has(meta.requested) ? meta.requested : null;

  return (route, max = Infinity, model) => {
    const shown = route.slice(0, max);
    if(piped) return shown;
    const i = route.lastIndexOf('/');
    const name = route.slice(i + 1);
    const id = model ?? (scored && name.toLowerCase().includes(scored.toLowerCase()) ? scored : name);
    const { tier, label } = modelStrength(id, runtime.availability?.byModel.get(id)?.intelligence);
    const text = shown.slice(i + 1);
    return `${i < 0 ? '' : `\x1b[2m${shown.slice(0, i + 1)}\x1b[22m`}\x1b[1m${label === 'unknown' ? text : fgHex(strengthColor(tier), text)}\x1b[0m`;
  };
}

/* a card background for the model of a request: its strength colour, darkened so the text on it stays readable.
 *
 *   string  requested, routedVia  the model asked for and the route that served it
 *
 *   returns  '#rrggbb', or null for a model without a score or known name
 */
export function strengthShade(requested, routedVia) {
  const id = runtime.availability?.byModel.has(requested) ? requested : (routedVia ?? requested);
  if(!id) return null;
  const { tier, label } = modelStrength(id, runtime.availability?.byModel.get(id)?.intelligence);
  if(label === 'unknown') return null;
  return `#${strengthColor(tier).slice(1).replace(/../g, h => Math.round(parseInt(h, 16) * 0.35).toString(16).padStart(2, '0'))}`;
}

/** Rainbow gradient colors for model strength: purple (strongest) through red (weakest). */
export const STRENGTH_COLORS = [
  "#8b5cf6", // violet (tier 0)
  "#a855f7", // purple
  "#d946ef", // fuchsia
  "#ec4899", // pink
  "#f43f5e", // rose
  "#ef4444", // red
  "#f97316", // orange
  "#eab308", // yellow
  "#84cc16", // lime
  "#22c55e", // green (tier 9)
];

/** ANSI color for a model's strength tier. */
export const bold = s => `\x1b[1m${s}\x1b[22m`;

export function strengthColor(tier) {
  const clamped = Math.max(0, Math.min(9, tier));
  return STRENGTH_COLORS[clamped];
}

/** The model names in `known` matching glob `pattern`, in `known`'s order. */
export function modelsForGlob(pattern, known) {
  const re = modelGlobRe(pattern);
  return (known ?? []).filter(m => re.test(m) && !runtime.unavailableModels.has(m) && !runtime.availability?.byModel.get(m)?.blocked && inKeyScope(m));
}

/* what the gateway limits right now (lib/gateway/availability.js), loaded by /model and /gateway; null without a dashboard session */
runtime.availability = null;

runtime.keysSort = "use";

/* order of /gateway keys, changed by sort:NAME */
runtime.unavailableModels = new Set();

/* names the endpoint lists as unavailable (no key, disabled): hidden, not selectable */
runtime.gatewayRef = null;

/* the standby model (lib/failover/standby.js): probed and warm, ready to take over or to run a sub-agent */
export const standby = { on: false, id: null, name: "", state: "off", ms: 0, toolOk: false, servedBy: "", error: "", at: 0, busy: false, pinned: null, bad: new Map(), switchedAt: 0 };

export const STANDBY_TTL_MS = 10 * 60_000;

/* the gateway keys the model selection is restricted to (/model key:ID,key:ID): their ids and the catalog ids they reach, null models = no restriction */
export const keyScope = { ids: [], label: '', models: null };

runtime.keyIdsCache = [];

/* the models /model a,b,c restricts the choice to (what /model next, /model skip, the standby and the failover pick from), null = no restriction */
export const modelScope = { names: [], set: null };

/* the usable models of the last /model explore sweep, best rated first: /model sweep restricts the choice to them */
runtime.lastSweep = [];

/* the key selection alone: a sweep of /model explore ignores the model list, it is how the list is found */
export const inKeysOnly = id => !keyScope.models || keyScope.models.has(id);

export const inKeyScope = id => (!keyScope.models || keyScope.models.has(id)) && (!modelScope.set || modelScope.set.has(id));

/* the async exploration of the gateway's READY models (lib/gateway/exploration.js), started by /model health */
runtime.exploration = null;

/* the rating of every gateway model (lib/gateway/rating.js): what the model is, how it did in real requests and in the
   exploration, and its state now; the lists and the pick of the next model sort by it, best first */
runtime.ratings = null;

/**
 * context window and monthly token budget of a model id (the catalog; the gateway's budget rows, matched by model id or
 * by the group id of the display name). Both are indexed once per snapshot of the gateway's lists: a rating asks for
 * this hundreds of times in a sort, and the group id is a regex.
 */
export const infoIndex = new WeakMap();

/* ratings are cached until the gateway's picture or a rating event changes (or 5 s pass): lists ask for them in sorts */
export const rateCache = { key: null, at: 0, ids: new Map(), providers: null };

export function rateCacheFresh() {
  const key = `${runtime.availability?.at}|${runtime.ratings?.version}|${runtime.gatewayRef?.state?.budget ? 1 : 0}`;
  if(rateCache.key !== key || Date.now() - rateCache.at > 5000) Object.assign(rateCache, { key, at: Date.now(), ids: new Map(), providers: null });
  return rateCache;
}

setRater(ratingOf);

/* a provider rates as the mean of its best three models; worked out for all providers in one pass */
setProviderRater(platform => {
  const c = rateCacheFresh();

  if(!c.providers) {
    const by = new Map();
    for(const [id, e] of runtime.availability?.byModel ?? []) {
      const r = ratingOf(id);
      if(r == null) continue;
      for(const p of e.platforms ?? []) (by.get(p) ?? by.set(p, []).get(p)).push(r);
    }
    c.providers = new Map(
      [...by].map(([p, rs]) => {
        const top = rs.sort((a, b) => b - a).slice(0, 3);
        return [p, Math.round(top.reduce((a, b) => a + b, 0) / top.length)];
      }),
    );
  }

  return c.providers.get(platform) ?? null;
});

runtime.takeoverHook = null;

/* set by main(): { hold(messages) } */
runtime.standbyHook = null;

/* set by main(): { switchTo(id) } */
export const standbyReady = () => standby.on && standby.state === "ready" && standby.id;

/* main()'s gateway, for the helpers outside it */

/** runs fn on fresh availability data of the gateway (needs a dashboard session) */
export async function withAvailability(fn) {
  if(!runtime.gatewayRef?.hasLimits) return "(limits need a dashboard session: /gateway login)";
  runtime.availability = await loadAvailability(runtime.gatewayRef);
  return fn(runtime.availability);
}

/** Returns all available models with metadata, filtering out skipped ones. */
/* the same inputs give the same list for 1.5 s: it costs about 100 ms and is asked for by every pane draw and failover check */
export const skippedSig = () => [...skippedModels].map(([k, v]) => `${k}:${v.until}`).join();

export const filteredMemo = memoTtl(
  (...args) => getFilteredModelsNow(...args),
  (known, remote, avail = runtime.availability) => [known, remote, avail, skippedSig(), keyScope.models, modelScope.set],
  1500,
);

export const getFilteredModels = (...args) => timed("getFilteredModels", () => filteredMemo(...args).slice());

/** the providers named in a gateway's "all models exhausted" error (its attempt trail), [] for any other error */
export function exhaustedPlatforms(error) {
  if(!isExhaustedError(error)) return [];
  const trail = /Attempt trail:([^]*?)(?:\. Last error|$)/.exec(error)?.[1] ?? "";
  return [...new Set([...trail.matchAll(/(?:^|;)\s*([\w.-]+)\/\S+ key\d+:/g)].map(m => m[1]))];
}

/** Clears expired skips. */
export function cleanupSkips() {
  return releaseRecovered(skippedModels, runtime.availability);
}

/** the hop line of an automatic model switch: model names by strength tier, providers teal, times amber (lib/failover/hop-line.js) */
/** one route that failed, as a card line: provider dim, model by strength, the first sentence of the error, the reset time amber */
export const routeFailure = (route, why) => routeFailureText(route, why, { piped, dim, modelName });

/** a model name in its strength colour (as in /model list); plain when piped */
export const modelName = makeModelName({ piped, fgHex: (hex, text) => fgHex(hex, text), strengthColor, tierOf });

/* fgHex is a const declared below: reached lazily */
/** the provider that served `model` (the last request's platform, else the only provider the gateway lists for it), '' when not known */
export const servedVia = model => {
  const last = runtime.statsRef?.last();
  if(last?.platform && (last.model === model || last.routedVia === model)) return last.platform;
  const ps = runtime.availability?.byModel.get(model)?.platforms ?? [];
  return ps.length === 1 ? ps[0] : "";
};

export const hopText = hop => hopLine(hop, hopStyle({ piped, dim, fgHex: (hex, text) => fgHex(hex, text), modelName }));

/* Tab completion of a slash command's arguments (ChatREPL.argCompleter): the words a command takes, not file names.
   Returns the candidates, [] when the command takes no more words, null to leave the word to the file completion. */
runtime.modelNamesCache = null;

/* names of /model list or the Ollama host, for the ones the gateway does not catalog */
runtime.completionOllama = false;

runtime.ollamaModelsCache = null;
