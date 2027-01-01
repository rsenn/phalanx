/* /gateway - ask the freellmapi gateway.
 *
 *   string  prompt  the line the user typed
 */

import { formatGatewayCanIKeepGoing, formatUsageWhichKeyRegainsQuota } from '../gateway/command-views.js';
import { quotaPanel, note, waveNote } from '../look.js';
import { piped, red } from '../ansi.js';
import { UsageStats, quotaData, quotaText, fmtNum } from '../session/usage-stats.js';
import { loadKeyData } from '../gateway/key-models.js';
import { readUsage, readTurns } from '../session/persist.js';
import { ledgerTasks, spendText } from '../session/ledger.js';
import { OllamaClient, ollamaModels } from '../clients/ollama-client.js';
import { fileMode } from '../match.js';
import { runCommand } from '../run-command.js';
import { readingPrompt, parseReading, buildTriageHandoff } from '../triage-handoff.js';
import { runtime } from '../session/runtime.js';
import { gatewayView } from './gateway-view.js';
import { loadProxy } from '../gateway/auto-proxy.js';
import { routeMeta, requestWindow } from '../gateway/state.js';
import { spentTokens } from '../agent/state.js';
import { restartHook } from '../session/restart.js';
import { setPhase, watchNet } from '../tui/session-ui.js';
import { isCount, parseCount } from '../count-arg.js';
import { userMessage } from '../data/message.js';

export async function cmdGateway(prompt) {
  const { availability, gateway, opts, tui } = runtime;
  const restCmd = prompt.replace(/^(\/gateway|-g)\s*/, "").trim();
  if(restCmd === "can" || restCmd === "can-i-keep-going" || restCmd === "check") {
    const route = routeMeta()?.model || opts.model;
    return void console.log(formatGatewayCanIKeepGoing(gateway, availability, route));
  }

  if(!gateway?.enabled) return void console.log(note("no freellmapi gateway: the endpoint does not answer /v1/usage"));

  const [what = "usage", ...rest] = prompt.slice("/gateway".length).trim().split(/\s+/).filter(Boolean);

  if(what === "login" && gateway.isBridge) return void console.log(note("a chat-bridge has no dashboard: /gateway usage, providers, forecast, limits, limited and models are its questions"));

  if(what === "login") {
    let { cdpHost: host, cdpPort: port } = opts;
    if(rest[0]?.includes(':')) {
      const [h, p] = rest[0].split(':');
      host = h || host;
      port = +p || port;
    } else if(rest[0]) {
      port = +rest[0] || port;
    }
    const ok = await gateway.login({ cdp: { host, port, open: true } });
    if(ok) await Promise.all([gateway.refresh(true), loadProxy(true)]);
    tui?.drawStatus();
    return void console.log(ok ? `(dashboard session from ${gateway.tokenSource}: per-model quotas on)` : `(${gateway.dashboardNote})`);
  }

  const show = gatewayView(what, rest);
  if(!show)
    return void console.log(
      "usage: /gateway [usage|status|providers [sort:rating|use]|keys [all|FILTER] [sort:use|requests|quota|ok|status|provider|id]|forecast|quota [FILTER]|limits [FILTER]|limited [FILTER]|models [FILTER]|where MODEL|has PROVIDER[#KEY]|api [MODEL] [curl|fetch]|media [image|video|tts|stt] [FILTER] [all]|login [HOST:PORT|PORT]]",
    );

  try {
    console.log(await show());
  } catch(e) {
    console.log(red(`error: ${e.detail ?? e.message}`));
  }
  return;
}

/* /quota - the quota use of this session per platform, as a panel or a table.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdQuota(prompt) {
  const { agent, tui } = runtime;
  const data = quotaData(agent.stats.records);
  return void console.log(data && tui?.active && !piped ? quotaPanel(data, tui.width) : quotaText(agent.stats.records));
}

/* /usage - tokens and requests of this session, per routed model and
 * platform.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdUsage(prompt) {
  const { agent, gatewayRef } = runtime;
  const mode = prompt.replace(/^(\/usage|-u)\s*/, "").trim() || "day";
  if(mode === "stats" || mode === "summary") {
    return void console.log(agent.stats.summary());
  }
  let keyData = null;
  if(gatewayRef?.dashboard) {
    try {
      keyData = await loadKeyData(gatewayRef);
    } catch(e) {}
  }
  console.log(formatUsageWhichKeyRegainsQuota(keyData, mode));

  if(mode !== "day") return;

  const sinceMs = new Date().setHours(0, 0, 0, 0);
  const total = readUsage({ sinceMs }).reduce((n, r) => n + (r.usage?.prompt ?? 0) + (r.usage?.completion ?? 0), 0);
  const spend = spendText(ledgerTasks(readTurns({ sinceMs })), total);

  if(spend) console.log(spend);
}

/* /usage - tokens and requests of this session, per routed model and
 * platform.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdUsageHistory(prompt) {
  const { gatewayRef } = runtime;
  const days = Math.max(1, parseCount(prompt.slice("/usage history".length)) || 7);
  const past = new UsageStats();
  past.records = readUsage({ origin: gatewayRef?.enabled ? gatewayRef.origin : undefined, sinceMs: Date.now() - days * 86400e3 });
  return void console.log(past.summary(`last ${days} day${days > 1 ? "s" : ""}`));
}

/* /budget - the token budget of this run.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdBudget(prompt) {
  const { opts } = runtime;
  const arg = prompt.slice("/budget".length).trim();
  if(/^requests(\s|$)/.test(arg)) {
    const v = arg.slice(8).trim();
    if(v === "off") opts.requestReserve = 0;
    else if(isCount(v)) opts.requestReserve = parseCount(v);
    else if(v) return void console.log(red("usage: /budget requests [N|off]"));

    const w = requestWindow();
    return void console.log(
      `request reserve: ${opts.requestReserve > 0 ? `${opts.requestReserve} requests` : "off"}${w ? `; ${w.route}: ${w.used} of ${w.limit} requests used today` : "; this route has no day limit"}`,
    );
  }
  if(arg === "off") opts.tokenBudget = 0;
  else if(isCount(arg)) opts.tokenBudget = parseCount(arg);
  else if(arg) return void console.log(red("usage: /budget [N|off]"));

  const spent = spentTokens();
  return void console.log(
    opts.tokenBudget > 0
      ? `token budget: ${fmtNum(spent)} of ${fmtNum(opts.tokenBudget)} tokens spent (${Math.round((100 * spent) / opts.tokenBudget)}%)`
      : `token budget: off, ${fmtNum(spent)} tokens spent in this run`,
  );
}

/* /provider - show or switch the provider.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdProvider(prompt) {
  const { opts } = runtime;
  const arg = prompt.slice("/provider".length).trim();
  if(!arg) return void console.log(`current provider: ${opts.label ?? opts.provider}`);
  if(!["ollama", "gemini", "openai", "freellm", "bridge"].includes(arg)) {
    return void console.log(red(`error: unknown provider "${arg}" (ollama, gemini, openai, freellm, bridge)`));
  }
  /* the client, endpoint and key all depend on the provider: start a new process with it */
  console.log(waveNote(`restarting with --provider ${arg}, the conversation is kept`));
  console.log(red(await restartHook({ provider: arg })));
  return;
}

/* /triage - clean against failed turnarounds of the session cache.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdTriage(prompt) {
  const { opts, tui, usageSession } = runtime;
  const words = prompt.slice("/triage".length).trim().split(/\s+/).filter(Boolean);
  const here = words[0] === "here";
  const handoff = words[0] === "handoff";
  const dir = scriptArgs[0].replace(/[^/]*$/, "") || "./";
  const script = [`${dir}tools/triage.js`, `${dir}../share/phalanx/triage.js`].find(f => fileMode(f) !== 0);
  if(!script) return void console.log("/triage: tools/triage.js not found (run phalanx from the source tree or install it)");

  if(handoff) {
    const n = Math.max(1, parseCount(words[1]) || 3);
    const run = await runCommand(`qjsm '${script}' --json --incidents ${n}`, { timeoutMs: 60000 });
    let data;
    try {
      data = JSON.parse(run.output);
    } catch(e) {
      return void console.log(`/triage handoff: the script gave no JSON: ${run.output.slice(0, 200)}`);
    }

    const have = ollamaModels() ?? [];
    const model = [opts.localModel, "qwen3:4b-instruct"].find(m => m && have.includes(m)) ?? have[0];
    const items = [];
    let client = null;

    if(model) client = watchNet(new OllamaClient({ ...opts, model, host: "localhost", port: 11434 }), "triage reading");
    else console.log("/triage handoff: no local Ollama model, the incidents go without a reading");

    try {
      for(const incident of data.incidents) {
        if(tui?.active) setPhase("sub-agent", { tool: `/triage handoff: ${incident.id}` });
        let reading = null;

        try {
          const reply = client ? await client.chat([userMessage(readingPrompt(incident))], { max_tokens: 300 }) : null;
          reading = parseReading(reply?.content);
        } catch(e) {
          console.log(`/triage handoff: ${incident.id}: ${(e.detail ?? e.message ?? String(e)).split("\n")[0].slice(0, 100)}`);
        }

        items.push({ incident, reading });
      }
    } finally {
      client?.destroy();
      if(tui?.active) setPhase("idle");
    }

    const prompt = buildTriageHandoff({ scope: data.scope, table: data.table, items, model: model ?? "no model" });
    console.log(prompt);
    return prompt;
  }

  /* name=value for the script's --name value; on for a switch */
  const dashed = words.find(w => w.startsWith("--"));
  if(dashed) return void console.log(`/triage takes name=value, as in min-edits=2 or all=on, not ${dashed}`);
  const given = words.slice(here ? 1 : 0).flatMap(w => {
    const m = /^(cache|family|model|session|context|min-edits|max-edits|sort|target|max-chars|incidents|tools|since|build)=(.*)$/s.exec(w);
    /* the script takes plain digits */
    if(m) return [`--${m[1]}`, /^(context|min-edits|max-edits|max-chars|incidents)$/.test(m[1]) && isCount(m[2]) ? String(parseCount(m[2])) : m[2]];
    const on = /^(all|json|ignore-case)=on$/.exec(w);
    return [on ? `--${on[1]}` : w === "help" ? "--help" : w];
  });

  const args = here ? ["--session", usageSession, "--all", ...given] : given.length ? given : ["--incidents", "2", "--max-chars", "6000"];
  const r = await runCommand(`qjsm '${script}' ${args.map(a => `'${a.replace(/'/g, "'\\''")}'`).join(" ")}`, { timeoutMs: 60000 });
  console.log(r.output.trimEnd());
  return r.status ? undefined : r.output.trimEnd();
}

export async function updateCtxWindow() {
  const { agent, gateway, opts } = runtime;
  return runtime.ctxWindowNow = agent.ctxWindow =
    gateway?.enabled
      ? await gateway.contextWindow(opts.model)
      : opts.provider === "ollama" || opts.direct
        ? opts.numCtx
        : undefined;
}
