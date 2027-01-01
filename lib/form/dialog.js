/* optionDialog: a form as questions, through choose() and ask(); the fields
 * come from Form#dialogFields().
 *
 * ```js
 * const changed = await optionDialog(
 *   { title: '/agent bridge:deepseek', run: 'write the command', fields: [{ name: 'mode', values: ['manual', 'auto'], value: 'manual' }] },
 *   repl,
 * );
 * // { mode: 'auto' }, {} when nothing changed, null when cancelled
 * ```
 *
 * a field:
 *
 *   values  fixed choices          list   several of them, comma separated
 *   free    other text is allowed  check  value -> fault text, '' when fine
 *   toggle  'on' or 'off', a tick-box that choosing it flips
 *   value   now, '' if unset       reset  label of the choice that empties it
 */
const TYPE = 'type a value…',
  BACK = 'back';

/* one field's new value, null to leave it as it is */
async function editField(f, value, { choose, ask, say }) {
  const typed = async () => {
    const text = String((await ask(`${f.name}${f.help ? ` (${f.help})` : ''}, empty keeps it`)) ?? '').trim(),
      fault = text && f.check?.(text);

    if(fault) say(fault);
    return !text || fault ? null : text;
  };

  if(!f.values) {
    if(!f.reset) return typed();

    const k = await choose(`${f.name}: ${value || '-'}`, [TYPE, f.reset, BACK]);
    return k === 0 ? typed() : k === 1 ? '' : null;
  }

  const extra = [...(f.free ? [TYPE] : []), ...(f.reset ? [f.reset] : [])];

  if(!f.list) {
    const options = [...f.values, ...extra, BACK],
      pick = options[await choose(f.name, options.map(v => (v === value ? `${v} ✓` : v)))];

    return pick === undefined || pick === BACK ? null : pick === TYPE ? typed() : pick === f.reset ? '' : pick;
  }

  /* a list: each choice toggles until done */
  let set = value.split(',').filter(v => f.values.includes(v) && v !== 'none');

  for(;;) {
    const options = ['done', ...f.values.filter(v => v !== 'none').map(v => `${set.includes(v) ? '[x]' : '[ ]'} ${v}`), BACK],
      k = await choose(f.name, options);

    if(k === 0) return set.join(',') || (f.values.includes('none') ? 'none' : '');
    if(k < 0 || k >= options.length - 1) return null;

    const v = options[k].slice(4);
    set = set.includes(v) ? set.filter(x => x !== v) : f.values.filter(x => x === v || set.includes(x));
  }
}

/* show the fields until the run entry or Cancel is chosen.
 *
 *   object  spec  { title, run, fields }
 *   object  io    { choose, ask, say }, the repl has the first two
 *
 *   returns  name -> new value of the changed fields, null on Cancel
 */
export async function optionDialog({ title, run = 'done', fields }, io) {
  const now = new Map(fields.map(f => [f.name, String(f.value ?? '')]));
  const changed = () => Object.fromEntries(fields.filter(f => now.get(f.name) !== String(f.value ?? '')).map(f => [f.name, now.get(f.name)]));

  for(;;) {
    const rows = fields.map(f => [f.name, f.toggle ? (now.get(f.name) === 'on' ? '[x]' : '[ ]') : now.get(f.name) || '-', now.get(f.name) !== String(f.value ?? '') ? 'changed' : (f.from ?? '')]);
    const k = await io.choose(title, [run, ...rows, 'Cancel']);

    if(k === 0) return changed();

    const f = fields[k - 1];
    if(!f) return null;

    const value = f.toggle ? (now.get(f.name) === 'on' ? 'off' : 'on') : await editField(f, now.get(f.name), io);
    if(value !== null) now.set(f.name, value);
  }
}
