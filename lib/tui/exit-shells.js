/**
 * exit-shells: the question asked when the session ends while shell jobs run.
 *
 * ```js
 * const k = await repl.choose(exitQuestion(jobs), EXIT_OPTIONS);   // 0 stop and exit, 1 background and exit, 2 stay
 * ```
 *
 * The three answers: 1 "Exit and stop tasks" (the default), 2 "Move to background and exit" (the jobs outlive
 * the session, their logs stay on disk), 3 "Stay". Esc is Stay.
 */

export const EXIT_OPTIONS = ['Exit and stop tasks', 'Move to background and exit', 'Stay'];

const MAX_LISTED = 5;

/** the question text: a title, the running jobs (command cut at `width`) and a count of the rest */
export function exitQuestion(jobs, width = 60) {
  const cut = c => {
    const t = c.replace(/\s+/g, ' ');
    return t.length > width ? `${t.slice(0, width - 1)}…` : t;
  };

  return [
    'Background work is running',
    'The following will stop when you exit:',
    ...jobs.slice(0, MAX_LISTED).map(j => `  ${j.id}  ${cut(j.command)}`),
    ...(jobs.length > MAX_LISTED ? [`  … and ${jobs.length - MAX_LISTED} more`] : []),
  ].join('\n');
}
