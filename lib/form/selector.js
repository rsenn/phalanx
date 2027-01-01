/* selector: the form of a model selector, `[providers/]models [+cap -cap]`. */
import { Form } from '../form.js';
import { CAPS } from '../gateway/capabilities.js';

const list = (name, values) => ({ name, type: 'list', values, default: '' });
const split = v => String(v ?? '').split(',').map(x => x.trim()).filter(Boolean);

export class SelectorForm extends Form {
  /* providers  the names to choose from */
  constructor(providers) {
    super({
      command: 'model selector: [providers/]models [+cap -cap]',
      fields: [list('providers', [...providers].sort()), { name: 'models', type: 'text', default: '', help: 'names or masks, comma separated' }, list('has', CAPS), list('has not', CAPS)],
    });
  }

  /* the dialog's values as a selector */
  selection(values) {
    return { providers: split(values.providers), models: split(values.models), need: split(values.has), not: split(values['has not']) };
  }
}
