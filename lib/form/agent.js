/* agent: the form of /agent. */
import { Form, choice, keyOf, keyedSpan, quoted, spin } from '../form.js';
import { BRIDGES, OPTIONS, optionFault, resolveOptions } from '../planner/agent-options.js';

/* the /agent options the planner acts on */
const NAMES = ['chat', 'mode', 'may', 'turns', 'max-chars', 'monitor', 'monitor-replies', 'monitor-tools'];
const MONITORING = { field: 'monitor', equals: 'on' };
const BRIDGE = { field: 'model', startsWith: 'bridge:' };
const SPIN = { turns: spin(5, 1, 40, 999), 'max-chars': spin(1000, 100, 20000, 9999999) };

const option = name => OPTIONS.find(o => o.name === name);

const field = o => ({
  spin: SPIN[o.name],
  name: o.name,
  as: 'key',
  type: o.list ? 'list' : o.values ? 'choice' : 'text',
  values: o.values,
  free: !!o.test && !!o.values,
  default: o.def ?? '',
  help: o.help,
  when: o.bridge ? BRIDGE : o.name.startsWith('monitor-') ? MONITORING : undefined,
});

export class AgentForm extends Form {
  constructor() {
    super({
      command: '/agent',
      colors: { line: '#fbbf24', back: '#2c220c' },
      actions: ['list', 'show', 'say', 'close', 'monitor', 'replay', 'delete'],
      asked: NAMES,
      fields: [{ ...choice('word', 'model', BRIDGES, '', 'MODEL or bridge:SITE'), free: true, first: true, match: 'any' }, ...NAMES.map(n => field(option(n)))],
    });
  }

  faults({ words, at }) {
    const faults = {};

    for(const w of words.slice(at.model ? 1 : 0)) {
      const k = keyOf(w);

      /* role=, feed= and other options have no field: the value is the word's,
         and their fault is a general one */
      const fault = !k ? `${JSON.stringify(w.raw)} is not name=value` : optionFault(k, keyedSpan(w).value) || (option(k).bridge && !at.model?.value.startsWith('bridge:') ? `${k}= is for bridge:SITE models` : '');

      if(fault) faults[NAMES.includes(k) ? k : ''] = fault;
    }

    return faults;
  }

  /* the options of one model, with the values it would start with */
  dialogFields(model) {
    const now = resolveOptions({}, {}, model);

    return NAMES.map(option)
      .filter(o => !o.bridge || model.startsWith('bridge:'))
      .map(o => ({ name: o.name, help: o.help, values: o.values, list: o.list, free: !!o.test && !!o.values, value: now[o.name]?.value ?? '', from: now[o.name]?.from, check: v => optionFault(o.name, v) }));
  }

  /* the /agent line of a model and the changed options */
  lineOf(model, changed) {
    return `${this.command} ${model}${Object.entries(changed).map(([k, v]) => (v ? ` ${k}=${quoted(v)}` : '')).join('')}`;
  }
}

export const agentForm = new AgentForm();
