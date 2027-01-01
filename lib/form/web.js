/* web: the form of /brief, /handoff, /agent and /review over the composer.
 *
 * ```js
 * const form = await import('./lib/form/web.js');
 * form.paintForm(box, '/brief recon', line => (input.value = line));
 * ```
 *
 * the typed line is the state: a control writes its words, typing redraws
 */
import { isToggle } from '../form.js';
import { FORM_COLORS, joinList, keptLine, readForm, stepValue, typeForm } from './index.js';
/* global document, window, innerHeight, addEventListener, localStorage */

/* is the field shown for these values */
function shown({ when }, values, fields) {
  if(!when) return true;

  const v = values[when.field] || fields.find(f => f.name === when.field)?.default || '';

  return 'in' in when ? when.in.includes(v) : 'equals' in when ? v === when.equals : 'not' in when ? v !== when.not : v.startsWith(when.startsWith);
}

const make = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);

  e.append(...children);
  return e;
};

/* the drop-down that is open, one at a time */
let openDrop = null;

/* the list opens on the side of its button that has more room */
function place() {
  if(!openDrop) return;

  const { button, pop } = openDrop,
    r = button.getBoundingClientRect(),
    height = window.visualViewport?.height ?? innerHeight,
    below = height - r.bottom - 8,
    up = r.top > below;

  Object.assign(pop.style, {
    left: `${r.left}px`,
    minWidth: `${r.width}px`,
    top: up ? 'auto' : `${r.bottom + 2}px`,
    bottom: up ? `${innerHeight - r.top + 2}px` : 'auto',
    maxHeight: `${Math.min(up ? r.top - 8 : below, height * 0.6)}px`,
  });
}

const closeDrop = () => openDrop?.close();

/* what closes or moves an open list, wired with the first one */
let wired = false;

function wire() {
  if(wired) return;
  wired = true;
  document.addEventListener('pointerdown', e => openDrop && !openDrop.wrap.contains(e.target) && closeDrop(), true);
  /* the phone keyboard of the search box resizes the view: move, not close */
  addEventListener('resize', place);
  window.visualViewport?.addEventListener('resize', place);
  document.addEventListener('scroll', place, true);
}

/* the session chooser's drop-down as a form control: button, search, list */
function dropdown(values, change) {
  const button = make('button', { type: 'button', className: 'fdrop' });
  const search = make('input', { type: 'search', placeholder: 'search', autocomplete: 'off' });
  const list = make('ul', { className: 'flist' });
  const pop = make('div', { className: 'fpop', hidden: true }, search, list);
  const wrap = make('span', {}, button, pop);
  const label = value => value || 'usual';
  let current = '',
    found = [],
    at = 0;

  button.setAttribute('aria-haspopup', 'listbox');
  list.setAttribute('role', 'listbox');

  const close = () => {
    pop.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if(openDrop?.wrap === wrap) openDrop = null;
  };

  const pick = value => {
    close();
    button.focus();
    if(value !== current) change(value);
  };

  const paint = () => {
    list.textContent = '';
    list.append(
      ...found.map((value, i) => {
        const li = make('li', { className: `${value === current ? 'on' : ''}${i === at ? ' at' : ''}`, textContent: label(value) });

        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(value === current));
        li.onclick = () => pick(value);
        return li;
      }),
    );
    if(!found.length) list.append(make('li', { className: 'none', textContent: 'no match' }));
    list.children[at]?.scrollIntoView({ block: 'nearest' });
  };

  const filter = () => {
    const q = search.value.trim().toLowerCase();

    found = values.filter(v => label(v).toLowerCase().includes(q));
    at = Math.max(0, q ? 0 : found.indexOf(current));
    paint();
  };

  const open = () => {
    closeDrop();
    wire();
    openDrop = { wrap, button, pop, close };
    pop.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    search.value = '';
    place();
    filter();
    search.focus();
  };

  button.onclick = () => (pop.hidden ? open() : close());
  button.onkeydown = e => {
    if(e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    open();
  };
  search.oninput = filter;
  search.onkeydown = e => {
    if(e.key === 'Tab') return void close();
    if(!['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if(e.key === 'Escape') return void (close(), button.focus());
    if(e.key === 'Enter') return void (found.length && pick(found[at]));
    if(found.length) at = (at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length;
    paint();
  };
  /* a press in the list must not take the focus from the search box */
  list.onmousedown = e => e.preventDefault();

  return {
    element: wrap,
    set(value) {
      current = value;
      button.textContent = `${label(value)} \u25be`;
    },
    close,
  };
}

/* a count: the text box of a field between a -/+ pair, Up/Down step too */
function spinner(f, input, change) {
  const step = dir => {
    const next = stepValue(f, input.value, dir);

    input.value = next;
    change(next);
  };
  const press = (dir, textContent, label) => {
    const b = make('button', { type: 'button', textContent, tabIndex: -1 });

    b.setAttribute('aria-label', `${label} ${f.name}`);
    /* focus stays where it is, a phone shows no keyboard */
    b.onmousedown = e => e.preventDefault();
    b.onclick = () => step(dir);
    return b;
  };

  input.inputMode = 'numeric';
  input.setAttribute('role', 'spinbutton');
  input.onkeydown = e => {
    if(e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    step(e.key === 'ArrowUp' ? 1 : -1);
  };

  return make('span', { className: 'fspin' }, input, make('div', { className: 'fspin-btns' }, press(1, '+', 'more'), press(-1, '\u2212', 'less')));
}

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

  if(isToggle(f)) {
    const box = make('input', { type: 'checkbox' });

    box.setAttribute('aria-label', f.name);
    box.onchange = () => change(box.checked ? 'on' : 'off');

    return {
      element: make('span', { className: 'fchecks' }, make('label', {}, box)),
      set: value => (box.checked = (value || f.default) === 'on'),
    };
  }

  if(f.type === 'choice' && !f.free) {
    /* a choice the line may leave unset has an entry for that */
    const values = f.default === '' ? ['', ...f.values] : f.values;
    const drop = dropdown(values, change);

    return { ...drop, set: value => drop.set(value || f.default) };
  }

  const input = make('input', { type: 'text', placeholder: f.default, spellcheck: false, autocapitalize: 'off' });
  const element = f.spin ? spinner(f, input, change) : make('span', {}, input);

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
  closeDrop();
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

/* by session name: its id changes on a restart */
const key = (command, session) => `phalanx.form${command}@${session}`;

/* keep the values of a sent line, per session */
export function remember(line, session) {
  const form = readForm(line);

  if(!form) return;
  try {
    localStorage.setItem(key(form.command, session), keptLine(line));
  } catch {}
}

/* the last line a session got for a command, else the command itself */
export function recall(command, session) {
  try {
    const last = localStorage.getItem(key(command, session));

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
    closeDrop();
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
    if(row.hidden) c.close?.();
    c.set(values[f.name]);
    fault.textContent = faults[f.name] ?? '';
  }
  box.general.textContent = faults[''] ?? '';
  box.hidden = false;

  return true;
}
