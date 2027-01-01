/* handoff: the form of /handoff. */
import { Form, choice, spin, text } from '../form.js';

export class HandoffForm extends Form {
  constructor() {
    super({
      command: '/handoff',
      colors: { line: '#a78bfa', back: '#1f1838' },
      once: ['model', 'replace', 'text'],
      asked: ['local', 'size', 'replace', 'model', 'text'],
      fields: [
        choice('key', 'local', ['on', 'off'], 'off', 'the local summarizer writes it'),
        { ...text('key', 'model', 'local model for this run, implies local'), match: 'any' },
        { ...text('key', 'size', 'characters', '24000'), match: 'count', spin: spin(1000, 1000, 24000) },
        choice('key', 'replace', ['on', 'off'], 'off', 'swap the conversation for it'),
        text('tail', 'text', 'what to keep, told to the reader'),
      ],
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
