/* brief: the form of /brief. */
import { Form, choice, quoted, spin, takeTo, text } from '../form.js';
import { CONTEXT_LINES, MODES, PRELOAD, SECTIONS, parseBrief } from '../project/brief-spec.js';

/* /brief show|save|copy are actions, not forms */
const SOURCES = MODES.filter(m => m !== 'show' && m !== 'save');
const NOT_FROM = { field: 'source', not: 'from' };

export class BriefForm extends Form {
  constructor() {
    super({
      command: '/brief',
      colors: { line: '#2dd4bf', back: '#0d2826' },
      once: ['file', 'focus', 'model'],
      actions: ['show', 'save', 'copy', '?'],
      asked: ['source', 'file', 'size', 'focus', 'state', 'refresh', 'model'],
      fields: [
        { ...choice('word', 'source', ['default', ...SOURCES], 'default', 'default explores, then recons'), first: true },
        { ...text('rest', 'file', 'the doc file to follow'), when: { field: 'source', equals: 'from' } },
        { ...text('word', 'size', 'characters, e.g. 6000 or 6k'), match: 'count', alias: 'max-chars', spin: spin(1000, 1000, 6000) },
        { ...choice('flag', 'refresh', ['on', 'off'], 'off', 'build again'), when: NOT_FROM },
        { ...text('quoted', 'focus', 'what the brief is about'), when: NOT_FROM },
        choice('key', 'state', ['on', 'off'], '', 'open tasks section'),
        { name: 'only', as: 'key', type: 'list', values: SECTIONS, default: '', help: 'sections to write' },
        { ...text('key', 'preload', 'files read ahead'), spin: spin(1, 0, PRELOAD) },
        { ...text('key', 'ctx', 'context lines around a match'), spin: spin(1, 0, CONTEXT_LINES) },
        text('key', 'model', 'local model for this run'),
      ],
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
