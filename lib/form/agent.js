/* agent: the form of /agent. */
import { Form, isToggle, keyOf, keyedSpan, quoted } from '../form.js';
import { optionFault, resolveOptions } from '../planner/agent-options.js';
import { AGENT, FIELDS, NAMES, option } from '../commands/spec/agent.js';

export class AgentForm extends Form {
  constructor() {
    super({
      ...AGENT,
      colors: { line: '#fbbf24', back: '#2c220c' },
    });
  }

  faults({ words, at }) {
    const faults = {};

    for(const w of words.slice(at.model ? 1 : 0)) {
      const k = keyOf(w);

      /* role=, feed= and other options have no field: the value is the word's,
         and their fault is a general one */
      const fault = !k ? `${JSON.stringify(w.raw)} is not name=value` : optionFault(k, keyedSpan(w).value) || (option(k).bridge && !at.model?.value.startsWith('bridge:') ? `${k}= is for bridge:SITE models` : '');

      if(fault) faults[FIELDS.includes(k) ? k : ''] = fault;
    }

    return faults;
  }

  /* the options of one model, with the values it would start with */
  dialogFields(model) {
    const now = resolveOptions({}, {}, model);

    return NAMES.map(option)
      .filter(o => !o.bridge || model.startsWith('bridge:'))
      .map(o => ({ name: o.name, help: o.help, values: o.values, list: o.list, toggle: isToggle(this.field(o.name)), free: !!o.test && !!o.values, value: now[o.name]?.value ?? o.def ?? '', from: now[o.name]?.from, check: v => optionFault(o.name, v) }));
  }

  /* the /agent line of a model and the changed options */
  lineOf(model, changed) {
    return `${this.command} ${model}${Object.entries(changed).map(([k, v]) => (v ? ` ${k}=${quoted(v)}` : '')).join('')}`;
  }
}

export const agentForm = new AgentForm();
