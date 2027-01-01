/* review: the form of /review. */
import { Form, keyOf, keyedSpan } from '../form.js';
import { reviewFault } from '../planner/review-options.js';
import { REVIEW } from '../commands/spec/review.js';

export class ReviewForm extends Form {
  constructor() {
    super({
      ...REVIEW,
      colors: { line: '#f472b6', back: '#2e1222' },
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
