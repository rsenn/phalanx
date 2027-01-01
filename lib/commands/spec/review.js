/* the options of /review: plain data, shown as a form by lib/form/review.js. */
import { choice, spin, text } from './fields.js';
import { BRIDGES } from '../../planner/agent-options.js';
import { DEFAULT_INCLUDE, INCLUDE, REVIEW_OPTIONS } from '../../planner/review-options.js';

const field = name => ({ name, as: 'key', help: REVIEW_OPTIONS.find(o => o.name === name).help });

export const REVIEW = {
  command: '/review',
  once: ['paths', 'note'],
  fields: [
    { ...choice('word', 'reviewer', ['agent-1', ...BRIDGES], '', 'open planner ID, MODEL or bridge:SITE'), free: true, first: true, match: 'any' },
    { ...field('history'), type: 'choice', values: ['all', 'none', '3', '10'], free: true, default: 'all' },
    { ...field('include'), type: 'list', values: [...INCLUDE, 'none'], default: DEFAULT_INCLUDE.join(',') },
    { ...field('files'), type: 'choice', values: ['session', 'all'], default: 'session' },
    text('rest', 'paths', 'only these files or directories'),
    { ...field('note'), type: 'text', default: '' },
    { ...field('plan'), type: 'choice', values: ['ask', 'yes', 'no'], default: 'ask' },
    { ...field('recon'), type: 'choice', values: ['yes', 'no'], default: 'yes' },
    { ...field('tasks'), type: 'text', default: '' },
    /* no default: unset leaves the planner as it was opened */
    choice('key', 'mode', ['manual', 'auto'], '', 'ask before sending and committing'),
    { ...text('key', 'max-chars', 'size of one message'), spin: spin(1000, 100, 20000, 9999999) },
  ],
};
