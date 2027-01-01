/* index: the forms of command lines, by command.
 *
 * ```js
 * readForm('/brief recon');               // { command, fields, values, faults }
 * writeForm('/brief', 'source', 'recon'); // '/brief recon'
 * ```
 *
 * a line without a form reads as null and is written back unchanged
 */
import { briefForm } from './brief.js';
import { handoffForm } from './handoff.js';
import { agentForm } from './agent.js';
import { reviewForm } from './review.js';
import { monitorForm } from './monitor.js';

export { joinList, stepValue, takeTo } from '../form.js';

const FORMS = Object.fromEntries([briefForm, handoffForm, agentForm, reviewForm, monitorForm].map(f => [f.command, f]));

export const FORM_COMMANDS = Object.keys(FORMS);

/* the colors of each command's form panel, in the terminal and on the page */
export const FORM_COLORS = Object.fromEntries(Object.values(FORMS).map(f => [f.command, f.colors]));

export const formOf = line => {
  const command = /^\S+/.exec(line)?.[0];

  return command && Object.hasOwn(FORMS, command) ? FORMS[command] : null;
};

export const readForm = line => formOf(line)?.read(line) ?? null;
export const writeForm = (line, name, value) => formOf(line)?.write(line, name, value) ?? line;
export const keptLine = line => formOf(line).kept(line);

/* writeForm for a value being typed: the old line when the grammar cannot
 * hold it, such as a letter in a bare size */
export function typeForm(line, name, value) {
  const written = writeForm(line, name, value),
    form = readForm(written),
    fallback = form?.fields.find(f => f.name === name)?.default,
    want = value.trim();

  return want && want !== fallback && form?.values[name]?.trim() !== want ? line : written;
}
