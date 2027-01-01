/* config: the form of `/config ?`, one field per saved setting. */
import { Form } from '../form.js';
import { SETTINGS, globalSettings, setSetting, unsetSetting } from '../config.js';

export class ConfigForm extends Form {
  constructor() {
    super({
      command: '/config',
      fields: Object.entries(SETTINGS).map(([name, type]) => ({ name, help: type, type: type === 'boolean' ? 'choice' : 'text', values: type === 'boolean' ? ['true', 'false'] : undefined, default: '' })),
    });
  }

  dialogFields() {
    const saved = globalSettings();

    return this.fields.map(f => ({ name: f.name, help: f.help, values: f.values, value: f.name in saved ? String(saved[f.name]) : '', from: f.name in saved ? 'saved' : '', reset: 'unset' }));
  }

  /* saves the changed settings, '' unsets one; a line per setting */
  save(changed) {
    return Object.entries(changed).map(([k, v]) => (v ? setSetting(k, v) ?? `${k} = ${v}` : unsetSetting(k) ?? `${k} unset`));
  }
}

export const configForm = new ConfigForm();
