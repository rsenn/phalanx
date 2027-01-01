/**
 * apply-run: runs the scripted tasks of a handoff directory (doc/33_APPLY.md): patch, checks,
 * records, commit, push. Never forces a push, stages by name only.
 *
 * ```js
 * const queue = openQueue('/proj/handoff/x');                  // { dir, tasks, read() }
 * const commands = planCommands(queue);                       // what would run, for the approval
 * const r = await applyQueue(queue, { run, log, date, scratch, isStopped });
 * // r = { done: ['BF6b'], failed: null | { id, what, output }, rest: ['BF7a'] }
 * ```
 *
 *   function  run      (command, { cwd, timeoutMs, isStopped }) -> { output, status }
 *   function  log      one line of progress
 *   function  changed  (unifiedDiff) what was just written to the tree
 *   string    scratch  an empty directory for the steps' $T
 */
import { loadFile, open } from 'std';
import { parseBlock, parseStatus, markStatus, needs, addChangelog, applyEdit } from './apply-block.js';

const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

function read(path) {
  const text = loadFile(path);
  if(text === null) throw new Error(`cannot read ${path}`);
  return text;
}

function write(path, text) {
  const f = open(path, 'w');
  if(!f) throw new Error(`cannot write ${path}`);
  f.puts(text);
  f.close();
}

/* the scripted tasks ahead: status lines from the top until the model has to take over;
   `only` names the one task file to take */
export function openQueue(dir, only = null) {
  const statusFile = `${dir}/status.md`;
  const tasks = [];

  for(const task of parseStatus(read(statusFile))) {
    if(task.state === 'x' || task.state === '!' || (only && task.file !== only)) continue;

    const text = task.state === ' ' ? loadFile(`${dir}/${task.file}`) : null;
    const block = text === null ? null : parseBlock(text, task.id);
    if(!block) break;

    tasks.push({ ...task, block, needs: needs(text) });
  }

  return { dir, statusFile, tasks };
}

export const planCommands = ({ dir, tasks }) =>
  tasks.flatMap(({ id, block }) => [
    `# ${id}`,
    `git apply ${dir}/${block.patch}`,
    ...block.steps.map(s => s.run),
    `git commit -m ${q(block.commit)}`,
    ...block.push.map(p => `git push ${p}`),
  ]);

class Failed extends Error {
  constructor(what, output = '') {
    super(what);
    this.output = output;
  }
}

async function applyTask(task, { dir, statusFile }, { run, log, changed, date, scratch, isStopped }) {
  const { id, block } = task;
  const patch = `${dir}/${block.patch}`;
  const vars = Object.entries({ ...block.env, T: `${scratch}/${id}` })
    .map(([k, v]) => `${k}=${q(v)}`)
    .join(' ');
  let root = dir;

  const sh = async (command, { what = command, exit = 0, expect, reject, timeout = 600 } = {}) => {
    const r = await run(command, { cwd: root, timeoutMs: timeout * 1000, isStopped });
    if(isStopped?.()) throw new Failed('stopped by the user', r.output);
    if(r.status !== exit) throw new Failed(`${what}: exit status ${r.status}, expected ${exit}`, r.output);
    if(expect && !new RegExp(expect, 'm').test(r.output)) throw new Failed(`${what}: output lacks /${expect}/`, r.output);
    if(reject && new RegExp(reject, 'm').test(r.output)) throw new Failed(`${what}: output has /${reject}/`, r.output);
    return r.output;
  };

  root = (await sh('git rev-parse --show-toplevel')).trim();

  const records = [...new Set([block.changelog?.file, ...block.edits.map(e => e.file)].filter(Boolean))];
  const all = [...block.files, ...records].map(q).join(' ');

  await sh('git diff --cached --quiet', { what: 'something is already staged' });
  const dirty = (await sh(`git status --porcelain -- ${all}`)).trim();
  if(dirty) throw new Failed('files of the task are already modified', dirty);

  const touched = (await sh(`git apply --numstat ${q(patch)}`)).split('\n').flatMap(l => l.split('\t')[2] ?? []);
  if(touched.sort().join('\n') !== [...block.files].sort().join('\n')) throw new Failed('the patch and "files" differ', touched.join('\n'));
  await sh(`git apply --check --whitespace=nowarn ${q(patch)}`);

  write(statusFile, markStatus(read(statusFile), id, '~'));
  await sh(`git apply --whitespace=nowarn ${q(patch)}`);
  log(`${id}: patch applied`);
  changed?.(read(patch));

  await sh(`mkdir -p ${q(`${scratch}/${id}`)}`);
  for(const step of block.steps) {
    log(`${id}: ${step.run}`);
    await sh(`export ${vars}\n${step.run}`, { ...step, what: step.run });
  }

  /* all record edits are made before one is written: a missing line changes nothing */
  const texts = new Map(records.map(f => [f, read(`${root}/${f}`)]));
  if(block.changelog) texts.set(block.changelog.file, addChangelog(texts.get(block.changelog.file), block.changelog, date));
  for(const edit of block.edits)
    texts.set(edit.file, applyEdit(texts.get(edit.file), edit));
  for(const [file, text] of texts)
    write(`${root}/${file}`, text);

  if(records.length) changed?.(await sh(`git diff --no-color --no-ext-diff -- ${records.map(q).join(' ')}`));

  await sh(`git add -- ${all}`);
  await sh(`git commit -q -m ${q(block.commit)}`);
  const hash = (await sh('git rev-parse --short HEAD')).trim();
  log(`${id}: committed ${hash}`);

  for(const target of block.push) {
    try {
      await sh(`git push ${target.split(' ').map(q).join(' ')}`);
    } catch(e) {
      throw new Failed(`${e.message}\n(commit ${hash} is made; only the push is left)`, e.output);
    }
  }

  write(statusFile, markStatus(read(statusFile), id, 'x', `check ok, ${hash}`));
  log(`${id}: done`);
}

export async function applyQueue(queue, env) {
  const done = [];

  for(let i = 0; i < queue.tasks.length; i++) {
    const task = queue.tasks[i];
    const states = new Map(parseStatus(read(queue.statusFile)).map(t => [t.id, t.state]));
    const unmet = task.needs.find(n => states.get(n) !== 'x');

    if(unmet && states.get(unmet) === '!') {
      write(queue.statusFile, markStatus(read(queue.statusFile), task.id, '!', `needs ${unmet}`));
      env.log(`${task.id}: blocked, needs ${unmet}`);
      continue;
    }

    if(unmet) break;

    try {
      await applyTask(task, queue, env);
    } catch(e) {
      return { done, failed: { id: task.id, what: e.message, output: e.output ?? '' }, rest: rest(queue) };
    }

    done.push(task.id);
  }

  return { done, failed: null, rest: rest(queue) };
}

/* the tasks the model still has */
const rest = ({ statusFile }) =>
  parseStatus(read(statusFile))
    .filter(t => t.state === ' ' || t.state === '~')
    .map(t => t.id);
