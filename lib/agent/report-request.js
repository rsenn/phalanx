/* the report a model is asked to end its turn with (/report ask,
 * doc/26_REPORT.md): the text added to its prompt, and finding it in a reply.
 */
export const ASK_TARGETS = ['off', 'main', 'workers', 'all'];

export const SECTIONS = {
  task: ['Task', 'what was asked, one or two lines'],
  done: ['Done', 'what you did, one line each'],
  changed: ['Changed', 'path - what changed'],
  checks: ['Checks', 'command - result; say what you did not check'],
  decisions: ['Decisions', 'what you chose and why'],
  open: ['Open', 'what is left or failed, or "nothing"'],
  next: ['Next', 'the next step you suggest'],
};

export const DEFAULT_SECTIONS = 'done,changed,checks,open';

const chosen = list => String(list || DEFAULT_SECTIONS).split(',').filter(s => Object.hasOwn(SECTIONS, s));

/* the text added to a prompt, '' when this role is not asked.
 *
 *   object  opts  reportAsk: 'off' | 'main' | 'workers' | 'all', reportSections
 *   string  role  'main' | 'workers'
 */
export function reportRequest(opts, role) {
  if(opts.reportAsk !== role && opts.reportAsk !== 'all') return '';

  const parts = chosen(opts.reportSections).map(s => `### ${SECTIONS[s][0]}\n- ${SECTIONS[s][1]}`);

  return [
    'When the task is done and your turn ends, finish your last reply (or the summary you give done / yield_control) with a report in exactly this format, instead of any shorter closing line. Skip it if you only answered a question and changed nothing.',
    '',
    '## Report',
    ...parts,
  ].join('\n');
}

export const withReportRequest = (text, opts, role) => {
  const ask = reportRequest(opts, role);

  return ask ? `${text}\n\n${ask}` : text;
};

/* where the report starts in a reply (its last `## Report` line), -1 without one */
export function reportStart(reply) {
  let at = -1;

  for(const m of String(reply ?? '').matchAll(/^## Report[ \t]*$/gm)) at = m.index;

  return at;
}
