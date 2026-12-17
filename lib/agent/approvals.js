import { loadFile } from 'std';
import { numberedDiff } from '../look.js';
import { stripAnsi } from 'terminal';
import { setPhase, showPanel } from '../tui/session-ui.js';
import { astDetail } from './shell-ast.js';
import { emit } from '../events.js';
import { runtime } from '../session/runtime.js';

export async function approveSelfNow(text, name, args) {
  const { agent, opts, phase, repl, tui, underRoot } = runtime;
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
  const { control, phase, repl, shellLeft, shellRun, shellUi, tui } = runtime;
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
