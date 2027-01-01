/**
 * The command line of a process that continues session `key` (the session browser's load): the arguments this one
 * was started with, minus --resume, --name and --root (the key is the name, the saved settings bring the root back),
 * with --model replaced by the saved model when the saved provider is the one running now (a provider that wants
 * --model needs it on the command line, the saved one is only read later), plus --name KEY. No harness check: the
 * code did not change. Same shape as prepareRestart's result.
 */

import { getenv, open as fopen, exit, getenviron, loadFile } from 'std';
import { getpid, exec, setTimeout } from 'quickjs:os';
import { runCommand } from '../run-command.js';
import { runtime } from './runtime.js';
import { runningJobs } from '../image/jobs.js';
import { withoutOptions } from '../cli/parse-args.js';
import { rmSync } from 'fs';
import { parentPid } from '../agent/peer.js';
import { file, waveNote } from '../look.js';
import { harness, RESTART_EXIT } from '../agent/state.js';
import { skippedModels } from '../gateway/state.js';
import { flushState } from './persist.js';
import { purgeSnapshots, removeSnapshot } from './harness.js';

export function prepareSwitch(opts, key, saved = {}) {
  const script = harness.target ? `${harness.target}/repl.js` : harness.script;
  const sameProvider = saved.provider && saved.model && saved.provider === (opts.label ?? opts.provider);
  const args = [];
  const given = withoutOptions(scriptArgs.slice(1), ["-r", "--resume", "--name", "--root"]);
  let hadModel = false;

  for(let i = 0; i < given.length; i++) {
    if(given[i] === "--model" && sameProvider) {
      args.push("--model", saved.model);
      hadModel = true;
      i++;
    } else args.push(given[i]);
  }

  if(sameProvider && !hadModel) args.push("--model", saved.model);
  args.push("--name", key);
  return { argv: ["qjsm", script, ...args], moved: script !== harness.script ? script : null, fallback: null, backup: `${getenv("TMPDIR") || "/tmp"}/phalanx-switch-${getpid()}.none` };
}

/**
 * Prepares a restart: validates the harness (`qjsm SCRIPT --help`), writes
 * the session state to a temp file and builds the command line of the new
 * process - the arguments this one was started with (minus an earlier
 * --resume, and --model when the provider changes) plus `overrides`
 * (e.g. { provider: 'gemini' }) and --resume FILE.
 *
 * @returns {Promise<string | { argv: string[] }>} an error message, or the argv for qjsm
 */
export async function prepareRestart(opts, messages, baseMessageCount, overrides = {}) {
  /* the source tree (running, or found next to the project when the installed copy runs): the real check, the
     REPL starts and runs commands (smoke.sh); with no source tree the running script only has to load */
  const script = harness.target ? `${harness.target}/repl.js` : harness.script;
  const check = harness.target ? `sh '${harness.target}/smoke.sh' '${script}'` : `qjsm '${script}' --help`;
  /* force: no check, a harness that fails at startup is replaced by the previous version (restartHook) */
  const { output, status } = overrides.force ? { output: "", status: 0 } : await runCommand(check, { cwd: opts.root, timeout: harness.target ? 180000 : 10000 });
  if(status !== 0) return `error: the harness failed its check (${harness.target ? "smoke.sh" : "--help"}), so it was not restarted and this session is unchanged:\n${output}`;

  const tempPath = `${getenv("TMPDIR") || "/tmp"}/phalanx-resume-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
  const now = Date.now();
  const skipped = [];
  for(const [name, info] of skippedModels) if(info.until > now) skipped.push({ name, until: info.until, reason: info.reason });

  /* the original command line decides provider, endpoint and options again;
     the state only carries what changed while running */
  const providerChange = overrides.provider !== undefined;
  const state = {
    messages,
    model: providerChange ? undefined : opts.model,
    fallbackModel: opts.fallbackModel,
    root: opts.root,
    mode: opts.mode,
    temperature: opts.temperature,
    numCtx: opts.numCtx,
    maxRounds: opts.maxRounds,
    maxStale: opts.maxStale,
    limits: opts.limits,
    stream: opts.stream,
    think: opts.think,
    noSystem: opts.noSystem,
    noTools: opts.noTools,
    tools: opts.tools,
    noFailover: opts.noFailover,
    failoverMask: opts.failoverMask,
    noHandoff: opts.noHandoff,
    handoffTurns: opts.handoffTurns,
    handoffModel: opts.handoffModel,
    scan: opts.scan,
    allowPaid: opts.allowPaid,
    cdpHost: opts.cdpHost,
    cdpPort: opts.cdpPort,
    baseMessageCount,
    sessionName: opts.name,
    sessionId: opts.sessionId,
    skippedModels: skipped,
    /* the command the user was about to run when offered the restart */
    thenRun: runtime.thenRun,
    shells: runtime.bgShells?.handover() ?? [],
  };
  runtime.thenRun = undefined;

  const f = fopen(tempPath, "w");
  if(!f) return `error: cannot write temp file ${tempPath}`;
  f.puts(JSON.stringify(state, null, 2));
  f.close();

  /* the new process deletes its --resume file once it has loaded it; this copy is for the fallback */
  const backup = `${tempPath}.bak`;
  const g = fopen(backup, "w");
  g?.puts(JSON.stringify(state, null, 2));
  g?.close();

  const args = [];
  /* a session started with -r keeps its key through --name; the state file carries the name it shows */
  const given = withoutOptions(scriptArgs.slice(1), runtime.resumeKey ? ["-r", "--resume", "--name"] : ["-r", "--resume"]);
  if(runtime.resumeKey) args.push("--name", runtime.resumeKey);
  for(let i = 0; i < given.length; i++) {
    if(providerChange && (given[i] === "--model" || given[i] === "--provider")) i++;
    else args.push(given[i]);
  }
  if(providerChange) args.push("--provider", overrides.provider);
  if(providerChange && overrides.model) args.push("--model", overrides.model);
  const rest = args.slice();
  args.push("--resume", tempPath);

  return {
    argv: ["qjsm", script, ...args],
    moved: script !== harness.script ? script : null,
    /* the startup snapshot, resuming from the backup: when the edited harness dies right away */
    fallback: harness.snap ? ["qjsm", `${harness.snap}/repl.js`, ...rest, "--resume", backup] : null,
    backup,
  };
}

export let restartHook = null;

export function setRestartHook(v) {
  restartHook = v;
  return v;
}

/* /restart, /provider and the restart_harness tool: run the new process in the foreground, leave with its
   status. Restarts do not nest: a process that was itself started by a restart (PHALANX_RESTART_FILE
   names a file) writes what to run next there and exits with RESTART_EXIT; the process that started it
   (the first one, which keeps the terminal) runs that, so a session restarted ten times is still two
   processes, not eleven */
export async function restartNow(overrides) {
  const { agent, opts, repl } = runtime;
  const jobs = runningJobs().length;
  if(jobs && !overrides?.force) return `restart refused: ${jobs} image job${jobs > 1 ? 's' : ''} running; /image jobs lists them, /restart force drops them`;
  flushState(); /* the exec below drops the quota snapshot and cooldowns that wait for their timers */
  const r = overrides?.session ? prepareSwitch(opts, overrides.session, overrides.saved) : await prepareRestart(opts, agent.messages, agent.baseMessageCount, overrides);
  if(typeof r === "string") return r;

  if(r.moved) console.log(waveNote(`restarting from the source tree ${r.moved} (this session runs the installed copy, which does not see its edits)`));

  let started = Date.now();
  runtime.restarting = true;
  for(const handler of repl.cleanupHandlers) handler.call(repl);
  /* exec blocks the loop: let the control socket send and close first */
  await new Promise(resolve => setTimeout(resolve, 100));

  /* only the process that started this one may take the request: a session this one started (a worker, say)
     inherits the variables but has another parent */
  const via = getenv("PHALANX_RESTART_FILE");

  if(via && +getenv("PHALANX_RESTART_PARENT") === parentPid()) {
    const f = fopen(via, "w");
    f.puts(JSON.stringify({ argv: r.argv, fallback: r.fallback, backup: r.backup }));
    f.close();
    exit(RESTART_EXIT);
  }

  /* each run gets the file; a run that asks for the next one leaves its request in it */
  const file = `/tmp/phalanx-restart-${getpid()}.json`;
  const run = (argv, block = true) => exec(argv, { block, env: { ...getenviron(), PHALANX_RESTART_FILE: file, PHALANX_RESTART_PARENT: String(getpid()) } });
  let req = r;
  let code;

  for(;;) {
    code = run(req.argv);

    /* the edited harness died at startup (not a signal, not a quit, not a restart): run the version this one started from */
    if(code > 0 && code < 128 && code !== RESTART_EXIT && Date.now() - started < 15000 && req.fallback) {
      console.log(waveNote(`the restarted harness failed after ${Math.round((Date.now() - started) / 1000)}s (status ${code}), running the previous version`));
      code = run(req.fallback);
    }

    rmSync(req.backup, { force: true });
    if(code !== RESTART_EXIT) break;

    /* the restarted harness restarted again */
    try {
      req = JSON.parse(loadFile(file));
    } catch(e) {
      break;
    }
    rmSync(file, { force: true });
    started = Date.now();
  }

  rmSync(file, { force: true });
  removeSnapshot();
  purgeSnapshots();
  exit(code);
}
