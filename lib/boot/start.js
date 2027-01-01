/* a direct provider: --num-ctx is the size the history is kept under */

import { gatherProjectContext } from '../project/project-brief.js';
import { popen, out as stdout } from 'std';
import { install } from '../session/update.js';
import { isatty, realpath, setTimeout } from 'quickjs:os';
import { replayChunks } from '../session/replay.js';
import { MODE_INFO } from '../agent/modes.js';
import { persistState } from '../session/persist.js';
import { aboutRows as aboutRowsOf } from '../session/about-rows.js';
import { probeGateway } from '../gateway/gateway-report.js';
import { Tui } from '../tui/tui.js';
import { file, note, gradientRule, shortPath } from '../look.js';
import { enableCapabilities, queryCapabilities } from 'terminal/capabilities';
import { piped, dim } from '../ansi.js';
import { ui } from '../session/ui-state.js';
import { autoProxy, watchPace } from '../gateway/auto-proxy.js';
import { showBanner, promptModel } from '../tui/session-ui.js';
import { updateCtxWindow } from '../commands/gateway.js';
import { watchLive } from '../gateway/explore-run.js';
import { showLikelyRoutes } from '../commands/model-key.js';
import { reopenAgents } from '../planner/command.js';
import { runtime } from '../session/runtime.js';
import { inKind, statusLines } from '../session/state.js';
import { assistantMessage, userMessage } from '../data/message.js';

export async function bootStart() {
  const { agent, availability, client, gateway, opts, saved } = runtime;
await updateCtxWindow();

/* the facts of /about and the startup panel */
const commit = (() => {
const pipe = popen(`git -C '${scriptArgs[0].replace(/[^/]*$/, "") || "."}' log -1 --format='%h %cs' 2>/dev/null`, "r");
const out = pipe?.readAsString().trim();
pipe?.close();
return out || null;
})();
runtime.aboutRows = () =>
aboutRowsOf({ opts, commit, endpoint: runtime.endpoint, gateway, remote: !!runtime.control, root: shortPath(realpath(opts.root)[0] ?? opts.root), logPath: shortPath(agent.log.path), modeInfo: MODE_INFO, file });
/* the control socket (--listen, /remote-control), see startControl() */


/* full-terminal layout when a person types into a terminal */

/* keys typed while the terminal was asked what it can do, fed to the editor once it exists */
runtime.typeahead = "";
let caps = null;
if(!piped && !opts.noTui && isatty(0) && isatty(1)) {
/* what the terminal can do, asked once before anything reads stdin (an older terminal module has no such query): synchronized output for the frames, bracketed paste and grapheme clusters switched on, off again by Tui.close() */
caps = queryCapabilities(stdout) ?? null;
runtime.typeahead = caps?.typeahead ?? "";
runtime.tui = new Tui({
  sync: !!caps?.syncOutput,
  restore: caps ? enableCapabilities(stdout, caps, { paste: true, graphemes: true }) : null,
  status: () => statusLines(opts, agent.stats, agent.messages, agent.ctxWindow, runtime.repl?.busy, gateway, runtime.control && opts.name, runtime.tui.cols, runtime.repl?.queue.length),
  statusRows: 3,
  idleSlot: () => promptModel(opts, agent.stats.last(), gateway),
  paintRule: (cols, label) => gradientRule(cols, label),
  onResize: cols => runtime.repl && ((runtime.repl.columns = cols), runtime.repl.render()),
});
runtime.tui.verbose = ui.verbose;
if(opts.paneFrac > 0 && opts.paneFrac < 1) runtime.tui.paneFrac = opts.paneFrac; /* the width of the side pane, as the session left it */
if(opts.paneScroll) runtime.tui.paneScroll = opts.paneScroll;
runtime.tui.onPaneFrac = () => persistState();
runtime.tui.start();
}

runtime.endpoint = opts.provider === "gemini" ? "generativelanguage.googleapis.com" : opts.provider === "openai" ? client.baseUrl.replace(/^https?:\/\//, "").replace(/\/v1$/, "") : `${opts.host}:${opts.port}`;
if(runtime.tui) {
showBanner();
} else {
console.log(`phalanx: ${opts.provider}/${opts.model} @ ${runtime.endpoint}  (root: ${opts.root})${opts.failsafe ? "  [failsafe: no system prompt/project scan/tools]" : ""}`);
if(gateway?.enabled)
  console.log(
    dim(
      gateway.isBridge
        ? "(chat-bridge: /gateway usage|providers|forecast|limits|limited, /model list shows the sites with their limits)"
        : "(freellmapi gateway: each reply names the model that served it, /usage /last /requests /gateway for the rest)",
    ),
  );
console.log(`/help for commands.`);
console.log(`Logging this session to ${agent.log.path}`);
console.log(`History persists (^R to search, up/down to recall).`);
}

if(saved) {
if(!opts.resume) console.log(note(`resumed session from ${agent.store.path}: ${agent.messages.length} messages`, "resume"));

/* the scrollback of the earlier run is gone: draw the saved messages again (not sent to the model) */
if(runtime.tui?.active && !opts.quiet && !opts.failsafe) {
  const replay = replayChunks(agent.messages, { width: runtime.tui.width, lines: runtime.tui.rows });
  for(const { kind, text, fold } of replay.newest) {
    const print = () => inKind(kind, () => console.log(text));
    if(fold) runtime.tui.foldPanel(runtime.tui.panelOf(print), fold.compact, fold.box);
    else print();
  }
  runtime.tui.backfill = replay.older; /* the older turns are drawn when the user scrolls up to them */
}
} else if(!opts.failsafe && (opts.label !== "bridge" || opts.scan)) {
console.log(note(`scanning project layout...`, "wait"));

const projectContext = await gatherProjectContext(opts.root);

//console.log('projectContext', console.config({ maxStringLength: 32, maxArrayLength: 32 }), projectContext.length, projectContext.replaceAll(/\n/g, '\\n').slice(0, 50));

agent.messages.push(
  userMessage(`(automatic project scan at session start)\n\n${projectContext}`),
  assistantMessage("Got it - I have the project's layout and README/CMakeLists.txt contents above."),
);
agent.log.toolResults(projectContext);
}

console.log(piped ? "ready!" : `\x1b[1;32m✔ ready\x1b[0m`);

/* after the banner: output printed while the gateway connects is gone once the TUI draws. A chat-bridge says what it reports; a
 freellmapi gateway shows the routes it is likely to use (rated, probed), which fill in as the background probes answer */
if(gateway?.enabled && gateway.isBridge) console.log(await probeGateway(!availability).catch(e => note(`gateway probe failed: ${e.detail ?? e.message}`, "warn")));
else if(gateway?.enabled) showLikelyRoutes().catch(e => console.log(note(`gateway probe failed: ${e.detail ?? e.message}`, "warn")));
if(gateway?.enabled && gateway.hasLimits) {
watchPace();
watchLive();
setTimeout(() => autoProxy("startup"), 4000);
}

  /* the session's open agents, then the command that was held back for the restart: it may name one */
  setTimeout(async () => {
    if(runtime.tui) await reopenAgents(runtime.client ?? client);
    if(runtime.runAfterStart) runtime.repl?.handleCmd(runtime.runAfterStart);
  }, 500);

  /* an install shows in the status row also while nothing else redraws it */
  if(runtime.tui) {
    const watch = () => (install.updated() && runtime.tui.drawStatus(), setTimeout(watch, 5000));
    setTimeout(watch, 5000);
  }
}
