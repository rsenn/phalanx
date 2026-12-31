/**
 * Drives the tool-calling loop (see SYSTEM_PROMPT/TOOLS): runs one
 * chat round with TOOLS (lib/agent/tool-requests.js) offered, and if the reply
 * asks for one or more tool calls, executes each one (executeTool()) and
 * feeds its result back as a `tool`-role message, then repeats - up to
 * MAX_TOOL_ROUNDS - until a reply with no tool calls (or the round cap) is
 * reached. On the capping round, `toolChoice:
 * 'none'` is passed (a local Ollama gets no `tools`), forcing a real text answer rather than silently
 * dropping a request the model still wanted to make. `messages` is mutated
 * in place (a user turn, then one assistant turn - and any `tool` turns -
 * per round); callers that want to roll back an aborted turn should
 * snapshot `messages.length` before calling this.
 *
 * @returns {Promise<string>} the final reply shown to the user
 */

import { noTools } from '../gateway/selector.js';
import { stampMessages } from '../session/message-id.js';
import { realpath } from 'quickjs:os';
import { toolMode, gradeOf, grades, emulatedMessages, chatMessages } from './tool-mode.js';
import { deliverBackground } from './background-agents.js';
import { loadFile } from 'std';
import { harnessAvailable } from './shell-ast.js';
import { elideToBudget, isStub, wholeReadBytes } from './context-trim.js';
import { agentConsole, agentLines } from '../agent-colors.js';
import { toView } from '../tui/views.js';
import { TOOLS, unboundedTools, executeTool, withDoneTool } from './tool-requests.js';
import { capLines } from './command-output.js';
import { writeCount, writeProblem } from './file-edit.js';
import { fileMode } from '../match.js';
import { buildId } from '../build-id.js';
import { createTurnFacts, markGuards, turnRow, turnCard } from './turn-record.js';
import { CHECK_NUDGE, createCheckState } from './check-state.js';
import { shellIsShish } from '../run-command.js';
import { critiqueRow } from './critique.js';
import { appendCritique, logTurn } from '../session/persist.js';
import { extractTextToolCalls, stripCallTags, unwrapArgs } from '../clients/text-tool-calls.js';
import { CALL_MARK } from '../reply-trim.js';
import { fmtNum, fmtMs } from '../session/usage-stats.js';
import { toolAllowed, needsApproval, describeWrite, WRITE_TOOLS } from './modes.js';
import { editRejection, NUDGE } from './edit-check.js';
import { withRecovery } from './edit-recovery.js';
import { profileFor, toolLimits } from './model-profiles.js';
import { hits, limitsFor, layersOf, limitSource } from './limits.js';
import { FEW_TURNS, READ_ONLY, WITHDRAWN_NOTE, callSig, createBoundedInterceptor, createCoverage, createProgress, createReadStreak, taskFileOf, createStopGate, isFuzzyRepeatCall, stopGateRetryText, announcedAction, REPORT_ONLY, unfinishedJob, jobNudge, ANNOUNCED_NUDGE, shouldNudge, claimsDone, DONE_NUDGE, stopGateText, stopLine, wantsChange, isTaskFile, taskFileBudget, taskFileSpent } from './loop-control.js';
import { allow, overBudget, spend } from './task-budget.js';
import { classifyRound, extendNote, isLoopWaste, isReadLimitRefusal, shouldExtendBudget } from './loop-budget.js';
import { emit } from '../events.js';
import { freshTokens, makeWatch } from './watch.js';
import { isEmptyReply, describeEmpty, emptyNudge, EMPTY_NUDGE_START, BROKEN_CALL_ASKS, BROKEN_CALL_NOTE, BROKEN_CALL_NUDGE } from '../clients/empty-reply.js';
import { KINDS } from './delegates.js';
import { relPaths } from '../rel-path.js';
import { colorArgs, colorContent, colorResult } from '../tui/rawcolor.js';
import { note, numberedDiff, toolLine, toolCallLine, toolResult } from '../look.js';
import { toolThrew } from "./tool-exception.js";
import { stripAnsi } from 'terminal';
import { piped, dim } from '../ansi.js';
import { ERROR, SHELL_VAR } from '../palette.js';
import { runtime } from '../session/runtime.js';
import { ui } from '../session/ui-state.js';
import { NEVER_CACHED, bgAgents, bgShells, changes, checkStop, delegateLocks, spentTokens, stoppedAgents, underRoot } from './state.js';
import { chatRound } from './chat-round.js';
import { deliverShellEvents } from './shell-events.js';
import { compactHook } from '../failover/compact-hook.js';
import { inKind, keepPanel } from '../session/state.js';
import { toolCard } from '../tui/tool-card.js';
import { livePanel, setPhase, showPanel, startSpinner } from '../tui/session-ui.js';
import { requestWindow } from '../gateway/state.js';
import { restartHook } from '../session/restart.js';
import { spawnAgent } from './spawn-agent.js';
import { touchesHarness } from '../session/harness.js';

/*
 * Runs the tool loop of one turn (or one sub-agent) and records its outcome in turns.jsonl (lib/agent/turn-record.js):
 * the loop below sets a few facts where it decides something, everything else is read from the messages and usage records.
 */
const lastTurnEnd = new Map(); /* session -> when its previous loop ended, for `sinceLastMs` */

/* models the gateway refused `tools` for this run; modeFor() asks them with the text protocol */
const toolless = new Set();
const noted = new Set(); /* models whose emulated mode was announced */
/* asks after a reply with no text and no call, before the turn gives up */
const EMPTY_ASKS = 2;

const NEEDS_TOOLS = /needs tool calling|does not support tool|tool use is not supported|tools? (is|are) not supported/i;

/* native, emulated or none for the next round of `client` (doc/05_TOOL-MODES.md) */
function modeFor(client, opts) {
  const { exploration } = runtime;
  const model = client.model;
  return toolMode(opts.tools, gradeOf(grades(), model, { toolsFalse: toolless.has(model) || exploration?.get?.(model)?.toolOk === false }));
}

export async function runToolLoop(client, messages, opts, log, confirmRun, askUser, abortRef, forEach) {
  const { statsRef, usageSession } = runtime;
  const facts = createTurnFacts();
  /* the main loop owns the check state; a sub-agent or for_each item feeds the same one */
  const main = !opts.agentId && opts.item === undefined;
  if(main) runtime.checkState ??= createCheckState({ pipefail: shellIsShish() });
  if(main && runtime.repl) runtime.repl.abortSource = null;
  facts.editsFrom = runtime.checkState?.edits() ?? 0;
  const shellFrom = runtime.checkState?.snapshot().shellEdits ?? 0;
  const startAt = Date.now();
  const from = messages.length;
  const recFrom = statsRef?.records.length ?? 0;
  const writesFrom = writeCount;
  const request = messages.findLast(m => m.request)?.request ?? "";
  const sinceLastMs = !opts.agentId && lastTurnEnd.has(usageSession) ? startAt - lastTurnEnd.get(usageSession) : undefined;
  let result, error;

  try {
    return (result = await loopBody(client, messages, opts, log, confirmRun, askUser, abortRef, forEach, facts));
  } catch(e) {
    error = e;
    throw e;
  } finally {
    try {
      const records = opts.agentId ? [] : (statsRef?.records.slice(recFrom) ?? []);
      const profile = profileFor(records.at(-1)?.routedVia ?? client.model ?? opts.model);
      const bounded = opts.agentId ? null : runtime.boundedPrompt;
      if(opts.item !== undefined) facts.item = true;
      if(main) {
        const check = runtime.checkState?.snapshot();
        facts.taskId = runtime.task?.id;
        facts.abort = runtime.stopRequested ? runtime.stopKeys : runtime.repl?.abortSource;
        facts.check = check;
        facts.shellEdits = (check?.shellEdits ?? 0) - shellFrom;
      }
      const turn = turnRow({ facts, messages, from, records, opts, result, error, startAt, writes: writeCount - writesFrom, request, profile, build: buildId(), change: wantsChange(request), sinceLastMs, promptId: bounded?.id });
      logTurn(client, usageSession, turn);
      /* the card only for a turn that itself changed or ran something */
      const card = main && !opts.quiet && (turn.editCalls || turn.shellEdits || (turn.runs && runtime.checkState?.edits() > 0)) ? turnCard({ ...turn, edits: turn.editCalls }) : "";
      if(card) console.log(note(card, turn.check.state === "passed" ? "ok" : "warn"));
      /* a bounded prompt's run (doc/19_TANDEM-TRIAD.md): one critique row, its `change` written by the supervisor's model */
      if(bounded?.spec) {
        const row = critiqueRow({ spec: bounded.spec, turn, messages, from });
        row.change = (await runtime.supervisor?.critique?.(row)) ?? "";
        appendCritique(row);
        runtime.boundedPrompt = null;
      }
      if(!opts.agentId) lastTurnEnd.set(usageSession, Date.now());
    } catch(e) {
      /* the record is a by-product: it never fails a turn */
    }
  }
}

async function loopBody(client, messages, opts, log, confirmRun, askUser, abortRef, forEach, facts) {
  const { approveSelf, approveWrite, chooseRef, confirmAst, control, ctxWindowNow, prefillHook, scratchPadDir, shellUi, split, statsRef, takeoverHook, tui } = runtime;
  /* a sub-agent's lines carry its gutter (agentConsole); this shadows the global console for the whole function, per call, so agents running at once do not mix */
  const console = agentConsole(opts.agentId);
  const callLine = text => (opts.agentId ? toView('agents', agentLines(opts.agentId, text, { tag: true })) : console.log(text));
  const tagWidth = opts.agentId ? String(opts.agentId).length + 3 : 0;

  if(noTools(opts) || modeFor(client, opts) === "none") {
    /* chat-only model: one plain round, the reply carries File: blocks */
    const result = await chatRound(client, noTools(opts) ? messages : chatMessages(messages), opts, abortRef, {});
    messages.push({ role: "assistant", content: result.content, ...(result.reasoning ? { reasoning: result.reasoning } : {}) });
    log.reply(result.content, client.model);
    return result.content;
  }

  const profileNow = () => profileFor(statsRef?.last()?.routedVia ?? client.model ?? opts.model);
  const lim = limitsFor(opts, profileNow);
  const progress = createProgress({ limit: lim("maxStale") });
  const boundedNow = () => opts.bounded ?? !!profileNow()?.bounded;
  const toolSet = boundedNow() ? TOOLS : unboundedTools(TOOLS);
  /* opts.doneTool (--done-tool): the model may end the turn with a `done` call, handled like yield_control */
  const tools = withDoneTool(forEach ? toolSet : toolSet.filter(t => t.name !== "for_each" && t.name !== "ask_user"), opts.doneTool === true).filter(
    t => !opts.omitTools?.includes(t.name) && toolAllowed(opts.mode, t.name) && (t.name !== "shell_execute_harness" || harnessAvailable()),
  );

  let nudges = 0;
  let watchTokens = 0;
  const watch = opts.watch ?? (runtime.supervisor && !opts.agentId ? makeWatch({ reviewer: runtime.supervisor, request: messages.findLast(m => m.request)?.request ?? "" }) : null);
  let jobNudges = 0;
  let checkNudges = 0;
  let emptyAsks = 0;
  let brokenAsks = 0;
  let graceUsed = 0;
  let reserveAsked = false;
  /* loop guard: calls already made this turn (name+args -> times seen) and
     how many rounds in a row consisted only of repeats */
  const seenCalls = new Map();
  /* the call before this one: grep and list_directory asking the same again, up to spelling, is a repeat too */
  let prevCall = null;
  /* cache of tool call results (sig -> { output, round }) for returning on duplicates */
  const toolCache = new Map();
  let repeatRounds = 0;
  const writesAtStart = writeCount; // this loop's own changes, not an earlier item's
  /* the family of the model that answers (a gateway route names it in routedVia) can tighten the limits, see lib/agent/model-profiles.js */
  let stopNoted = false;
  const coverage = createCoverage();
  /* circuit breaker: the same tool failing 3 times in a row ends the turn (lib/agent/loop-control.js) */
  const gate = createStopGate(lim("stopGate"));
  /* 3 read-only rounds in a row get one line telling the model to write the plan or the change */
  const main = !opts.agentId && opts.item === undefined; // not a sub-agent, not a for_each item
  /* a task-file turn (see taskFileOf): eager read withdrawal, overlap refusal, per-turn token cap */
  const taskFile = taskFileOf(messages.findLast(m => m.request)?.request);
  const streak = createReadStreak({ limit: opts.noStreak ? 0 : lim("readStreak"), withdrawReads: opts.withdrawReads === true, taskFile: !!taskFile });
  let compactNoted = false;
  let gateTripped = null;
  /* the pre-write rules of lib/agent/edit-check.js: the request of this turn, whether for_each was used, whether it was asked for */
  const request = messages.findLast(m => m.request)?.request;
  const canForEach = tools.some(t => t.name === "for_each");
  let usedForEach = false;
  let forEachNudged = false;
  let yielded = null; // { summary, next } once the model calls yield_control
  let onlyRead = true; // no call of this loop could have changed anything
  let claimNudged = false;
  /* a reply that says the work is done, in a turn that only read */
  const falseClaim = reply => {
    const last = messages.findLast(m => m.role === "user" && m.request !== undefined) ?? messages.findLast(m => m.role === "user");

    return onlyRead && writeCount === writesAtStart && opts.mode !== "plan" && claimsDone(last?.request ?? last?.content, reply);
  };
  const noteClaim = reply => {
    if(!falseClaim(reply)) return;

    const text = "warning: the reply says the work is done, but this turn only read: nothing was changed or run";
    facts.guards.doneClaim = 1;
    if(!opts.quiet) console.log(note(text, "warn"));
    emit("loop", text, "warn");
  };
  const spawnable = tools.some(t => t.name === "spawn_agent");

  let boundedInterceptor = null;
  /* the round cap follows progress unless the user fixed it (lib/agent/loop-budget.js) */
  let maxRounds = opts.maxRounds;
  const roundKinds = [];
  facts.roundKinds = roundKinds;
  facts.maxRounds = maxRounds;
  let editRounds = 0,
    editsAtExtension = 0;
  const extendable = opts.autoExtend !== false && !opts.maxRoundsExplicit;
  /* the main conversation's turn pays into its task's budget */
  const task = messages === runtime.agent?.messages ? runtime.task : null;
  /* that budget, not hardMaxRounds, ends a turn that keeps changing files */
  const roundCap = () => {
    const cap = Math.max(lim("hardMaxRounds"), maxRounds),
      open = task && (lim("taskRequests") || lim("taskTokens")) && limitSource("hardMaxRounds", layersOf(opts, profileNow())) === "default";

    return open && maxRounds >= cap && editRounds > editsAtExtension ? Infinity : cap;
  };
  if(!opts.agentId) runtime.turnRounds = roundKinds;
  for(let round = 0; ; round++) {
    markGuards(facts, messages);
    checkStop();
    if(opts.agentId && stoppedAgents.has(opts.agentId)) throw Object.assign(new Error("interrupted"), { stopped: true });
    deliverBackground(messages, spawnable, opts);
    stampMessages(messages);
    /* a takeover candidate is being assessed (considerTakeover): the running model pauses at this step */
    await takeoverHook?.hold(messages);
    const stalled = progress.stalled(lim("maxStale"));
    const wasted = isLoopWaste({ recent: roundKinds, limit: lim("wasteRounds"), bounded: boundedNow() });
    const extended = extendable && round >= maxRounds - 1 + graceUsed && !stalled && !hits(repeatRounds, lim("repeatRounds")) && !wasted ? shouldExtendBudget({ rounds: round, maxRounds, extendStep: lim("extendStep"), hardMaxRounds: roundCap(), wasteRounds: lim("wasteRounds"), recent: roundKinds, edits: editRounds }) : 0;
    if(extended) {
      maxRounds = extended;
      editsAtExtension = editRounds;
      facts.extended++;
      facts.maxRounds = maxRounds;
      if(!opts.quiet) console.log(note(extendNote(extended, roundKinds, editRounds)));
      emit("loop", extendNote(extended, roundKinds, editRounds), "info");
    }
    const final = round >= maxRounds - 1 + graceUsed || hits(repeatRounds, lim("repeatRounds")) || stalled || wasted;
    /* a final round keeps its tools until the grace rounds are used up (or opts.withdrawTools): the loop still ends */
    const withdraw = final && (opts.withdrawTools === true || graceUsed >= lim("roundGrace"));
    const stopText = stopLine({ round, maxRounds, wasted, repeatRounds, maxRepeat: lim("repeatRounds"), staleRounds: progress.staleRounds, stalled, wasteRounds: lim("wasteRounds"), withdraw, grace: lim("roundGrace"), final });
    if(stopText && !stopNoted) {
      stopNoted = true;
      facts.stopText = stopText;
      if(!opts.quiet) console.log(note(stopText));
      emit("loop", stopText, "warn");
    }
    /* the budget of the run is spent: no request goes out, not even for a `continue` (a prompt restarts maxRounds, the budget stays) */
    const spent = spentTokens(),
      ownSpent = taskFile ? taskFileSpent(taskFile, spent) : 0;
    const overRun = opts.tokenBudget > 0 && spent >= opts.tokenBudget;
    if(overRun || (taskFile && ownSpent >= taskFileBudget(taskFile, opts))) {
      const text = overRun ? `token budget reached: ${fmtNum(spent)} of ${fmtNum(opts.tokenBudget)} tokens spent in this run, stopped before the next request - /budget N raises the limit, /budget off removes it` : `task-file token cap reached: ${fmtNum(ownSpent)} of ${fmtNum(taskFileBudget(taskFile, opts))} tokens spent in this task-file run, stopped before the next request`;
      if(!opts.quiet) console.log(note(text));
      return text;
    }

    if(task && statsRef) {
      spend(task, statsRef.totals());
      const over = overBudget(task, lim);

      if(over) {
        emit("loop", over, "warn");
        const k = chooseRef && !opts.quiet ? await chooseRef(`${over} - go on?`, ["Go on", "Stop here"]) : 1;

        if(k !== 0) {
          const stopped = `${over}: stopped before the next request - /limits set taskRequests N or taskTokens N changes the budget, /limits off taskRequests removes it`;
          if(!opts.quiet) console.log(note(stopped, "warn"));
          return stopped;
        }
        allow(task);
      }
    }

    /* a route with a tight day limit (20 requests): stop and ask before the last requests are spent, never silently */
    const win = opts.requestReserve > 0 ? requestWindow() : null;
    if(win) {
      /* the gateway reports the freest key of the model (per-key limit): it counts down as that key is used, the others have more */
      const left = win.limit - win.used;

      if(left <= opts.requestReserve && !reserveAsked) {
        reserveAsked = true;
        const text = `request reserve reached: the freest key of ${win.route} has ${Math.max(0, left)} of ${win.limit} requests left today`;
        emit("quota", text, "warn");
        const k = chooseRef && !opts.agentId && !opts.quiet ? await chooseRef(`${text} - go on?`, ["Go on", "Stop here"]) : 1;
        if(k !== 0) {
          const stopped = `${text}: stopped before the next request - /budget requests N changes the reserve, /budget requests off removes it, /model switches the route`;
          if(!opts.quiet) console.log(note(stopped, "warn"));
          return stopped;
        }
      }
    }

    /* every round ends with its calls answered: a stopped, stuck or killed
       turn can be resumed and triaged up to here */
    if(messages === runtime.agent?.messages) runtime.saveSession?.();
    await compactHook?.(messages);
    const elidedReadsBefore = messages.filter(m => m.role === "tool" && m.name === "read_file" && isStub(m)).length;
    elideToBudget(messages, opts.window ?? ctxWindowNow ?? opts.numCtx, lim("contextBudget"), lim("keepResults"));
    if(messages.filter(m => m.role === "tool" && m.name === "read_file" && isStub(m)).length > elidedReadsBefore) coverage.clear();
    if(withdraw && messages.at(-1)?.content !== WITHDRAWN_NOTE) messages.push({ role: "user", content: WITHDRAWN_NOTE });
    /* a change task that only read for two hinted streaks gets no read tools until it edits or runs something (loop-control.js, createReadStreak) */
    /* the list stays as it is, a changed one is uncached: withdrawn reads are refused when called */
    const local = client.baseUrl === undefined && client.host !== undefined; /* Ollama ignores tool_choice */
    let result;
    for(;;) {
      const mode = modeFor(client, opts);
      if(mode === "emulated" && !opts.quiet && !noted.has(client.model)) {
        noted.add(client.model);
        console.log(note(`${client.model}: tools written as text (no native tool calling); failover stays on native models (/tools)`, "warn"));
      }
      try {
        result = mode === "emulated" ? await chatRound(client, emulatedMessages(messages, tools), opts, abortRef, {}) : await chatRound(client, messages, opts, abortRef, withdraw ? { toolChoice: "none", ...(local ? {} : { tools }) } : { tools });
        break;
      } catch(e) {
        /* the gateway refuses `tools` for a pinned model that has none: this model is asked without them from now on (/tools) */
        if(mode !== "native" || (opts.tools ?? "auto") !== "auto" || !NEEDS_TOOLS.test(`${e.message ?? ""} ${e.body ?? ""}`)) throw e;
        toolless.add(client.model);
        if(!opts.quiet) console.log(note(`${client.model} has no native tool calling: asked with the tools written as text instead (/tools)`, "warn"));
      }
    }
    runtime.shellLeft = result.reasoning || result.content || "";

    if(result.toolCalls?.length) {
      result.toolCalls = result.toolCalls.map(unwrapArgs);
      if(result.content) result.content = stripCallTags(result.content);
    }

    /* models that write the call as text (qwen2.5-coder) - see lib/clients/text-tool-calls.js */
    if(!result.toolCalls?.length && !withdraw) {
      const text = extractTextToolCalls(result.content, tools);
      if(text.toolCalls) Object.assign(result, text);
    } else if(!result.toolCalls?.length) {
      /* the tools-withdrawn round: a call written as text is not run, but the stop must not be silent */
      const text = extractTextToolCalls(result.content, tools);
      if(text.toolCalls && graceUsed < lim("roundGrace")) {
        /* a guard withdrew the tools: the call the model wrote as text runs anyway, one more round (at most roundGrace times) */
        facts.grace = ++graceUsed;
        Object.assign(result, text);
        if(!opts.quiet)
          console.log(
            note(
              `${hits(repeatRounds, lim("repeatRounds")) ? "repeat guard" : stalled ? "stall guard" : "round limit"}: the model's call written as text (${text.toolCalls.map(tc => tc.name).join(", ")}) runs, extra round ${graceUsed} of ${lim("roundGrace")}`,
            ),
          );
      } else if(text.toolCalls) {
        result.content = text.content;
        /* each refused call as the tool line it would have been (name and arguments), in the warning colour */
        if(!opts.quiet)
          for(const tc of text.toolCalls)
            console.log(note(`tool call not run (tools withdrawn): ${stripAnsi(toolCallLine(tc.name, tc.args, Math.max(40, (tui?.active ? tui.width : 100) - 40)))}`, "warn"));
      }
    } else if(withdraw) {
      /* a native call in the tools-withdrawn round (a gateway may ignore toolChoice "none"): never run, the reply ends the turn */
      if(!opts.quiet) for(const tc of result.toolCalls) console.log(note(`tool call not run (tools withdrawn): ${stripAnsi(toolCallLine(tc.name, tc.args, Math.max(40, (tui?.active ? tui.width : 100) - 40)))}`, "warn"));
      result.toolCalls = undefined;
    }
    /* a final round that kept its tools and made calls uses one grace round: the withdrawal comes after roundGrace of them */
    if(final && !withdraw && result.toolCalls?.length) {
      facts.grace = ++graceUsed;
      if(!opts.quiet) console.log(note(`${hits(repeatRounds, lim("repeatRounds")) ? "repeat guard" : stalled ? "stall guard" : "round limit"}: tools stay offered, extra round ${graceUsed} of ${lim("roundGrace")}`));
    }
    /* the XML of a text call is not printed while streaming: one that could not be read must not vanish */
    const broken = !result.toolCalls?.length && CALL_MARK.test(result.content ?? "");
    if(broken && !opts.quiet)
      console.log(
        note(
          `tool call not run: the model wrote ${[...result.content.matchAll(/<function=([\w.-]+)>|(?:tool_call|invoke)\s+name="([\w.-]+)"/g)].map(m => m[1] ?? m[2]).join(", ") || "a call"} as text, but the tool is not offered or the format is broken`,
          "warn",
        ),
      );

    /* an empty reply is not part of the conversation; it is answered below */
    const empty = isEmptyReply(result);
    /* the unreadable text itself is not sent back: a model repeats what it sees */
    const reask = broken && !final && brokenAsks < BROKEN_CALL_ASKS;
    if(!empty) messages.push({ role: "assistant", content: reask ? BROKEN_CALL_NOTE : result.content, ...(result.toolCalls ? { toolCalls: result.toolCalls } : {}), ...(result.reasoning ? { reasoning: result.reasoning } : {}) });
    log.reply(result.content, client.model);

    if(reask) {
      facts.guards.broken = ++brokenAsks;
      if(!opts.quiet) console.log(note(`nudge: asked for the call again (${brokenAsks} of ${BROKEN_CALL_ASKS})`));
      messages.push({ role: "user", content: BROKEN_CALL_NUDGE });
      continue;
    }

    if(!result.toolCalls?.length && spawnable && (bgAgents.running() > 0 || bgAgents.list().some(r => r.state === "done" && !r.taken))) {
      /* the parent is done talking, a background sub-agent is not: wait for it and hand its result over */
      if(!opts.quiet) console.log(note(`waiting for ${bgAgents.running()} background sub-agent${bgAgents.running() === 1 ? "" : "s"}`));
      await bgAgents.waitAny();
      checkStop();
      if(deliverBackground(messages, spawnable, opts)) continue;
    }

    /* a piped run has no idle prompt to wake: the turn does not end while a background shell runs, the exits go in as a message */
    if(!result.toolCalls?.length && piped && !opts.agentId && (bgShells.active("bg").length || bgShells.pendingEvents())) {
      if(!opts.quiet) console.log(note(`waiting for ${bgShells.active("bg").length} background shell(s)`));
      await bgShells.waitAll({ ack: false });
      checkStop();
      if(deliverShellEvents(messages, bgShells)) continue;
    }

    if(empty) {
      /* past a limit no more is asked, the turn ends with the reason */
      if(!final && emptyAsks < EMPTY_ASKS) {
        facts.guards.empty = ++emptyAsks;
        const nudge = emptyNudge(result);
        if(!opts.quiet) console.log(note(`nudge: ${nudge.slice(1, -1)} (${emptyAsks} of ${EMPTY_ASKS})`));
        messages.push({ role: "user", content: nudge });
        continue;
      }

      const text = `stopped: ${describeEmpty(result)}${emptyAsks ? `, ${emptyAsks + 1} times` : ''}`;
      if(!final) facts.stopText = text; /* a limit stays the turn row's reason */
      if(!opts.quiet) console.log(note(text, "warn"));
      emit("loop", text, "warn");
      return result.content;
    }

    if(!result.toolCalls?.length) {
      /* A change was asked for, but the model answered in prose (typically by
         printing the "updated" file) without touching anything - qwen2.5-coder
         does this. Send it back to work, up to maxNudges times. */
      const last = messages.filter(m => m.role === "user" && m.content !== NUDGE && m.content !== ANNOUNCED_NUDGE && m.content !== CHECK_NUDGE && m.content !== BROKEN_CALL_NUDGE && m.content !== DONE_NUDGE && !m.content?.startsWith?.(EMPTY_NUDGE_START) && !/^\(the task file /.test(m.content)).at(-1);
      if(
        shouldNudge({
          request: last?.request ?? last?.content ?? "",
          reply: result.content,
          nudges,
          max: lim("maxNudges"),
          wrote: writeCount !== writesAtStart,
          final,
          mode: opts.mode,
        })
      ) {
        facts.nudges = ++nudges;
        facts.guards.noChange = (facts.guards.noChange ?? 0) + 1;
        if(!opts.quiet) console.log(note(`nudge: ${NUDGE}`));
        messages.push({ role: "user", content: NUDGE });
        continue;
      }

      /* a job from a task file (@x.tmp) whose x.tmp.done is not there yet: the reply is not the end, up to 6 nudges a turn */
      /* a job /task run judges is renamed by the harness, not the model */
      const openTask = !final && opts.mode !== "plan" && jobNudges < 6 && !runtime.task?.gate ? unfinishedJob(last?.request ?? last?.content ?? "", result.content, p => fileMode(`${opts.root}/${p}`) !== 0) : "";
      if(openTask) {
        facts.jobNudges = ++jobNudges;
        facts.guards.taskFile = (facts.guards.taskFile ?? 0) + 1;
        if(!opts.quiet) console.log(note(`nudge: ${openTask} is not marked .done yet (${jobNudges} of 6)`));
        messages.push({ role: "user", content: jobNudge(openTask) });
        continue;
      }

      /* "Now I will write the files:" and no call: the turn would end with the action not done */
      if(!final && opts.mode !== "plan" && nudges < lim("maxNudges") && !REPORT_ONLY.test(last?.request ?? last?.content ?? "") && announcedAction(result.content)) {
        facts.nudges = ++nudges;
        facts.guards.announced = (facts.guards.announced ?? 0) + 1;
        if(!opts.quiet) console.log(note("nudge: announced an action without a tool call"));
        messages.push({ role: "user", content: ANNOUNCED_NUDGE });
        continue;
      }

      /* code changed in this turn and no test or build has run since: once more, before the turn ends */
      const checked = main ? runtime.checkState?.snapshot().state : "";
      if(
        !final &&
        opts.mode !== "plan" &&
        checkNudges < lim("checkNudge") &&
        (checked === "unchecked" || checked === "masked") &&
        runtime.checkState.edits() > facts.editsFrom &&
        tools.some(t => t.name === "run_command") &&
        !/\?\s*$/.test(result.content ?? "")
      ) {
        checkNudges++;
        facts.guards.check = checkNudges;
        if(!opts.quiet) console.log(note(`nudge: ${CHECK_NUDGE.slice(1, -1)}`));
        messages.push({ role: "user", content: CHECK_NUDGE });
        continue;
      }

      /* "I have completed all instructions" after only reading: back once, a second claim gets the warning */
      if(!final && !claimNudged && nudges < lim("maxNudges") && falseClaim(result.content)) {
        claimNudged = true;
        facts.nudges = ++nudges;
        facts.guards.doneClaim = 1;
        if(!opts.quiet) console.log(note("nudge: claimed done work, but this turn only read"));
        messages.push({ role: "user", content: DONE_NUDGE });
        continue;
      }

      /* the nudges are used up and the model still answered in prose: say so instead of ending silently */
      if(
        nudges >= lim("maxNudges") &&
        shouldNudge({ request: last?.request ?? last?.content ?? "", reply: result.content, nudges: 0, max: lim("maxNudges"), wrote: writeCount !== writesAtStart, final, mode: opts.mode })
      ) {
        const text = `stopped: no change after ${nudges} nudges, the model answered in prose`;
        facts.stopText = text; /* the turn row's stop reason: the returned value is the prose, not this line */
        if(!opts.quiet) console.log(note(text));
        emit("loop", text, "warn");
      }

      /* the reviewer may not accept the answer: the worker goes on with its remark */
      if(watch && !final) {
        const verdict = await watch.finish(result.content ?? "");
        if(verdict.steer) {
          messages.push({ role: "user", content: verdict.steer });
          if(!opts.quiet) console.log(note(verdict.steer));
          continue;
        }
      }

      /* Guard 4 (overnight turn guards): a task-file turn that ends with <taskFile>.done present but no write tool call this turn is not a verified completion */
      if(taskFile && writeCount === writesAtStart && fileMode(`${opts.root}/${taskFile}.done`) !== 0 && !opts.quiet)
        console.log(note(`warning: ${taskFile}.done exists but this turn made no write tool call - check git diff before trusting it`, "warn"));
      else noteClaim(result.content);

      return result.content;
    }

    if(!opts.quiet && !tui?.active) console.log(dim(result.toolCalls.map(tc => `(${tc.name} ${JSON.stringify(tc.args).slice(0, 160)})`).join("\n")));

    let repeats = 0;

    /* a call that throws is answered too, the round goes on */
    const answered = messages.length;

    for(const tc of result.toolCalls) try {
      if(yielded) {
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: "(skipped: the turn was yielded to the user)" });
        continue;
      }

      /* yield_control: the turn ends here instead of a 40-round loop ending in an interrupt, see doc/12_TRIAGE.md (failure mode 5) */
      if(tc.name === "done") {
        facts.yielded = true;
        yielded = { summary: String(tc.args?.summary ?? "").trim(), next: "" };
        control?.activity("toolcall", { name: tc.name, args: tc.args });
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: "done: the turn ends, the user sees your summary" });
        continue;
      }

      if(tc.name === "yield_control") {
        facts.yielded = true;
        yielded = { summary: String(tc.args?.summary ?? "").trim(), next: String(tc.args?.suggested_next_prompt ?? "").trim() };
        control?.activity("toolcall", { name: tc.name, args: tc.args });
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: "yielded: the user sees your summary and decides the next step" });
        continue;
      }

      if(!READ_ONLY.has(tc.name) && tc.name !== "load_skill") onlyRead = false;
      const sig = callSig(tc);
      const seen = seenCalls.get(sig) ?? 0;
      seenCalls.set(sig, seen + 1);
      const fuzzy = seen === 0 && isFuzzyRepeatCall(prevCall, tc);
      prevCall = tc;

      /* the same grep or listing as the call before, spelled differently: refused, it would answer the same */
      if(fuzzy) {
        repeats++;
        const output = `error: this ${tc.name} asks what your previous ${tc.name} asked (same ${tc.name === "grep" ? "pattern and path" : "directory"}); the answer is above. Read the file it names with read_file, or search for something different.`;
        if(!opts.quiet) console.log(note(`repeated ${tc.name} call (same ${tc.name === "grep" ? "pattern and path" : "directory"}, spelled differently) - skipped`));
        progress.result(output, { repeat: true });
        gateTripped ??= gate.result(tc.name, output, lim("stopGate"));
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
        continue;
      }

      if(seen > 0 && !NEVER_CACHED.has(tc.name)) {
        repeats++;
        const cached = toolCache.get(sig);
        const output = cached
          ? `(cached result from earlier ${tc.name} call): ${cached.output}`
          : `error: you already made this exact ${tc.name} call (${seen}x) - repeating it will not change the result. Try a different approach (different arguments, read_file to re-check the current contents first) or stop and explain what is blocking you.`;
        if(!opts.quiet) {
          if(cached) {
            console.log(note(`repeated ${tc.name} call - returned cached result from earlier identical call; same args produce same result`));
          } else {
            console.log(note(`repeated ${tc.name} call - skipped: identical to a prior attempt this turn or blocked by a pre-write check. Actionable next steps: check current file lines with read_file/sed/grep within line limits, adjust old_string/new_string or use insert_above instead, or summarize what is known.`));
          }
        }
        progress.result(output, { repeat: true });
        gateTripped ??= gate.result(tc.name, output, lim("stopGate"));
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
        continue;
      }

      /* lines it already has: a repeat for the loop guard, the tool still runs (see "Loop control" in doc/17_ARCHITECTURE.md) */
      const covered = tc.name === "read_file" && coverage.covers(tc.args ?? {});
      let output, problem;
      const selfEdit = WRITE_TOOLS.has(tc.name) && !opts.selfEdit && opts.mode !== "plan" && touchesHarness(opts.root, tc.args);
      const asked = needsApproval(opts.mode, tc.name) || selfEdit;

      control?.activity("toolcall", { name: tc.name, args: tc.args });

      /* the ⚙ panel shows the arguments, then the result and the time in the same place (TUI verbose view) */
      let toolPanel = null;
      let card = null; /* the compact view's lines, which open the same box */
      const toolT0 = Date.now();
      const finishTool = out => {
        if(!toolPanel) return;
        const text = String(out ?? "");
        const bad = /^(error|\(declined)/.test(text);
        const title = `⚙ ${tc.name} · ${bad ? "✗" : "✔"} ${text.split("\n").length} lines, ${text.length} chars · ${fmtMs(Date.now() - toolT0)}`;
        const body = `${colorArgs(tc.args)}\n${dim("─".repeat(20))}\n${text ? colorResult(tc.name, tc.name === "read_file" ? text : relPaths(text), { code: tc.name === "read_file" }) : "(empty)"}`;
        const look = { border: bad ? ERROR : SHELL_VAR };
        toolPanel.update(title, body, look);
        /* a file change opens as its diff, which says more than the arguments */
        card?.set(title, (!bad && WRITE_TOOLS.has(tc.name) && changes.at(-1)?.diff) || body, look);
        toolPanel = null;
      };

      if(!opts.quiet) {
        if(tui?.active) {
          toolPanel = livePanel(`⚙ ${tc.name} · running`, colorArgs(tc.args), { type: "tool", kind: 1 });
          card = toolCard(tui, { n: toolPanel.n, agentId: opts.agentId });
          card.set(`⚙ ${tc.name} · running`, colorArgs(tc.args));
          card.print(width => toolCallLine(tc.name, tc.args, width - tagWidth), { tag: true });
        } else callLine(toolLine(tc.name, tc.args ?? {}));
      }

      /* Handle special tools that need access to repl.js context */
      if(tc.name === "restart_harness") {
        output = (await restartHook?.()) ?? "error: restart is not available here";
        finishTool(output);
        toolCache.set(sig, { output, round });
        // a successful restart exits the process, only an error gets here
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
        continue;
      }

      if(tc.name === "spawn_agent") {
        setPhase("tool", { tool: tc.name });
        if(!String(tc.args?.task ?? "").trim()) {
          output = 'error: spawn_agent needs "task": what the sub-agent has to do';
          finishTool(output);
          progress.result(output);
          messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
          setPhase("idle");
          continue;
        }
        if(tc.args.background === true) {
          const args = { ...tc.args, background: false };
          const id = bgAgents.start(String(args.task ?? ""), KINDS.includes(args.kind) ? args.kind : "other", id =>
            spawnAgent(client, messages, opts, log, confirmRun, askUser, abortRef, forEach, { ...args, agentId: id }),
          );
          output = `${id} started in the background; its result arrives as a message when it is done. Keep working on something else, do not poll for it. Your answer waits until it has finished.`;
          finishTool(output);
          progress.result(output);
          messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
          setPhase("idle");
          continue;
        }

        const stop = tui?.active && !opts.quiet ? startSpinner(`spawning agent for: ${tc.args.task.slice(0, 60)}`) : () => {};
        try {
          output = await spawnAgent(client, messages, opts, log, confirmRun, askUser, abortRef, forEach, tc.args);
          finishTool(output);
          toolCache.set(sig, { output, round });
        } finally {
          stop();
          setPhase("idle");
        }
        progress.result(output);
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
        continue;
      }

      /* the mode may have changed since the tools were offered (Shift-Tab mid-turn) */
      const refused = editRejection({ tool: tc.name, args: tc.args, request, canForEach, usedForEach, nudged: forEachNudged, item: opts.item, commentOnly: opts.commentOnly });
      if(refused?.nudge) forEachNudged = true;

      // Pre-write edit rejections are guidance, not failures. Clear the seenCalls
      // so a retry after fixing the issue isn't flagged as a "repeated call".
      if(refused) {
        seenCalls.delete(sig);
        toolCache.delete(sig);
      }

      if(refused && toolAllowed(opts.mode, tc.name)) output = refused.text;
      else if(watch?.guard(tc)) output = watch.guard(tc);
      else if(!toolAllowed(opts.mode, tc.name)) output = `error: ${tc.name} is not available in ${opts.mode} mode - only read the code and answer with a plan`;
      else if(!tools.some(t => t.name === tc.name)) output = `error: ${tc.name} is not offered in this run (available: ${tools.map(t => t.name).join(", ")})`;
      else if(asked && (problem = writeProblem(tc.name, tc.args, opts.root))) output = problem;
      else if(selfEdit && !(await approveSelf?.(describeWrite(tc.name, tc.args ?? {}), tc.name, tc.args ?? {}))) output = "(declined by the user - nothing was changed)";
      else if(!selfEdit && needsApproval(opts.mode, tc.name) && tc.name !== "run_command" && !(await approveWrite?.(describeWrite(tc.name, tc.args ?? {}), tc.name, tc.args ?? {})))
        output = "(declined by the user - nothing was changed)";
      else if(output === undefined) {
        setPhase("tool", { tool: tc.name });
        const stop = tui?.active && !opts.quiet ? startSpinner(`running ${tc.name}`) : () => {};
        try {
          if(tc.name === "for_each") usedForEach = true;
          if(tc.name === "shell_execute_harness") runtime.shellRun = shellUi?.begin(String(tc.args?.script ?? ""), runtime.shellLeft) ?? 0;
          const boundedOn = boundedNow();
          if(boundedOn && !boundedInterceptor) boundedInterceptor = createBoundedInterceptor({ maxReadLines: lim("boundedCallLines"), maxTurnLines: lim("boundedTurnLines"), scratchDir: scratchPadDir });
          const ic = boundedOn ? boundedInterceptor(tc, round) : { allow: true, args: tc.args };
          const heldRead = streak.refuses(tc);
          /* a sub-agent's write: the file is its own from here, another one's is refused */
          const taken = opts.agentId && ic.allow && WRITE_TOOLS.has(tc.name) && ic.args?.path ? delegateLocks.take(opts.agentId, underRoot(realpath(opts.root ?? ".")[0] ?? opts.root, ic.args.path)) : null;
          output = heldRead ?? (taken ? `error: ${taken.id} is writing ${ic.args.path} - write another file, or leave this one to it` : ic.allow
            ? await executeTool(tc.name, ic.args, opts.root, confirmRun, askUser, forEach, confirmAst, { ...toolLimits(profileNow(), boundedOn, lim), ...(opts.wholeRead ? { whole: true, readBytes: wholeReadBytes(opts.window ?? ctxWindowNow ?? opts.numCtx) } : {}), scope: messages, agentId: opts.agentId })
            : ic.nudge);
          if(ic.note && ic.allow) output = `${ic.note}\n${output}`;
          if(opts.lineCaps) output = capLines(tc.name, output, opts.lineCaps);
          if(tc.name === "shell_execute_harness" && runtime.shellRun) shellUi.finish(runtime.shellRun, output);
          // cache the result for duplicate detection
          toolCache.set(sig, { output, round });
        } finally {
          stop();
          setPhase("idle");
          if(output === undefined) finishTool("error: the tool failed");
        }
      }

      output = withRecovery(tc.name, tc.args, output, messages);

      /* an edit or a command may have changed what earlier reads and runs returned: the same call is a new call again
         (edit, run smoke.sh, edit, run smoke.sh) - only an immediate repeat of the command itself is still caught */
      if((WRITE_TOOLS.has(tc.name) && !/^(error|\(declined)/.test(output ?? "")) || tc.name === "run_command") {
        seenCalls.clear();
        toolCache.clear();
        coverage.clear();
        if(tc.name === "run_command") {
          seenCalls.set(sig, 1);
          toolCache.set(sig, { output, round });
        }
      }

      if(WRITE_TOOLS.has(tc.name) && !/^(error|\(declined)/.test(output ?? "")) {
        changes.push({ title: `${tc.name} ${tc.args?.path ?? ""}`, diff: numberedDiff(tc.name, tc.args ?? {}, loadFile(underRoot(opts.root, tc.args?.path)), true), at: Date.now(), panels: [card?.id, toolPanel?.id].filter(Boolean) });
        if(split.mode === "diff") tui?.drawPane();
      }

      /* TUI: a file change as a numbered diff, anything else as one summary line */
      if(tui?.active && !opts.quiet) {
        if(WRITE_TOOLS.has(tc.name) && !asked && !/^(error|\(declined)/.test(output))
          showPanel(`✔ ${tc.name} ${tc.args?.path ?? ""}`, numberedDiff(tc.name, tc.args ?? {}, loadFile(underRoot(opts.root, tc.args?.path)), true), { type: "tool", kind: 1 });
        else inKind(1, () => console.log(toolResult(output)));
        card?.print(() => toolResult(output));
      }

      if(toolPanel) finishTool(output);
      else if(!opts.quiet && tui?.active)
        showPanel(
          `⎿ ${tc.name} result · ${output.split("\n").length} lines, ${output.length} chars`,
          output ? colorResult(tc.name, tc.name === "read_file" ? output : relPaths(output), { code: tc.name === "read_file" }) : "(empty)",
          { type: /^error/.test(output) ? "error" : "tool", kind: 1 },
        );
      else if(ui.verbose && !opts.quiet) {
        const lines = output.split("\n");
        const shown = lines.slice(0, 200).join("\n");
        console.log(dim(`[${tc.name} result, ${output.length} chars]`));
        console.log(piped ? shown : colorContent(shown, { code: tc.name === "read_file" }));
        if(lines.length > 200) console.log(dim(`... (${lines.length - 200} more lines)`));
      } else if(!opts.quiet) {
        console.log(toolResult(output));
      }
      {
        const cut = String(output).slice(0, 2000); // the web paints the same colours as the TUI
        control?.activity("toolresult", { name: tc.name, text: cut, ansi: colorResult(tc.name, tc.name === "read_file" ? cut : relPaths(cut), { code: tc.name === "read_file" }) });
      }
      if(tc.name === "shell_parse" && control?.hasClients && !/^error/.test(output)) {
        /* the web inspector's AST tab: the tree the model just asked for */
        try {
          control.inspect({ ast: { source: "parse", script: String(tc.args?.script ?? ""), ast: JSON.parse(output), blocked: [], at: Date.now() } });
        } catch(e) {}
      }
      runtime.checkState?.tool(tc.name, tc.args ?? {}, output);
      if(tc.name === "read_file") coverage.add(tc.args ?? {}, output);

      // Detect overlap-blocked read (already in conversation) and count as repeat
      const overlapAt = tc.name === "read_file" ? /unchanged, and already in this conversation in the result of your earlier read_file \(message (\d+)\)/.exec(String(output ?? "")) : null;
      /* an elided earlier read is gone from the context: reading it again is not a repeat */
      const earlierElided = overlapAt ? isStub(messages[+overlapAt[1]]) : false;
      const overlapBlocked = !!overlapAt && !earlierElided;
      const coveredLive = covered && !earlierElided;

      if(coveredLive || overlapBlocked) {
        repeats++;
        if(!opts.quiet) console.log(note("read_file overlaps an earlier read - counted as a repeat"));
      }

      /* the 120-line refusal is guidance: it adds no stale lines (loop-budget.js) */
      if(!isReadLimitRefusal(output)) progress.result(output, { write: WRITE_TOOLS.has(tc.name) && !/^(error|\(declined)/.test(output ?? ""), repeat: coveredLive || overlapBlocked });
      gateTripped ??= gate.result(tc.name, output, lim("stopGate"));
      messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
    } catch(e) {
      const output = toolThrew(tc.name, e);

      setPhase("idle");

      if(!messages.slice(answered).some(m => m.role === "tool" && m.toolCallId === tc.id)) {
        progress.result(output);
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
      }
    } finally {
      /* every call, whatever path answered it; none answered: it was stopped */
      const answer = messages.slice(answered).find(m => m.role === "tool" && m.toolCallId === tc.id);

      log.toolResults(`${tc.name}(${JSON.stringify(tc.args)})\n${answer?.content ?? "(no result)"}`);
    }

    /* yield_control: the turn ends, the summary and the suggested prompt go to the user, the input line holds the prompt */
    if(yielded) {
      const text = `${yielded.summary}${yielded.next ? `\n\nNext: ${yielded.next}` : ""}`;
      noteClaim(yielded.summary);
      if(!opts.quiet) console.log(`\n${text}`);
      if(!opts.quiet && !piped) keepPanel(`summary ${client.model}`, text);
      if(yielded.next) prefillHook?.(yielded.next);
      return text;
    }

    /* every call of the round has its result now: the turn ends here, the model gets the reason for the next one */
    /* the first trip of a turn goes on once, with the error and a warning; the second stops */
    if(gateTripped && gate.graceLeft()) {
      const text = stopGateRetryText(gateTripped, lim("stopGate"));
      const last = messages.at(-1);
      if(last?.role === "tool" && typeof last.content === "string") last.content += `\n\n${text}`;
      if(!opts.quiet) console.log(note(text.replace("[harness] ", "nudge: "), "warn"));
      gate.spendGrace();
      gateTripped = null;
    }

    if(gateTripped) {
      facts.gate = gateTripped;
      facts.guards.stopGate = 1;
      const text = stopGateText(gateTripped, lim("stopGate"));
      messages.push({ role: "system", content: text });
      if(!opts.quiet) console.log(note(text, "warn"));
      emit("loop", text, "warn");
      return text;
    }

    if(!compactNoted && hits(statsRef?.last()?.usage?.prompt ?? 0, lim("compactHint"))) {
      compactNoted = true;
      if(!opts.quiet) console.log(note(`the last request sent ${fmtNum(statsRef.last().usage.prompt)} prompt tokens: /compact shrinks the conversation`));
    }

    const hint = streak.round(result.toolCalls, { change: opts.mode === "plan" || wantsChange(request ?? ""), spawn: tools.some(t => t.name === "spawn_agent"), hold: !opts.agentId && opts.mode !== "plan" && wantsChange(request ?? ""), eager: FEW_TURNS.test(request ?? "") || !!(opts.bounded ?? profileNow()?.bounded) });
    if(hint && !final && nudges < lim("maxNudges")) {
      facts.nudges = ++nudges;
      facts.guards.readStreak = (facts.guards.readStreak ?? 0) + 1;
      const last = messages.at(-1);
      if(last?.role === "tool" && typeof last.content === "string") last.content += `\n\n${hint}`;
      if(!opts.quiet) console.log(note(hint.replace("[harness] ", "nudge: ")));
    }

    const stale = progress.endRound();
    const outputs = messages.slice(-result.toolCalls.length).map(m => m.content);
    const wrote = result.toolCalls.some((tc, i) => WRITE_TOOLS.has(tc.name) && !/^(error|\(declined)/.test(outputs[i] ?? ""));
    if(wrote) facts.editRounds = ++editRounds;
    roundKinds.push(classifyRound({ calls: result.toolCalls, outputs, repeats, wrote, stale }));
    /* the reviewer of this run (lib/agent/watch.js): steers the next request, or ends the run */
    if(watch) {
      const calls = result.toolCalls.map((tc, i) => ({ name: tc.name, args: tc.args, result: outputs[i] ?? "" }));
      watchTokens += freshTokens(result.meta?.usage ?? statsRef?.last()?.usage);
      const verdict = await watch.round({ round, maxRounds, calls, text: result.content ?? "", reasoning: result.reasoning ?? "", tokens: watchTokens });
      if(verdict.stop) {
        const text = `stopped by the reviewer: ${verdict.stop}`;
        facts.stopText = text;
        messages.push({ role: "system", content: text });
        if(!opts.quiet) console.log(note(text, "warn"));
        emit("loop", text, "warn");
        return text;
      }
      if(verdict.steer) {
        messages.push({ role: "user", content: verdict.steer });
        if(!opts.quiet) console.log(note(verdict.steer));
      }
    }
    /* monitoring planners (lib/planner/monitor.js) watch the main model only */
    const advice = !opts.agentId && !opts.watch ? await runtime.monitorRound?.() : "";
    if(advice) {
      messages.push({ role: "user", content: advice });
      if(!opts.quiet) console.log(note(advice));
    }
    repeatRounds = repeats === result.toolCalls.length ? repeatRounds + 1 : 0;
  }
}
