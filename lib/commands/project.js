import { getcwd, getpid, S_IFDIR } from 'quickjs:os';
import { usageOf } from './declared.js';
import inspect from 'inspect';
import { briefDialog, configDialog, runForm } from "./dialogs.js";
import { fileMode } from '../match.js';
import { expandHome, unquote, resolveDir } from '../paths.js';
import { addRoot } from '../session/session-cache.js';
import { note, waveNote } from '../look.js';
import { dim, red } from '../ansi.js';
import { getenv, open as fopen, out as stdout } from 'std';
import { copyText } from '../attach/clipboard.js';
import { readEnvRecord, forgetEnvRecord, envText } from '../session/session-env.js';
import { formatTable, fmtNum, fmtMs, compactTable } from '../session/usage-stats.js';
import { SETTINGS, configDir, settingsPath, globalSettings, setSetting, unsetSetting } from '../config.js';
import { listSkills, findSkill, skillMessage, skillMarker, skillDirs } from '../agent/skills.js';
import { listWidth } from '../tui/tui.js';
import { fgHex } from '../tui/rawcolor.js';
import { ACCENT } from '../palette.js';
import { HANDOFF_MODEL } from '../failover/handoff.js';
import { summaryTarget, summaryClient } from '../failover/summary-model.js';
import { briefSize, lastBrief, storeBrief } from '../project/project-brief.js';
import { parseBrief } from '../project/brief-spec.js';
import { runBrief } from '../project/brief-run.js';
import { briefFrom } from '../project/brief-from.js';
import { traceChat } from '../clients/trace-chat.js';
import { relPaths } from '../rel-path.js';
import { profileFor } from '../agent/model-profiles.js';
import { findPeers } from '../agent/peer.js';
import { KINDS, memoryLines, parseAdd, plainModel } from '../agent/delegates.js';
import { runCommand } from '../run-command.js';
import { workRecord } from '../session/report.js';
import { sessionReport } from '../session/session-report.js';
import { runtime } from '../session/runtime.js';

/* G6: cap a /brief progress line so a 40-file brief does not flood the panel. */
const BRIEF_LINE_CAP = 160;
export const capBrief = l => {
  const s = String(l ?? '');
  return s.length > BRIEF_LINE_CAP ? `${s.slice(0, BRIEF_LINE_CAP - 1)}…` : s;
};

import { formatSystemPrompt, isDefaultSystem, systemNotes, delegateKey, delegates, withDelegateNote, bgAgents } from '../agent/state.js';
import { providerPrefix } from '../agent/delegate-tools.js';
import { words } from '../planner/agent-options.js';
import { gatherProjectContext } from '../project/project-brief.js';
import { retargetHarness } from '../session/harness.js';
import { runLine } from './run-line.js';
import { localTrace, mirrorPanel, stepLog, watchNet } from '../tui/session-ui.js';
import { net } from '../session/state.js';
import { delegateCandidates, shownDelegate } from '../agent/delegate-candidates.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { forEach } from '../agent/approvals.js';
import { assistantMessage, isSystem, isUser, userMessage } from '../data/message.js';

/* /cd - change the project directory.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdCd(prompt) {
  const { agent, control, opts, realRoot, saveSession } = runtime;
  const arg = prompt.slice("/cd".length).trim();
  if(!arg) return void console.log(note(`root: ${opts.root}`));
  if(arg === "-" && !agent.prevRoot) return void console.log(note("no previous directory", "warn"));

  const dir = arg === "-" ? agent.prevRoot : resolveDir(opts.root, arg);
  if(fileMode(dir) !== S_IFDIR) return void console.log(red(`error: ${dir}: not a directory`));

  agent.prevRoot = opts.root;
  opts.root = dir;
  agent.rootsList = addRoot(agent.rootsList, realRoot(dir), "cd");
  agent.log.cd(realRoot(agent.prevRoot), realRoot(dir));
  retargetHarness(dir);
  agent.sentFiles.setRoot(opts.root);
  agent.fileExchange.setRoot(opts.root);
  control?.update({ root: opts.root });

  /* the system prompt's QuickJS notes and the project scan describe the old root */
  if(isDefaultSystem(agent.messages[0], agent.prevRoot)) agent.messages[0].content = formatSystemPrompt(opts.root) + systemNotes(opts.root, opts.model);
  else if(isSystem(agent.messages[0]) && agent.prevRoot.length > 1 && agent.messages[0].content.includes(agent.prevRoot))
    console.log(note("System prompt context is now stale (it names the old root). Run /system default or /system <text> to set the new context.", "warn"));

  /* the scan (layout, README, CMakeLists) of the new root replaces the old one, or is added to a resumed session that has none */
  const scan = agent.messages.findIndex(m => isUser(m) && m.content.startsWith("(automatic project scan"));
  if(scan >= 0 || (!opts.failsafe && opts.label !== "bridge")) {
    const projectContext = await gatherProjectContext(opts.root);
    const content = `(automatic project scan at session start)\n\n${projectContext}`;
    if(scan >= 0) agent.messages[scan].content = content;
    else
      agent.messages.splice(
        isSystem(agent.messages[0]) ? 1 : 0,
        0,
        userMessage(content),
        assistantMessage("Got it - I have the project's layout and README/CMakeLists.txt contents above."),
      );
    agent.log.toolResults(projectContext);
  }

  saveSession();
  console.log(note(`root: ${opts.root}`));
  return;
}

/* /env - the environment variables this session records.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdEnv(prompt) {
  const { cacheKey, envNames, opts } = runtime;
  if(prompt === "/env forget")
    return void console.log(note(forgetEnvRecord(cacheKey) ? "environment record deleted (this process keeps its variables; a start that has them set records them again)" : "nothing recorded"));
  const inEnv = envNames.filter(n => getenv(n));
  return void console.log(
    `used by ${opts.label ?? opts.provider}: ${envNames.join(", ") || "(none)"}\nset now: ${inEnv.join(", ") || "(none)"}\nrecorded for this session (${cacheKey}, values masked):\n${envText(readEnvRecord(cacheKey))}`,
  );
}

/* /config - the global settings in ~/.config/phalanx/settings.json.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdConfig(prompt) {
  const { opts } = runtime;
  const [verb = "", key, ...value] = prompt.slice("/config".length).trim().split(/\s+/).filter(Boolean);

  if(verb === "?") return void (await configDialog());

  if(verb === "get") {
    if(!key) return void console.log(`usage: /config get KEY   (${Object.keys(SETTINGS).join(", ")})`);
    if(!(key in SETTINGS)) return void console.log(red(`error: unknown setting "${key}" (${Object.keys(SETTINGS).join(", ")})`));
    const saved = globalSettings();
    return void console.log(waveNote(`${key}: saved ${key in saved ? saved[key] : "-"}, now ${opts[key] ?? "-"}`));
  }

  if(verb === "session") {
    const on = { on: true, true: true, off: false, false: false }[value.join(" ")];
    if(key !== "noFailover" || on === undefined) return void console.log("usage: /config session noFailover on|off   (the other settings have their own commands)");
    opts.noFailover = on;
    if(on) opts.failoverMask = undefined; /* "off" is the stricter wish */
    runtime.saveSession();
    runtime.tui?.drawStatus();
    return void console.log(waveNote(`failover ${on ? "off" : "on"} in this session`));
  }

  if(verb === "set" || verb === "unset") {
    if(!key) return void console.log(`usage: /config ${verb} KEY${verb === "set" ? " VALUE" : ""}   (${Object.keys(SETTINGS).join(", ")})`);
    const err = verb === "set" ? (value.length ? setSetting(key, value.join(" ")) : `usage: /config set ${key} VALUE`) : unsetSetting(key);
    if(err) return void console.log(red(`error: ${err}`));
    return void console.log(waveNote(`${verb === "set" ? `${key} = ${value.join(" ")}` : `${key} unset`} in ${settingsPath()}, used ${['quips', 'dialogs', 'spinner', 'spinnerColor'].includes(key) ? 'at once' : 'by the next start (a command-line option still wins)'}`));
  }

  if(verb) return void console.log(usageOf("/config"));

  const saved = globalSettings();
  const rows = Object.keys(SETTINGS).map(k => [k, k in saved ? String(saved[k]) : dim("-"), String(opts[k] ?? "")]);
  return void console.log(
    `${waveNote(`config  ${configDir()}`)}\n${formatTable([["setting", "saved", "now"], ...rows])}${opts.failoverMask ? `\nfailover only to "${opts.failoverMask}" (/model unpin)` : ""}\n${dim("settings.json holds defaults for the options, delegates.json what the sub-agent models did")}`,
  );
}

/* /skill - load a skill.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdSkill(prompt) {
  const { agent, saveSession } = runtime;
  const [first = "", ...more] = prompt.slice("/skill".length).trim().split(/\s+/).filter(Boolean);
  const loadedNames = () => agent.messages.filter(m => isUser(m) && typeof m.content === "string" && m.content.startsWith('(skill "')).map(m => /^\(skill "([^"]+)"/.exec(m.content)[1]);

  if(!first) {
    const all = listSkills();
    if(!all.length)
      return void console.log(
        note(
          `no skills: ${skillDirs()
                .map(d => d.path)
                .join(" or ")} hold SKILL.md directories`,
        ),
      );

    const have = new Set(loadedNames());
    const w = listWidth();
    const lines = compactTable(
      [["skill", "from", "description"], ...all.map(sk => [`${have.has(sk.name) ? "● " : ""}${sk.name}`, sk.source, sk.description || "-"])],
      w,
      2,
      [28, 6, 0],
      (r, c, text) => (r === 0 ? `\x1b[1m${text}\x1b[0m` : c === 0 ? fgHex(ACCENT, text) : dim(text)),
    );
    console.log(`${waveNote(`${all.length} skills${have.size ? `, ${have.size} loaded (●)` : ""}`)}\n${lines.join("\n")}\n${dim("/skill NAME [request] loads one, /skill off NAME unloads it")}`);
    return;
  }

  if(first === "loaded") return void console.log(loadedNames().length ? loadedNames().join(", ") : "(no skill loaded)");

  if(first === "off" || first === "unload") {
    const marker = more[0] ? skillMarker(more[0]) : '(skill "';
    const before = agent.messages.length;
    for(let i = agent.messages.length - 1; i >= 0; i--)
      if(isUser(agent.messages[i]) && typeof agent.messages[i].content === "string" && agent.messages[i].content.startsWith(marker)) agent.messages.splice(i, 1);
    if(agent.messages.length === before) return void console.log(dim(more[0] ? `(skill "${more[0]}" is not loaded)` : "(no skill loaded)"));
    saveSession();
    return void console.log(waveNote(`unloaded ${before - agent.messages.length} skill${before - agent.messages.length > 1 ? "s" : ""}`));
  }

  const sk = findSkill(first);
  if(!sk) return void console.log(red(`error: no skill "${first}" (/skill lists them)`));
  if(sk.ambiguous) return void console.log(red(`error: "${first}" matches ${sk.ambiguous.join(", ")}`));

  /* the newest copy replaces an older one, so reloading does not pile up */
  for(let i = agent.messages.length - 1; i >= 0; i--)
    if(isUser(agent.messages[i]) && typeof agent.messages[i].content === "string" && agent.messages[i].content.startsWith(skillMarker(sk.name))) agent.messages.splice(i, 1);
  agent.messages.push(userMessage(skillMessage(sk)));
  saveSession();
  console.log(waveNote(`skill ${sk.name} loaded (${fmtNum(sk.body.length)} chars${sk.cut ? ", cut" : ""}) from ${sk.path}`));

  /* /skill NAME request...: then the request is an ordinary prompt */
  if(more.length) return runLine(more.join(" "));
  return;
}

/* /brief - from FILE: only the doc files it names, never source - else
 * read CLAUDE.md, README, TODO, BUGS, doc/ and the tree, have the local
 * model condense them .
 *
 *   string  prompt  the line the user typed
 */
export async function cmdBrief(prompt, formed = false) {
  const { agent, ctxWindowNow, opts } = runtime;
  const arg = prompt.slice("/brief".length).trim();
  if(!formed && (arg === "" || arg === "?")) {
    const line = await runForm("/brief");

    if(line === null) return;
    if(line !== undefined) return cmdBrief(line, true);
    if(arg === "?") return void (await briefDialog());
  }
  const spec = parseBrief(arg);
  if(spec.error) return void console.log(red(`error: ${spec.error}`));

  if(spec.mode === "show") {
    const last = lastBrief(opts.root);
    if(last) last.brief = relPaths(last.brief); /* as /brief put it in place */
    if(!last) return void console.log(note("no brief yet: /brief builds one"));

    const text = `${last.brief}\n\n${dim(`${last.brief.length} chars, by ${last.by}, ${new Date(last.at).toLocaleString()}`)}`;

    mirrorPanel("/brief show", text); /* plain output does not reach the web */
    console.log(text);
    return last.brief;
  }

  if(spec.mode === "copy") {
    const last = lastBrief(opts.root);
    if(!last) return void console.log(note("no brief yet: /brief builds one"));

    const brief = relPaths(last.brief);
    copyText(`${brief}\n`, "Brief");
    return brief;
  }

  /* /brief save [FILE]: the last brief to a file (FILE relative to the working directory, else <YYYY-MM-DD-HHMMSS>-brief.txt there) */
  if(spec.mode === "save") {
    const last = lastBrief(opts.root);
    if(!last) return void console.log(note("no brief yet: /brief builds one"));
    last.brief = relPaths(last.brief);

    const given = spec.file ? expandHome(unquote(spec.file)) : "";
    const ts = new Date().toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "");
    const path = given ? (given.startsWith("/") ? given : `${getcwd()[0]}/${given}`) : `${getcwd()[0]}/${ts}-brief.txt`;
    const f = fopen(path, "w");
    if(!f) return void console.log(red(`(cannot write ${path})`));

    f.puts(`${last.brief}\n`);
    f.close();
    console.log(`\x1b[32m✓ Brief saved to:\x1b[0m ${path} ${dim(`(${last.brief.length} chars)`)}`);
    return last.brief;
  }

  /* /brief report [N|all]: the record of the work as the brief's "Recent work" section, no model */
  if(spec.mode === "report") {
    const record = workRecord(sessionReport({ last: spec.turns }));
    if(!record) return void console.log(note("nothing to record yet"));

    const before = (lastBrief(opts.root)?.brief ?? "").replace(/\n*^## Recent work$[\s\S]*?(?=^## (?!Recent work)|$(?![\s\S]))/m, "");
    const brief = relPaths([before.trim(), `## Recent work\n\n${record}`].filter(Boolean).join("\n\n"));
    storeBrief(opts.root, brief, "the harness");
    placeBrief(brief);
    console.log(waveNote(`brief in place: ${brief.length} chars, with the recent work; /brief show prints it`));
    return brief;
  }

  /* /brief from FILE [CHARS]: only the doc files FILE names (and those name), no tree, no source */
  const fromFile = spec.mode === "from" ? expandHome(unquote(spec.file)) : null;
  const chars = spec.chars ?? briefSize(ctxWindowNow ?? opts.numCtx);
  const fault = spec.model ? summaryTarget(spec.model, opts).fault : "";
  if(fault) return void console.log(red(`error: ${fault}`));
  if(spec.model) spec.refresh = true; /* a cached brief is another model's */
  const other = spec.model ? await summaryClient(spec.model, opts) : null;
  const model = other?.model ?? opts.handoffModel ?? HANDOFF_MODEL;
  const how = fromFile ? `from the files named in ${relPaths(fromFile)}, condensed` : spec.mode === "condense" ? "condensed" : spec.mode === "recon" ? "from gathered facts" : "explored";
  console.log(waveNote(`brief: ${chars} chars for ${opts.model}${spec.chars ? "" : ` (a ${fmtNum(ctxWindowNow ?? opts.numCtx)}-token window)`}, ${how} by ${model} ...`));

  let cancelled = false;
  agent.abortRef.current = () => {
    cancelled = true;
    stopBrief?.();
    return true;
  };
  let stopBrief = null;
  let briefError = null;

  let r;
  let steps = null;
  try {
    const client = other?.client ?? undefined; /* none: the builders make a local one */
    steps = stepLog(relPaths(`brief ${arg}`.trim()));
    const watch = {
      show: relPaths,
      onError: e => (briefError = e),
      onProgress: l => steps.add(capBrief(relPaths(l))),
      onStep: ev => steps.onStep(ev.text ? { ...ev, text: relPaths(capBrief(ev.text)) } : ev),
      register: stop => (stopBrief = stop),
      onClient: c => watchNet(traceChat(c, localTrace("brief")), "brief"),
    };
    if(fromFile) {
      const x = await briefFrom(fromFile, { size: chars, model, host: opts.host, port: opts.port, cwd: opts.root, client, ...watch });
      if(x?.missing.length) console.log(note(`not found or not a doc: ${relPaths(x.missing.slice(0, 8).join(", "))}${x.missing.length > 8 ? ` (+${x.missing.length - 8})` : ""}`));
      if(x && !x.brief) return void console.log(note(`${relPaths(fromFile)} names no readable doc files`));
      if(x) {
        r = { brief: x.brief, files: x.files, by: model };
      }
    }
    else r = await runBrief(opts.root, spec, { size: chars, model, host: opts.host, port: opts.port, cancelled: () => cancelled, client, ...watch });
  } finally {
    steps?.close();
    agent.abortRef.current = null;
    other?.client?.destroy?.();
  }

  if(cancelled) return void console.log(waveNote("brief cancelled"));
  if(!r) {
    /* the cause, as the client raised it: "timed out after 4m" means the server was stuck or looping */
    const why = briefError
      ? String(briefError.message ?? briefError)
          .split("\n")[0]
          .slice(0, 160)
      : [...net.records].reverse().find(x => x.label === "brief" && x.meta.error)?.meta.error;
    return void console.log(red(`error: ${model} failed${why ? `: ${why}` : ""} ${other?.client ? "" : " (ollama running? the model installed? another session using it?)"}`));
  }

  r.brief = relPaths(r.brief); /* safety net: paths inside the documents' own text */
  /* for /brief show and save; condense has stored its own, with a signature */
  if(r.how !== "condense") storeBrief(opts.root, r.brief, r.how === "container" ? "the harness" : model);
  placeBrief(r.brief);
  console.log(
    waveNote(
      `brief in place: ${r.brief.length} chars${r.how === "container" ? " (a list of repositories)" : r.how === "explore" ? ` from ${r.files} files read in ${r.rounds} rounds, ~${fmtNum(r.tokens)} tokens` : ` from ${r.files} ${r.how === "recon" ? "file heads" : "documents"}`}${r.cached ? " (cached)" : ""}; /brief show prints it, /brief CHARS sets the size`,
    ),
  );
  return r.brief;
}

/* `brief` replaces the automatic scan or the brief before it, else it
 * becomes base messages; the session is saved.
 */
function placeBrief(brief) {
  const { agent, saveSession } = runtime;
  const content = `(project brief, compiled on request)\n\n${brief}`;
  const at = agent.messages.findIndex((m, i) => i < agent.baseMessageCount && isUser(m) && /^\((automatic project scan|project brief)/.test(m.content ?? ""));

  if(at >= 0) agent.messages[at] = { ...agent.messages[at], content };
  else {
    agent.conversation.addBase(userMessage(content), assistantMessage("Got it - I have the project brief above."));
  }

  saveSession();
}

/* /bounded - bounded task guard.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdBounded(prompt, client) {
  const { opts, statsRef } = runtime;
  const arg = prompt.slice("/bounded".length).trim();
  const profileBounded = !!profileFor(statsRef?.last()?.routedVia ?? client?.model ?? opts.model)?.bounded;
  
  if(!arg) {
    opts.bounded = !(opts.bounded ?? profileBounded);
  } else if(arg === "on") {
    opts.bounded = true;
  } else if(arg === "off") {
    opts.bounded = false;
  } else if(arg === "auto") {
    opts.bounded = undefined;
  } else {
    return void console.log(usageOf("/bounded"));
  }
  const on = opts.bounded ?? profileBounded;
  console.log(note(`bounded: ${on ? "on" : "off"} (${opts.bounded === undefined ? "auto/profile" : "manual"})`));
  return;
}

/* /delegate - sub-agent delegation.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdDelegate(prompt) {
  const { agent, delegateCache, delegateNotesOn, lastDelegate, opts } = runtime;
  const [verb = "", ...rest] = prompt.slice("/delegate".length).trim().split(/\s+/).filter(Boolean);
  /* `ollama/MODEL` is a model of the local Ollama server whatever the primary's provider is: keyed `ollama:MODEL` */
  const key = id => (/^ollama\//.test(id) ? `ollama:${plainModel(id)}` : providerPrefix((id = plainModel(id))) ? id : delegateKey(opts, id));
  const plain = id => id.replace(/^[a-z]+:/, "");
  /* what Ollama has and what the gateway lists, to tell where a name runs */
  const where = () => ({ local: ollamaModels() ?? [], gateway: runtime.gatewayRef?.modelsCached().map(m => m.id) ?? [] });
  /* a bare name only Ollama has is keyed as its model */
  const resolved = name => (opts.provider === "openai" && shownDelegate(key(name), where()).startsWith("ollama/") ? `ollama:${plain(key(name))}` : key(name));
  const refreshPrompt = () => {
    if(isDefaultSystem(agent.messages[0], opts.root)) agent.messages[0].content = formatSystemPrompt(opts.root) + systemNotes(opts.root, opts.model);
    else if(isSystem(agent.messages[0])) agent.messages[0].content = withDelegateNote(agent.messages[0].content, opts.model);
  };

  if(verb === "on" || verb === "off") {
    delegates.enabled = verb === "on";
    refreshPrompt();
    return void console.log(waveNote(`delegation ${verb}${verb === "on" ? "" : ": the model is no longer told it may delegate, spawn_agent still works"}`));
  }

  if(verb === "add") {
    /* a chat="TITLE" has spaces */
    const { model, chat, kinds, error } = parseAdd(words(prompt.slice("/delegate".length)).slice(1));

    if(error) return void console.log(`usage: /delegate add MODEL [chat=URL|"TITLE"|new] [${KINDS.join("|")} ...]  (${error})`);
    delegates.add(resolved(model), kinds, chat);
    delegateCache.at = 0;
    refreshPrompt();
    return void console.log(waveNote(`${model} is a delegate${kinds.length ? ` for ${kinds.join(", ")}` : ""}${chat ? ` in chat ${chat}` : ""}`));
  }

  if(verb === "remove" || verb === "ban" || verb === "unban") {
    if(!rest[0]) return void console.log(`usage: /delegate ${verb} MODEL`);
    if(verb === "remove") delegates.remove(key(rest[0]));
    else delegates.ban(key(rest[0]), verb === "ban");
    delegateCache.at = 0;
    refreshPrompt();
    return void console.log(
      waveNote(`${rest[0]} ${verb === "remove" ? "removed from the delegates set by hand" : verb === "ban" ? "will not get delegated work" : "may get delegated work again"}`),
    );
  }

  if(verb === "pin") {
    if(!KINDS.includes(rest[0])) return void console.log(`usage: /delegate pin ${KINDS.join("|")} [MODEL]  (no MODEL unpins)`);
    delegates.pin(rest[0], rest[1] ? resolved(rest[1]) : null);
    return void console.log(waveNote(rest[1] ? `${rest[1]} leads for ${rest[0]}` : `${rest[0]} is chosen by memory again`));
  }

  if(verb === "good" || verb === "bad") {
    const target = rest[0] ? { id: key(rest[0]), kind: rest[1] && KINDS.includes(rest[1]) ? rest[1] : (lastDelegate?.kind ?? "other") } : lastDelegate;
    if(!target) return void console.log(red("error: no delegated run yet (or name a model: /delegate good MODEL [KIND])"));
    delegates.vote(target.id, target.kind, verb === "good" ? 1 : -1);
    return void console.log(waveNote(`noted: ${plain(target.id)} did ${verb} work for ${target.kind}`));
  }

  if(verb === "forget") {
    delegates.forget();
    return void console.log(waveNote("the memory of delegated runs is cleared (set-by-hand delegates stay)"));
  }

  /* the local Ollama models, whatever the provider, with their part in the delegation */
  if(verb === "models") {
    const local = ollamaModels();
    if(!local?.length) return void console.log(note("no local Ollama model (ollama list shows none, or ollama is not installed)"));

    const have = where();
    const state = name => {
      const mine = k => shownDelegate(k, have) === `ollama/${name}`;
      const pinned = KINDS.filter(kind => delegates.data.pinned[kind] && mine(delegates.data.pinned[kind]));
      return [delegates.data.added.some(mine) ? "added" : "", pinned.length ? `pinned: ${pinned.join(", ")}` : "", delegates.data.banned.some(mine) ? "banned" : ""].filter(Boolean).join("; ");
    };
    return void console.log([waveNote("local Ollama models"), ...local.map(n => `  ${`ollama/${n}`.padEnd(34)}${dim(state(n))}`), "", dim("/delegate add ollama/NAME [KIND..] makes one a delegate")].join("\n"));
  }

  if(verb) return void console.log(usageOf("/delegate"));

  const cands = await delegateCandidates(opts);
  const seen = where();
  const shown = id => (id.startsWith("peer:") ? plain(id) : shownDelegate(id, seen));
  const lines = [waveNote(`delegation  ${delegates.enabled ? (delegateNotesOn ? "on, the model is told it may delegate" : "on, but off for this provider or mode") : "off"}`)];

  for(const kind of KINDS) {
    /* one entry per shown name: a local model may be stored under two keys, its record under either */
    const byName = new Map();
    for(const r of delegates.rank(kind, cands.map(id => delegateKey(opts, id)))) {
      const e = byName.get(shown(r.id));
      if(!e) byName.set(shown(r.id), { ...r });
      else if(!e.tried && r.tried) Object.assign(e, { tried: true, ok: r.ok, fail: r.fail });
    }
    const ranked = [...byName].slice(0, 3);
    lines.push(
      `  ${dim(kind.padEnd(11))}${ranked.length ? ranked.map(([name, r]) => `${name}${r.pinned ? " (pinned)" : ""}${r.tried ? ` ${r.ok}/${r.ok + r.fail}` : ""}`).join(", ") : "(no candidate: the primary model does it itself)"}`,
    );
  }

  const peerList = findPeers({ root: opts.root, selfPid: getpid(), all: true });
  lines.push(
    `  ${dim("workers".padEnd(11))}${peerList.length ? peerList.map(p => `${p.name} (${p.provider}/${p.model}${p.worker ? "" : ", not a worker: no /reset"})`).join(", ") : `(none on this project: phalanx --worker --provider gemini --root ${opts.root})`}`,
  );

  const chats = Object.entries(delegates.data.chats ?? {});
  if(chats.length) lines.push("", dim("web chats:"), ...chats.map(([id, chat]) => `  ${id}  ${chat}`));

  const mem = memoryLines(delegates, fmtMs);
  if(mem.length) lines.push("", dim("memory:"), ...mem.map(l => `  ${l}`));
  if(delegates.data.banned.length) lines.push("", `${dim("banned")}  ${delegates.data.banned.map(plain).join(", ")}`);
  lines.push(
    "",
    dim(
      `first the ones pinned or added by hand, then what the ${opts.provider === "openai" ? "gateway" : "Ollama host"} offers: reliable, fast, tool-capable, not the strongest (three shown per kind). /delegate models lists the local Ollama models, /delegate add MODEL adds one. File: ${configDir()}/delegates.json`,
    ),
  );
  return void console.log(lines.join("\n"));
}

/* /agents - the sub-agents started with spawn_agent background.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdAgents(prompt) {
  const [verb = "list", arg] = prompt.slice("/agents".length).trim().split(/\s+/).filter(Boolean);
  const rows = bgAgents.list();

  if(verb === "show") {
    const r = arg && bgAgents.get(arg);
    if(!r) return void console.log(arg ? red(`error: no sub-agent ${arg}`) : "usage: /agents show ID");
    return void console.log(
      `${r.id}  ${r.kind}  ${r.state === "running" ? "running" : r.ok ? "done" : "failed"}  ${(r.ms / 1000).toFixed(0)} s\n${dim("task")}  ${r.task}\n${r.state === "running" ? dim("no result yet") : r.text}`,
    );
  }

  const states = { running: r => r.state === "running", done: r => r.state !== "running" && r.ok, failed: r => r.state !== "running" && !r.ok };
  const pick = verb === "list" ? states[arg] : null;
  if(verb !== "list" || (arg && !pick)) return void console.log(usageOf("/agents"));

  const shown = pick ? rows.filter(pick) : rows;
  if(!shown.length) return void console.log(note(rows.length ? `no ${arg} sub-agents` : "no background sub-agents (spawn_agent with background: true starts one)"));

  return void console.log(
    formatTable([
      ["id", "kind", "state", "s", "task"],
      ...shown.map(r => [r.id, r.kind, r.state === "running" ? "running" : r.ok ? "done" : "failed", String((r.ms / 1000).toFixed(0)), r.task.slice(0, 60)]),
    ]),
  );
}

/* /each - run <task> once per output line of <cmd>.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdEach(prompt) {
  const { agent, opts, saveSession } = runtime;
  const [listCmd, task] = prompt.slice("/each ".length).split(/\s+::\s+/);
  if(!listCmd || !task) return void console.log("usage: /each <command that prints one item per line> :: <task, with {} where the item goes>");

  const { output, status } = await runCommand(listCmd, { cwd: opts.root });
  const items = output
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);
  if(status !== 0 || !items.length) return void console.log(`(no items: exit ${status})\n${output}`);

  const summary = await forEach(items, task);
  agent.messages.push(userMessage(`(ran /each over ${items.length} items: ${task})`), assistantMessage(summary));
  saveSession();
  return;
}

/* last /js result, plain text: what `/js copy` and `/js view` use */
let lastJsOutput = "";

const JS_LINE_MAX = 190;
const JS_PAGER_MIN = 4000;

/* one ANSI-free line of at most ~190 chars: `{a:1,b:[2,3]}` stays as is */
function compactJs(text) {
  const line = text.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").replace(/\s+/g, " ").trim();
  return line.length > JS_LINE_MAX ? `${line.slice(0, JS_LINE_MAX - 1)}…` : line;
}

/* runs the expression and returns what the REPL would print for it. The REPL writes results with ttyWrite,
   past stdout, so its two printers are replaced meanwhile; a few microtask turns let a settled promise print
   too, no timers so a streaming turn cannot interleave */
async function evalCaptured(repl, expr) {
  const puts = stdout.puts;
  let text = "";

  stdout.puts = s => ((text += s), true);
  repl.printEvalResult = result => {
    if(result !== undefined) {
      Object.defineProperty(globalThis, "$" + ++repl.resultCount, { value: result, writable: true, configurable: true });
      text += `${inspect(result, { ...repl.inspectOptions, colors: false })}\n`;
    }
    repl._ = repl.lastResult = result;
    repl.handleCmdEnd();
  };
  repl.printEvalError = error => {
    text += `${error instanceof Error ? `${error.name}: ${error.message}` : inspect(error, { colors: false })}\n`;
    repl.lastError = error;
    repl.handleCmdEnd();
  };
  runtime.capturing = true;
  try {
    repl.evalAndPrintStart(expr);
    for(let i = 0; i < 8; i++) await Promise.resolve();
  } catch(e) {
    text += `${e?.message ?? e}\n`;
  } finally {
    delete repl.printEvalResult;
    delete repl.printEvalError;
    stdout.puts = puts;
    runtime.capturing = false;
  }
  return text.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").replace(/\n+$/, "");
}

/* /js - evaluate JavaScript in the REPL; never waits for a running turn.
 *
 *   /js EXPR         one-line result (about 190 chars)
 *   /js view [EXPR]  full result in the pager (-v, --view); no EXPR = last
 *   /js copy [EXPR]  full result to the clipboard; no EXPR = last
 *
 *   string  prompt  the line the user typed
 */
export async function cmdJs(prompt) {
  const { repl } = runtime;
  let arg = prompt.replace(/^\/js\s*/, "").trim();
  const m = /^(--view|-v|view|copy)(?:\s+|$)/.exec(arg);
  const mode = m ? (m[1] === "copy" ? "copy" : "view") : "";

  if(m) arg = arg.slice(m[0].length).trim();
  if(arg) lastJsOutput = await evalCaptured(repl, arg);
  else if(!mode) return void console.log(dim("usage: /js EXPR | /js view [EXPR] | /js copy [EXPR]"));
  if(!lastJsOutput) return void console.log(dim("(no /js output yet)"));

  if(mode === "copy") return void copyText(lastJsOutput, "/js output");

  const multi = lastJsOutput.length > JS_LINE_MAX || lastJsOutput.includes("\n");

  if(!runtime.remote && (mode === "view" || lastJsOutput.length > JS_PAGER_MIN)) return void repl.openPager("/js", lastJsOutput);
  if(runtime.remote) return void console.log(lastJsOutput);
  console.log(compactJs(lastJsOutput) + (multi ? dim("  (/js view, /js copy)") : ""));
}

/* /run - run a shell command yourself, right now.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdRun(prompt) {
  const { opts } = runtime;
  const cmd = prompt.slice("/run ".length).trim();
  if(!cmd) return;

  const { output, status, timedOut } = await runCommand(cmd, { cwd: opts.root });
  console.log(note(`exit ${status}${timedOut ? ", timed out" : ""}`));
  console.log(output || "(no output)");
  return;
}
