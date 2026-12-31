/**
 * Native tool schemas (`TOOLS`, passed as `tools` to client.chat()/
 * chatStream() - see doc/17_ARCHITECTURE.md section 8) and their execution (`executeTool()`), for
 * the tool-calling loop in repl.js (`runToolLoop()`) - replaces the
 * earlier LIST:/READ:/RUN: plain-text-in-the-reply-body protocol with
 * real, provider-native function calling.
 */

import { listFiles, resolveBase, readFile } from './tool-read.js';
import { writablePath, scratchHint, pathError, writeFile, shellQuote, insertAbove, nearDuplicates, editFile } from './file-edit.js';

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

const MAX_CMD_BYTES = limitOf('cmdBytes');

/**
 * `text` cut to about `max` chars from the middle: the head (a third) and the tail (two thirds) stay, since the
 * error or the result of a command is at the end. Short text comes back unchanged.
 *
 * ```js
 * clipMiddle('a'.repeat(100) + 'END', 30);   // 'aaaaaaaaaa
... (73 chars cut) ...
aaaaaaaaaaaaaaaaaaaEND'
 * ```
 */
export function clipMiddle(text, max) {
  if(text.length <= max) return text;

  const head = Math.floor(max / 3);
  const tail = max - head;
  return `${text.slice(0, head)}\n... (${text.length - max} chars cut) ...\n${text.slice(text.length - tail)}`;
}

/** what the model is told when a command was killed by the time limit */
export const TIMEOUT_HINT = '\nHINT: the command ran into the time limit and was killed. Do not run it again unchanged: narrow it (test ONE file or a dry-run, head, grep -m, a smaller batch), give it more time with timeout_seconds (at most 600), or run it with background: true and read the log it names.';
const MAX_GREP_LINES = 60;
const MAX_GREP_BYTES = 4096;
/**
 * A tool result cut to its first `caps[name]` lines (a sub-agent's small model drowns in a long one); other tools and short
 * results unchanged.
 *
 *   capLines('list_directory', 'a\nb\nc', { list_directory: 2 })   // 'a\nb\n... (output truncated to save context. Please narrow your search.)'
 */
const MAX_RANGES = limitOf('maxRanges');

/**
 * run_command output over 150 lines (and 4 KB) keeps the first 100 and the last 20 lines, with the count between.
 *
 *   clipLines(threeHundredLines)   // lines 1-100, '... (300 lines; 180 omitted ...)', lines 281-300
 */
export function clipLines(text, max = 150, head = 100, tail = 20) {
  const s = String(text ?? '');
  if(s.length <= 4096) return s;

  const lines = s.split('\n');
  if(lines.length <= max) return s;

  const gone = lines.length - head - tail;
  return `${lines.slice(0, head).join('\n')}\n... (${lines.length} lines; ${gone} omitted: narrow it with grep or head, or redirect it to a file and read_file a range)\n${lines.slice(-tail).join('\n')}`;
}

export function capLines(name, output, caps) {
  const n = caps?.[name];
  const text = String(output ?? '');
  if(!n) return output;

  const lines = text.split('\n');
  return lines.length <= n ? output : `${lines.slice(0, n).join('\n')}\n... (output truncated to save context. Please narrow your search.)`;
}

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

/* read_file as the bounded guard needs it (<=400 lines per call, start and end required) */
const READ_FILE_BOUNDED = {
  name: 'read_file',
  description: 'Reads a bounded slice of a file (path relative to the project root). Always pass 1-based start and end (<=400 lines per call); omitted start/end defaults to lines 1-400.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'e.g. "lib/path.h"' },
      start: { type: 'integer', description: 'first line to read (1-based, required)' },
      end: { type: 'integer', description: 'last line to read (1-based, required, max 400 lines)' },
      ranges: { type: 'array', items: { type: 'array', items: { type: 'integer' } }, description: 'several slices of the file in one call, e.g. [[10,40],[200,230]] (at most 6; instead of start/end)' },
    },
    required: ['path', 'start', 'end'],
  },
};

/** `{ name, description, parameters }` triples - see 17_ARCHITECTURE.md section 8's shared
    message/tool-use format; passed straight through to whichever wire
    shape a given client needs (OllamaClient#toTools()/OpenAIClient#toTools()/
    GeminiClient's functionDeclarations wrapping). */
/* The descriptions carry the guards the session triage asked for (2026-12-09, agnes and nemotron-3-ultra turnarounds): results over
   4 KB (19 of 30 failed nemotron turns), the same or an overlapping call again, a missing path tried again, timeouts rerun unchanged. */
export const TOOLS = [
  {
    name: 'list_directory',
    description: 'Lists the source files (and README*) under a directory, recursively, newest first, at most 300 entries. On a big tree give a subdirectory, or use grep or run_command (find -name).',
    parameters: {
      type: 'object',
      properties: { dir: { type: 'string', description: 'Directory relative to the project root, e.g. "." or "lib/path"' } },
      required: ['dir'],
    },
  },
  READ_FILE_BOUNDED,
  {
    name: 'outline',
    description: 'Lists the functions, classes, macros or headings of one file with their line numbers (e.g. "324: static int tar_step_create(...)"). Use it before read_file on a big file: it shows where to read, so you do not page through the file.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'file relative to the project root' } }, required: ['path'] },
  },
  {
    name: 'grep',
    description: 'Searches files for a regular expression (grep -rn); returns "file:line/text" matches, at most 60 lines and capped at ~4,000 bytes output. Use it first to find where something is, instead of reading whole files; give a path to narrow it. Not the command-line grep: no flags (-r, -i, --version), only the regex in pattern.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'regular expression' },
        path: { type: 'string', description: 'file or directory to search, default project root (--root)' },
        context: { type: 'integer', description: 'lines to show around each match, 0-5 (default 0): saves a read_file' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'insert_above',
    description:
      'Inserts new line(s) directly above an existing line of a file, e.g. a comment above a function declaration. Nothing existing is changed or removed. anchor must identify that line (copy it, or its beginning, from read_file) and occur exactly once in the file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'file to edit, relative to the project root' },
        anchor: { type: 'string', description: 'text of the existing line to insert above (unique in the file)' },
        text: { type: 'string', description: 'the new line(s) to insert' },
      },
      required: ['path', 'anchor', 'text'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Edits an existing file by replacing old_string with new_string. old_string must be the exact existing text (copy it from read_file) and must occur exactly once - include a neighbouring line to make it unique. To only add lines, use insert_above instead. old_string and new_string must differ. Changes are applied immediately.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'file to edit, relative to the project root' },
        old_string: { type: 'string', description: 'exact text to replace (unique in the file)' },
        new_string: { type: 'string', description: 'replacement text' },
        edits: { type: 'array', description: 'several edits of this file in one call, instead of old_string/new_string: [{old_string, new_string}, ...]; applied in order, all or none', items: { type: 'object', properties: { old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['old_string', 'new_string'] } },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'CRITICAL: creates NEW files only. If the file exists the call FAILS - change existing files with edit_file or insert_above, never by writing them again.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'file to write, relative to the project root' },
        content: { type: 'string', description: 'complete file content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'for_each',
    description:
      'Runs the same task once for each item of a list, every item in its own fresh, short conversation (with all the file tools). Use it whenever a job repeats over many things - every function in a header, every file in a directory - instead of doing them all yourself in one go: the results are much more reliable that way. Write the task once with {item} where the item goes; each run reads the files it needs itself, so the task should say where to look.',
    parameters: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'string' }, description: 'the items, e.g. function names or file paths' },
        task: { type: 'string', description: 'what to do for one item, e.g. "In lib/path.h add a 1-2 line comment above the declaration of {item}, based on what lib/path/{item}.c does"' },
      },
      required: ['items', 'task'],
    },
  },
  {
    name: 'run_command',
    description:
      'Runs a shell script in the project root (--root) and returns its combined stdout+stderr and exit code (sh syntax: pipes, &&, heredocs). Use it for git (status/diff/log), builds and tests, and to cut big files down (head, tail, sed -n, grep -n). Plain sh: no `source`, no bash-isms. Output over about 32KB is cut (head and tail kept): filter it in the command. A command is killed after 20 s: never rerun a timed-out command unchanged, narrow it or run it with background: true (returns a log file). The user approves each script before it runs. Commands ALWAYS start at the project root — do NOT prefix with "cd .." or "cd ../".',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell script to execute - one line or many (run from project root, no cd .. needed)' },
        timeout_seconds: { type: 'number', description: 'Time limit, default 120, at most 600; the whole process group is killed when it runs out. Builds and test runs may need more than the default.' },
        background: { type: 'boolean', description: 'If true, the command runs as a background shell and the call returns at once with its id and a log file. When it ends, a "[harness] background shell ..." message with its exit code and last lines arrives with your next turn; read more of the log with read_file, or block on it with wait_background. For jobs that take longer than the time limit.' },
      },
      required: ['command'],
    },
  },
  {
    name: 'wait_background',
    description: 'Waits for background shells (started with run_command background: true) to finish and returns, for each, its state, exit code, elapsed time, log path and last lines. Without ids it waits for every active background shell. At the timeout it returns what is still running instead of failing; then call it again or carry on.',
    parameters: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'shell ids such as "bg-1"; omit to wait for all active background shells' },
        timeout_seconds: { type: 'number', description: 'give up waiting after this long, default 120, at most 600' },
      },
    },
  },
  {
    name: 'shell_parse',
    description: 'Parses a shell script with shparse and returns its AST as JSON (every node has a byte range `range: [start, end]`). Nothing runs. Use it to find the exact bytes of a command or word before shell_splice.',
    parameters: {
      type: 'object',
      properties: { script: { type: 'string', description: 'Shell script to parse' } },
      required: ['script'],
    },
  },
  {
    name: 'shell_splice',
    description: 'Replaces byte ranges of a shell script and returns the new script (nothing runs). Offsets are UTF-8 byte offsets as in shell_parse; ranges must not overlap.',
    parameters: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'The original script' },
        edits: {
          type: 'array',
          description: 'Replacements',
          items: {
            type: 'object',
            properties: { start: { type: 'integer' }, end: { type: 'integer' }, text: { type: 'string', description: 'replaces bytes start..end (end exclusive)' } },
            required: ['start', 'end', 'text'],
          },
        },
      },
      required: ['script', 'edits'],
    },
  },
  {
    name: 'shell_execute_harness',
    description: 'Runs a shell script through shish\'s AST filter: dangerous commands are intercepted and the user is asked before anything runs. Returns the exit code and combined output, or "rejected" if the user said no.',
    parameters: {
      type: 'object',
      properties: { script: { type: 'string', description: 'Shell script to execute' } },
      required: ['script'],
    },
  },
  {
    name: 'ask_user',
    description: 'Asks the human user a question and waits for the typed answer - use when the task is ambiguous or information is missing that only the user has.',
    parameters: {
      type: 'object',
      properties: { question: { type: 'string', description: 'The question to ask the user' } },
      required: ['question'],
    },
  },
  {
    name: 'yield_control',
    description: 'Call this when you have finished a logical sub-task. It will stop the tool loop, summarize your progress, and suggest the next prompt to the user. Do not start the next task yourself.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'What you just completed.' },
        suggested_next_prompt: { type: 'string', description: 'The exact prompt the user should run next.' },
      },
      required: ['summary', 'suggested_next_prompt'],
    },
  },
  {
    name: 'restart_harness',
    description:
      'Restarts phalanx itself with the current session (messages, model, mode). Call it after changing its own files. When it runs from the source tree it first runs smoke.sh; if that fails the restart is refused, this session stays as it is and the failure output comes back so you can fix it. If the new version dies at startup anyway, the version this one started from is run instead.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'load_skill',
    description: 'Loads a skill (an instruction file for a kind of task, named in the system prompt) and returns its text; follow it for the rest of the task. Load a skill once; an unknown name lists the skills.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The skill name, e.g. "comment-style"' },
      },
      required: ['name'],
    },
  },
  {
    name: 'spawn_agent',
    description:
      'Spawns a sub-agent with an isolated conversation to handle a bounded task, on a cheaper model where one is available (documentation, build wiring, summaries, simple repetitive jobs). The sub-agent runs with read-only tools when read_only is true, and returns only its final summary to the parent conversation. Start independent jobs together: several spawn_agent calls with background: true in the same reply, since every reply costs one tool round.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The task for the sub-agent to perform' },
        kind: {
          type: 'string',
          enum: ['docs', 'build', 'summary', 'repetitive', 'other'],
          description:
            'What kind of job it is: docs (documentation), build (build-system wiring), summary (summarizing files or logs), repetitive (simple repeated edits). The harness picks the weaker model that did this kind best before',
        },
        model: {
          type: 'string',
          description:
            'Usually leave empty so the harness chooses by kind. Optional model name to use for the sub-agent, with its provider in front when it is another than yours (gemini:NAME, groq:NAME, ollama:NAME, bridge:SITE); "standby" uses the warm standby model of the gateway (when /standby is on), which spares the main model\'s quota',
        },
        stateless: { type: 'boolean', description: 'With files: the harness reads them and feeds each to the sub-agent model, which then has NO tools and only answers the task from the text (at most 60 files, notes per file). Leave it out for the normal sub-agent that explores with read_file, grep and list_directory.' },
        files: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Paths, directories or globs under the project root the sub-agent should start from (with stateless: true they are read and ingested instead).',
        },
        max_turns: { type: 'integer', description: 'Maximum tool-calling rounds for the sub-agent (default 10)' },
        read_only: { type: 'boolean', description: 'If true, restrict the sub-agent to read-only tools (default false)' },
        background: { type: 'boolean', description: 'If true, the call returns at once and the sub-agent runs while you continue; its result arrives later as a message and your answer waits for it. Use it for independent jobs on different files.' },
      },
      required: ['task'],
    },
  },
];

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

/* an optional `done` tool for models that call tools reliably; TOOLS stays as it is, a caller adds it with withDoneTool */
export const DONE_TOOL = {
  name: 'done',
  description: 'Call this once the task is finished and nothing is left to change. It ends the turn; put the result in summary.',
  parameters: { type: 'object', properties: { summary: { type: 'string', description: 'What was done, in a few lines.' } }, required: ['summary'] },
};

/** `tools` plus the done tool when `enabled` (never twice) */
export const withDoneTool = (tools, enabled = false) => (enabled && !tools.some(t => t.name === 'done') ? [...tools, DONE_TOOL] : tools);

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
    const cmd = isFile
      ? `grep ${flags}${around ? ` -C ${around}` : ''} -- ${shellQuote(args.pattern)} ${shellQuote(target)} 2>&1 | head -n ${MAX_GREP_LINES}`
      : `GREP=/usr/bin/grep; [ -x "$GREP" ] || GREP=grep; "$GREP" ${flags}${around ? ` -C ${around}` : ''} ${GREP_EXCLUDES} -- ${shellQuote(args.pattern)} ${shellQuote(target)} 2>&1 | head -n ${MAX_GREP_LINES}`;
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

  /* a foreign tool name (glob, ls, cat, bash, ...) the model used out of habit */
  const alias = aliasToolCall(
    name,
    args,
    TOOLS.map(t => t.name),
  );
  if(alias.name !== name) return runTool(alias.name, alias.args, root, confirmRun, askUser, forEach, confirmAst, limits);

  return `unknown tool: ${name}`;
}

/**
 * read_file for a session with /bounded off: the whole file by default, a slice only when asked, no 120-line cap.
 *
 *   unboundedTools(TOOLS)   // the same list, its read_file takes just `path` (start, end and ranges optional)
 */
export function unboundedTools(tools) {
  return tools.map(t =>
    t.name !== 'read_file'
      ? t
      : {
          name: 'read_file',
          description: 'Reads a file (path relative to the project root): the whole file by default, or a slice when you pass 1-based start and end. A file over the size limit must be read in slices.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'e.g. "lib/path.h"' },
              start: { type: 'integer', description: 'first line to read (1-based, optional)' },
              end: { type: 'integer', description: 'last line to read (1-based, optional)' },
              ranges: t.parameters.properties.ranges,
            },
            required: ['path'],
          },
        },
  );
}
