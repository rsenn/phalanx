/* dialogs: opens the forms of /agent, /config, /brief, /handoff (lib/form/).
 *
 * ```js
 * await agentDialog(); // leaves '/agent bridge:deepseek mode=auto' as the proposed prompt
 * ```
 *
 * a bare command opens its form (runForm), which runs the line. without one
 * (web, an older qjsm) the choose() dialogs write the command for you to send;
 * /config saves what you changed
 */
import { BRIDGES } from '../planner/agent-options.js';
import { loadFile } from 'std';
import { dialogsOn, writeConfigFile } from '../config.js';
import { helpFor } from './help-detail.js';
import { keptLine } from '../form/index.js';
import { agentForm } from '../form/agent.js';
import { briefForm } from '../form/brief.js';
import { handoffForm } from '../form/handoff.js';
import { configForm } from '../form/config.js';
import { optionDialog } from '../form/dialog.js';
import { sessionFile } from '../session/session-cache.js';
import { runtime } from '../session/runtime.js';
import { note } from '../look.js';

const replIo = () => ({
  choose: (question, options) => runtime.repl.choose(question, options),
  ask: text => runtime.repl.ask(text),
  say: text => console.log(note(text, 'warn')),
});

/* the last lines the forms ran, one file per session */
const formsPath = () => (runtime.cacheKey ? sessionFile(runtime.cacheKey, 'forms.json') : '');

function lastLines() {
  try {
    return JSON.parse(loadFile(formsPath()) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

/* runForm: a bare command as its form, started from the last line this
 * session ran.
 *
 *   returns  the line to run, null on Cancel, undefined without a form here
 */
export async function runForm(command, repl = runtime.repl) {
  if(!dialogsOn()) return undefined;

  const last = lastLines()[command],
    line = await repl?.openForm?.(command, typeof last === 'string' && last.startsWith(command) ? last : command);

  /* keptLine drops what belongs to one occasion */
  if(line && formsPath()) writeConfigFile(formsPath(), JSON.stringify({ ...lastLines(), [command]: keptLine(line) }, null, 2) + '\n');

  return line;
}

/* what a `?` shows with dialogs off */
const showHelp = command => console.log(helpFor(command).text);

function propose(line) {
  runtime.repl.setPrefill(line);
  console.log(note(`Tab takes it: ${line}`));
}

export async function agentDialog(io = replIo()) {
  if(!dialogsOn()) return showHelp('/agent');

  const models = [...new Set([...BRIDGES, runtime.opts.model].filter(Boolean))],
    k = await io.choose('planner model', [...models, 'type a model…', 'Cancel']);
  const model = k >= 0 && k < models.length ? models[k] : k === models.length ? String((await io.ask('model: MODEL or bridge:SITE')) ?? '').trim() : '';

  if(!model) return;

  const changed = await optionDialog({ title: `/agent ${model}`, run: 'write the command', fields: agentForm.dialogFields(model) }, io);
  if(changed) propose(agentForm.lineOf(model, changed));
}

export async function briefDialog(io = replIo()) {
  if(!dialogsOn()) return showHelp('/brief');

  const changed = await optionDialog({ title: '/brief', run: 'write the command', fields: briefForm.dialogFields() }, io);

  if(!changed) return;
  if(changed.source === 'from' && !changed.file) return io.say('source=from needs a file');
  propose(briefForm.lineOf(changed));
}

export async function handoffDialog(io = replIo()) {
  if(!dialogsOn()) return showHelp('/handoff');

  const changed = await optionDialog({ title: '/handoff', run: 'write the command', fields: handoffForm.dialogFields() }, io);

  if(changed) propose(handoffForm.lineOf(changed));
}

export async function configDialog(io = replIo()) {
  if(!dialogsOn()) return showHelp('/config');

  const changed = await optionDialog({ title: '/config: saved defaults of the next start', run: 'save', fields: configForm.dialogFields() }, io);

  if(changed) console.log(note(configForm.save(changed).join('\n') || 'nothing changed'));
}
