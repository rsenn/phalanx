/* what a planner chat is told, and what of its reply the harness acts on.
 *
 * ```js
 * parseReply('ok:\n```json\n{"accept": true}\n```').kind;   // 'accept'
 * ```
 *
 *   one ```json block per reply; prose around it is ignored
 *   WRITE_FILE: / PATCH_FILE: blocks instead of it are a "patch"
 */
import { mendFences } from './shell-recon.js';
import { parseAnchors } from './anchors.js';
import { fileBlocks } from './file-blocks.js';

const KINDS = ['calls', 'tasks', 'redo', 'accept', 'patch', 'probe', 'explore', 'done'];
const READ = ['read_file', 'grep', 'list_directory', 'outline'];

export const WORK_TOOLS = [...READ, 'edit_file', 'insert_above', 'replace_declaration', 'write_file'];
export const PROBE_TOOLS = [...READ, 'run_command'];

/* the name of one entry of "calls". The key is "read": a chat site with
   tools of its own takes "tool" for one of them; "tool" still counts */
export const callName = c => String(c.read ?? c.tool);

/* the last object among the ```json blocks, else the bare reply */
function lastObject(reply) {
  const text = String(reply ?? ''),
    fenced = [...text.matchAll(/```(?:json|jsonc|js|javascript|text)?[ \t]*\n([\s\S]*?)\n[ \t]*```/g)].map(m => m[1]),
    bare = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);

  for(const cand of [...fenced.reverse(), bare]) {
    try {
      const v = JSON.parse(cand);
      if(v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch(e) {}
  }
  return null;
}

/* a code block scraped with its label and line numbers as text lines:
 * "```\njson\n1\n2\n{..." -> "```json\n{...", its non-breaking
 * spaces as plain ones
 */
function dropGutter(reply) {
  const text = String(reply ?? ''),
    out = text.replace(/```[ \t]*\n(\w+)\n(?:\d+\n)+/g, '```$1\n');

  return out == text ? text : out.replace(/\u00a0/g, ' ');
}

/* reply -> { kind, value } or { kind: null, error } */
export function parseReply(raw) {
  const reply = dropGutter(mendFences(raw)),
    blocks = fileBlocks(reply);

  if(blocks.cut) return { kind: null, error: 'a WRITE_FILE: or PATCH_FILE: block has no END_FILE line, nothing was done' };

  /* unfenced content reaches us as the chat page rendered it, "# x" as "x";
     without an END_FILE the header may be only talk beside a JSON block */
  if(blocks.bare && (/^[ \t]*END_FILE[ \t]*$/m.test(blocks.rest) || (!blocks.edits.length && !lastObject(reply))))
    return { kind: null, error: `the content of ${blocks.bare} is not inside a code block, nothing was done. After the WRITE_FILE: or PATCH_FILE: line put a line ~~~~, the content, a line ~~~~, then END_FILE` };

  if(blocks.stray) return { kind: null, error: 'an END_FILE line is left over: a block content holds the fence that closed it, nothing was done. Give that block a longer fence, e.g. ~~~~~~' };

  if(blocks.edits.length) {
    /* "accept" may come along: the report asks for it, the blocks are what
       comes next */
    const also = KINDS.find(k => k !== 'accept' && k in (lastObject(blocks.rest) ?? {}));

    if(also) return { kind: null, error: `file blocks and a JSON "${also}" in one reply, send one of the two` };

    const line = /^[ \t]*CHECK:[ \t]*`?([^`\n]+?)`?[ \t]*$/m.exec(blocks.rest)?.[1];

    return { kind: 'patch', value: blocks.edits, check: line ?? lastObject(blocks.rest)?.check };
  }

  const v = lastObject(reply);

  if(!v) return { kind: null, error: 'no ```json block that parses' };

  const found = KINDS.filter(k => k in v);
  if(found.length !== 1) return { kind: null, error: `the block needs exactly one of: ${KINDS.join(', ')}` };

  const [kind] = found,
    value = v[kind];

  if((kind === 'calls' || kind === 'tasks' || kind === 'patch') && !(Array.isArray(value) && value.length && value.every(x => x && typeof x === 'object')))
    return { kind: null, error: `"${kind}" is a list of objects` };
  if((kind === 'redo' || kind === 'probe' || kind === 'explore') && !(value && typeof value === 'object')) return { kind: null, error: `"${kind}" is an object` };

  return { kind, value, check: v.check };
}

/* a planner's task -> the bounded prompt the worker gets, plus its anchors */
export function toSpec(task, id, { tools = WORK_TOOLS, tokenCap = 100000 } = {}) {
  const gate = String(task.check ?? task.gate ?? '').trim(),
    anchors = [task.anchors ?? []].flat().map(a => `anchor: ${String(a).replace(/^\s*anchor:\s*/, '')}`);

  return {
    spec: {
      id,
      goal: String(task.goal ?? ''),
      /* a new file is one the worker may touch, listed once or twice */
      files: [...new Set([task.files ?? [], task.create ?? []].flat(2).map(String))],
      create: [task.create ?? []].flat().map(String),
      tools,
      tokenCap,
      ...(gate ? { gate } : { review: true }),
      ...(task.notes ? { notes: String(task.notes) } : {}),
    },
    anchors: parseAnchors(anchors.join('\n')),
  };
}

const PERMISSIONS = { write_tests: 'write tests', build: 'build', testsuite: 'run the test suite', install: 'install', commit: 'commit', push: 'push' };

/* the first message of a chat.
 *
 *   string  goal         what the user wants, may be empty
 *   string  index        the project's file list, already fitted
 *   string  fence        the language of the reply's code block
 *   object  permissions  name -> boolean
 *   number  maxChars     size of one message either way
 */
/* a brief sent to a planner: background to keep, never a goal */
export const briefingText = brief =>
  `BRIEFING\nThis is background about the project, not a goal: plan nothing and send no block. Say in one sentence that you have it; the goal comes in a later message.\n\n${brief}`;

/* how to look at the project with tools=recon */
export const SHELL_LOOK = 'look at the project with one ```sh block of commands that only read (cat, sed -n, grep, ls, git log), not with {"calls": [...]}: I run it and send you its output.';

const LOOK_CALLS = `{"calls": [{"read": "grep", "pattern": "regex", "in": "dir/"}, {"read": "file", "path": "a.js", "from": 10, "to": 60}, {"read": "outline", "path": "a.js"}, {"read": "imports", "path": "a.js"}, {"read": "heads", "in": "doc/"}, {"read": "list", "in": "lib/"}, {"read": "condense", "path": "NOTES.md", "size": 2000, "about": "the file format"}]}
  read the project; several calls per reply, I answer them in one message; condense has the worker shorten a
  file too long to read whole (it takes a model run, ask only when a narrower call will not do)`;

export function primingText({ goal, index, permissions = {}, maxChars, fence = 'json', takenOver = false, readable = false, shellLook, shellWrite = false, explore = true }) {
  const may = Object.keys(PERMISSIONS).filter(p => permissions[p]),
    not = Object.keys(PERMISSIONS).filter(p => !permissions[p]);

  /* the goal stands whole at the end, the header only starts it */
  const first = String(goal ?? '').split('\n')[0],
    short = first.length > 80 ? `${first.slice(0, 80)}…` : first;
  const head = readable ? `» Goal: ${short || '(not stated yet)'}\n» Below: the rules for the planner, the project's file list and the goal again.\n\n` : '';
  const person = readable
    ? '\nA person follows this chat: before the block write 1 to 3 short sentences in plain language, what you learned, what you do next and why. No code or JSON in them.'
    : '';

  return `${head}You are the planner for a coding harness. You never see the files unless you ask; a small local model (the worker) edits them. Your messages are read by a program. You have no tools and no code interpreter in this chat: the JSON below is plain text that the program reads.${person}

REPLY FORMAT: exactly one \`\`\`${fence} block (except edits you make yourself: PATCH_FILE/WRITE_FILE blocks, see "patch") holding JSON, one of:
${shellLook ? `To ${SHELL_LOOK}\n  (a \`\`\`sh block, no JSON block in that reply)` : LOOK_CALLS}
{"tasks": [{"goal": "one sentence", "files": ["a.js"], "create": [], "anchors": ["a.js:12 | text of that line"], "check": "shell command that exits 0 when done", "notes": "how to do it"}]}
  bounded tasks, run in order by the worker, who sees only the task; be exact
{"patch": [{"path": "a.js", "old": "exact text", "new": "replacement"}], "check": "command"}
  a small edit I apply myself, no worker
  write it as blocks instead of JSON, they are easier to read; then no JSON block in that reply:
PATCH_FILE: \`a.js\`
\`\`\`diff
@@
 unchanged line before
-the line as it is
+the line as it shall be
 unchanged line after
\`\`\`
END_FILE
  a new file: WRITE_FILE: \`path\`, a ~~~~ code block with its whole content, END_FILE
  content outside a code block is damaged by the chat page and refused
  several blocks may follow each other; after them one line "CHECK: command"
{"probe": {"goal": "what to run or reproduce and report", "files": []}}
  the worker runs it and changes nothing
${explore ? '{"explore": {"question": "what to find out"}}\n  the worker reads the code and sends you a brief; use it for wide questions\n' : ''}{"accept": true}  or  {"redo": {a task}}
  your answer to a task report
{"done": "what was achieved"}${shellWrite ? `\nTo write files, send one \`\`\`sh block that holds only cat > PATH <<'EOF' here-documents (mkdir -p if needed), every file of the reply in it, each whole, instead of WRITE_FILE:/PATCH_FILE: blocks; the user sees the diff and decides.` : ''}

RULES
- look first, then plan; use 2 or 3 rounds of ${shellLook ? 'looking' : 'calls'}, not ten
- what I showed you is all you know of the code; never guess a path, a signature or an API, ${shellLook ? 'look it up' : 'ask with calls'}
- anchor every change at file:line with the text of that line, taken from what I showed you
- decide everything for the worker: exact names, signatures and import paths; never "optionally", "consider" or "A or B"
- name in the notes what must not change; if the project keeps a ChangeLog or TODO file, the task updates it
- a task touches few files and has a check command; the check is run by me, not by the worker
- a check must not hold git commit, git push or an install unless permitted: such a check is rejected, not run
- the worker ${may.length ? 'may: ' + may.map(p => PERMISSIONS[p]).join(', ') + '. It' : ''} must not: ${not.map(p => PERMISSIONS[p]).join(', ')}
- keep each reply under ${maxChars} characters${takenOver ? '\n- this chat is older than this session: the project on disk may differ from what you remember, look before you say done' : ''}

PROJECT FILES
${index}

GOAL
${goal || '(the user has not stated it yet)'}`;
}
