/* scenarios: can a small local model do one delegated job; every check is
 * mechanical. See doc/19_LOCAL_SCENARIOS.md.
 *
 * ```js
 * const r = await SCENARIOS.shell(client, { task, files: {}, stdout: '3\n' }, { work: '/tmp/w' });
 * // r = { pass: true, note: '', out: '...the script...' }
 * ```
 */
import { loadFile, open, popen } from 'std';
import { mkdir, remove } from 'quickjs:os';
import { unwrapArgs, extractTextToolCalls } from '../clients/text-tool-calls.js';
import { searchTask, hitList } from './task-search.js';
import { TOOLS, executeTool } from '../agent/tool-requests.js';
import { listFiles } from './project-brief.js';
import { scorePaths } from './model-score.js';
import { JOBS } from './scenario-jobs.js';
import { modelGlobRe } from '../match.js';

const RECON_TOOLS = ['list_directory', 'read_file', 'grep', 'outline'];
export const RECON_ROUNDS = 8;

const RECON_SYSTEM = `You do reconnaissance for another assistant that cannot read the project. Find what it asks for with
the tools: grep first, then read_file around the hits. Never guess. Then answer with a handoff of at most 1500
characters with three parts: "Answer:", "Evidence:" (one file:line per claim, with the line's text) and "Not found:".`;

/** `file:line` references of `text`: how many there are and how many point into a file */
export function lineRefs(text, root) {
  const refs = [...String(text).matchAll(/([\w./-]+\.\w+):(\d+)/g)];
  const valid = refs.filter(([, path, line]) => +line <= (loadFile(`${root}/${path}`)?.split('\n').length ?? 0));
  return { refs: refs.length, valid: valid.length };
}

async function recon(client, c, { root = '.', rounds = RECON_ROUNDS }) {
  const tools = TOOLS.filter(t => RECON_TOOLS.includes(t.name));
  const messages = [
    { role: 'system', content: RECON_SYSTEM },
    { role: 'user', content: `${c.question}\n\nA search for the words of the question found these; check them with read_file before you answer:\n${hitList(await searchTask(root, c.question, 8))}` },
  ];
  let answer = '';
  let calls = 0;
  for(let round = 1; round <= rounds; round++) {
    const last = round === rounds;
    if(last) messages.push({ role: 'user', content: 'Write the handoff now from what you read.' });
    const res = await client.chat(messages, last ? { numPredict: 2048 } : { tools, numPredict: 2048 });
    /* some models write the call as text in the reply */
    if(!last && !res.toolCalls?.length) res.toolCalls = extractTextToolCalls(res.content ?? '', tools).toolCalls;
    if(last || !res.toolCalls?.length) {
      answer = (res.content ?? '').trim();
      break;
    }
    const todo = res.toolCalls.map(unwrapArgs);
    messages.push({ role: 'assistant', content: res.content ?? '', toolCalls: todo });
    for(const tc of todo) {
      calls++;
      const out = RECON_TOOLS.includes(tc.name) ? await executeTool(tc.name, tc.args, root, async () => false, null, null, null, { bounded: true }) : `error: ${tc.name} is not available`;
      messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: String(out).slice(0, 4000) });
    }
  }
  const found = c.facts.filter(f => new RegExp(f).test(answer)).length;
  const { invented } = scorePaths(answer, new Set(await listFiles(root)));
  const { refs, valid } = lineRefs(answer, root);
  return {
    pass: found === c.facts.length && !invented.length && valid === refs,
    note: `facts ${found}/${c.facts.length}, refs ${valid}/${refs}, invented ${invented.length}, calls ${calls}`,
    out: answer,
  };
}

const write = (path, text) => {
  for(let i = path.indexOf('/', 1); i > 0; i = path.indexOf('/', i + 1)) mkdir(path.slice(0, i), 0o755);
  const f = open(path, 'w');
  f.puts(text);
  f.close();
};
const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const sh = command => {
  const p = popen(command, 'r');
  const out = p.readAsString();
  return { out, status: p.close() };
};

/** the script of a reply: its first fenced block, else the whole reply */
export const scriptOf = reply => /```(?:\w+)?\n([\s\S]*?)```/.exec(reply)?.[1] ?? String(reply);

/* `script` run in `work`, which is all it can write; no network, no home */
export function runSandboxed(script, work) {
  write(`${work}/.script.sh`, script);
  const box = `bwrap --unshare-all --die-with-parent --ro-bind /usr /usr --ro-bind-try /etc/alternatives /etc/alternatives --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev --tmpfs /tmp --bind ${quote(work)} /work --chdir /work --clearenv --setenv PATH /usr/bin:/bin`;
  return sh(`timeout 10 ${box} bash .script.sh 2>/dev/null </dev/null`);
}

const SHELL_SYSTEM = `You write bash scripts. Reply with one \`\`\`bash block and nothing else. The script runs in the directory
that holds the files. It has to do every step of the task itself: change the files and print what is asked, nothing more.
globstar is off: use find or grep -r for subdirectories.`;

/* the files of `dir` with the start of their content */
const showFiles = files =>
  Object.entries(files)
    .map(([name, text]) => `--- ${name}\n${text.slice(0, 300)}`)
    .join('\n');

/* a fresh `work` with the case's files */
const layOut = (work, files) => {
  sh(`rm -rf ${quote(work)}`);
  write(`${work}/.keep`, '');
  for(const [name, text] of Object.entries(files)) write(`${work}/${name}`, text);
};

/* what a script does in a copy of the files, told to its writer */
function dryRun(script, work, files) {
  layOut(work, files);
  write(`${work}/.script.sh`, script);
  const bad = sh(`cd ${quote(work)} && bash -n .script.sh 2>&1`);
  if(bad.status !== 0) return `bash -n says:\n${bad.out.slice(0, 600)}`;
  const run = runSandboxed(script, work);
  const after = {};
  for(const name of sh(`cd ${quote(work)} && find . -type f ! -name '.*' | sort`).out.split('\n').filter(Boolean)) after[name.slice(2)] = loadFile(`${work}/${name}`) ?? '';
  return `A test run in a copy: exit status ${run.status}\nstdout:\n${run.out.slice(0, 600) || '(nothing)'}\nfiles after:\n${showFiles(after)}`;
}

/* one script, one look at what it did, then the checked run */
async function shell(client, c, { work }) {
  const files = c.files ?? {};
  const messages = [
    { role: 'system', content: SHELL_SYSTEM },
    { role: 'user', content: `${c.task}\n\nThe files:\n${showFiles(files)}` },
  ];
  const first = (await client.chat(messages, { numPredict: 2048 })).content ?? '';
  let script = scriptOf(first);
  messages.push({ role: 'assistant', content: first }, { role: 'user', content: `${dryRun(script, work, files)}\n\nCompare this with the task. If stdout and the files are what it asks for, reply only OK. Else reply with the corrected script.` });
  const second = (await client.chat(messages, { numPredict: 2048 })).content ?? '';
  const changed = /```/.test(second);
  if(changed) script = scriptOf(second);

  layOut(work, files);
  write(`${work}/.script.sh`, script);
  if(sh(`bash -n ${quote(`${work}/.script.sh`)} 2>&1`).status !== 0) return { pass: false, note: 'syntax error', out: script };

  const run = runSandboxed(script, work);
  const wrong = [];
  if(c.stdout !== undefined && run.out !== c.stdout) wrong.push('stdout');
  for(const [name, text] of Object.entries(c.expect ?? {})) if(loadFile(`${work}/${name}`) !== text) wrong.push(name);
  remove(`${work}/.script.sh`);
  const notes = [changed && 'corrected', wrong.length && `wrong: ${wrong.join(', ')}${run.status ? `, exit ${run.status}` : ''}`].filter(Boolean);
  return { pass: !wrong.length, note: notes.join(', '), out: script };
}

/* the fenced blocks and SEARCH/REPLACE halves of `prose`, numbered from 1 */
export function numberBlocks(prose) {
  const blocks = [];
  const tag = body => `[block ${blocks.push(body)}]\n\`\`\`\n${body}\n\`\`\``;
  const text = String(prose).replace(/```\w*\n([\s\S]*?)\n```|<{5,} SEARCH\n([\s\S]*?)\n={5,}\n([\s\S]*?)\n>{5,} REPLACE/g, (_, fenced, search, replace) =>
    fenced !== undefined ? tag(fenced) : `${tag(search)}\nbecomes\n${tag(replace)}`,
  );
  return { text, blocks };
}

const str = { type: 'string' };
const ref = what => ({ type: 'integer', description: `number of the block that holds ${what}` });
const def = (name, description, properties) => ({ name, description, parameters: { type: 'object', properties: { path: str, ...properties }, required: ['path', ...Object.keys(properties)] } });
const EDIT_TOOLS = [
  def('edit_file', 'Replaces existing code of a file.', { old: ref('the existing code'), new: ref('the code that replaces it') }),
  def('insert_above', 'Adds lines above an existing line.', { anchor: ref('the existing line'), text: ref('the added lines') }),
  def('write_file', 'Creates a new file.', { content: ref('the whole file') }),
];

/* one call on `files` (path -> text), which it changes; 'ok' or why not */
export function applyRef(files, blocks, prose, name, args) {
  const tool = EDIT_TOOLS.find(t => t.name === name);
  if(!tool) return `error: no tool ${name}`;
  const { path } = args;
  if(!path || !prose.includes(path)) return 'error: the text does not name that path';
  const refs = Object.keys(tool.parameters.properties).slice(1);
  const got = refs.map(k => blocks[Number(args[k]) - 1]);
  if(got.includes(undefined)) return `error: ${refs.join(' and ')} must be block numbers from 1 to ${blocks.length}`;
  if(name === 'write_file') {
    if(path in files) return 'error: the file exists';
    files[path] = `${got[0]}\n`;
    return 'ok';
  }
  const at = files[path]?.indexOf(got[0]) ?? -1;
  if(at < 0 || files[path].indexOf(got[0], at + 1) >= 0) return `error: block ${args[refs[0]]} must occur exactly once in ${path}`;
  const put = name === 'insert_above' ? `${got[1]}\n${got[0]}` : got[1];
  files[path] = files[path].slice(0, at) + put + files[path].slice(at + got[0].length);
  return 'ok';
}

async function edit(client, c) {
  const { text, blocks } = numberBlocks(c.prose);
  const files = { ...c.files };
  const messages = [
    { role: 'system', content: 'Make the edits the text asks for with tool calls. Code is given by block number; never retype it. When all edits are done, reply "done".' },
    { role: 'user', content: text },
  ];
  const results = [];
  for(let round = 1; round <= 5; round++) {
    const res = await client.chat(messages, { tools: EDIT_TOOLS, numPredict: 512 });
    if(!res.toolCalls?.length) break;
    const todo = res.toolCalls.map(unwrapArgs);
    messages.push({ role: 'assistant', content: res.content ?? '', toolCalls: todo });
    for(const tc of todo) {
      const out = applyRef(files, blocks, c.prose, tc.name, tc.args);
      results.push(`${tc.name} ${JSON.stringify(tc.args)} -> ${out}`);
      messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: out });
    }
  }
  const wrong = [...new Set([...Object.keys(files), ...Object.keys(c.expect)])].filter(p => files[p] !== (c.expect[p] ?? c.files[p]));
  const refused = results.filter(r => !r.endsWith('-> ok')).length;
  return { pass: !wrong.length, note: `calls ${results.length}, refused ${refused}${wrong.length ? `, wrong: ${wrong.join(', ')}` : ''}`, out: results.join('\n') };
}

export const SCENARIOS = { recon, shell, edit, ...JOBS };

/* how the exchange is shown: 'raw', 'pretty' or 'none' */
export const showMode = ({ verbose, pretty, quiet, color }, tty) => (verbose ? 'raw' : quiet ? 'none' : pretty || color || tty ? 'pretty' : 'none');

/* what --help says of each scenario: what the model gets and has to do */
export const ABOUT = {
  recon: 'answer a question about --root with read-only tools, as a handoff',
  shell: 'write a shell script for a task; it is run in a sandbox',
  edit: 'turn a change told in prose into edit calls by block number',
  log: 'name the first failure of a long test or build output',
  pick: 'choose the files a task has to change, checked against its commit',
  repair: "make the tool call another model's broken one meant",
  commit: 'write the commit message of a real diff',
  review: 'say whether a diff does all of its task, and what is missing',
};

export const BENCH_USAGE = `usage: scenario-bench.js [options] SCENARIO...

scenarios:
${Object.keys(SCENARIOS)
  .map(n => `  ${n.padEnd(8)}${ABOUT[n]}`)
  .join('\n')}
  all     every one of them

options:

  --model NAME      ollama model (lfm3)
  --models MASK,... every local model that matches, e.g. 'lfm3*,qwen*'
  --max-size GB     only local models below this size, e.g. 4 or 4GB
  --case ID,...     only these cases
  --list            print the cases and stop
  --repeat N        runs of each case (1)
  --rounds N        model rounds of recon (${RECON_ROUNDS})
  --think           let the model think
  --temperature X   (0)
  --num-ctx N       window (16384); another size makes ollama reload the model
  --timeout SEC     wait for one reply (900)
  --host H          (localhost)
  --port N          (11434)
  --root DIR        project of recon (.)
  --out DIR         results.md, answers and raw exchanges (./scenario-bench)
  --handoff FILE    write only FILE, a markdown report to paste into a chat
  --pretty          show what is sent and what comes back (on a terminal)
  --quiet, -q       only the result lines
  --color           highlight JSON, XML, markdown and code, also when piped
  --verbose, -v     show each request and reply as raw JSON instead
  --help, -h`;

const NUMBERS = ['repeat', 'rounds', 'temperature', 'num-ctx', 'timeout', 'port', 'max-size'];
const FLAGS = { '--color': 'color', '--pretty': 'pretty', '--quiet': 'quiet', '-q': 'quiet', '--verbose': 'verbose', '-v': 'verbose', '--think': 'think', '--list': 'list', '--help': 'help', '-h': 'help' };

/* the models of a sweep, smallest first, from `ollama list` output.
 *
 *   string  list     NAME, ID, SIZE and MODIFIED columns
 *   string  masks    comma list of globs; `lfm3` also matches lfm3:latest
 *   number  maxSize  GB as ollama shows them, 0: any
 *
 *   returns  [{ name, gb }], without cloud models (they have no size)
 */
export function sweepModels(list, masks = '', maxSize = 0) {
  const res = masks.split(',').filter(Boolean).map(modelGlobRe);
  const models = [];
  for(const line of String(list).split('\n').slice(1)) {
    const m = /^(\S+)\s+\S+\s+([\d.]+) (MB|GB)/.exec(line);
    if(!m) continue;
    const [, name, size, unit] = m;
    const gb = unit === 'GB' ? +size : size / 1000;
    if((!res.length || res.some(re => re.test(name) || re.test(name.replace(/:latest$/, '')))) && (!maxSize || gb < maxSize)) models.push({ name, gb });
  }
  return models.sort((a, b) => a.gb - b.gb);
}

/* the options and scenario names of a command line; throws on what it does not know */
export function parseBenchArgs(args) {
  const opt = { model: 'lfm3', case: '', repeat: 1, rounds: RECON_ROUNDS, temperature: 0, 'num-ctx': 16384, timeout: 900, host: 'localhost', port: 11434, root: '.', out: 'scenario-bench', handoff: '', models: '', 'max-size': 0, color: false, pretty: false, quiet: false, verbose: false, think: false, list: false, help: false };
  const names = [];
  for(let i = 0; i < args.length; i++) {
    const a = args[i];
    if(Object.hasOwn(FLAGS, a)) opt[FLAGS[a]] = true;
    else if(a.startsWith('-')) {
      const key = a.slice(2);
      if(!a.startsWith('--') || !Object.hasOwn(opt, key) || typeof opt[key] === 'boolean') throw new Error(`unknown option ${a}`);
      const value = args[++i];
      if(value === undefined) throw new Error(`${a} needs a value`);
      opt[key] = NUMBERS.includes(key) ? Number(key === 'max-size' ? value.replace(/\s*GB$/i, '') : value) : value;
      if(Number.isNaN(opt[key])) throw new Error(`${a} needs a number, not ${value}`);
    } else if(a === 'all') names.push(...Object.keys(SCENARIOS));
    else if(Object.hasOwn(SCENARIOS, a)) names.push(a);
    else throw new Error(`no scenario ${a}`);
  }
  return { opt, names };
}
