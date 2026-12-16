import { note, helpPanel } from '../look.js';
import { annotateRates } from '../tui/net-pane.js';
import { ownSockets, pollDelay } from '../project/resources.js';
import { piped, dim, red, wrapHanging } from '../ansi.js';
import { themeListLine } from '../tui/theme-editor.js';
import { ENTRIES as THEME_ENTRIES, loadTheme, saveTheme } from '../palette.js';
import { routeLine, fmtNum } from '../session/usage-stats.js';
import { MODES, MODE_INFO, toolAllowed } from '../agent/modes.js';
import { queueCommand } from '../tui/queue-command.js';
import { eventsText } from '../events.js';
import { TOOLS } from '../agent/tool-requests.js';
import { loadFile, open as fopen } from 'std';
import { clearTimeout, getcwd, setTimeout, ttyGetWinSize } from 'os';
import { contextUsage, renderContextUsage } from '../tui/context-usage.js';
import { messageText, messageSelection, summarizeMessages, summarizeToolCalls, isToolMessage, parseContextArgs } from '../tui/context-view.js';
import { expandHome, unquote } from '../paths.js';

/* /help - this text.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdHelp(prompt, ctx) {
  const { HELP_SECTIONS, HELP_TEXT, tui } = ctx;
  if(!tui?.active) return void console.log(HELP_TEXT);
  const render = () => helpPanel(HELP_TEXT, HELP_SECTIONS, tui.width);
  tui.onPanelWidth(tui.openPanel(render()), render);
  return;
}

/* /redraw command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdRedraw(prompt, ctx) {
  const { tui } = ctx;
  if(!tui?.active) return void console.log(note("redraw needs the TUI"));
  return void tui.redraw();
}

/* /mouse - the mouse wheel scrolls the transcript (on, the default: select
 * text with Shift-drag) or the terminal handles the mouse (off).
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdMouse(prompt, ctx) {
  const { tui } = ctx;
  if(!tui?.active) return void console.log(note("the mouse needs the TUI"));
  if(prompt !== "/mouse") tui.setMouse(prompt.endsWith("on"));
  return void console.log(`mouse: ${tui.mouse ? "on - the wheel scrolls the transcript, Shift-drag selects text" : "off - the terminal selects text, PgUp/PgDn scroll the transcript"}`);
}

/* /split - (%N: the pane takes N percent of the terminal, 30 columns at
 * least and 40 left for the transcript, /split %30 alone resizes; drag the
 * divider with the mouse, Ctrl-X then < or > moves it 2 columns; keys: F2
 * next view, Shift-F2 previous, Alt-1..6
 * diff/git/status/net/quota/context, Alt-0 off, Alt-\\ on/off; Ctrl-X then
 * d g s n q c o or Tab) a pane right of the transcript: this session's
 * file changes as diffs (default), git diff of the project, the live
 * status (what happens now, the request, sockets with their traffic,
 * memory), net: a box per TCP connection (also to local models) with
 * state, traffic rates, the request on it, its progress and a peek at what
 * flows, or quota: the gateway's month budget and a meter per model and
 * limit window. /split alone toggles.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdSplit(prompt, ctx) {
  const { net, paneLines, refreshGit, split, tui } = ctx;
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

  if(!tui.setPane(split.mode ? paneLines : null) && split.mode) {
    split.mode = null;
    return void console.log(note("the window is too narrow for a split, 80 columns at least"));
  }
  return;
}

/* /view - panel N (the last one) full-screen in a pager: arrows,
 * PgUp/PgDn, Home/End, mouse wheel, q back.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdView(prompt, ctx) {
  const { panels, repl } = ctx;
  const n = +prompt.slice(5).trim() || panels.length;
  const p = panels[n - 1];
  if(!p) return void console.log(panels.length ? `(panels are 1-${panels.length})` : "(no panel shown yet)");
  return void repl.openPager(`#${n} ${p.title}`, p.text);
}

/* /theme command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdTheme(prompt, ctx) {
  const { repl } = ctx;
  const arg = prompt.slice("/theme".length).trim();
  if(arg && arg !== "list" && arg !== "reset") return void console.log("usage: /theme [list|reset]");

  if(arg === "reset") {
    loadTheme({});
    return void console.log(note(saveTheme() ? "the default colours are back (theme.json emptied)" : "the default colours are back for this run (theme.json could not be written)"));
  }

  if(!arg && !piped && repl.openThemeEditor()) return;

  return void console.log(THEME_ENTRIES.map(themeListLine).join("\n"));
}

/* /verbose command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdVerbose(prompt, ctx) {
  const { setVerbose, tui, ui } = ctx;
  if(prompt !== "/verbose") setVerbose(prompt.endsWith("on"));
  tui?.drawStatus();
  return void console.log(`verbose: ${ui.verbose ? "on" : "off"}`);
}

/* /stream command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdStream(prompt, ctx) {
  const { opts } = ctx;
  if(prompt !== "/stream") opts.stream = prompt.endsWith("on");
  console.log(`streaming: ${opts.stream ? "on" : "off"}`);
  return;
}

/* /status command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdStatus(prompt, ctx) {
  const { agent, endpoint, gateway, opts, startedAt } = ctx;
  const uptimeS = Math.round((Date.now() - startedAt) / 1000);
  const t = agent.stats.totals();
  const last = agent.stats.last();
  console.log(
    [
      `model:    ${opts.provider}/${opts.model} @ ${endpoint}${opts.stream ? " (streaming)" : ""}${gateway?.enabled ? " (freellmapi gateway)" : ""}`,
      ...(last ? [`last:     ${routeLine(last)}`] : []),
      `usage:    ${t.requests} requests, ${fmtNum(t.total)} tokens (${fmtNum(t.prompt)} prompt, ${fmtNum(t.completion)} completion) - /usage for details`,
      `root:     ${opts.root}`,
      `messages: ${agent.messages.length - agent.baseMessageCount} (${agent.messages.length} incl. system prompt + project scan)`,
      `log:      ${agent.log.path}`,
      `uptime:   ${uptimeS}s`,
    ].join("\n"),
  );
  return;
}

/* /mode - show or set the mode: ${MODES.map(m => .
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdMode(prompt, ctx) {
  const { opts, setMode } = ctx;
  const arg = prompt.slice("/mode".length).trim();
  if(arg && !MODES.includes(arg)) return void console.log(red(`error: no mode "${arg}" (${MODES.join(", ")})`));
  if(arg) setMode(arg);
  return void console.log(`mode: ${opts.mode} - ${MODE_INFO[opts.mode]}`);
}

/* /queue command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdQueue(prompt, ctx) {
  const { repl } = ctx;
  const r = queueCommand(repl, prompt.slice("/queue".length));
  return void console.log(r.kind === "error" ? red(r.text) : r.kind === "dim" ? dim(r.text) : r.text);
}

/* /events command.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdEvents(prompt) {
  const words = prompt.slice("/events".length).trim().split(/\s+/).filter(Boolean);
  const n = +words.find(w => /^\d+$/.test(w)) || 40;
  return void console.log(eventsText({ n, filter: words.filter(w => !/^\d+$/.test(w)).join(" ") }));
}

/* /tools command.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdTools(prompt) {
  console.log(TOOLS.map(t => wrapHanging((t.function?.name ?? t.name).padEnd(14) + " ", (t.function?.description ?? t.description ?? "").split("\n")[0])).join("\n"));
  return;
}

/* /system command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdSystem(prompt, ctx) {
  const { agent, formatSystemPrompt, opts, saveSession, systemNotes, withDelegateNote } = ctx;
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

/* /context command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdContext(prompt, ctx) {
  const { agent, ctxWindowNow, opts, repl, statsRef } = ctx;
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

/* /context tools command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdContextTools(prompt, ctx) {
  const { agent, opts } = ctx;
  if(opts.debug) console.log(agent.messages.filter(isToolMessage));
  else console.log(summarizeToolCalls(agent.messages) || "(no tool calls yet)");
  return;
}

/* /context command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdContextArg(prompt, ctx) {
  const { agent, copyText, repl, tui } = ctx;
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

  const picked = sel === null ? null : messageSelection(sel, agent.messages.length);

  if(!picked)
    return void console.log(note(`no such message: ${sel ?? args.join(" ")} (the context has ${agent.messages.length}, numbered 0-${agent.messages.length - 1}; /context all lists them)`, "warn"));

  const text = picked.map(i => messageText(agent.messages[i], i)).join("\n\n");
  const title = `context ${picked.length === agent.messages.length ? "all" : picked.map(i => `[${i}]`).join(" ")} · ${text.length} chars`;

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

/* /context all command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdContextAll(prompt, ctx) {
  const { agent, opts, totalChars } = ctx;
  if(opts.debug) console.log(agent.messages);
  else console.log(`context: ${agent.messages.length} messages, ${totalChars(agent.messages)} chars\n${summarizeMessages(agent.messages)}`);
  return;
}

/* /log command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdLog(prompt, ctx) {
  const { agent, opts } = ctx;
  const turns = agent.messages.slice(agent.baseMessageCount);
  if(opts.debug) console.log(turns);
  else console.log(turns.length ? summarizeMessages(turns) : "(no conversation yet)");
  return;
}

/* /log tools command.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdLogTools(prompt, ctx) {
  const { agent, opts } = ctx;
  const turns = agent.messages.slice(agent.baseMessageCount);
  if(opts.debug) console.log(turns.filter(isToolMessage));
  else console.log(summarizeToolCalls(turns) || "(no tool calls yet)");
  return;
}
