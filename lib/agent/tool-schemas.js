/* read_file as the bounded guard needs it (<=400 lines per call, start and end required) */
import { optionUsage } from '../planner/agent-options.js';
export const READ_FILE_BOUNDED = {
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

/* The descriptions carry the guards the session triage asked for (2026-12-09, agnes and nemotron-3-ultra turnarounds): results over
   4 KB (19 of 30 failed nemotron turns), the same or an overlapping call again, a missing path tried again, timeouts rerun unchanged. */
/* `{ name, description, parameters }` triples, passed as they are to the
   client, which gives them its wire shape (doc/17_ARCHITECTURE.md 8) */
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
    name: 'replace_declaration',
    description: 'Replaces one whole JavaScript declaration (.js, .mjs, .cjs), found by name: a top-level function, class or const, or Class.method. Give only the new text, no old code. Prefer it to edit_file when you rewrite a whole function. The comment above it stays unless text starts with a comment.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'file to edit, relative to the project root' },
        name: { type: 'string', description: 'e.g. "outlineOf" or "Agent.resend"' },
        text: { type: 'string', description: 'the whole new declaration, with "export" if it had it' },
      },
      required: ['path', 'name', 'text'],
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
    name: 'harness_command',
    description:
      'Runs one phalanx command for the user, after they agree: to hand work to a web chat (bridge:SITE, e.g. bridge:deepseek) as an agent. Commands: "/review ID|MODEL [chat=URL] [plan=ask|yes|no]" the chat reviews your changes and can start a planner round; "/planner MODEL [chat=URL|new] GOAL" the chat plans and you carry out its tasks; "/agent MODEL [name=value ...]" opens an agent (there is no "new" word: chat=new starts a new web chat); "/agent set ID tools=emulated|recon write=files|heredoc style=terse|readable live=on|off" reconfigures it; "/say ID TEXT" prompts it, and steers it with what to do next; "/agent list|show ID|close ID"; "/monitor ID [on|off|show|ask|auto]". Options of /agent: ' + optionUsage() + '. Its reply comes back to you: list, show, close and set as the result; the others run after your turn (end it then) and their outcome is your next message.',
    parameters: {
      type: 'object',
      properties: { command: { type: 'string', description: 'The command line, starting with /' } },
      required: ['command'],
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

/* an optional `done` tool for models that call tools reliably; TOOLS stays as it is, a caller adds it with withDoneTool */
export const DONE_TOOL = {
  name: 'done',
  description: 'Call this once the task is finished and nothing is left to change. It ends the turn; put the result in summary.',
  parameters: { type: 'object', properties: { summary: { type: 'string', description: 'What was done, in a few lines.' } }, required: ['summary'] },
};

export const withDoneTool = (tools, enabled = false) => (enabled && !tools.some(t => t.name === 'done') ? [...tools, DONE_TOOL] : tools);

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
