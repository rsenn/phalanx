import { popen } from 'std';
import { stat } from 'os';
import { PrintError } from '../tui/chat-repl.js';
import { saveLinkedImages } from '../commands/image.js';
import { runCommand } from '../run-command.js';
import { repairTurn, rollbackTurn } from '../failover/turn-repair.js';
import { note } from '../look.js';
import { attachFiles } from '../project/file-refs.js';
import { applyFileBlocks } from '../project/file-blocks.js';
import { directEdit } from './direct-edit.js';
import { withReportRequest } from './report-request.js';
import { modalityOf, loadModalities } from '../gateway/modalities.js';
import { TOOLS } from './tool-requests.js';
import { writeCount } from './file-edit.js';
import { looksLikeBindingPrompt, bindingContext } from '../project/binding-context.js';
import { PLAN_NOTE, WRITE_TOOLS } from './modes.js';
import { repeatsChange } from './edit-check.js';
import { limitsFor } from './limits.js';
import { finishedTask, taskFileOf, continueStatus, isBareContinue, scratchFiles } from './loop-control.js';
import { namedFiles, namedSlices } from './attach-files.js';
import { dim } from '../ansi.js';
import { runtime } from '../session/runtime.js';
import { beginTask } from '../session/task.js';
import { askUser, forEach } from './approvals.js';
import { runToolLoop } from './tool-loop.js';
import { bgShells } from './state.js';
import { deliverShellEvents } from './shell-events.js';
import { chatRound } from './chat-round.js';
import { requestWindow } from '../gateway/state.js';
import { refreshGit } from '../session/state.js';
import { pinRestore } from '../failover/pin.js';
import { updateCtxWindow } from '../commands/gateway.js';
import { assistantMessage, isToolResult, userMessage } from '../data/message.js';

/* the newest commit that names `task`, `abc1234 subject`; '' without one */
const taskCommit = (root, task) => {
  if(!task || /['\n]/.test(task + root)) return "";
  const f = popen(`git -C '${root}' log -1 --format='%h %s' --fixed-strings --grep='${task.slice(task.lastIndexOf("/") + 1)}' 2>/dev/null`, "r");
  const line = f?.readAsString().trim() ?? "";
  f?.close();
  return line;
};

export async function runShellTurn(prompt, client) {
  const { agent, confirmRun, opts, saveSession } = runtime;
  const cmd = prompt.slice(1).trim();
  if(!cmd) return;

  const { output, status, timedOut } = await runCommand(cmd, { cwd: opts.root });
  console.log(note(`exit ${status}${timedOut ? ", timed out" : ""}`));
  console.log(output || "(no output)");

  /* Send the output to the model as a tool result, explicitly telling it
     which command was run and that its output (stdout+stderr, merged)
     now follows, so it can react to it. */
  const turnMsg = userMessage(prompt, { typed: true });
  agent.messages.push(turnMsg);
  agent.messages.push({
    role: "tool",
    name: "run_command",
    toolCallId: "!-user",
    content: `The user ran the shell command: ${cmd}\nIts output (stdout and stderr merged) follows:\n\n${output || "(no output)"}`,
  });
  agent.log.toolResults(`$ ${cmd}\n${output || "(no output)"}`);

  /* The command output is now in the conversation as a tool result, so
     run a model round right away and let it react to it. */
  let reply, reasoning;
  try {
    reply = await runToolLoop(client, agent.messages, opts, agent.log, confirmRun, askUser, agent.abortRef, forEach);
  } catch(e) {
    PrintError(e);
    /* the command ran and its output was shown: it stays in the conversation, only the failed reaction goes */
    repairTurn(agent.messages, turnMsg, { sideEffects: true, reason: e.message });
    saveSession();
    return;
  }
  saveSession();
  return;
}

export async function runPromptTurn(prompt, client) {
  const { agent, attachStore, confirmRun, ctxWindowNow, opts, saveSession, split } = runtime;

  /* the user chose this model by name and failover moved the last turn off it: this turn asks it again, unless it is blocked */
  const pinned = pinRestore(opts);
  if(pinned && !runtime.availability?.byModel.get(pinned)?.blocked) {
    opts.model = client.model = pinned;
    runtime.repl?.setPromptName?.(pinned);
    runtime.control?.update({ model: pinned });
    await updateCtxWindow?.();
    console.log(note(`model: back on ${pinned} (the pinned model; failover had moved the last turn)`));
  }
  if(opts.failsafe) {
    agent.log.prompt(prompt, []);

    const turnMsg = userMessage(prompt, { typed: true });
    agent.messages.push(turnMsg);

    let reply, reasoning;
    try {
      ({ content: reply, reasoning } = await chatRound(client, agent.messages, opts, agent.abortRef));
    } catch(e) {
      PrintError(e);
      rollbackTurn(agent.messages, turnMsg); // don't leave a dangling/partial turn behind
      return;
    }

    agent.messages.push(assistantMessage(reply, { ...(reasoning ? { reasoning } : {}) }));
    agent.log.reply(reply, client.model);
    saveSession();
    return;
  }

  const effectivePrompt = prompt;

  const inRoot = p => (p.startsWith("/") ? p : `${opts.root}/${p}`);
  const finished = finishedTask(effectivePrompt, p => !!stat(inRoot(p))[0]);
  if(finished) {
    console.log(note(`not started: ${finished} is done already, it was renamed to ${finished}.done (rename it back to run it again)`, "warn"));
    return;
  }
  const named = taskCommit(opts.root, taskFileOf(effectivePrompt));
  if(named) console.log(note(`a commit names this task file already: ${named}`, "warn"));

  beginTask(effectivePrompt);

  const { text: withFiles, attached, fingerprints } = opts.noAttach ? { text: effectivePrompt, attached: [], fingerprints: [] } : attachFiles(effectivePrompt, opts.root, agent.fileExchange, ctxWindowNow ?? opts.numCtx, agent.messages);
  agent.log.prompt(effectivePrompt, attached);

  let finalText = withFiles;
  if(looksLikeBindingPrompt(effectivePrompt)) {
    const { text: bindingText, attached: bindingAttached } = bindingContext(opts.root);
    if(bindingText) {
      console.log(note(`attached binding reference: ${bindingAttached.join(", ")}`, "attach"));
      finalText = `${finalText}\n\n${bindingText}`;
    }
  }

  /* a route with a day limit: the files the prompt names go in whole, the model needs no read rounds for them */
  if(requestWindow()) {
    const lim = limitsFor(opts);
    /* a tool-calling model can read the files itself, so the zero-byte override attaches nothing; a model without tools gets the full caps */
    const mCache = loadModalities();
    const currentModelId = client.model || opts.model;
    const canCallTools = modalityOf(mCache, currentModelId, 'tool') !== false;
    const att = namedFiles(effectivePrompt, opts.root, canCallTools ? { fileBytes: 0, totalBytes: 0, files: lim("attachFiles") } : { fileBytes: lim("attachFileBytes"), totalBytes: lim("attachTotalBytes"), files: lim("attachFiles") });
    if(att.files.length) {
      finalText += att.block;
      console.log(note(`attached whole, the route has a day limit: ${att.files.map(f => f.path).join(", ")}${att.skipped.length ? ` (too big: ${att.skipped.join(", ")})` : ""}`, "attach"));
    }
  }

  const slices = namedSlices(effectivePrompt, opts.root);
  if(slices.slices.length) {
    finalText += slices.block;
    console.log(note(`attached the named line ranges: ${slices.slices.map(s => `${s.path}:${s.start}-${s.end}`).join(", ")}`, "attach"));
  }

  /* a small model told only "every function" tends to narrate a plan or
     start doing them one by one in a single context - say how to do it */
  if(opts.mode === "plan") finalText += PLAN_NOTE;
  /* only for a change that repeats: a request to look, gather or explain "all of them" is not a batch edit */
  const repeatsJob = opts.mode !== "plan" && repeatsChange(effectivePrompt);
  if(repeatsJob) console.log(note("added to the prompt: use for_each for a repeated job"));
  if(repeatsJob)
    finalText +=
      "\n\n(This job repeats over many things: list ALL of the items the request names (e.g. every function declared in the header - not only the files attached above) and call for_each once - do not do them yourself one by one, and do not just describe a plan.)";

  /* a bare `continue` after earlier tool work: a status line and a short round budget, not the whole loop again */
  const status = isBareContinue(effectivePrompt) ? continueStatus(agent.messages, WRITE_TOOLS) : "";
  if(status) {
    finalText += `\n\n${status}`;
    console.log(note(`continue: at most ${limitsFor(opts)("continueRounds")} rounds, status of the earlier work added`));
  }

  finalText = withReportRequest(finalText, opts, "main"); // /report ask

  const turnMsg = userMessage(finalText, { request: effectivePrompt, attachedFiles: fingerprints });
  const attachments = attachStore.take(effectivePrompt);
  if(attachments.length) {
    turnMsg.attachments = attachments;
    const cache = loadModalities();
    for(const kind of new Set(attachments.map(a => a.kind)))
      if(modalityOf(cache, opts.model, kind) === false) console.log(note(`${opts.model} is not known to take ${kind} input; sent anyway`, "warn"));
  }
  deliverShellEvents(agent.messages, bgShells); // background shells that ended since the last turn, before this prompt
  agent.messages.push(turnMsg);

  let reply;
  const writesBefore = writeCount;
  try {
    const direct = directEdit(
      effectivePrompt,
      opts,
      TOOLS.map(t => t.name),
    );
    if(direct && !opts.quiet) console.log(note(`direct edit task: ${direct.tools.length} tools, at most ${direct.opts.maxRounds} rounds`));
    reply = await runToolLoop(
      client,
      agent.messages,
      direct?.opts ?? (status ? { ...opts, maxRounds: Math.min(opts.maxRounds, limitsFor(opts)("continueRounds")) } : opts),
      agent.log,
      confirmRun,
      askUser,
      agent.abortRef,
      forEach,
    );
  } catch(e) {
    /* read now: the stop happens during the turn, after the names above were taken */
    if(e.stopped || runtime.stopRequested) console.log(note(`stopped (${runtime.stopKeys}): the loop was interrupted`, "warn"));
    else PrintError(e);
    /* a turn that changed files or ran commands keeps its finished rounds (the model must know), anything else goes whole */
    const ran = agent.messages.slice(Math.max(0, agent.messages.indexOf(turnMsg))).some(m => isToolResult(m) && m.name === "run_command");
    const how = repairTurn(agent.messages, turnMsg, { sideEffects: writeCount > writesBefore || ran, reason: e.message });
    if(how === "kept") console.log(dim("the finished tool rounds of this turn stay in the conversation"));
    /* the line may run again (/model while busy sends it to the new model): its [Image #N] labels need their data */
    attachStore.restore(attachments);
    saveSession(); // the file holds what the rounds saved: bring it to what was kept
    return;
  }

  const written = await applyFileBlocks(reply, opts.root, agent.sentFiles, agent.fileExchange);
  agent.log.modified(written);
  await saveLinkedImages(reply, client);
  const scratch = scratchFiles(agent.messages.slice(Math.max(0, agent.messages.indexOf(turnMsg))));
  if(scratch.length) console.log(note(`scratch file${scratch.length === 1 ? "" : "s"} left in the project root: ${scratch.join(", ")} (delete ${scratch.length === 1 ? "it" : "them"} unless wanted)`, "warn"));
  saveSession();
  if(split.mode === "git") await refreshGit();
  return true; // the turn ran to its end
}
