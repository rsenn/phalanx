import { PrintError } from '../tui/chat-repl.js';
import { externalIp } from '../gateway/ip-check.js';
import { emit } from '../events.js';
import { ipGroups, ipChangePanel } from '../tui/ip-pane.js';
import { noteIpChange } from '../gateway/availability.js';
import { exitAfterNewnym, exitIp, measure, newExit, setProxyEnabled, torHost } from '../gateway/proxy-probe.js';
import { note, waveNote } from '../look.js';
import { red } from '../ansi.js';
import { runtime } from '../session/runtime.js';
import { autoProxy, keylessProxy, loadProxy, recheckAfterIpChange } from '../gateway/auto-proxy.js';
import { proxyInfo, routeMeta } from '../gateway/state.js';
import { setModelRoute } from '../gateway/model-route.js';
import { proxyViewLines } from '../tui/proxy-pane.js';
import { cmdSplit } from './view.js';
import { setLastExit } from '../agent/state.js';

/* /proxy - the socks proxy the gateway sends upstream requests through.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdProxy(prompt) {
  const { availability, gateway, opts, tui } = runtime;
  if(!gateway?.enabled || gateway.isBridge) return void console.log(note("no freellmapi gateway: the endpoint does not answer /v1/usage the freellmapi way"));

  let arg = prompt.slice("/proxy".length).trim();

  if(arg === "on" || arg === "off" || arg === "inherit") return void (await routeModel(arg));

  const global = /^global(\s|$)/.test(arg);
  if(global) {
    arg = arg.slice(6).trim();
    if(arg !== "on" && arg !== "off") return void console.log("usage: /proxy global on|off");
  }

  await loadProxy(false);
  const url = proxyInfo.settings?.url;

  if(arg === "auto" || arg.startsWith("auto ")) {
    const v = arg.slice(4).trim();
    if(v === "on") opts.noAutoProxy = false;
    else if(v === "off") opts.noAutoProxy = true;
    else if(v) return void console.log("usage: /proxy auto [on|off]");
    if(!opts.noAutoProxy && v === "on") autoProxy("switched on");
    return void console.log(
      note(
        `automatic proxy routing is ${opts.noAutoProxy ? "off" : "on"}: the keys of keyless providers, and of providers with several keys while they are IP-limited, go through the socks proxy by themselves (other keys go direct)${opts.noAutoProxy ? " (/proxy auto on)" : ""}`,
      ),
    );
  }

  if(arg === "keyless" || arg.startsWith("keyless ")) return void (await keylessProxy(arg.slice("keyless".length).trim()));

  if(arg === "on" || arg === "off") {
    if(!proxyInfo.settings) return void console.log(red("error: proxy settings need a dashboard session: /gateway login"));
    if(arg === "on" && !url) return void console.log(red("error: the gateway has no proxy URL set (dashboard: Settings, Proxy)"));

    try {
      proxyInfo.settings = await setProxyEnabled(gateway, arg === "on");
      emit("proxy", `the gateway's upstream proxy is switched ${arg}`, "warn");
      noteIpChange();
      recheckAfterIpChange();
    } catch(e) {
      return void console.log(red(`error: ${e.detail ?? e.message.split("\n")[0]}`));
    }

    tui?.drawStatus();
    console.log(waveNote(`gateway proxy ${arg === "on" ? "on" : "off"}`));
    return void (await showProxy());
  }

  if((arg === "probe" || arg === "exit") && !url) return void console.log(red("error: the gateway has no proxy set"));

  if(arg === "exit") {
    const avBefore = availability;
    const keys = gateway.hasLimits ? await gateway.api("/api/keys").catch(() => []) : [];
    const before = await exitIp(url);
    try {
      await newExit({ host: torHost(url) });
    } catch(e) {
      return void PrintError(e);
    }
    const after = await exitAfterNewnym(() => exitIp(url), before);
    proxyInfo.exits = [before ?? "?", after ?? "?"];
    setLastExit({ ip: after, at: Date.now() });
    emit("proxy", `exit address ${before ?? "?"} -> ${after ?? "?"}`, before !== after ? "good" : "warn");
    console.log(ipChangePanel({ before, after, direct: (await externalIp({ proxy: null }).catch(() => null))?.ip ?? null, groups: ipGroups(avBefore, keys) }, tui?.width ?? 100));
    if(before !== after) {
      noteIpChange();
      recheckAfterIpChange();
    }
  }

  if(arg === "probe" || arg === "exit") {
    proxyInfo.measuring = true;
    tui?.drawStatus();
    tui?.drawPane();
    try {
      proxyInfo.probe = await measure(url);
    } finally {
      proxyInfo.measuring = false;
    }
    tui?.drawStatus();
  } else if(arg) return void console.log("usage: /proxy [on|off|inherit|global on|off|auto [on|off]|probe|exit|keyless [apply|clear|fix]]");

  await showProxy();
}

/* /proxy on|off|inherit: the own route of the session's model */
async function routeModel(state) {
  const { gateway, opts, tui } = runtime;
  /* an auto route has no model of its own, so the one that answered last */
  const model = /^auto(:|$)/.test(opts.model) ? routeMeta()?.model : opts.model;

  if(!model) return void console.log(red("error: no model yet: pin one with /model, or send a request first"));

  try {
    const { platforms } = await setModelRoute(gateway, model, state);

    if(!platforms.length) return void console.log(red(`error: the gateway has no model ${model}`));

    const how = { on: "through the proxy", off: "direct", inherit: "as the global setting says" }[state];
    emit("proxy", `${model} goes ${how} (${platforms.join(", ")})`, "warn");
    console.log(waveNote(`${model}: ${how} on ${platforms.join(", ")}, for every session that uses it`));
    if(state === "off") console.log(note("the gateway refuses a direct request to a platform in its PROXY_REQUIRED_PLATFORMS"));
  } catch(e) {
    return void console.log(red(`error: ${e.detail ?? e.message.split("\n")[0]}`));
  }

  tui?.drawStatus();
}

/* the proxy pane; the same lines go to the transcript when there is no room
 * for a pane, or a client that does not see it typed the command
 */
async function showProxy() {
  const { split, tui } = runtime;

  if(tui?.active && !runtime.remote) {
    if(split.mode === "proxy") return void tui.drawPane();

    await cmdSplit("/split proxy");
    if(split.mode === "proxy") return;
  }

  console.log(proxyViewLines(Math.max(40, (tui?.width || 101) - 1)).join("\n"));
}
