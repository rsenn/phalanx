/**
 * Native tool schemas (`TOOLS`, passed as `tools` to client.chat()/
 * chatStream() - see doc/17_ARCHITECTURE.md section 8) and their execution (`executeTool()`), for
 * the tool-calling loop in repl.js (`runToolLoop()`) - replaces the
 * earlier LIST:/READ:/RUN: plain-text-in-the-reply-body protocol with
 * real, provider-native function calling.
 */

import { TOOLS } from './tool-schemas.js';

import { proposeCommand } from './harness-command.js';
import { listFiles, resolveBase, readFile } from './tool-read.js';
import { writablePath, scratchHint, pathError, writeFile, shellQuote, insertAbove, nearDuplicates, editFile } from './file-edit.js';
import { replaceDeclaration } from './replace-declaration.js';
import { outlineOf } from './outline.js';
import { limitOf } from './limits.js';
import { destructiveGit, gitRefusal } from './git-guard.js';
import { S_IFREG } from 'quickjs:os';
import { rmSync } from 'fs';
import { loadFile } from 'std';
import { fileMode } from '../match.js';
import { backgroundScript, runCommand, shellIsShish } from '../run-command.js';
import { checkOf } from './check-state.js';
import { guardGrep } from './grep-guard.js';
import { cacheDir } from '../session/session-cache.js';
import { noteShellGaps } from '../shish-gaps.js';
import { toolThrew } from './tool-exception.js';
import { recordShell } from '../shell-record.js';
import { harnessAvailable, parseScript, runHarness, spliceScript } from './shell-ast.js';
import { toRelativePath } from '../paths.js';
import { aliasToolCall } from '../clients/text-tool-calls.js';
import { loadSkillResult } from './skills.js';
import { agentLines } from '../agent-colors.js';
import { runtime } from '../session/runtime.js';
import { bareTmpWrite, isInScratch } from '../session/scratchpad.js';
import { formatWait } from './shell-events.js';
import { nearLines } from './edit-recovery.js';
import { clipMiddle, clipLines, TIMEOUT_HINT } from './command-output.js';

const MAX_CMD_BYTES = limitOf('cmdBytes');

const MAX_GREP_LINES = 60;
const MAX_GREP_BYTES = 4096;
const MAX_RANGES = limitOf('maxRanges');

const INTERACTIVE = new Set(['nc', 'netcat', 'top', 'htop', 'vim', 'nano', 'less', 'more']);
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time', 'sudo', 'env', 'nice', 'nohup', 'exec', 'command']);

/* the interactive program a script starts as a command, or null. Only command words count: quoted text,
   heredoc bodies and arguments are skipped, and `timeout 5 nc ...` starts `timeout`, so it passes.
   interactiveCommand('echo more | less')  // 'less'
   interactiveCommand('grep -n vim a.txt') // null */
export function interactiveCommand(cmd) {
  if(typeof cmd !== 'string') return null;

  const bare = cmd
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, '')
    .replace(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"/g, "''");

  for(const seg of bare.split(/[;&|\n(){}`]+/)) {
    const words = seg.trim().split(/\s+/).filter(Boolean);

    while(words.length && (/^\w+=/.test(words[0]) || SHELL_KEYWORDS.has(words[0]))) words.shift();

    const word = words[0]?.replace(/^.*\//, '');

    if(INTERACTIVE.has(word)) return word;
  }

  return null;
}

/**
 * Executes one tool call and returns its result as a string (the `tool`
 * message's `content` - see doc/17_ARCHITECTURE.md section 8).
 *
 * @param {string} name
 * @param {object} args
 * @param {string} root
 * @param {(cmd: string) => Promise<boolean>} [confirmRun] - asked before a
 *   `run_command` call actually executes; a declined script is reported
 *   back to the model as declined, not run. Omit to run unconditionally
 *   (used for repl.js's own startup project-scan reads, which never call
 *   `run_command` in the first place).
 * @param {(items: string[], task: string) => Promise<string>} [forEach] -
 *   runs `task` once per item in fresh sub-conversations (repl.js
 *   `runForEach()`); omit inside such a sub-conversation (no nesting).
 * @param {(question: string) => Promise<string>} [askUser] - asked for
 *   `ask_user` calls; omit where there's no user to ask (same startup-scan
 *   case as `confirmRun`).
 */
/* the agent whose tool call is running, for warn(): set around the synchronous start of runTool, where every warning of the file tools is written */
let warnAgent;

/** a warning to stderr, with the gutter of the sub-agent that caused it (none for the main agent) */
export function warn(text) {
  console.warn(warnAgent ? agentLines(warnAgent, text) : text);
}

/** `tools` plus the done tool when `enabled` (never twice) */
export async function executeTool(name, args, root, confirmRun, askUser, forEach, confirmAst, limits = {}) {
  if(args?.__unparsed !== undefined) return `error: the arguments of ${name} are not valid JSON (cut off?), nothing was run; send the call again: ${args.__unparsed}`;
  /* a tool that throws (e.g. a missing argument) is reported to the model
     like any other tool error, not allowed to abort the whole turn */
  try {
    // Normalize path arguments and legacy cmd->command alias
    const normalizedArgs = { ...args };
    if(normalizedArgs.path && typeof normalizedArgs.path === 'string') {
      normalizedArgs.path = toRelativePath(normalizedArgs.path, root);
    }
    if(name === 'run_command' && normalizedArgs.cmd !== undefined && normalizedArgs.command === undefined) {
      normalizedArgs.command = normalizedArgs.cmd;
      delete normalizedArgs.cmd;
    }
    /* bounded mode (limits.bounded): a slice is at most 400 lines and a call without start/end reads the first 400 */
    if(name === 'read_file' && limits.bounded && !Array.isArray(normalizedArgs.ranges)) {
      const s = Number.isFinite(Number(normalizedArgs.start)) ? Math.max(1, Number(normalizedArgs.start)) : 1;
      const e = Number.isFinite(Number(normalizedArgs.end)) ? Number(normalizedArgs.end) : s + 399;
      normalizedArgs.start = s;
      normalizedArgs.end = Math.min(e, s + 399);
    }
    warnAgent = limits.agentId;
    const done = runTool(name, normalizedArgs ?? {}, root, confirmRun, askUser, forEach, confirmAst, limits);
    warnAgent = undefined; /* the synchronous part of runTool has run; a later tick belongs to whoever sets it next */
    return await done;
  } catch(e) {
    return toolThrew(name, e);
  }
}

const GREP_EXCLUDES = [
  '--exclude-dir=.git',
  '--exclude-dir=node_modules',
  '--exclude-dir=build*',
  '--exclude-dir=dist',
  '--exclude-dir=out',
  '--exclude-dir=.*',
  '--exclude=.*',
  '--exclude=*.min.js',
  '--exclude=*.min.css',
  '--exclude=package-lock.json',
  '--exclude=yarn.lock',
  '--exclude=pnpm-lock.yaml',
  '--exclude=*.map',
  '--exclude=*.semantic-card-*.json',
  '--exclude=ej.diff',
  '--exclude=migration-plan.sh',
  '--exclude=*.orig',
  '--exclude=*.rej'
].join(' ');

async function runTool(name, args, root, confirmRun, askUser, forEach, confirmAst, limits = {}) {
  if(name === 'load_skill') return loadSkillResult(args.name);

  if(name === 'list_directory') {
    const dir = args.dir === '.' || !args.dir ? '' : String(args.dir);
    const { base, rel, prefix } = resolveBase(dir, root);
    const files = listFiles(rel, base).map(f => {
      // Rewrite absolute paths to be relative to opts.root
      if(!f.startsWith('./') && !f.startsWith('~')) {
        const normalized = toRelativePath(f, root);
        return normalized === '' ? './' : normalized;
      }
      return f;
    });
    return files.length ? files.join('\n') : '(no matching files)';
  }

  if(name === 'outline') {
    if(typeof args.path !== 'string' || !args.path) return 'error: the path argument is missing - give the file, e.g. path: "src/main.c"';
    const { base, rel } = resolveBase(args.path, root);
    const norm = toRelativePath(rel, base).replace(/^\.\//, '');
    const full = norm.startsWith('/') || base === '.' ? norm : `${base.replace(/\/$/, '')}/${norm}`;
    const text = fileMode(full) === 0 ? null : loadFile(full);
    return text == null ? `error: cannot read ${args.path}` : outlineOf(text, args.path);
  }

  if(name === 'read_file') {
    if(typeof args.path !== 'string' || !args.path) return 'error: the path argument is missing - give the file to read, e.g. path: "lib/path.h"';
    const { base, rel } = resolveBase(args.path, root);
    /* several slices of one file in one call: [[10, 40], [200, 230]] */
    if(Array.isArray(args.ranges) && args.ranges.length) {
      const pairs = args.ranges.slice(0, limits.maxRanges ?? MAX_RANGES).map(r => (Array.isArray(r) ? r : [r?.start, r?.end]));
      return pairs.map(([x, y]) => readFile(rel, base, x, y, limits.readBytes, limits)).join('\n\n');
    }

    return readFile(rel, base, args.start, args.end, limits.readBytes, limits);
  }

  if(name === 'grep') {
    if(!args.pattern) return 'error: pattern is required';

    if(/^-{1,2}[A-Za-z0-9]/.test(String(args.pattern))) return `error: pattern "${args.pattern}" looks like a command-line flag. This grep is not the CLI: pass only the regular expression in pattern (directories are searched recursively, no -r needed) and the file or directory in path. To search for text that starts with "-", escape it: \\-\\-name.`;

    const around = Math.max(0, Math.min(5, Math.trunc(+args.context) || 0));
    const target = args.path || root;
    const full = target.startsWith('/') ? target : `${root.replace(/\/$/, '')}/${target}`;
    /* shish's builtin grep mishandles -r on a single file: on one file drop it (and search the file itself); on a directory prefer the real grep, which the builtin shadows */
    const isFile = fileMode(full) === S_IFREG;
    const flags = isFile ? '-nE' : '-rnE';
    /* no such file: the start of names, `quickjs-` or `src/test-` */
    const glob = args.path && fileMode(full) === 0 ? '*' : '';
    const cmd = isFile
      ? `grep ${flags}${around ? ` -C ${around}` : ''} -- ${shellQuote(args.pattern)} ${shellQuote(target)} 2>&1 | head -n ${MAX_GREP_LINES}`
      : `GREP=/usr/bin/grep; [ -x "$GREP" ] || GREP=grep; "$GREP" ${flags}${around ? ` -C ${around}` : ''} ${GREP_EXCLUDES} -- ${shellQuote(args.pattern)} ${shellQuote(target)}${glob} 2>&1 | head -n ${MAX_GREP_LINES}`;
    const { output, status } = await runCommand(cmd, { cwd: root });
    if(status > 1 || /invalid option|usage:/i.test(output)) return `error: grep failed: ${output.trim()}`;
    noteShellGaps({ tool: 'grep', command: cmd, output, root });
    recordShell({ tool: 'grep', command: cmd, output, status, root });
    const trimmed = output.trim();
    if(!trimmed) return '(no matches)';
    if(trimmed.length <= MAX_GREP_BYTES) return trimmed;
    const head = Math.floor(MAX_GREP_BYTES / 3);
    const tail = Math.floor(MAX_GREP_BYTES / 3);
    const gone = trimmed.length - head - tail;
    return `${trimmed.slice(0, head)}\n... (output truncated to ${MAX_GREP_BYTES} bytes; ${gone} more bytes omitted: narrow your search with a more specific pattern or path)\n${trimmed.slice(-tail)}`;
  }

  if(name === 'for_each') {
    if(!forEach) return 'error: for_each is not available here';

    let items = args.items;
    if(typeof items === 'string') items = items.trim().startsWith('[') ? JSON.parse(items) : items.split(/[\n,]+/);
    items = (items ?? []).map(i => String(i).trim()).filter(Boolean);

    if(!items.length || typeof args.task !== 'string' || !args.task) return 'error: items (non-empty list) and task are required';

    return await forEach(items, args.task);
  }

  if(name === 'edit_file') return editFile(args, root);

  if(name === 'insert_above') return insertAbove(args, root);

  if(name === 'replace_declaration') return replaceDeclaration(args, root);

  if(name === 'write_file') {
    const full = writablePath(args.path, root);
    if(!full) return pathError(args.path);
    if(typeof args.content !== 'string' || !args.content) return 'error: content is required and must be the complete, non-empty file text; to change an existing file use edit_file or insert_above';
    /* existing-file guard: see doc/12_TRIAGE.md (0 occurrences in the cache; kept, it came from a delegated-task report) */
    if(fileMode(full) !== 0) return `error: File ${args.path} already exists. You MUST use edit_file or insert_above to modify existing files.`;
    if(!writeFile(full, args.content)) return `error: cannot write ${args.path} -> ${full} (root ${root}; parent does not exist)`;
    const twins = nearDuplicates(full);
    return `wrote ${args.path} (${args.content.split('\n').length} lines)${twins.length ? `\nWARNING: the same directory has ${twins.join(', ')} - a near-duplicate name. If ${args.path} replaces it, move the work into the existing file and delete the extra one (run_command rm); do not leave both.` : ''}`;
  }

  if(name === 'run_command') {
    /* a model can send `run_command({})`: say what is missing, ask nobody */
    if(typeof args.command !== 'string' || !args.command.trim()) return 'error: run_command needs "command", the shell script to run; it was empty or missing';

    if(interactiveCommand(args.command)) return 'error: Do not run interactive commands.';
    const tmp = bareTmpWrite(args.command, runtime.scratchPadDir);
    if(tmp) return `error: ${tmp}: do not write to bare /tmp, nothing was run${scratchHint(tmp)}`;
    const gitWhy = destructiveGit(args.command);
    if(gitWhy && !confirmRun) return gitRefusal(gitWhy);
    const shells = runtime.bgShells;

    if(args.background === true && shells) {
      const id = shells.start(args.command, { cwd: root, approve: confirmRun ? () => confirmRun(args.command) : undefined, confirmAst });
      await shells.approved(id); /* one question at a time: the turn waits for the answer, as for any command */
      const job = shells.get(id);
      if(job.state === 'failed' || job.state === 'killed') return `(${job.reason || job.state} - background shell ${id} not started)`;
      return `started background shell ${id}${job.state === 'pending-approval' ? ' (waits for the shell contract to be confirmed)' : ''}; full output goes to ${job.logPath}. When it ends you get a message with its exit code and last lines; wait_background blocks on it, read_file reads the log.`;
    }

    if(args.background === true) {
      if(confirmRun && !(await confirmRun(args.command))) return '(declined by user - not executed)';
      const log = `${cacheDir()}/runs/${Date.now()}.log`;
      const { output } = await runCommand(backgroundScript(args.command, log), { cwd: root });
      const [pid] = output.trim().split(' ');
      return /^\d+$/.test(pid) ? `started in the background, pid ${pid}; output goes to ${log} (read it with tail or read_file; kill ${pid} stops it)` : `error: could not start the command in the background:\n${output}`;
    }

    /* a foreground command is asked before it runs; a background one waits in pending-approval (above) */
    if(confirmRun && !(await confirmRun(args.command))) return '(declined by user - not executed)';

    const guarded = limits.bounded === false ? null : guardGrep(args.command);
    const fg = shells?.beginFg(args.command, root);
    let ran;

    try {
      /* a check piped into tail or grep must still report its own failure */
      const pipefail = !!checkOf(args.command)?.piped && shellIsShish();
      ran = await runCommand(guarded?.command ?? args.command, { cwd: root, trace: true, pipefail, onSpawn: fg?.spawned, isStopped: () => runtime.stopRequested || !!fg?.isStopped(), ...(Number(args.timeout_seconds) > 0 ? { timeoutMs: Number(args.timeout_seconds) * 1000 } : {}) });
    } finally {
      fg?.end(ran?.status ?? null, ran?.stopped);
    }

    const { output: raw, status, timedOut, trace } = ran;
    let output = guarded ? `${raw}${raw.endsWith('\n') || !raw ? '' : '\n'}${guarded.note}\n` : raw;
    if(status === 141 && checkOf(args.command)?.piped) output += '\n(exit 141: the reader closed the pipe early, e.g. head; this says nothing about the check - run it again without it)\n';
    if(/\bsh:\s*\d+:\s*Bad substitution/i.test(output))
      return `error: POSIX sh Bad substitution (plain sh does not support bash \${var//...} — use sed, tr, or awk):\n${clipMiddle(clipLines(output), limits.cmdBytes ?? MAX_CMD_BYTES)}`;
    // Hint if command starts with `cd ..` and fails (non-zero exit or "No such file")
    const cmd = args.command.trim();
    const cdDotDot = /^cd\s+\.\.(\s|$|&&)/;
    if(cdDotDot.test(cmd) && (status !== 0 || /No such file or directory/i.test(output))) {
      const hint = 'HINT: run_command already starts in the project root — do not prefix commands with "cd ..".';
      noteShellGaps({ tool: 'run_command', command: args.command, output, root });
      recordShell({ tool: 'run_command', command: args.command, output, status, timedOut, root, trace });
      return `(exit ${status}${timedOut ? ', timed out' : ''})\n${clipMiddle(clipLines(output || '(no output)'), limits.cmdBytes ?? MAX_CMD_BYTES)}${timedOut ? TIMEOUT_HINT : ''}\n\n${hint}`;
    }
    noteShellGaps({ tool: 'run_command', command: args.command, output, root });
    recordShell({ tool: 'run_command', command: args.command, output, status, timedOut, root, trace });
    return `(exit ${status}${timedOut ? ', timed out' : ''})\n${clipMiddle(clipLines(output || '(no output)'), limits.cmdBytes ?? MAX_CMD_BYTES)}${timedOut ? TIMEOUT_HINT : ''}`;
  }

  if(name === 'wait_background') {
    const shells = runtime.bgShells;
    if(!shells) return 'error: background shells are not available here';

    const secs = Math.min(600, Math.max(1, Number(args.timeout_seconds) || 120));
    const ids = Array.isArray(args.ids) ? args.ids.map(String) : typeof args.ids === 'string' && args.ids ? args.ids.split(/[\s,]+/) : [];
    if(!ids.length && !shells.active('bg').length) return 'no background shell is running';

    return formatWait(await shells.wait(ids, { timeoutMs: secs * 1000, isStopped: () => runtime.stopRequested }));
  }

  if(name === 'shell_parse') return await parseScript(args.script);

  if(name === 'shell_splice') return spliceScript(args.script, args.edits);

  if(name === 'shell_execute_harness') {
    if(typeof args.script !== 'string' || !args.script) return 'error: script is required';
    if(!harnessAvailable()) return 'error: this shish has no --ast-harness mode; use run_command';
    const gitWhy = destructiveGit(args.script);
    if(gitWhy && !confirmAst) return gitRefusal(gitWhy);

    const { output, status, rejected } = await runHarness(args.script, { cwd: root, confirm: confirmAst, group: true, isStopped: () => runtime.stopRequested });
    return rejected ? 'error: rejected by the user - the script was not run' : `(exit ${status})\n${output || '(no output)'}`;
  }

  if(name === 'ask_user') {
    if(!askUser) return '(no user prompt mechanism available)';
    return await askUser(args.question);
  }

  if(name === 'harness_command') return proposeCommand(args.command);

  /* a foreign tool name (glob, ls, cat, bash, ...) the model used out of habit */
  const alias = aliasToolCall(
    name,
    args,
    TOOLS.map(t => t.name),
  );
  if(alias.name !== name) return runTool(alias.name, alias.args, root, confirmRun, askUser, forEach, confirmAst, limits);

  return `unknown tool: ${name}`;
}

