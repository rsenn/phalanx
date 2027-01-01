import { loadFile } from 'std';
import { numberedDiff, note } from '../look.js';
import { stripAnsi } from 'terminal';
import { setPhase, showPanel } from '../tui/session-ui.js';
import { astDetail } from './shell-ast.js';
import { emit } from '../events.js';
import { runtime } from '../session/runtime.js';
import { writeCount } from './file-edit.js';
import { PrintError } from '../tui/chat-repl.js';
import { isCommentOnly, asksForChange, omitToolsFor } from './edit-check.js';
import { limitsFor } from './limits.js';
import { itemMissed, shouldRetryItem } from './loop-control.js';
import { dim } from '../ansi.js';
import { runToolLoop } from './tool-loop.js';
import { phase } from '../session/state.js';
import { underRoot, formatSystemPrompt } from './state.js';
import { systemMessage, userMessage } from '../data/message.js';

export async function approveSelfNow(text, name, args) {
  const { agent, opts, repl, tui } = runtime;
  if(agent.selfAllowed) return true;

  const [head, ...body] = text.split("\n");
  const detail = tui?.active ? numberedDiff(name, args, loadFile(underRoot(opts.root, args.path)), false) : body.join("\n");
  const title = `⚠ ${head} - changes phalanx itself`;

  if(tui?.active) showPanel(title, detail || head, { type: "warn" });
  else
    console.log(
      `${title}\n  ${stripAnsi(detail || head)
          .split("\n")
          .join("\n  ")}`,
    );

  const before = { ...phase };
  setPhase("you");
  const k = await repl.choose("Change the harness itself?", ["Yes, this edit", "Yes, whole session", "No"], {
    message: title,
    detail: stripAnsi(detail || head),
    ...(tui?.active ? { view: () => repl.openPager(title, detail) } : {}),
  });
  Object.assign(phase, before, { since: Date.now() });
  if(k === 1) agent.selfAllowed = true;
  return k < 2;
}

/* the filter's stop is never remembered ("always"): every interception asks */
export async function confirmAstNow(info, payload) {
  const { control, repl, shellLeft, shellRun, shellUi, tui } = runtime;
  const title = "[!] AST Filter Intercepted. Allow execution? (y/n)";
  const detail = astDetail(info);

  /* the three panes read this: reasoning, AST + blocked, the script that runs */
  if(shellRun) shellUi?.attach(shellRun, { ...payload, left: payload.left || shellLeft });
  control?.inspect({ ast: { source: "harness", script: info.script, ast: info.ast, blocked: info.blocked, at: Date.now() } });
  emit("shell", `AST filter intercepted ${info.blocked.length} command(s): ${info.blocked.map(b => b.command).join(", ")}`, "warn", payload);

  if(tui?.active) showPanel(title, detail, { type: "error" });
  else console.log(`${title}\n  ${stripAnsi(detail).split("\n").join("\n  ")}`);

  const before = { ...phase };
  setPhase("you");
  const k = await repl.choose("Allow execution?", ["Yes, run it", "No"], { message: title, detail: stripAnsi(detail), ...(tui?.active ? { view: () => repl.openPager(title, detail) } : {}) });
  Object.assign(phase, before, { since: Date.now() });
  return k === 0;
}

/* Runs `task` once per item, each in its own fresh two-message
   conversation (system prompt + the task for that one item) - a small
   model is far more reliable on "do this one thing" than on "do this to
   all 20 things" in one ever-growing context. Backs both the /each
   command and the model's own for_each tool. */
export async function forEach(items, task) {
  const { agent, client, confirmRun, opts, stopRequested, tui } = runtime;
  /* in the TUI the items show their tool lines, panes and replies like any turn (quiet hid all of it, verbose mode included); piped they stay short */
  const sub = { ...opts, stream: false, quiet: !tui?.active, maxRounds: Math.min(opts.maxRounds, limitsFor(opts)("subAgentRounds")), omitTools: omitToolsFor(task) };
  const hasSlot = /\{item\}|\{\}/.test(task);
  const results = [];

  for(const [i, item] of items.entries()) {
    if(stopRequested) {
      results.push(`(stopped before item ${i + 1} of ${items.length})`);
      break;
    }

    console.log(`[${i + 1}/${items.length}] ${item}`);

    const text = hasSlot ? task.replaceAll("{item}", item).replaceAll("{}", item) : `${task}\n\nItem: ${item}`;
    const subMessages = [
      systemMessage(formatSystemPrompt(opts.root)),
      userMessage(`${text}\n\n(This is one item of a batch: do only this item, and nothing else in the file. Make exactly the change asked for, as short as asked, in your own words - do not copy whole comment blocks from other files. Then reply with one short line saying what you did.)`),
    ];

    try {
      let writes = writeCount;
      const itemOpts = { ...sub, item, commentOnly: isCommentOnly(task) };
      let reply = await runToolLoop(client, subMessages, itemOpts, agent.log, confirmRun, askUser, agent.abortRef);

      /* nothing was written after a tool error: a fresh conversation gets a second try, without an error the
         answer would only be repeated (lib/agent/loop-control.js shouldRetryItem) */
      if(shouldRetryItem({ stopped: stopRequested, wrote: writeCount !== writes, messages: subMessages }) && !itemMissed({ wrote: false, messages: subMessages })) {
        console.log(dim("  (no change made after a tool error - retrying once)"));
        subMessages.length = 2;
        reply = await runToolLoop(client, subMessages, itemOpts, agent.log, confirmRun, askUser, agent.abortRef);
      }

      if(!stopRequested && writeCount === writes && asksForChange(subMessages)) console.log(dim("  (no change made)"));

      const missed = !stopRequested && itemMissed({ wrote: writeCount !== writes, messages: subMessages });

      const summary = (reply || "(no reply)").trim().split("\n")[0].slice(0, 200);
      console.log(dim(`  ${summary}`));
      results.push(`${item}: ${summary}`);

      if(missed) {
        const left = items.length - i - 1;
        console.log(note(`stopped at item ${i + 1}: ${item} was not found${left ? `, ${left} more not run` : ""} - the list may hold invented items`, "warn"));
        if(left)
          results.push(
            `(stopped at item ${i + 1} of ${items.length}: "${item}" does not exist, ${left} items not run - check the list with list_directory or grep, then call for_each again with real items)`,
          );
        break;
      }
    } catch(e) {
      const stopped = e.stopped || stopRequested; /* the abort of the running request arrives as a plain 'interrupted' */
      if(!stopped) PrintError(e);
      results.push(`${item}: ${stopped ? "stopped" : `error: ${e.message}`}`);
      if(stopRequested) break;
    }
  }

  return results.join("\n");
}

/* what is about to happen (a panel in the TUI), then a choice: once, always, no */
export async function approve(name, title, detail, question, options) {
  const { agent, repl, tui } = runtime;
  if(agent.allowedAlways.has(name)) return true;

  if(tui?.active) showPanel(title, detail, { type: "warn" });
  else console.log(`${title}\n  ${stripAnsi(detail).split("\n").join("\n  ")}`);

  const before = { ...phase };
  setPhase("you");
  const k = await repl.choose(question, options, { message: title, detail: stripAnsi(detail), ...(tui?.active ? { view: () => repl.openPager(title, detail) } : {}) });
  Object.assign(phase, before, { since: Date.now() });
  if(k === 1) agent.allowedAlways.add(name);
  return k < 2;
}

export async function askUser(question) {
  const { repl } = runtime;
  const before = { ...phase };

  setPhase("you");
  try {
    return await repl.ask(question);
  } finally {
    Object.assign(phase, before, { since: Date.now() });
  }
}
