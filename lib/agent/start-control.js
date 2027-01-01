/* the control socket, from --listen or later from /remote-control */

import { noTools } from '../gateway/selector.js';
import { getcwd, setTimeout } from 'quickjs:os';
import { readAttachmentFile } from '../attach/clipboard.js';
import { TOOLS } from './tool-requests.js';
import { PrintError } from '../tui/chat-repl.js';
import { ControlSocket } from './control-socket.js';
import { toolAllowed } from './modes.js';
import { changedKeys, inspectPayload } from './inspect.js';
import { netCards } from '../tui/net-pane.js';
import { paceWindows, recentRate, spanShort } from '../gateway/pace.js';
import { netState, ownSockets } from '../project/resources.js';
import { note, controlNote, remoteText, remoteMark } from '../look.js';
import { piped, green } from '../ansi.js';
import { TOOL_COLORS, panelTheme, ACCENT, STOPS, NUMBERS, onThemeChange, TOKENS } from '../palette.js';
import { statusPane, netRoute } from '../tui/session-ui.js';
import { runtime } from '../session/runtime.js';
import { agentChats, agentNames } from '../planner/remember.js';
import { modelsPushGate, ownModelRows } from "./models-push-key.js";
import { ROUTE_AXES, getFilteredModels, likelyModels, modelScope, routeMeta } from '../gateway/state.js';
import { changes } from './state.js';
import { net } from '../session/state.js';
import { sessionName } from '../session/session-name.js';
import { refreshGit } from '../session/state.js';

export function openControl(path) {
  const { agent, client, ctxWindowNow, gateway, instantSources, opts, repl, routeQueue, split, statsRef, tui } = runtime;
  const name = sessionName(opts);
  opts.name = name;
  runtime.control = new ControlSocket(
    { name, model: opts.model, provider: opts.provider, root: opts.root, cwd: getcwd()[0], mode: opts.mode, worker: !!opts.worker, chats: agentChats(), agents: agentNames() },
    (line, now, files = [], tell) => {
      /* attached files: labels appended to the line, as after Ctrl-V */
      const labels = files.map(f => runtime.keep(readAttachmentFile(f), f.split("/").pop())).filter(Boolean);
      if(labels.length) line = `${line} ${labels.join(" ")}`;
      // as if typed: shown on the terminal so the user sees who asked
      if(!tui?.active) console.log(piped ? green(`[remote]> ${line}`) : `\r\x1b[K${remoteMark()} ${remoteText(line)}`);
      if(now) repl.sendNow(line, "remote", undefined, tell);
      else repl.handleCmd(line, "remote", tell);
    },
    () => repl.busy,
    path,
    {
      /* an ask_reply from any client: choice (an index) or text, once; the broker answers the rest */
      reply: ({ promptId, choice, text, note, by }) => repl.prompts.reply(promptId, { choice, text, note }, by),
      pending: () => repl.prompts.pending(),
    },
  );

  try {
    runtime.control.start();
  } catch(e) {
    PrintError(e);
    runtime.control = null;
    return false;
  }

  /* the web console draws its panes in the TUI theme: sent now, and again after every theme change */
  const pushTheme = () =>
    runtime.control === mine &&
    runtime.control.event({ type: "theme", data: { types: panelTheme(), roles: { accent: ACCENT, stops: [...STOPS], numbers: NUMBERS, tokens: TOKENS, tools: TOOL_COLORS }, instant: instantSources } });
  const mine = runtime.control;
  pushTheme();
  onThemeChange(pushTheme);

  /* the web console's network pane: the sockets once a second while a client listens, only when changed */
  let lastNet = "";
  let lastInspect = null;
  let gitAt = 0;
  const pushNet = () => {
    if(runtime.control !== mine) return;
    if(runtime.control.hasClients) {
      try {
        const socks = ownSockets();
        const data = netState(socks);
        /* the requests of the TUI's network pane (running and just done), in what the browser needs */
        const requests = net.records.map(r => ({
          label: r.label,
          phase: r.phase,
          done: r.done,
          t0: r.t0,
          endedAt: r.endedAt,
          model: r.meta.routedVia && r.meta.routedVia !== r.meta.requested ? `${r.meta.requested} → ${r.meta.routedVia}` : r.meta.requested,
          url: r.meta.url,
          status: r.meta.status,
          error: r.meta.error,
          subject: r.meta.subject,
          bytesIn: r.meta.bytesIn,
          bytesOut: r.meta.bytesOut,
          chunks: r.meta.chunks,
          tail: r.meta.tail?.slice(-120),
        }));
        const cards = netCards(socks, net.records, Date.now(), netRoute);
        const json = JSON.stringify([data, requests, cards]);
        if(json !== lastNet) {
          lastNet = json;
          runtime.control.event({ type: "net_state", data, requests, cards });
        }

        /* the other tabs of the web inspector (lib/agent/inspect.js); the git diff is refreshed every 5 s */
        if(Date.now() - gitAt > 5000) {
          gitAt = Date.now();
          refreshGit().catch(() => {});
        }
        split.sockets = socks;

        const next = inspectPayload({
          messages: agent.messages,
          baseMessageCount: agent.baseMessageCount,
          tools: TOOLS.filter(x => toolAllowed(opts.mode, x.name)),
          window: ctxWindowNow ?? 0,
          compactAt: opts.compactAt,
          last: statsRef?.last(),
          changes,
          git: split.git ?? "",
          status: statusPane(80),
          root: opts.root,
          queued: repl.queue,
          paused: repl.paused,
          quota: (() => {
            if(!gateway?.enabled) return null;
            const route = paceWindows(gateway.modelQuota(routeMeta()), recentRate(statsRef?.records ?? [])).map(w => ({
              tag: w.tag,
              f: w.f,
              hit: w.hit,
              ttx: w.ttxMs != null ? spanShort(w.ttxMs) : null,
            }));
            const qd = gateway.quotaData();
            const queue = (routeQueue?.queue ?? []).map(x => ({ id: x.id, platform: x.platform, pct: x.q?.pct ?? null, what: x.q?.what ?? null, state: x.state }));
            return qd ? { ...qd, route, queue } : route.length || queue.length ? { total: null, rows: [], route, queue } : null;
          })(),
        });
        const patch = changedKeys(lastInspect, next);
        lastInspect = next;
        if(Object.keys(patch).length) runtime.control.inspect(patch);
      } catch(e) {}
    } else ((lastNet = ""), (lastInspect = null));
    setTimeout(pushNet, 1000);
  };
  setTimeout(pushNet, 1000);

  /* the web console's model table: the usable models as plain rows, the model in use and the /model a,b,c scope;
     looked at every 5 s while a client listens, sent only when changed */
  let lastModels = "";
  const modelsGate = modelsPushGate(60000);
  const pushModels = async (once = false) => {
    if(runtime.control !== mine) return;
    if(runtime.control.hasClients) {
      try {
        const remote = client.listModels ? await client.listModels().catch(() => null) : null;
        /* rows are rebuilt only when an input moved: the scan blocks the loop ~150 ms */
        if(!modelsGate.stale(remote, `${opts.model}|${noTools(opts)}|${opts.requestReserve}`) && !once) throw null;
        const usable = remote ? getFilteredModels(null, remote).filter(m => m.available && !m.limited?.blocked && m.status !== "exhausted" && (m.tools !== false || noTools(opts))) : [];
        /* the routes of /route: auto, auto:AXIS and the gateway's named chains; cmd is what a tap on the row types */
        const routes =
          gateway?.enabled && remote
            ? [
                { name: "auto", cmd: "/route auto", text: "the gateway's active fallback chain" },
                ...ROUTE_AXES.map(([n, text]) => ({ name: `auto:${n}`, cmd: `/route ${n}`, text })),
                ...remote
                  .filter(m => m.name.startsWith("auto:") && !ROUTE_AXES.some(([n]) => `auto:${n}` === m.name))
                  .map(m => ({ name: m.name, cmd: `/route profile ${m.name.slice(5)}`, text: m.available ? "named chain" : "named chain, nothing can serve it now" })),
              ]
            : [];
        const data = { current: opts.model, scope: modelScope.set ? modelScope.names : [], routes, rows: client.listModels ? likelyModels(usable, 400, Date.now(), true, opts.requestReserve ?? 3).map(c => c.row) : await ownModelRows(client, opts.model, opts.provider) };
        const json = JSON.stringify(data);

        if(json !== lastModels) {
          lastModels = json;
          runtime.control.event({ type: "models", data });
        }
      } catch(e) {}
    } else ((lastModels = ""), modelsGate.reset());
    if(!once) setTimeout(pushModels, 5000);
  };
  runtime.control.queued = () => repl.queue.length;
  runtime.control.onGetModels = () => void pushModels(true);
  /* a ping is for the person at the terminal, never for the model: one note, here and in the Web UI */
  runtime.control.onPing = payload => {
    const text = typeof payload === "string" ? payload : (JSON.stringify(payload) ?? "");
    const line = `ping: ${text.length > 300 ? `${text.slice(0, 300)}...` : text}`;

    console.log(note(line));
  };
  setTimeout(pushModels, 1500);

  tui?.drawStatus();
  console.log(controlNote(runtime.control.path, name));
  return true;
}
