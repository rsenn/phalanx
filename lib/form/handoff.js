/* handoff: the form of /handoff. */
import { Form } from '../form.js';
import { HANDOFF } from '../commands/spec/handoff.js';

export class HandoffForm extends Form {
  constructor() {
    super({
      ...HANDOFF,
      colors: { line: '#a78bfa', back: '#1f1838' },
    });
  }

  faults({ at }) {
    const t = at.text?.value ?? '';

    return /^(size|local|replace|model)=/.test(t) ? { [t.split('=')[0]]: `not a value: ${t.split(/\s/)[0]}` } : {};
  }

  lineOf({ local = '', size = '', replace = '', text = '', model = '' }) {
    return [this.command, local === 'on' ? 'local=on' : '', model && `model=${model}`, size && `size=${size}`, replace === 'on' ? 'replace=on' : '', text].filter(Boolean).join(' ');
  }
}

export const handoffForm = new HandoffForm();
