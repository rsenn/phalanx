/* brief: the form of /brief. */
import { Form, takeTo } from '../form.js';
import { parseBrief } from '../project/brief-spec.js';
import { BRIEF } from '../commands/spec/brief.js';

export class BriefForm extends Form {
  constructor() {
    super({
      ...BRIEF,
      colors: { line: '#2dd4bf', back: '#0d2826' },
    });
  }

  faults({ command, words, at }, line) {
    const error = words.length ? parseBrief(takeTo(line).line.slice(command.length)).error : undefined;

    return error ? { [at.source?.value === 'from' && !at.file ? 'file' : '']: error } : {};
  }

  /* '/brief recon 4000 state=off' from the dialog's changed values */
  lineOf({ source = '', file = '', size = '', state = '', refresh = '', focus = '', model = '' }) {
    const words = source === 'from' ? ['from', file, size] : [source === 'default' ? '' : source, size, state && `state=${state}`, refresh === 'on' ? 'refresh' : '', focus && (focus.includes('"') ? `'${focus}'` : `"${focus}"`)];

    if(model) words.push(`model=${model}`);

    return [this.command, ...words.filter(Boolean)].join(' ');
  }
}

export const briefForm = new BriefForm();
