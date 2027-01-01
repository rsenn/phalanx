import { hits, limitsFor } from '../agent/limits.js';
import { isLoopWaste, wasteLine } from '../agent/loop-budget.js';
import { emit } from '../events.js';
import { getpid } from 'quickjs:os';
import { resetJournal } from '../agent/file-edit.js';
import { fmtMs } from '../session/usage-stats.js';
import { resolveDir } from '../paths.js';
import { note, panel } from '../look.js';
import { keyValue } from 'terminal/widgets';
import { piped, red, dim } from '../ansi.js';
import { keySectionTitles, keysText } from '../tui/keys-help.js';
import { ACCENT, ERROR } from '../palette.js';
import { cmdStandby } from './routing.js';
import { cmdEach } from './project.js';
import { runSlashCommand } from './index.js';
import { applyFirst } from './apply.js';
import { runShellTurn, runPromptTurn } from '../agent/turn.js';
import { runtime } from '../session/runtime.js';
import { persistState } from '../session/persist.js';
import { showBanner, livePanel } from '../tui/session-ui.js';
import { stripAnsi } from 'terminal';
import { routeMeta } from '../gateway/state.js';
import { SESSION_T0 } from '../agent/state.js';
import { parseCount } from '../count-arg.js';
import { takeTo } from '../form.js';
import { captured, reachesMain, sendResult, shows, takesTo } from './send-to.js';
import { monitorTurn } from '../planner/command.js';
import { withReply } from '../agent/harness-command.js';

/* whether a line starts model work: a prompt, or a command that runs a turn */
export const isTurn = text => !!text && (!text.startsWith("/") || /^\/(each|tandem run|task run|apply|planner|agent say|say|review) /.test(text) || sendsOn(text));

/* a command with to=TARGET ends in a run of that model */
const sendsOn = text => takeTo(text).to !== null && takesTo(takeTo(text).line.trim());

export async function runLine(line) {
  const { opts } = runtime;
  /* a turn (a prompt, /each) starts with a clear stop flag and leaves with one; a command that only shows something leaves it alone */
  const text = line.trim();
  const turn = isTurn(text);
  if(turn) runtime.stopRequested = false;
  /* an agent's own run is not the main model's work */
  const watched = turn && !/^\/(planner|agent|say|review) /.test(text) && (!sendsOn(text) || reachesMain(takeTo(text).to));

  if(turn && watched) runtime.turnRunning = true;
  try {
    return await withReply(text, () => runLineNow(line));
  } finally {
    if(turn && watched) runtime.turnRunning = false;
    if(turn) {
      /* running work projection: the prompt count belongs to the routed model, it resets on a route change */
      const routed = routeMeta()?.model ?? null;
      if(routed !== runtime.projRoute) {
        runtime.projRoute = routed;
        runtime.projTurns = 0;
      } else {
        runtime.projTurns++;
      }
      /* waste detection: the turn either made progress (file written / reply sent / tool completed)
         or did not.  we count consecutive steps without progress and warn at thresholds. */
      /* waste is a turn that only repeated calls or did nothing; new information, an edit or a plain answer resets it */
      if(runtime.stopRequested || !isLoopWaste({ recent: runtime.turnRounds, limit: 1 }) || runtime.turnRounds.some(k => k === "newInfo")) {
        runtime.wasteSteps = 0;
      } else {
        runtime.wasteSteps = Math.min(runtime.wasteSteps + 1, 20);
        if(hits(runtime.wasteSteps, limitsFor(opts)("wasteWarn"))) emit("loop", wasteLine(runtime.wasteSteps), "warn");
        if(hits(runtime.wasteSteps, limitsFor(opts)("wasteRunaway"))) emit("loop", `runaway: ${runtime.wasteSteps} turns without completing`, "bad");
      }
      runtime.turnRounds = [];
      const stopped = runtime.stopRequested;
      runtime.stopRequested = false;
      if(watched && !stopped) await monitorTurn();
    }
    persistState();
  }
}

export async function runLineNow(line) {
  const { aboutRows, agent, client, opts, startControl, tui } = runtime;
  const prompt = line.trim();
  if(!prompt) return;

  if(!prompt.startsWith("/") || prompt.startsWith("/each ")) resetJournal();

  /* /each <shell command listing the items, one per line> :: <task, {} = the item> */
  if(prompt.startsWith("/each ")) return void (await cmdEach(prompt));

  //console.log('ChatREPL', prompt);

  /* a command that only shows something, with to=TARGET: what it prints is sent */
  const { line: bare, to } = takeTo(prompt);
  if(to !== null && shows(bare.trim())) {
    return void (await sendResult(to, client, () => captured(() => runLineNow(bare)), { cmd: 'show', line: prompt }));
  }

  const slash = runSlashCommand(prompt, client);
  if(slash) return void (await slash);

  if(/^\/(keys|shortcuts)(\s|$)/.test(prompt)) {
    const word = prompt.replace(/^\/\w+\s*/, "").trim();
    const make = () => keysText({ filter: word, color: !piped, keyColor: ACCENT, width: tui?.active ? tui.width - 4 : 0 });
    if(!make()) return void console.log(note(`no section matches "${word}": ${keySectionTitles().join(", ")}`, "warn"));
    if(!tui?.active || runtime.capturing) return void console.log(make());
    /* live: the table is made again at the new width when the side pane is resized */
    const render = () => panel("keyboard shortcuts", make(), tui.width);
    tui.onPanelWidth(tui.openPanel(render()), render);
    return;
  }

  if(prompt === "/uptime") return void console.log(note(`up ${fmtMs(Date.now() - SESSION_T0)} (since ${new Date(SESSION_T0).toTimeString().slice(0, 8)}) pid ${getpid()}`));

  if(prompt === "/about") return void (tui?.active && !runtime.capturing ? showBanner() : console.log(keyValue(aboutRows()).join("\n")));

  if(/^\/(remote-control|listen)(\s|$)/.test(prompt)) {
    const arg = prompt.replace(/^\/\S+/, "").trim();

    if(arg === "off") {
      if(!runtime.control) return void console.log(note("no control socket open", "warn"));
      runtime.control.close();
      runtime.control = null;
      tui?.drawStatus();
      return void console.log(note("control socket closed"));
    }

    if(runtime.control) return void console.log(note(`control socket already open: ${runtime.control.path}, session name: ${opts.name}`));
    startControl(arg ? resolveDir(".", arg) : undefined);
    return;
  }

  if(prompt === "/requests" || prompt.startsWith("/requests ")) return void console.log(agent.stats.recent(parseCount(prompt.slice(9)) || 10));

  if(prompt === "/standby" || prompt.startsWith("/standby ")) {
    if((await cmdStandby(prompt)) !== 'fall') return;
  }

  if(prompt.startsWith("!")) return void (await runShellTurn(prompt, client));

  /* any other / command is unknown: say so instead of sending it to the model */
  if(prompt.startsWith("/")) {
    const cmd = prompt.slice(1).split(/\s+/)[0];
    return void console.log(red(`error: unknown command "/${cmd}" - type /help for available commands`));
  }

  /* scripted handoff tasks the line names run first, without the model */
  const rest = await applyFirst(prompt);
  if(rest !== null) await runPromptTurn(rest, client);
}

/**
 * a report that takes a while(a /gateway view asks the gateway several things) runs in the background: its panel is
 * there at once saying it is loading, the prompt stays free, and the panel fills when the text is ready.
 * With `reply` the promise settles after it: the client leaves once its line is done
 */
export function backgroundReport(prompt, make, reply) {
  /* a client that asked gets the text alone, when it is ready */
  if(reply)
    return make()
      .catch(e => `failed: ${e.detail ?? e.message}`)
      .then(text => reply({ type: "output", text: stripAnsi(String(text ?? "")) }));

  const { control } = runtime;
  const title = prompt.length > 40 ? prompt.slice(0, 39) + "…" : prompt;
  const pane = livePanel(title, dim("loading …"), { type: "info" });
  const t0 = Date.now();

  make()
    .then(text => {
      const out = String(text ?? "");
      control?.output(stripAnsi(out));
      pane.update(`${title} · ${fmtMs(Date.now() - t0)}`, out || "(nothing)");
    })
    .catch(e => pane.update(`${title} · failed`, `\x1b[31m${e.detail ?? e.message}\x1b[0m`, { border: ERROR }));
}
