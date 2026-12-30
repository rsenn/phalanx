import { mayFailover } from '../failover/failover-mask.js';
import { modelInfo } from '../gateway/key-models.js';
import { refreshStandby } from '../failover/standby.js';
import { deepBudget } from '../gateway/probe-context.js';
import { sortByRating } from '../gateway/rating.js';
import { siblingsOf } from '../gateway/siblings.js';
import { createBackoff } from '../gateway/backoff.js';
import { updateCtxWindow } from '../commands/gateway.js';
import { refreshRouteQueue } from '../gateway/explore-run.js';
import { bootClient } from './client.js';
import { holdAtStep } from '../failover/takeover.js';
import { runtime } from '../session/runtime.js';
import { gatewayHeadersFor } from '../gateway/gateway-headers.js';
import { standby } from '../gateway/state.js';

export async function bootSessionState() {
  const { agent, opts } = runtime; /* the rest is made later: read from runtime at call time */
  await bootClient();

/* a freellmapi gateway answers /v1/usage: its extra queries become available */
runtime.gateway = null;

/* sticky routing id; a real freellmapi (not the chat-bridge) also gets the task type, a soft bias towards stronger models for agentic turns */
runtime.gatewayHeaders = sid => gatewayHeadersFor(sid, runtime.gateway?.enabled && !runtime.gateway.isBridge, process.env);

/* the gateway's upstream proxy and its measured latency; the first probe runs in the background */
runtime.currentIds = () => [opts.model, agent.stats.last()?.routedVia, agent.stats.last()?.model].filter(Boolean);

runtime.siblingHook = {
  client: () => runtime.client,
  pick: (model, tried) => siblingsOf(runtime.availability, model, { exclude: [...tried], reserve: opts.requestReserve ?? 3 }).filter(s => !runtime.exploration?.spentUntil(s.id) && mayFailover(runtime.opts, s.id))[0] ?? null,
  switchTo: name => {
    opts.model = name;
    runtime.client.model = name;
    runtime.rememberModel();
    runtime.repl?.setPromptName?.(name);
    runtime.control?.update({ model: name });
    refreshRouteQueue();
    runtime.tui?.drawStatus();
  },
};

runtime.standbyHook = {
  client: () => runtime.client,
  refresh: refreshStandby,
  switchTo: name => {
    opts.model = name;
    runtime.client.model = name;
    runtime.repl?.setPromptName?.(name);
    runtime.control?.update({ model: name });
    standby.state = "used";
    updateCtxWindow?.();
  },
};

/**
 * the verbose view of the async exploration: one live panel per worker lane showing the model it is asking, each
 * request and answer, and the verdict; the panel goes on with the lane's next model and says when the lane is done
 */
runtime.exploreLanes = [];
function resetExploreLanes() {
  for(const L of runtime.exploreLanes) L?.pane?.close();
  runtime.exploreLanes = [];
}

/**
 * a model the exploration found may take over the running task: the running model pauses at its next step
 * (takeoverHook.hold) while the candidate gets a compacted handoff of the conversation and says what it would do;
 * if that works the user is asked, only then the model is switched. The context is never cleared.
 */
/* a client of its own per explored model, on the REPL's thread */
/**
 * every key that profits from another exit address goes through the socks proxy by itself: the keys of keyless
 * providers (their quotas are counted per IP address) and, while it is limited per IP address, the keys of a provider with
 * several keys (they go direct again 30 minutes after the limit); other keys go direct. Needs a dashboard session and a proxy that answers; a key that has a proxy already is left alone. Switched
 * off by --no-auto-proxy, /proxy auto off and /proxy keyless clear. It does not change the exit address: /proxy exit
 * or /proxy keyless fix does.
 */
runtime.autoProxyBusy = false;
runtime.autoProxyUnreachable = null;
runtime.ipSeen = new Set();
runtime.exhaustSeen = new Set();
runtime.ipLimitedAt = new Map(); /* platform -> when it was last seen limited per IP address (this session) */

/** after the exit address changed: look at the gateway again soon, so the models that are accessible again are reported */
runtime.ipExploreTimer = null;

/**
 * every keyless provider is exhausted (all their models limited per IP address, so nothing is left to try without a
 * new address): the exit address of the proxy changes by itself, at most every 10 minutes, with a pane that shows the
 * old and the new address and the models that could work again. Their keys go through the proxy first (autoProxy).
 * Off with --no-auto-proxy and /proxy auto off.
 */
runtime.AUTO_EXIT_GAP_MS = 10 * 60e3;
runtime.autoExitAt = 0;
runtime.autoExitBusy = false;
runtime.autoExitBackoff = createBackoff({ base: 120000, max: runtime.AUTO_EXIT_GAP_MS });

runtime.direct = runtime.directTrials = new Map();
runtime.DIRECT_MIN_MS = 90e3;
runtime.DIRECT_RETRY_MS = 30 * 60e3;
runtime.directBlocked = new Map();
runtime.bypassManaged = new Set();

/* the routing block of the status and quota panes: refreshed every 15 s and when the model changed */
runtime.rqAt = 0;
runtime.rqBusy = false;
/**
 * the pace time of a limited model runs out: say so when it does (not only when something looks at the gateway
 * again), then look at the gateway, which reports the models that are usable again or still limited
 */
runtime.AVAILABILITY_REFRESH_MS = 60000;
runtime.paceSeen = new Set();
runtime.paceTicks = 0;
/**
 * tier 1 of the exploration (a synthetic compacted context sized to the model's window, lib/gateway/probe-context.js) runs for
 * the 30 best rated of `ids` only: it costs several thousand tokens per model, and verified results are kept
 */
runtime.deepFor = ids => {
  const top = new Set(sortByRating(ids).slice(0, 30));
  return id => (top.has(id) ? deepBudget(modelInfo(id, runtime.gatewayRef).ctx) : 0);
};

runtime.takeover = { busy: false, gate: null, declined: new Map() };
runtime.takeoverHook = { hold: holdAtStep };
}
