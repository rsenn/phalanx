import { helpFor, subcommandsOf } from './help-detail.js';
import { tandemRun } from '../agent/tandem-run.js';
import { resolveDir } from '../paths.js';
import { readAttachmentFile } from '../attach/clipboard.js';
import { colorHelp } from "./help-color.js";
import { SETTINGS, toolMode, gradeOf, grades, setGrade, emulatedMessages, gradeFromReply, PROBE_ASK } from '../agent/tool-mode.js';
import { panel, note, helpPanel } from '../look.js';
import { annotateRates } from '../tui/net-pane.js';
import { ownSockets, pollDelay } from '../project/resources.js';
import { piped, dim, red, wrapHanging, termWidth } from '../ansi.js';
import { themeListLine } from '../tui/theme-editor.js';
import { ENTRIES as THEME_ENTRIES, loadTheme, saveTheme } from '../palette.js';
import { routeLine, routeName, fmtNum } from '../session/usage-stats.js';
import { MODES, MODE_INFO, toolAllowed } from '../agent/modes.js';
import { queueCommand } from '../tui/queue-command.js';
import { eventsText } from '../events.js';
import { TOOLS } from '../agent/tool-requests.js';
import { loadFile, open as fopen } from 'std';
import { clearTimeout, getcwd, getpid, setTimeout, ttyGetWinSize } from 'quickjs:os';
import { contextUsage, renderContextUsage } from '../tui/context-usage.js';
import { messageText, summarizeMessages, summarizeToolCalls, isToolMessage, parseContextArgs } from '../tui/context-view.js';
import { expandHome, unquote } from '../paths.js';
import { runtime } from '../session/runtime.js';
import { stampMessages } from '../session/message-id.js';
import { pickMessages } from '../session/context-edit.js';
import { bridgeInfo } from '../gateway/bridge-process.js';
import { makeSupervisor } from '../agent/supervisor-client.js';
import { makeArchitect } from '../agent/architect-client.js';
import { selectModelForRole } from '../agent/agent-selection.js';
import { concreteModel, setThinkByModel, thinkSetting } from '../config.js';
import { THINK_VALUES } from '../cli/parse-args.js';
import { ui } from '../session/ui-state.js';
import { HELP_SECTIONS, HELP_TEXT } from './help-text.js';
import { parseRoles, resolveRoles, tandemShape } from '../agent/tandem.js';
import { pinContext } from '../gateway/designator.js';
import { net, paneLines, joinPanels, panels, setVerbose, panelInner } from '../session/state.js';
import { modelScope } from '../gateway/state.js';
import { setMode } from '../tui/session-ui.js';
import { formatSystemPrompt, systemNotes, withDelegateNote, totalChars } from '../agent/state.js';
import { copyText } from '../attach/clipboard.js';
import { recordingPath, startRecording, stopRecording } from '../tui/recorder.js';
import { refreshGit } from '../session/state.js';
import { isCount, parseCount } from "../count-arg.js";

/* /help - the command list; /help COMMAND [SUBCOMMAND] explains one.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdHelp(prompt) {
  const { tui } = runtime;
  const query = prompt.slice("/help".length).trim();

  if(query) {
    const h = helpFor(query);
    if(h.error) return void console.log(red(`error: ${h.error}`));
    const text = colorHelp(h.text, subcommandsOf(h.title.slice(1).split(' ')[0]));
    if(!tui?.active) return void console.log(`${h.title}\n\n${text}`);

    const one = () => panel(`help ${h.title}`, text, tui.width);
    return void tui.onPanelWidth(tui.openPanel(one()), one);
  }

  if(!tui?.active) return void console.log(HELP_TEXT);
  const render = () => helpPanel(HELP_TEXT, HELP_SECTIONS, tui.width);
  tui.onPanelWidth(tui.openPanel(render()), render);
  return;
}

/* /redraw - clear the screen and draw the transcript, panes and input
 * again.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdRedraw(prompt) {
  const { tui } = runtime;
  if(!tui?.active) return void console.log(note("redraw needs the TUI"));
  return void tui.redraw();
}

/* /mouse - the mouse wheel scrolls the transcript.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdMouse(prompt) {
  const { tui } = runtime;
  if(!tui?.active) return void console.log(note("the mouse needs the TUI"));
  if(prompt !== "/mouse") tui.setMouse(prompt.endsWith("on"));
  return void console.log(`mouse: ${tui.mouse ? "on - the wheel scrolls the transcript, Shift-drag selects text" : "off - the terminal selects text, PgUp/PgDn scroll the transcript"}`);
}

/* /split - open, change or close the side pane (diff, git, status, net,
 * quota, context); `%N` sets its width in percent.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdSplit(prompt) {
  const { split, tui } = runtime;
  if(!tui?.active) return void console.log(note("the split needs the TUI"));

  /* %N anywhere in the arguments: the pane takes N percent of the terminal (kept inside the bounds; /split %30 alone
     resizes an open pane, or opens the diff pane at that size) */
  const pct = /(?:^|\s)%(\d+(?:\.\d+)?)(?=\s|$)/.exec(prompt);
  const rest = prompt
    .slice("/split".length)
    .replace(/(?:^|\s)%\d+(?:\.\d+)?(?=\s|$)/, " ")
    .trim();
  if(pct) tui.setPaneFrac(+pct[1] / 100);

  let arg = rest || (pct && split.mode ? split.mode : split.mode ? "off" : "diff");
  if(pct && arg === "off") return;
  if(arg === "next" || arg === "prev") {
    const views = ["off", "diff", "git", "status", "net", "quota", "context"];
    arg = views[(views.indexOf(split.mode ?? "off") + (arg === "next" ? 1 : views.length - 1)) % views.length];
  }
  if(!["diff", "git", "status", "net", "quota", "context", "off"].includes(arg)) return void console.log("usage: /split [diff|git|status|net|quota|context|off|next|prev] [%N]");

  clearTimeout(split.timer);
  split.timer = null;
  tui.keepPaneScroll();
  split.mode = arg === "off" ? null : arg;

  if(arg === "git") await refreshGit();
  if(arg === "status" || arg === "net" || arg === "quota" || arg === "context") {
    const poll = async () => {
      if(split.mode !== arg) return;
      if(arg === "net") {
        try {
          split.sockets = ownSockets();
        } catch(e) {
          split.sockets = [];
        }
        annotateRates(split.sockets);
      }
      tui.drawPane();
      split.timer = setTimeout(poll, pollDelay(net.active.length));
    };
    await poll();
  }

  if(!tui.setPane(split.mode ? paneLines : null, split.mode) && split.mode) {
    split.mode = null;
    return void console.log(note("the window is too narrow for a split, 80 columns at least"));
  }
  return;
}

/** opens the view the session had open when it ended; nothing when it was closed */
export async function reopenPane() {
  const { opts, tui } = runtime;
  if(tui?.active && opts.paneView) await cmdSplit(`/split ${opts.paneView}`);
}

/* the full text of the messages a selection names, with a title for it;
 * null (and a warning) when it is misread or names none.
 */
function pickedMessages(text) {
  const { agent } = runtime;
  const { sel, picked, error } = pickMessages(text, agent.messages);

  if(error) return void console.log(note(error, "warn")) ?? null;

  const out = picked.map(i => messageText(agent.messages[i], i)).join("\n\n");

  return { text: out, title: `context ${sel} · ${picked.length} of ${agent.messages.length} · ${out.length} chars` };
}

/* /view - panel N or #N, as its title says it; ID: all of that planner;
 * msg:SEL: messages of the context.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdView(prompt) {
  const { repl } = runtime;
  const arg = prompt.slice(5).trim(),
    agent = /^[A-Za-z][\w-]*$/.exec(arg)?.[0];

  if(/^msg:/i.test(arg)) {
    const found = pickedMessages(arg.slice(4).trim());
    return void (found && repl.openPager(found.title, found.text));
  }

  /* all that went to and came from one planner, oldest first */
  if(agent) {
    const said = panels.filter(p => p.title.startsWith(`${agent} `));

    if(!said.length) return void console.log(`(nothing shown from ${agent} yet)`);
    return void repl.openPager(agent, said.map(p => `── ${p.title}\n${p.text}`).join('\n\n'));
  }

  const n = arg ? parseCount(arg.replace(/^#/, '')) : panels.length;
  const p = panels[n - 1];
  if(!p) return void console.log(panels.length ? `(panels are 1-${panels.length})` : "(no panel shown yet)");
  return void repl.openPager(`#${n} ${p.title}`, p.text);
}

/* /screenshot [FILE] - the screen as plain text, onto the clipboard or into
 * FILE.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdScreenshot(prompt) {
  const { tui } = runtime,
    path = prompt.slice('/screenshot'.length).trim();

  if(!tui?.active) return void console.log('(no screen to capture: the terminal UI is off)');

  const text = tui.screenText();
  if(!path) return void copyText(text, 'Screen');

  const f = fopen(path, 'w');
  if(!f) return void console.log(`(cannot write ${path})`);

  f.puts(text);
  f.close();
  console.log(`(screen saved to ${path})`);
}

/* /record [FILE|off] - records the terminal as asciicast v2; exit and
 * /restart save it too.
 *
 *   string  prompt  the line the user typed; no FILE: TIME.cast, here
 */
export async function cmdRecord(prompt) {
  const { tui, repl } = runtime,
    arg = prompt.slice('/record'.length).trim();
  const save = () => {
    const path = stopRecording();
    if(path) console.log(`(recording saved to ${path})`);
    return path;
  };

  if(arg === 'off') return void (save() || console.log('(not recording)'));
  if(recordingPath()) return void console.log(`(already recording to ${recordingPath()}, /record off saves it)`);
  if(!tui?.active) return void console.log('(nothing to record: the terminal UI is off)');

  const path = arg || `${new Date().toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '')}.cast`;
  if(!startRecording(tui.fd, path)) return void console.log(`(cannot write ${path})`);

  repl?.addCleanupHandler(save);
  console.log(`(recording to ${path}; whatever is shown goes into it, /record off saves it)`);
  /* the recorder starts on a blank screen: draw all of it once */
  tui.redraw();
}

/* /copy - copy panel N (or the last one, or several N) to the clipboard;
 * /copy ID all of that planner, /copy msg:SEL messages of the context.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdCopy(prompt) {
  const arg = prompt.slice("/copy".length).trim(),
    agent = /^[A-Za-z][\w-]*$/.exec(arg)?.[0];

  if(/^msg:/i.test(arg)) {
    const found = pickedMessages(arg.slice(4).trim());
    return void (found && copyText(found.text, found.title));
  }

  /* all that went to and came from one planner, oldest first */
  if(agent) {
    const said = panels.filter(p => p.title.startsWith(`${agent} `));

    if(!said.length) return void console.log(`(nothing shown from ${agent} yet)`);
    return void copyText(joinPanels(said), `${agent} panels`);
  }

  const none = () => void console.log(panels.length ? `(panels are 1-${panels.length})` : "(no panel shown yet)");

  if(/^#?\d+(\s+#?\d+)+$/.test(arg)) {
    const numbers = arg.match(/\d+/g).map(Number),
      list = numbers.map(k => panels[k - 1]);

    return list.every(Boolean) ? void copyText(joinPanels(list), `panels ${numbers.join(' ')}`) : none();
  }

  const n = arg ? parseCount(arg.replace(/^#/, '')) : panels.length;
  const p = panels[n - 1];
  if(!p) return none();
  return void copyText(p.text, `panel ${n} ${p.title}`);
}

/* /theme - edit the colour palette full-screen.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdTheme(prompt) {
  const { repl } = runtime;
  const arg = prompt.slice("/theme".length).trim();
  if(arg && arg !== "list" && arg !== "reset") return void console.log("usage: /theme [list|reset]");

  if(arg === "reset") {
    loadTheme({});
    return void console.log(note(saveTheme() ? "the default colours are back (theme.json emptied)" : "the default colours are back for this run (theme.json could not be written)"));
  }

  if(!arg && !piped && repl.openThemeEditor()) return;

  return void console.log(THEME_ENTRIES.map(themeListLine).join("\n"));
}

/* /verbose - show full tool results, every request and response with all
 * gateway headers.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdVerbose(prompt) {
  const { tui } = runtime;
  if(prompt !== "/verbose") setVerbose(prompt.endsWith("on"));
  tui?.drawStatus();
  return void console.log(`verbose: ${ui.verbose ? "on" : "off"}`);
}

/* /attach PATH - an image or audio file goes with the next prompt: its label is put in the input line
 *
 *   string  prompt  the line the user typed
 */
export async function cmdAttach(prompt) {
  const { opts, repl } = runtime;
  const arg = prompt.slice("/attach".length).trim();

  if(!arg) return void console.log(note("usage: /attach PATH (png, jpg, webp, gif, wav, mp3); Ctrl-V attaches the clipboard image"));

  const path = resolveDir(opts.root, arg);
  const label = runtime.keep(readAttachmentFile(path), path.split("/").pop());
  if(label) repl.setPrefill(`${label} `);
}

/* /noattach [on|off] - files named in a prompt are not attached (a name stays plain text)
 *
 *   string  prompt  "/noattach" toggles, "/noattach on" and "off" set it
 */
export async function cmdNoattach(prompt) {
  const { opts } = runtime;
  opts.noAttach = prompt === "/noattach" ? !opts.noAttach : prompt.endsWith("on");
  return void console.log(`attaching files named in a prompt: ${opts.noAttach ? "off" : "on"}`);
}

/* the concrete model name the last reply came from, else the client or
 * opts model; '' under a routing template before any reply
 *
 *   object  last  last usage record or null
 */
export function effectiveModelName(last, client, opts) {
  const routed = last ? routeName(last) : '';
  for(const m of [routed, client?.model, opts?.model]) if(concreteModel(m)) return m;
  return '';
}

/* /think [MODE] (also /set think MODE) - show or set model thinking.
 *
 *   MODE  detect|on|off|auto|low|medium|high; on/true -> true, off/false -> false
 *
 * saved globally in settings.json under the effective model name.
 */
export async function cmdThink(prompt) {
  const { agent, client, opts, saveSession } = runtime;
  const arg = prompt.replace(/^\/(set\s+think|think)/, "").trim();
  const name = effectiveModelName(agent?.stats?.last?.(), client, opts);

  if(arg) {
    if(!THINK_VALUES.includes(arg)) return void console.log(red(`error: /think ${THINK_VALUES.join("|")}`));
    const value = arg === "on" || arg === "true" ? true : arg === "off" || arg === "false" ? false : arg;
    opts.think = value;
    if(client && client.think !== undefined) client.think = value;
    saveSession?.();
    if(!name) return void console.log(note(`think: ${value} (global; model unknown under auto)`));
    const err = setThinkByModel(name, value === true ? "on" : value === false ? "off" : value);
    if(err) return void console.log(red(`error: ${err}`));
    return void console.log(note(`think: ${value} (model ${name})`));
  }
  const saved = name ? thinkSetting(name) : undefined;
  const now = saved ?? opts.think ?? "detect";
  return void console.log(note(`think: ${now} (${saved !== undefined ? `model ${name}` : "global"}); /think ${THINK_VALUES.join("|")}`));
}

/* /stream - show or set token streaming.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdStream(prompt) {
  const { opts } = runtime;
  if(prompt !== "/stream") opts.stream = prompt.endsWith("on");
  console.log(`streaming: ${opts.stream ? "on" : "off"}`);
  return;
}

/* /status - show model/connection/session info.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdStatus(prompt) {
  const { agent, endpoint, gateway, opts, startedAt } = runtime;
  const uptimeS = Math.round((Date.now() - startedAt) / 1000);
  const t = agent.stats.totals();
  const last = agent.stats.last();
  const scopeLine = (modelScope.names?.length)
    ? `scope:    ${modelScope.names.length} models restricted: ${modelScope.names.join(", ")}`
    : `scope:    (all models)`;
  const sweepLine = (runtime.lastSweep?.length)
    ? `sweep:    ${runtime.lastSweep.length} models: ${runtime.lastSweep.join(", ")}`
    : `sweep:    (none yet)`;
  const bridges = bridgeInfo({ cdpHost: opts.cdpHost, cdpPort: opts.cdpPort, allowPaid: opts.allowPaid }).map(b => `bridge:   pid ${b.pid}, ${b.port ? `port ${b.port}` : "not listening"}, up ${b.uptime}`);
  console.log(
    [
      `model:    ${opts.provider}/${opts.model} @ ${endpoint}${opts.stream ? " (streaming)" : ""}${gateway?.enabled ? " (freellmapi gateway)" : ""}`,
      ...(last ? [`last:     ${routeLine(last)}`] : []),
      `usage:    ${t.requests} requests, ${fmtNum(t.total)} tokens (${fmtNum(t.prompt)} prompt, ${fmtNum(t.completion)} completion) - /usage for details`,
      `root:     ${opts.root}`,
      `messages: ${agent.messages.length - agent.baseMessageCount} (${agent.messages.length} incl. system prompt + project scan)`,
      `log:      ${agent.log.path}`,
      scopeLine,
      sweepLine,
      ...(bridges.length ? bridges : ["bridge:   not running"]),
      `uptime:   ${uptimeS}s`,
      `pid:      ${getpid()}`,
      `socket:   ${runtime.control ? `${runtime.control.path} (session ${opts.name}) - listening` : "(no control socket)"}`,
    ].join("\n"),
  );
  return;
}

/* /mode - show or set the mode.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdMode(prompt) {
  const { opts } = runtime;
  const arg = prompt.slice("/mode".length).trim();
  if(arg && !MODES.includes(arg)) return void console.log(red(`error: no mode "${arg}" (${MODES.join(", ")})`));
  if(arg) setMode(arg);
  return void console.log(`mode: ${opts.mode} - ${MODE_INFO[opts.mode]}`);
}

/* /queue - the prompts waiting behind the running request.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdQueue(prompt) {
  const { repl } = runtime;
  const r = queueCommand(repl, prompt.slice("/queue".length));
  return void console.log(r.kind === "error" ? red(r.text) : r.kind === "dim" ? dim(r.text) : r.text);
}

/* /events - the recent background events.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdEvents(prompt) {
  const words = prompt.slice("/events".length).trim().split(/\s+/).filter(Boolean);
  const n = parseCount(words.find(isCount)) || 40;
  return void console.log(eventsText({ n, filter: words.filter(w => !isCount(w)).join(" ") }));
}

/* /tools [auto|on|off|emulated|probe] - list the tools; set how the model gets them (doc/05_TOOL-MODES.md).
 *
 *   auto      native tools, or the text protocol / none for a model without them
 *   on        always native (the gateway refuses a model without tools)
 *   off       never: chat only
 *   emulated  always the text protocol (`<tool_call>` blocks)
 *   probe     ask the current model once whether it follows the text protocol
 *
 *   string  prompt  the line the user typed
 */
export async function cmdTools(prompt) {
  const { client, opts, saveSession } = runtime;
  const arg = prompt.slice("/tools".length).trim();

  if(arg === "probe") {
    const tools = TOOLS.map(t => t.function ?? t);
    const r = await client.chat(emulatedMessages([{ role: "user", content: PROBE_ASK }], tools), { max_tokens: 300 });
    const grade = gradeFromReply(r.content, tools);
    setGrade(client.model, grade);
    return void console.log(note(`${client.model}: ${grade === "emulated" ? "follows the text protocol (emulated tools)" : "does not follow it (chat only)"}`));
  }
  if(arg) {
    if(!SETTINGS.includes(arg)) return void console.log(red(`error: /tools ${SETTINGS.join("|")}|probe`));
    opts.tools = arg;
    saveSession?.();
    return void console.log(note(`tools: ${arg}`));
  }

  const g = gradeOf(grades(), client.model);
  console.log(note(`mode ${toolMode(opts.tools, g)} (setting ${opts.tools ?? "auto"}, ${client.model}: ${g ?? "no grade"}); /tools auto|on|off|emulated|probe`));
  const nameOf = t => t.function?.name ?? t.name;
  const pad = Math.max(...TOOLS.map(t => nameOf(t).length)) + 1;
  console.log(TOOLS.map(t => wrapHanging(nameOf(t).padEnd(pad), (t.function?.description ?? t.description ?? "").split("\n")[0], pad, panelInner() || termWidth())).join("\n"));
}

/* /supervisor [MODEL|off] - the tandem no-tool monitor, or turn it off.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdSupervisor(prompt) {
  const { opts, saveSession } = runtime;
  const arg = prompt.slice("/supervisor".length).trim();

  if(!arg) {
    const s = runtime.supervisor;
    if(!s) return void console.log(note("supervisor: off"));
    return void console.log(note(`supervisor: ${s.model} (calls ${s.calls}/${s.maxCalls})`));
  }
  if(arg === "off") {
    runtime.supervisor = null;
    saveSession?.();
    return void console.log(note("supervisor: off"));
  }
  if(!concreteModel(arg) || /[?[\]{}]/.test(arg)) return void console.log(red(`error: /supervisor ${arg} is not a model (off, or a concrete model name)`));
  runtime.supervisor = makeSupervisor({ model: arg, opts });
  saveSession?.();
  return void console.log(note(`supervisor: ${arg}`));
}
/* /triad [MODE] [worker=M] [supervisor=M] [architect=M] [auto-refine=on]
 *   the three-role runtime: a tool worker plus an optional no-tool supervisor
 *   (watch/refine) and an optional architect (refine). `off` clears both.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdTriad(prompt) {
  const { opts, saveSession } = runtime;
  const args = prompt.slice("/triad".length).trim().split(/\s+/).filter(Boolean);
  const dashed = args.find(a => a.startsWith("--"));
  if(dashed) return void console.log(red(`error: /triad takes name=value, as in worker=M, not ${dashed}`));
  const mode = args.find(a => !a.includes("=")) || (["solo", "watch", "refine"].includes(runtime.triad?.mode) ? runtime.triad.mode : "solo");
  const pick = name => args.find(a => a.startsWith(`${name}=`))?.slice(name.length + 1) || undefined;
  const worker = pick("worker");
  const sup = pick("supervisor");
  const arch = pick("architect");
  const autoRefine = pick("auto-refine") === "on";

  if(mode === "off") {
    runtime.triad = { mode: "off" };
    runtime.supervisor = null;
    runtime.architect = null;
    saveSession?.();
    return void console.log(note("triad: off"));
  }
  if(!["solo", "watch", "refine"].includes(mode)) {
    return void console.log(red(`error: /triad ${mode} (solo|watch|refine|off)`));
  }
  const reject = m => m && (!concreteModel(m) || /[?[\]{}]/.test(m));
  if(reject(worker) || reject(sup) || reject(arch)) {
    return void console.log(red(`error: /triad model not recognized (a concrete model name, or a glob)`));
  }

  const workerModel = worker || runtime.opts?.worker || selectModelForRole("worker", opts)?.id || runtime.opts?.model;
  const supervisorModel = sup || runtime.supervisor?.model || (mode !== "solo" ? selectModelForRole("supervisor", opts)?.id : null);
  const architectModel = arch || runtime.architect?.model || (mode === "refine" ? selectModelForRole("architect", opts)?.id : null);
  if(!workerModel) return void console.log(red("error: /triad needs a worker model"));

  runtime.triad = { mode, workerModel, supervisorModel, architectModel, autoRefine };
  runtime.supervisor = supervisorModel ? makeSupervisor({ model: supervisorModel, opts }) : null;
  runtime.architect = architectModel ? makeArchitect({ model: architectModel, opts }) : null;
  saveSession?.();
  return void console.log(note(`triad: ${mode} (w=${workerModel}, s=${supervisorModel ?? "none"}, a=${architectModel ?? "none"})`));
}
/* /tandem worker=M [supervisor=M] [architect=M] | off
 *   roles by name: the worker (the only model that calls tools) is required,
 *   a supervisor and/or an architect watch or plan; see doc/19_TANDEM-TRIAD.md.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdTandem(prompt, client) {
  const { opts, saveSession } = runtime;
  const arg = prompt.slice("/tandem".length).trim();

  if(!arg) {
    const t = runtime.triad;
    return void console.log(note(t?.shape ? `tandem: ${t.shape.mode} (worker=${t.workerModel}, supervisor=${t.supervisorModel ?? "none"}, architect=${t.architectModel ?? "none"})` : "tandem: off (/tandem worker=M [supervisor=M] [architect=M])"));
  }

  if(arg === "run" || arg.startsWith("run ")) {
    const goal = arg.slice("run".length).trim();
    if(!goal) return void console.log(note("usage: /tandem run GOAL", "warn"));
    return await tandemRun(goal, client);
  }

  const roles = parseRoles(arg);
  if(roles.off) {
    runtime.triad = null;
    runtime.supervisor = null;
    runtime.architect = null;
    saveSession?.();
    return void console.log(note("tandem: off"));
  }

  const shape = tandemShape(roles);
  if(!shape.ok) return void console.log(red(`error: /tandem ${shape.errors.join("; ")}`));
  const named = resolveRoles(shape.roles, pinContext(runtime.availability?.byModel));
  if(named.error) return void console.log(red(`error: /tandem ${named.error}`));
  const { worker, supervisor, architect } = named.roles;
  if([worker, supervisor, architect].some(m => m && !m.startsWith("claude:") && !concreteModel(m))) return void console.log(red("error: /tandem model not recognized (a concrete model name or claude:NAME)"));

  runtime.triad = { mode: shape.mode, shape, workerModel: worker, supervisorModel: supervisor, architectModel: architect, autoRefine: false };
  runtime.supervisor = supervisor ? makeSupervisor({ model: supervisor, opts }) : null;
  runtime.architect = architect ? makeArchitect({ model: architect, opts }) : null;
  saveSession?.();
  return void console.log(note(`tandem: ${shape.mode} (worker=${worker}, supervisor=${supervisor ?? "none"}, architect=${architect ?? "none"})`));
}
/* /system - replace, append, load from a file, or remove it.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdSystem(prompt) {
  const { agent, opts, saveSession } = runtime;
  const arg = prompt.slice("/system".length).trim();
  const has = agent.messages[0]?.role === "system";
  const defaultPrompt = formatSystemPrompt(opts.root) + systemNotes(opts.root, opts.model);

  if(!arg) return void console.log(has ? agent.messages[0].content : "(no system prompt)");

  let text;
  let m;
  if(arg === "off") text = null;
  else if((m = /^default(?:\s+(\d+)(?:-(\d+))?)?$/.exec(arg))) {
    /* optionally only lines start[-end] (1-based) of the default prompt */
    const lines = defaultPrompt.split("\n");
    text = m[1] ? lines.slice(m[1] - 1, m[2] ? +m[2] : +m[1]).join("\n") : defaultPrompt;
  } else if(arg.startsWith("file ")) {
    text = loadFile(arg.slice(5).trim());
    if(text === null) return void console.log(red(`error: cannot read ${arg.slice(5).trim()}`));
  } else if(arg.startsWith("+")) text = (has ? agent.messages[0].content + "\n" : "") + arg.slice(1).trim();
  else text = arg;

  if(text !== null && !/^default\b/.test(arg)) text = withDelegateNote(text, opts.model);

  if(has) {
    if(text === null) {
      agent.messages.shift();
      agent.baseMessageCount = Math.max(0, agent.baseMessageCount - 1);
    } else agent.messages[0].content = text;
  } else if(text !== null) {
    agent.messages.unshift({ role: "system", content: text });
    agent.baseMessageCount++;
  }

  saveSession();
  console.log(text === null ? "(system prompt removed)" : `(system prompt set: ${text.length} chars)`);
  return;
}

/* /context - /context 1.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdContext(prompt) {
  const { agent, ctxWindowNow, opts, repl, statsRef } = runtime;
  const used = contextUsage({
    messages: agent.messages,
    baseMessageCount: agent.baseMessageCount,
    tools: TOOLS.filter(x => toolAllowed(opts.mode, x.name)),
    window: ctxWindowNow ?? 0,
    compactAt: opts.compactAt,
  });
  const last = statsRef?.last();
  console.log(renderContextUsage(used, { cols: repl.tui ? repl.tui.cols : (ttyGetWinSize(1)?.[0] ?? 100), lastPrompt: last?.usage?.prompt ?? 0, model: opts.model }));
  return;
}

/* /context tools - only the tool calls and their results.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdContextTools(prompt) {
  const { agent, opts } = runtime;
  if(opts.debug) console.log(agent.messages.filter(isToolMessage));
  else console.log(summarizeToolCalls(agent.messages) || "(no tool calls yet)");
  return;
}

/* /context - /context 1.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdContextArg(prompt) {
  const { agent, repl, tui } = runtime;
  const { verb, sel, rest: args } = parseContextArgs(prompt);

  if(!verb) {
    console.log(
      note(
        "/context [show|save|copy] SELECTION [FILE] - SELECTION is a message number as in /context all (1, #1, 1-3, 1,4, all); show opens the full text, save writes it to FILE (default <YYYY-MM-DD-HHMMSS>-context.txt in the working directory), copy puts it on the clipboard",
        "info",
      ),
    );
    return;
  }

  const found = sel === null ? null : pickedMessages(sel);

  if(sel === null) return void console.log(note("which messages? e.g. /context show 3, /context since:2h", "warn"));
  if(!found) return;

  const { text, title } = found;

  if(verb === "show") {
    if(tui?.active) repl.openPager(title, text);
    else console.log(text);
    return;
  }

  if(verb === "copy") return void copyText(text, "Context");

  const given = expandHome(unquote(args.join(" ")));
  const ts = new Date().toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "");
  const path = given ? (given.startsWith("/") ? given : `${getcwd()[0]}/${given}`) : `${getcwd()[0]}/${ts}-context.txt`;
  const f = fopen(path, "w");
  if(!f) return void console.log(red(`(cannot write ${path})`));

  f.puts(`${text}\n`);
  f.close();
  return void console.log(`\x1b[32m✓ Context saved to:\x1b[0m ${path} ${dim(`(${text.length} chars)`)}`);
}

/* /context compact - the receipt of the last compaction, and its summary excerpt.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdContextCompact(prompt) {
  const { agent, opts } = runtime;
  const rc = agent.lastCompact;
  if(!rc) return void console.log(note("no compaction yet - /context compact will show the receipt when one runs", "info"));
  const lines = [
    `compact: ${rc.reason === "force" ? "forced" : "at the window"} by ${rc.by} at ${rc.when}`,
    `cut ${rc.cut} older messages; ${rc.before.messages} -> ${rc.after.messages} messages, ${fmtNum(rc.before.chars)} -> ${fmtNum(rc.after.chars)} chars`,
  ];
  if(rc.excerpt) {
    lines.push("");
    lines.push("summary:");
    lines.push(rc.excerpt);
  }
  return void console.log(lines.join("\n"));
}

/* /context all - the full context about to be sent to the model.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdContextAll(prompt) {
  const { agent, opts } = runtime;
  stampMessages(agent.messages);
  if(opts.debug) console.log(agent.messages);
  else console.log(`context: ${agent.messages.length} messages, ${totalChars(agent.messages)} chars\n${summarizeMessages(agent.messages)}`);
  return;
}

/* /log - inspect just the conversation so far.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdLog(prompt) {
  const { agent, opts } = runtime;
  stampMessages(agent.messages);
  const turns = agent.messages.slice(agent.baseMessageCount);
  if(opts.debug) console.log(turns);
  else console.log(turns.length ? summarizeMessages(turns) : "(no conversation yet)");
  return;
}

/* /log - inspect just the conversation so far.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdLogTools(prompt) {
  const { agent, opts } = runtime;
  stampMessages(agent.messages);
  const turns = agent.messages.slice(agent.baseMessageCount);
  if(opts.debug) console.log(turns.filter(isToolMessage));
  else console.log(summarizeToolCalls(turns) || "(no tool calls yet)");
  return;
}
