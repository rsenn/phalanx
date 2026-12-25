import { loadFile } from 'std';
import { AttachStore } from '../attach/attachments.js';
import { runCommand } from '../run-command.js';
import { retryMs } from '../failover/retry-gate.js';
import { needsApproval } from '../agent/modes.js';
import { note, numberedDiff } from '../look.js';
import { approveSelfNow, confirmAstNow, approve } from '../agent/approvals.js';
import { runLine } from '../commands/run-line.js';
import { runtime } from '../session/runtime.js';
import { underRoot } from '../agent/state.js';

export async function bootApprovals() {
  const { agent, client, gateway, opts, saveSession, saved, split, tui } = runtime;
  agent.baseMessageCount = saved ? saved.baseMessageCount : agent.messages.length;
saveSession();
runtime.startedAt = Date.now();

/* asked per call, so a mode change (Shift-Tab) applies to the next one */
/* tools the user allowed for the rest of the session ("Yes, always") */

runtime.confirmRun = cmd =>
  needsApproval(opts.mode, "run_command")
    ? approve("run_command", "$ run_command", cmd, "Run this command?", ["Yes, run it once", "Yes, and every command this session without asking", "No"])
    : Promise.resolve(true);
runtime.approveWrite = (text, name, args) => {
  const [head, ...body] = text.split("\n");
  const detail = tui?.active ? numberedDiff(name, args, loadFile(underRoot(opts.root, args.path)), false) : body.join("\n");

  return approve(name, `✎ ${head}`, detail || head, "Apply this change?", ["Yes, allow once", `Yes, allow ${name} for the rest of this session`, "No"]);
};
runtime.approveSelf = approveSelfNow;
runtime.confirmAst = confirmAstNow;
runtime.chooseRef = (q, options) => runtime.repl.choose(q, options, {});
/* the gateway ran out of models: the round skips and retries by itself (see autoSkipHook) */
runtime.autoSkipHook = {
  client: () => (gateway?.enabled ? client : null),
  skip: async (error, e) => {
    runtime.skipError = error;
    runtime.skipRetryMs = retryMs(e);
    try {
      await runLine("/model skip");
      return true;
    } finally {
      runtime.skipError = null;
      runtime.skipRetryMs = null;
    }
  },
};

/* one input line: a /command or a prompt for the model */
/* waste detection: count consecutive tool steps without progress.
 "progress" means a file was written/edited, a reply was generated,
 or the turn completed normally. 3 such steps without progress triggers
 a warning; 15 total steps without completing also triggers a warning.
 The counter lives in a module‑level let so it survives across turns. */
runtime.wasteSteps = 0; /* { number of consecutive steps without progress } */

/* the git pane's text, colored */
async function refreshGit() {
  const { output, status } = await runCommand("git -c color.ui=always diff --stat && git -c color.ui=always diff", { cwd: opts.root });
  split.git = status === 0 ? output.trimEnd() : `(not a git repository: ${opts.root})`;
  tui?.drawPane();
}

/* bootRepl runs later: runtime.repl is read at call time */
runtime.prefillHook = text => (
  runtime.repl.setPrefill(text),
  runtime.control?.activity("suggest", {
    text: String(text ?? "")
      .replace(/\s*\n\s*/g, " ")
      .trim(),
  })
);
/* images and audio for the next prompt: Ctrl-V and a pasted path put a label in the line (doc/09_MODALITIES.md) */
runtime.attachStore = new AttachStore();
runtime.keep = (a, what) => {
  if(!a || a.error) {
    console.log(note(a?.error ?? "no image in the clipboard (wl-paste or xclip needed)", "warn"));
    return null;
  }
  const label = runtime.attachStore.add(a);
  console.log(note(`attached ${label}${what ? ` ${what}` : ""}`, "attach"));
  return label;
};
}
