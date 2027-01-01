/* the options of /handoff: plain data, shown as a form by lib/form/handoff.js. */
import { choice, spin, text } from './fields.js';

export const HANDOFF = {
  command: '/handoff',
  once: ['model', 'replace', 'text'],
  asked: ['local', 'size', 'replace', 'model', 'text'],
  fields: [
    choice('key', 'local', ['on', 'off'], 'off', 'the local summarizer writes it'),
    { ...text('key', 'model', 'local model for this run, implies local'), match: 'any' },
    { ...text('key', 'size', 'characters', '24000'), match: 'count', spin: spin(1000, 1000, 24000) },
    choice('key', 'replace', ['on', 'off'], 'off', 'swap the conversation for it'),
    text('tail', 'text', 'what to keep, told to the reader'),
  ],
};
