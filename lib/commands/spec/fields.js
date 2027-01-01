/* fields: the words a command's typed options are declared with. what each
 * key of a field means is listed in lib/form.js, which reads them */

export const choice = (as, name, values, def, help) => ({ name, as, type: 'choice', values, default: def, help });
export const text = (as, name, help, def = '') => ({ name, as, type: 'text', default: def, help });

/* how a count steps: by `step` within `min`..`max`, from `start` when the line
 * and the field have no value */
export const spin = (step, min, start, max = Number.MAX_SAFE_INTEGER) => ({ step, min, start, max });
