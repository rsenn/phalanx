/* command-form: the form of /brief, /handoff and /agent over the composer.
 *
 * ```js
 * const form = await import('./command-form.js');
 * form.paintForm(box, '/brief recon', line => (input.value = line));
 * ```
 *
 * the typed line is the state: a control writes its words, typing redraws
 */
import { FORM_COLORS, joinList, keptLine, readForm, typeForm } from './lib/commands/form-line.js';

/* is the field shown for these values */
function shown({ when }, values, fields) {
  if(!when) return true;

  const v = values[when.field] || fields.find(f => f.name === when.field)?.default || '';

  return 'equals' in when ? v === when.equals : 'not' in when ? v !== when.not : v.startsWith(when.startsWith);
}

const make = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);

  e.append(...children);
  return e;
};

/* the control of one field; set(value) shows what the line says */
function control(f, change) {
  if(f.type === 'list') {
    const boxes = f.values.map(value => make('input', { type: 'checkbox', value }));
    const checked = () => boxes.filter(b => b.checked).map(b => b.value);
    let was = [];

    for(const b of boxes) b.onchange = () => change(joinList(checked(), was, f.values));

    return {
      element: make('span', { className: 'fchecks' }, ...boxes.map(b => make('label', {}, b, b.value))),
      set(value) {
        was = (value || f.default || '').split(',');
        for(const b of boxes) b.checked = was.includes(b.value);
      },
    };
  }

  if(f.type === 'choice' && !f.free) {
    /* a choice the line may leave unset has an entry for that */
    const values = f.default === '' ? ['', ...f.values] : f.values;
    const select = make('select', {}, ...values.map(value => make('option', { value, textContent: value || 'usual' })));

    select.onchange = () => change(select.value);
    return { element: select, set: value => (select.value = value || f.default) };
  }

  const input = make('input', { type: 'text', placeholder: f.default, spellcheck: false, autocapitalize: 'off' });
  const element = make('span', {}, input);

  if(f.values) {
    input.setAttribute('list', `fl-${f.name}`);
    element.append(make('datalist', { id: `fl-${f.name}` }, ...f.values.map(value => make('option', { value }))));
  }
  input.oninput = () => change(input.value);

  return {
    element,
    set(value) {
      /* the box being typed in keeps its text, a trailing blank included */
      if(document.activeElement !== input) input.value = value;
    },
    refuse: value => (input.value = value),
  };
}

function build(box, fields, write) {
  box.textContent = '';
  box.append(make('div', { className: 'ftitle' }));
  box.rows = fields.map(f => {
    const c = control(f, value => write(f.name, value));
    const fault = make('div', { className: 'ffault' });
    const row = make('div', { className: 'frow' }, make('b', { textContent: f.name }), c.element, make('small', { textContent: f.help }), fault);

    box.append(row);
    return { f, c, row, fault };
  });
  box.general = make('div', { className: 'ffault' });
  box.append(box.general, make('small', { className: 'fhint', textContent: 'Send runs the line below' }));
}

const key = command => `phalanx.form${command}`;

/* keep the values of a sent line, per browser */
export function remember(line) {
  const form = readForm(line);

  if(!form) return;
  try {
    localStorage.setItem(key(form.command), keptLine(line));
  } catch {}
}

/* the last line sent for a command, else the command itself */
export function recall(command) {
  try {
    const last = localStorage.getItem(key(command));

    if(last && readForm(last)?.command === command) return last;
  } catch {}

  return command;
}

/* paintForm: draws or updates the form of a line.
 *
 *   Element   box     where it goes, hidden when the line has no form
 *   string    line    the composer text
 *   function  onLine  gets the line after a control changed it
 *
 *   returns  true when the form is shown
 */
export function paintForm(box, line, onLine) {
  const form = readForm(line);

  if(!form) {
    box.hidden = true;
    return false;
  }

  const { command, fields, values, faults } = form;

  box.line = line;
  if(box.command !== command) {
    build(box, fields, (name, value) => {
      const next = typeForm(box.line, name, value);
      const row = box.rows.find(r => r.f.name === name);

      if(next === box.line && value.trim()) return void row.c.refuse?.(readForm(next).values[name]);

      box.line = next;
      onLine(next);
    });
    box.command = command;
    box.querySelector('.ftitle').textContent = command;
    box.style.setProperty('--fline', FORM_COLORS[command].line);
    box.style.setProperty('--fback', FORM_COLORS[command].back);
  }

  for(const { f, c, row, fault } of box.rows) {
    row.hidden = !shown(f, values, fields);
    c.set(values[f.name]);
    fault.textContent = faults[f.name] ?? '';
  }
  box.general.textContent = faults[''] ?? '';
  box.hidden = false;

  return true;
}
