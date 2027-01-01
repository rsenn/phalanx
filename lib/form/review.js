/* review: the form of /review. */
import { Form, choice, keyOf, keyedSpan, spin, text } from '../form.js';
import { BRIDGES } from '../planner/agent-options.js';
import { DEFAULT_INCLUDE, INCLUDE, REVIEW_OPTIONS, reviewFault } from '../planner/review-options.js';

const field = name => ({ name, as: 'key', help: REVIEW_OPTIONS.find(o => o.name === name).help });

export class ReviewForm extends Form {
  constructor() {
    super({
      command: '/review',
      colors: { line: '#f472b6', back: '#2e1222' },
      once: ['paths', 'note'],
      fields: [
        { ...choice('word', 'reviewer', ['agent-1', ...BRIDGES], '', 'open planner ID, MODEL or bridge:SITE'), free: true, first: true, match: 'any' },
        { ...field('history'), type: 'choice', values: ['all', 'none', '3', '10'], free: true, default: 'all' },
        { ...field('include'), type: 'list', values: [...INCLUDE, 'none'], default: DEFAULT_INCLUDE.join(',') },
        { ...field('files'), type: 'choice', values: ['session', 'all'], default: 'session' },
        text('rest', 'paths', 'only these files or directories'),
        { ...field('note'), type: 'text', default: '' },
        /* no default: unset leaves the planner as it was opened */
        choice('key', 'mode', ['manual', 'auto'], '', 'ask before sending and committing'),
        { ...text('key', 'max-chars', 'size of one message'), spin: spin(1000, 100, 20000, 9999999) },
      ],
    });
  }

  faults({ words }) {
    const faults = {};

    for(const w of words) {
      const k = keyOf(w),
        fault = k ? reviewFault(k, keyedSpan(w).value) : '';

      if(fault) faults[this.field(k) ? k : ''] = fault;
    }

    return faults;
  }
}

export const reviewForm = new ReviewForm();
