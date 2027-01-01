/* review-options: the words of /review, read by the command and its form.
 *
 * ```js
 * const r = parseReview(['agent-1', 'history=3', 'lib/a.js']);
 * r.who;           // 'agent-1'
 * r.how.history;   // 3
 * r.paths;         // ['lib/a.js']
 * ```
 *
 * runs in the web page too, so no import that needs the harness
 */
import { isCount, parseCount } from '../count-arg.js';
import { optionFault } from './agent-options.js';

export const INCLUDE = ['prompts', 'calls', 'replies', 'reasoning', 'checks', 'output'];
/* reasoning is long: only when asked for */
export const DEFAULT_INCLUDE = INCLUDE.filter(v => v !== 'reasoning');

export const REVIEW_OPTIONS = [
  { name: 'history', values: ['all', 'none'], test: v => isCount(v), help: 'turns reported: all, none or the newest N' },
  { name: 'include', values: [...INCLUDE, 'none'], list: true, help: 'what is reported beside the diff' },
  { name: 'files', values: ['session', 'all'], help: 'changes this session wrote, or all of them' },
  { name: 'note', test: v => v.trim().length > 0, help: 'told to the reviewer' },
  { name: 'tasks', test: v => /^[\w-][\w.-]*$/.test(v), help: 'not approved: write the gaps to handoff/NAME, yes names it by the time' },
  { name: 'plan', values: ['ask', 'yes', 'no'], help: 'not approved: a planner round for the gaps' },
  { name: 'recon', values: ['yes', 'no'], help: 'the reviewer may look at the project and hand over what follows' },
];
/* /agent options that also hold for one review */
const SHARED = ['mode', 'max-chars'];

/* the problem of one name=value of /review, '' when it is fine or not ours */
export function reviewFault(name, value) {
  const o = REVIEW_OPTIONS.find(o => o.name === name);

  if(!o) return SHARED.includes(name) ? optionFault(name, value) : '';

  const bad = (o.list ? value.split(',') : [value]).find(v => !o.values?.includes(v) && !o.test?.(v));

  return bad === undefined ? '' : `${name}=: ${JSON.stringify(bad)} is not one of ${o.values?.join(', ') ?? o.help}`;
}

/* the words after /review, quotes already taken off.
 *
 *   returns  { who, paths, open, how, errors }; open holds the name=value
 *            words meant for opening a planner
 */
export function parseReview([who = '', ...words]) {
  const given = {},
    paths = [],
    open = [],
    errors = [];

  for(const w of words) {
    const m = /^([\w-]+)=([\s\S]*)$/.exec(w);

    if(!m) paths.push(...w.split(/\s+/).filter(Boolean));
    else if(SHARED.includes(m[1]) || REVIEW_OPTIONS.some(o => o.name === m[1])) {
      const fault = reviewFault(m[1], m[2]);

      if(fault) errors.push(fault);
      else given[m[1]] = m[2];
    } else open.push(w);
  }

  const { history = 'all', include, files = 'session', note = '', mode, tasks = '', plan = 'ask', recon = 'yes' } = given;
  const how = {
    history: history === 'all' ? Infinity : history === 'none' ? 0 : parseCount(history),
    include: include === undefined ? DEFAULT_INCLUDE : include.split(','),
    files,
    note,
    tasks,
    plan,
    recon: recon === 'yes',
    mode,
    maxChars: parseCount(given['max-chars'] ?? '') || undefined,
  };

  return { who, paths, open, how, errors };
}
