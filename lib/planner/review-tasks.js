/* review-tasks: what follows a review that did not approve: handoff files,
 * a planner round, or nothing.
 *
 * ```js
 * const gaps = [{ title: 'fix readdir', prompt: 'sort the names', check: 'qjsm tests/t.js' }];
 *
 * writeReviewTasks(root, 'zip', gaps);  // { dir: 'handoff/zip', count: 1 }
 * ```
 *
 * the layout is status.md, prompt.txt and one task-T<n>.txt per gap
 */
import { existsSync, mkdirSync, writeFileSync } from 'fs';

const stamp = (d = new Date()) => d.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');

/* a directory no earlier handoff holds: zip, zip-2, zip-3 */
function freeDir(root, name) {
  let dir = `handoff/${name}`;

  for(let n = 2; existsSync(`${root}/${dir}`); n++) dir = `handoff/${name}-${n}`;

  return dir;
}

const taskText = ({ title, prompt, check }, id, root) =>
  [`Task ${id}: ${title}`, `Project: ${root}`, '', prompt, '', ...(check ? [`Check: ${check}`, ''] : []), 'Rules: follow the project\'s CLAUDE.md. Commit only your own files.', ''].join('\n');

/* the reviewer's gaps as tasks; no usable list: one task from the summary */
export function gapTasks(tasks, summary = '') {
  const list = [tasks ?? []]
    .flat()
    .map(t => ({ title: String(t?.title ?? '').trim(), prompt: String(t?.prompt ?? '').trim(), check: String(t?.check ?? '').trim() }))
    .filter(t => t.title || t.prompt)
    .map(t => ({ ...t, title: t.title || t.prompt.split('\n')[0].slice(0, 80), prompt: t.prompt || t.title }));

  if(list.length || !summary.trim()) return list;

  return [{ title: 'fix what the review found', prompt: summary.trim(), check: '' }];
}

/* write the handoff.
 *
 *   string    root   the project directory
 *   string    name   directory under handoff/, `yes` takes the time
 *   object[]  tasks  of gapTasks()
 *
 *   returns  { dir, count }, dir relative to root
 */
export function writeReviewTasks(root, name, tasks) {
  const dir = freeDir(root, name === 'yes' ? `review-${stamp()}` : name),
    ids = tasks.map((_, i) => `T${i + 1}`);

  if(!existsSync(`${root}/handoff`)) mkdirSync(`${root}/handoff`);
  mkdirSync(`${root}/${dir}`);
  tasks.forEach((t, i) => writeFileSync(`${root}/${dir}/task-${ids[i]}.txt`, taskText(t, ids[i], root)));
  writeFileSync(`${root}/${dir}/status.md`, ids.map(id => `- [ ] ${id} task-${id}.txt\n`).join(''));
  writeFileSync(
    `${root}/${dir}/prompt.txt`,
    [
      `Goal: close the gaps a review found in ${root}.`,
      '',
      `Read ${dir}/status.md. Take the first line marked [~], else the first [ ].`,
      'For a [~] task run its check first and mark it [x] if it passes.',
      'Mark it [~], carry out its task file including the check, then mark it [x],',
      'or [!] with the reason. Go on with the next open task, in order. Stop when',
      'none is open or a failed task blocks the rest.',
      '',
    ].join('\n'),
  );

  return { dir, count: tasks.length };
}

/* the goal of the planner round that follows a review */
export const gapGoal = (summary, gaps) =>
  [
    'Your review did not approve the changes. Look into each gap in the project first, decide how to close it, then have the worker do it and check it.',
    '',
    summary.trim(),
    '',
    ...gaps.map((g, i) => `${i + 1}. ${g.title}${g.check ? ` (check: ${g.check})` : ''}`),
  ].join('\n');

const CHOICES = ['Plan the fixes', 'Write them as tasks', 'No'];

/* act on a review's result.
 *
 *   object    end    agent.review(): { ok, summary, gaps, root }
 *   object    how    parseReview().how: tasks, plan
 *   object    does   choose(question, choices) -> index, absent when nobody
 *                    can be asked; run(goal) a planner round; say(text)
 *
 * plan=ask, the default, asks; plan=yes runs the round unasked
 */
export async function afterReview({ ok, summary, gaps, root }, { tasks = '', plan = 'ask' } = {}, { choose, run, say }) {
  if(ok || !gaps?.length) return;

  const write = name => {
    const { dir, count } = writeReviewTasks(root, name, gaps);

    say(`${count} task(s) written, start them with: @${dir}/prompt.txt`);
  };

  if(tasks) write(tasks);

  if(plan === 'yes') return run(gapGoal(summary, gaps));
  if(plan !== 'ask' || !choose) return;

  const k = await choose('The review did not approve. What next?', tasks ? ['Plan the fixes', 'No'] : CHOICES);

  if(k === 0) return run(gapGoal(summary, gaps));
  if(k === 1 && !tasks) write('yes');
}
