/* dialogs: the forms and option dialogs of /agent, /config, /brief, /handoff.
 *
 * ```js
 * await agentDialog(); // leaves '/agent bridge:deepseek mode=auto' as the proposed prompt
 * ```
 *
 * a bare command opens its form (runForm), which runs the line. without one
 * (web, an older qjsm) the choose() dialogs write the command for you to send;
 * /config saves what you changed
 */
import { BRIDGES, OPTIONS, optionFault, resolveOptions } from '../planner/agent-options.js';
import { loadFile } from 'std';
import { SETTINGS, dialogsOn, globalSettings, setSetting, unsetSetting, writeConfigFile } from '../config.js';
import { helpFor } from './help-detail.js';
import { keptLine } from './form-line.js';
import { sessionFile } from '../session/session-cache.js';
import { optionDialog } from '../tui/option-dialog.js';
import { isCount } from '../count-arg.js';
import { runtime } from '../session/runtime.js';
import { note } from '../look.js';

/* the /agent options the planner acts on */
const AGENT_FIELDS = ['chat', 'mode', 'may', 'turns', 'max-chars', 'monitor', 'monitor-replies', 'monitor-tools'];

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

/* 'Phalanx harness' -> '"Phalanx harness"' */
const quoted = v => (/[\s"']/.test(v) ? (v.includes('"') ? `'${v}'` : `"${v}"`) : v);
const count = v => (isCount(v) ? '' : `${JSON.stringify(v)} is not a number`);

/* the /agent line of a model and the changed options */
export const agentLine = (model, changed) => `/agent ${model}${Object.entries(changed).map(([k, v]) => (v ? ` ${k}=${quoted(v)}` : '')).join('')}`;

export function agentFields(model) {
  const now = resolveOptions({}, {}, model);

  return AGENT_FIELDS.map(name => OPTIONS.find(o => o.name === name))
    .filter(o => !o.bridge || model.startsWith('bridge:'))
    .map(o => ({ name: o.name, help: o.help, values: o.values, list: o.list, free: !!o.test && !!o.values, value: now[o.name]?.value ?? '', from: now[o.name]?.from, check: v => optionFault(o.name, v) }));
}

/* '/brief recon 4000 state=off' from the changed fields */
export function briefLine({ source = '', file = '', size = '', state = '', refresh = '', focus = '', model = '' }) {
  const words = source === 'from' ? ['from', file, size] : [source === 'default' ? '' : source, size, state && `state=${state}`, refresh === 'on' ? 'refresh' : '', focus && (focus.includes('"') ? `'${focus}'` : `"${focus}"`)];

  if(model) words.push(`model=${model}`);

  return ['/brief', ...words.filter(Boolean)].join(' ');
}

export const handoffLine = ({ local = '', size = '', replace = '', text = '', model = '' }) => ['/handoff', local === 'on' ? 'local=on' : '', model && `model=${model}`, size && `size=${size}`, replace === 'on' ? 'replace=on' : '', text].filter(Boolean).join(' ');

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

  const changed = await optionDialog({ title: `/agent ${model}`, run: 'write the command', fields: agentFields(model) }, io);
  if(changed) propose(agentLine(model, changed));
}

export async function briefDialog(io = replIo()) {
  if(!dialogsOn()) return showHelp('/brief');

  const changed = await optionDialog(
    {
      title: '/brief',
      run: 'write the command',
      fields: [
        { name: 'source', values: ['default', 'explore', 'recon', 'condense', 'from'], value: 'default', help: 'default explores, then recons' },
        { name: 'file', value: '', help: 'for source=from' },
        { name: 'size', value: '', help: 'characters', check: count },
        { name: 'focus', value: '', help: 'what the brief is about (explore, recon)' },
        { name: 'state', values: ['on', 'off'], value: '', help: 'open tasks section', reset: 'as usual' },
        { name: 'refresh', values: ['on', 'off'], value: 'off' },
        { name: 'model', value: '', help: 'local ollama model, this run' },
      ],
    },
    io,
  );

  if(!changed) return;
  if(changed.source === 'from' && !changed.file) return io.say('source=from needs a file');
  propose(briefLine(changed));
}

export async function handoffDialog(io = replIo()) {
  if(!dialogsOn()) return showHelp('/handoff');

  const changed = await optionDialog(
    {
      title: '/handoff',
      run: 'write the command',
      fields: [
        { name: 'local', values: ['on', 'off'], value: 'off', help: 'the local summarizer writes it' },
        { name: 'size', value: '', help: 'characters', check: count },
        { name: 'replace', values: ['on', 'off'], value: 'off' },
        { name: 'model', value: '', help: 'local ollama model, implies local' },
        { name: 'text', value: '', help: 'what to keep, told to the reader' },
      ],
    },
    io,
  );

  if(changed) propose(handoffLine(changed));
}

export async function configDialog(io = replIo()) {
  if(!dialogsOn()) return showHelp('/config');

  const saved = globalSettings();
  const fields = Object.entries(SETTINGS).map(([name, type]) => ({
    name,
    help: type,
    values: type === 'boolean' ? ['true', 'false'] : undefined,
    value: name in saved ? String(saved[name]) : '',
    from: name in saved ? 'saved' : '',
    reset: 'unset',
  }));
  const changed = await optionDialog({ title: '/config: saved defaults of the next start', run: 'save', fields }, io);

  if(!changed) return;

  const done = Object.entries(changed).map(([k, v]) => (v ? setSetting(k, v) ?? `${k} = ${v}` : unsetSetting(k) ?? `${k} unset`));
  console.log(note(done.join('\n') || 'nothing changed'));
}
