/* scenario-jobs: one-answer jobs for a small local model, each with its
 * input in the prompt. See doc/19_LOCAL_SCENARIOS.md.
 *
 * ```js
 * const r = await JOBS.review(client, { task, diff, done: false, missing: ['test'] });
 * // r = { pass, note: 'verdict not done', out: 'VERDICT: not done\n...' }
 * ```
 */
import { popen } from 'std';
import { extractTextToolCalls, unwrapArgs } from '../clients/text-tool-calls.js';
import { listFiles } from './project-brief.js';
import { searchTask, hitList } from './task-search.js';
import { pathsIn, scorePaths } from './model-score.js';

/* the most characters of a log or diff that is sent */
const INPUT_CHARS = 24000;
const PICK_MAX = 6;

const ask = async (client, system, user, numPredict = 1024) => (await client.chat([{ role: 'system', content: system }, { role: 'user', content: user }], { numPredict })).content?.trim() ?? '';
const sh = command => {
  const p = popen(command, 'r');
  const out = p.readAsString();
  p.close();
  return out;
};
/* the code of one commit of `root`, without its message, tests and notes */
export const commitDiff = (root, commit) => sh(`git -C '${root}' show --format= '${commit}' -- lib tools repl.js`).slice(0, INPUT_CHARS);
const commitFiles = (root, commit) => sh(`git -C '${root}' show --format= --name-only '${commit}' -- lib tools repl.js`).split('\n').filter(Boolean);
const baseOf = p => p.slice(p.lastIndexOf('/') + 1);

/* a case's log: its lines, with `filler` passing lines around them */
export function logOf({ log, filler = 0 }) {
  const ok = Array.from({ length: filler }, (_, i) => `ok ${i + 1} - tests/test-part-${i + 1}.js (${(i * 7) % 90} ms)`);
  return [...ok.slice(0, filler >> 1), ...log, ...ok.slice(filler >> 1)].join('\n');
}

/* TEST, AT and ERROR of a triage answer against the case and its log */
export function checkTriage(answer, c, log) {
  const field = name => new RegExp(`^${name}:\\s*\`?(.*?)\`?\\s*$`, 'mi').exec(answer)?.[1] ?? '';
  const wrong = [];
  if(!field('TEST').includes(c.test)) wrong.push('TEST');
  if(!field('AT').includes(c.at)) wrong.push('AT');
  const error = field('ERROR');
  if(!new RegExp(c.error).test(error)) wrong.push('ERROR');
  if(error && !log.includes(error)) wrong.push('line not in the log');
  return wrong;
}

async function log(client, c) {
  const text = logOf(c).slice(-INPUT_CHARS);
  const out = await ask(client, 'You read the output of a test or build run and report the first real failure. Reply with exactly three lines:\nTEST: the failing test, file or target\nAT: file:line where it failed\nERROR: the error line, copied from the output', text);
  const wrong = checkTriage(out, c, text);
  return { pass: !wrong.length, note: wrong.length ? `wrong: ${wrong.join(', ')}` : '', out };
}

/* how many of the `wanted` paths the answer names; more than PICK_MAX fails */
export function checkPick(answer, wanted, known) {
  const { invented } = scorePaths(answer, known);
  const named = pathsIn(answer);
  const found = wanted.filter(w => named.includes(w)).length;
  return { pass: found === wanted.length && named.length <= PICK_MAX && !invented.length, note: `found ${found}/${wanted.length}, named ${named.length}, invented ${invented.length}` };
}

/* the harness searches first: the model chooses from a short list */
async function pick(client, c, { root = '.' }) {
  const found = await searchTask(root, c.task);
  const out = await ask(client, `You choose which files have to be changed to do a task. A search found the candidates below, each with its header and matching lines. Reply with at most ${PICK_MAX} of their paths, one per line, most likely first, nothing else. Name every file that needs an edit: the code and also help or key tables that list it.`, `Candidates:\n${hitList(found)}\n\nTask: ${c.task}`);
  const wanted = commitFiles(root, c.commit);
  const r = checkPick(out, wanted, new Set((await listFiles(root)).concat(wanted)));
  const listed = wanted.filter(w => found.some(f => f.path === w)).length;
  return { ...r, note: `${r.note}, in list ${listed}/${wanted.length}`, out };
}

/* a repaired call: the tool's name and exactly the intended arguments */
export function checkRepair(call, expect) {
  if(!call) return 'no call';
  if(call.name !== expect.name) return `tool ${call.name}`;
  const keys = [...new Set([...Object.keys(call.args), ...Object.keys(expect.args)])];
  const wrong = keys.filter(k => JSON.stringify(call.args[k]) !== JSON.stringify(expect.args[k]));
  return wrong.length ? `wrong: ${wrong.join(', ')}` : '';
}

async function repair(client, c) {
  const { TOOLS } = await import('../agent/tool-requests.js');
  const tools = TOOLS.filter(t => c.tools.includes(t.name));
  const res = await client.chat(
    [
      { role: 'system', content: 'A tool call of another model is broken. Make the call it meant, with the values unchanged.' },
      { role: 'user', content: c.broken },
    ],
    { tools, numPredict: 1024 },
  );
  const call = res.toolCalls?.[0] ?? extractTextToolCalls(res.content, tools).toolCalls?.[0];
  const fixed = call && unwrapArgs(call);
  const wrong = checkRepair(fixed, c.expect);
  return { pass: !wrong, note: wrong, out: fixed ? `${fixed.name} ${JSON.stringify(fixed.args)}` : (res.content ?? '') };
}

/* a commit message: subject form, every changed file named, none invented */
export function checkMessage(message, files, known) {
  const wrong = [];
  const subject = message.split('\n')[0];
  if(!/^(feat|fix|docs|test|refactor|chore|perf|build)(\([\w-]+\))?: \S/.test(subject) || subject.length > 72) wrong.push('subject');
  const missing = files.filter(f => !message.includes(baseOf(f)));
  if(missing.length) wrong.push(`not named: ${missing.map(baseOf).join(' ')}`);
  const { invented } = scorePaths(message, known);
  if(invented.length) wrong.push(`invented: ${invented.join(' ')}`);
  return wrong;
}

/* the order follows the diff: put before it, a small model repeats the diff */
async function commit(client, c, { root = '.' }) {
  const order = 'Write the commit message of the diff above, do not repeat the diff. The first line says what changes for the user, at most 72 characters, like "fix: the list keeps its scroll position"; its prefix is feat, fix, refactor, docs or test. Then an empty line, then one "* file (function): what changed." entry for every changed file.';
  const res = await client.chat([{ role: 'user', content: `${commitDiff(root, c.commit)}\n\n${order}` }], { numPredict: 4096 });
  const out = res.content?.trim() ?? '';
  const files = commitFiles(root, c.commit);
  const wrong = checkMessage(out, files, new Set([...(await listFiles(root)), ...files]));
  return { pass: !wrong.length, note: wrong.join('; '), out };
}

/* `VERDICT: done` or `not done`, and what a not-done answer has to name */
export function checkReview(answer, c) {
  const verdict = /VERDICT:\s*\**\s*(not[ -]done|done)/i.exec(answer)?.[1].toLowerCase();
  if(!verdict) return 'no verdict';
  if((verdict === 'done') !== c.done) return `verdict ${verdict}`;
  return c.done || c.missing.every(m => new RegExp(m, 'i').test(answer)) ? '' : 'omission not named';
}

async function review(client, c) {
  const out = await ask(client, 'You check whether a diff does all of its task. Check each thing the task asks for against the diff. Reply "VERDICT: done" or "VERDICT: not done", then "MISSING:" with what the task asks for that the diff does not do, or "nothing".', `Task: ${c.task}\n\nDiff:\n${c.diff.join('\n')}`, 600);
  const wrong = checkReview(out, c);
  return { pass: !wrong, note: wrong, out };
}

export const JOBS = { log, pick, repair, commit, review };
