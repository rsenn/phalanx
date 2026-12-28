/* /route - freellmapi routing.
 *
 *   string  prompt  the line the user typed
 */

import { mayFailover } from '../failover/failover-mask.js';
import { pinContext, resolvePin } from '../gateway/designator.js';
import { getpid } from 'quickjs:os';
import { routeLine, formatTable, fmtMs } from '../session/usage-stats.js';
import { note, waveNote } from '../look.js';
import { dim, red } from '../ansi.js';
import { runtime } from '../session/runtime.js';
import { ROUTE_AXES, keyScope, standby, standbyReady } from '../gateway/state.js';
import { updateCtxWindow } from './gateway.js';
import { refreshStandby } from '../failover/standby.js';

export async function cmdRoute(prompt, client) {
  const { agent, control, gateway, gatewayHeaders, opts, repl } = runtime;
  const arg = prompt.slice("/route".length).trim();
  if(!gateway?.enabled) return void console.log(note("/route needs a gateway that routes: --provider freellm, or a chat-bridge"));
  if(keyScope.models && arg && arg !== "list" && arg !== "new")
    return void console.log(red(`error: the model selection is restricted to the keys ${keyScope.label}, the gateway's own routing would leave it (/model key:off lifts it)`));

  const last = agent.stats.last();
  const sticky = opts.sessionId ? `x-session-id ${opts.sessionId}` : "-";

  if(!arg) {
    const axis = /^auto:(smart|fast|cheap|reliable|balanced)$/.exec(opts.model)?.[1];
    const mode =
      opts.model === "auto"
        ? "the active fallback chain"
        : axis
          ? `all models, ${ROUTE_AXES.find(([n]) => n === axis)[1]}`
          : opts.model.startsWith("auto:")
            ? `profile "${opts.model.slice(5)}"`
            : "pinned: only this model, no failover to others";
    return void console.log(
      [
        `${waveNote(`routing  ${opts.model}`)}`,
        `  ${dim("means")}    ${mode}`,
        `  ${dim("last")}     ${last ? `${routeLine(last.meta ?? last)}${last.fallbacks ? ` (${last.fallbacks} fallback${last.fallbacks > 1 ? "s" : ""} before it)` : ""}` : "(no reply yet)"}`,
        `  ${dim("sticky")}   ${sticky}`,
        `  ${dim("change")}   /route list, /route smart|fast|cheap|reliable|balanced|auto, /route profile NAME, /route MODEL`,
      ].join("\n"),
    );
  }

  const remote = await client.listModels().catch(() => []);

  if(arg === "list") {
    const profiles = remote.filter(m => m.name.startsWith("auto:"));
    const rows = [["route", "what it does", "now"]];
    rows.push(["auto", "the gateway's active fallback chain", opts.model === "auto" ? "◀" : ""]);
    for(const [name, text] of ROUTE_AXES) rows.push([`/route ${name}`, text, opts.model === `auto:${name}` ? "◀" : ""]);
    for(const m of profiles.filter(m => !ROUTE_AXES.some(([n]) => `auto:${n}` === m.name)))
      rows.push([`/route profile ${m.name.slice(5)}`, `named chain${m.available ? "" : " (nothing can serve it now)"}`, opts.model === m.name ? "◀" : ""]);
    rows.push(["/route MODEL", "pin one model; no failover to others", !opts.model.startsWith("auto") && opts.model !== "fusion" ? "◀" : ""]);
    return void console.log(formatTable(rows));
  }

  if(arg === "new") {
    opts.sessionId = `phalanx-${Date.now().toString(36)}-${getpid().toString(36)}`;
    if(runtime.gateway?.isBridge) client.extraHeaders['x-session-id'] = opts.sessionId; /* keeps x-session-name */
    else client.extraHeaders = gatewayHeaders(opts.sessionId);
    return void console.log(waveNote(`sticky routing restarts: ${opts.sessionId}`));
  }

  /* /route PROVIDER/MODEL pins MODEL, as /model does */
  const pin = resolvePin(routeTarget(arg), pinContext(runtime.availability?.byModel, remote.map(m => m.name)));
  if(pin.error) return void console.log(red(`error: ${pin.error}`));
  const target = pin.model;
  const ok = target === "auto" || target === "fusion" || remote.some(m => m.name === target) || ROUTE_AXES.some(([n]) => `auto:${n}` === target);
  if(!ok) return void console.log(red(`error: the gateway does not list "${target}" (/route list; a profile is /route profile NAME)`));

  if(!mayFailover(opts, target)) return void console.log(red(`error: ${target} is outside the pin "${opts.failoverMask}" (/model unpin lifts it)`));

  opts.model = client.model = target;
  repl.setPromptName(target);
  control?.update({ model: target });
  await updateCtxWindow();
  return void console.log(waveNote(`routing: ${target}${!target.startsWith("auto") && target !== "fusion" ? " (pinned, the gateway will not switch to another model)" : ""}`));
}

/* /fallback - show or set fallback model for auto-failover.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdFallback(prompt) {
  const { opts } = runtime;
  const arg = prompt.slice("/fallback".length).trim();
  if(!arg) {
    if(opts.fallbackModel) return void console.log(`fallback model: ${opts.fallbackModel}`);
    return void console.log("no fallback model set");
  }
  if(arg === "off" || arg === "none") {
    opts.fallbackModel = undefined;
    return void console.log("fallback model disabled");
  }
  opts.fallbackModel = arg;
  console.log(`fallback model set to: ${arg}`);
  return;
}

/* /standby - the warm standby model.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdStandby(prompt) {
  const { gateway, opts, standbyHook, unavailableModels } = runtime;
  if(!gateway?.enabled) return void console.log(note("/standby needs a freellmapi gateway: --provider freellm"));
  const arg = prompt.slice("/standby".length).trim();

  const show = () => {
    const age = standby.at ? `${Math.round((Date.now() - standby.at) / 1000)}s ago` : "-";
    const lines = [waveNote(`standby  ${standby.on ? standby.state : "off"}${standby.pinned ? " (pinned)" : ""}`)];
    if(standby.id)
      lines.push(`  ${dim("model")}    ${standby.id}${standby.name && standby.name !== standby.id ? ` (${standby.name})` : ""}${standby.servedBy ? `, served by ${standby.servedBy}` : ""}`);
    if(standby.state === "ready") lines.push(`  ${dim("probe")}    answered in ${fmtMs(standby.ms)}, tool calls ${standby.toolOk ? "work" : "not seen (usable as a chat model only)"}, ${age}`);
    if(standby.error) lines.push(`  ${dim("error")}    ${standby.error}`);
    if(standby.bad.size) lines.push(`  ${dim("set aside")} ${[...standby.bad.keys()].join(", ")} (failed their probe, retried in 10 min)`);
    lines.push(`  ${dim("use")}      /standby switch, spawn_agent with model "standby"; /standby probe | on | off | MODEL | auto`);
    return lines.join("\n");
  };

  if(!arg) return void console.log(show());

  if(arg === "off") {
    standby.on = false;
    standby.state = "off";
    return void console.log(show());
  }

  if(arg === "switch") {
    if(!standbyReady()) return void console.log(red("error: no standby model is ready (/standby probe)"));
    const from = opts.model;
    standbyHook.switchTo(standby.id);
    console.log(`${waveNote(`switched ${from} -> ${opts.model}, the conversation is kept`)}`);
    refreshStandby(true).catch(() => {});
    return;
  }

  if(arg === "on" || arg === "probe" || arg === "auto" || (arg && !["on", "probe", "auto"].includes(arg))) {
    standby.on = true;
    if(arg === "auto") standby.pinned = null;
    else if(arg !== "on" && arg !== "probe") {
      if(unavailableModels.has(arg)) return void console.log(red(`error: ${arg} has no key or is disabled in the gateway`));
      standby.pinned = arg;
      standby.bad.delete(arg);
    }

    console.log(note("probing ..."));
    await refreshStandby(true);
    return void console.log(show());
  }
  return 'fall';
}

/** `/route` argument -> the model string sent: smart -> auto:smart, auto -> auto, profile NAME -> auto:NAME */
export function routeTarget(arg) {
  const a = arg.trim();
  if(a === "auto" || a === "fusion") return a;
  if(ROUTE_AXES.some(([name]) => name === a)) return `auto:${a}`;
  if(a.startsWith("profile ")) return `auto:${a.slice(8).trim()}`;
  return a;
}
