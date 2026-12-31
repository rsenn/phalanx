/**
 * context-select: what is picked in the message list of /split context, by
 * mouse and keys, and the specifier that names it
 *
 * ```js
 * setRows(rows, specLine);       // after each drawing: [{ id, line }]
 * moveCursor(-1);                // Alt-Up; true as second argument: Shift
 * toggleMarks();                 // Alt-S
 * pickRow(line, { ctrl: true }); // a click on the pane's line
 * spec();                        // 'msg:2,5-7', '' with nothing picked
 * ```
 *
 * Picked are the marked messages and the run from where the cursor started
 * (`anchor`) to the cursor.
 */
import { parseSelection, selectMessages, selectionOfIds } from '../session/context-selector.js';

const state = { cursor: null, anchor: null, marks: new Set(), find: '' };
let ids = [];
let shown = { rows: [], specLine: -1 };

export function resetSelection() {
  Object.assign(state, { cursor: null, anchor: null, find: '' });
  state.marks.clear();
  ids = [];
  shown = { rows: [], specLine: -1 };
}

export function selected() {
  const out = new Set(state.marks);
  const to = ids.indexOf(state.cursor);
  if(to >= 0) {
    const from = Math.max(0, ids.indexOf(state.anchor ?? state.cursor));
    for(const id of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) out.add(id);
  }
  return out;
}

export const cursorId = () => (ids.includes(state.cursor) ? state.cursor : null);

export function spec() {
  const picked = [...selected()];
  return picked.length ? `msg:${selectionOfIds(picked)}` : '';
}

export const findText = () => state.find;

/* the filter of the list; returns { error } for words that are no specifier */
export function setFind(text) {
  if(text) {
    const sel = parseSelection(text);
    if(sel.error) return sel;
  }
  state.find = text;
  return {};
}

/* the messages the list shows: all of them, or what `find` names */
export function matching(messages) {
  if(!state.find) return messages;
  return selectMessages(parseSelection(state.find), messages).map(i => messages[i]);
}

export function setRows(rows, specLine) {
  shown = { rows, specLine };
  ids = rows.map(r => r.id);
}

export const isSpecLine = line => line === shown.specLine;

export const lineOf = id => shown.rows.find(r => r.id === id)?.line ?? -1;

/* Alt-Up/Down; the first one starts at the newest message */
export function moveCursor(step, extend = false) {
  if(!ids.length) return false;

  const at = ids.indexOf(state.cursor);
  const next = at < 0 ? ids.length - 1 : Math.max(0, Math.min(ids.length - 1, at + step));
  if(!extend) state.anchor = ids[next];
  else state.anchor ??= state.cursor ?? ids[next];
  state.cursor = ids[next];
  return true;
}

/* marks what is picked, or unmarks it when it all was */
export function toggleMarks() {
  if(cursorId() === null) return false;

  const from = ids.indexOf(state.anchor ?? state.cursor);
  const to = ids.indexOf(state.cursor);
  const under = ids.slice(Math.min(from, to), Math.max(from, to) + 1);
  const all = under.every(id => state.marks.has(id));
  for(const id of under) all ? state.marks.delete(id) : state.marks.add(id);
  return true;
}

/* a click on the pane's line; false when no message is there */
export function pickRow(line, { shift = false, ctrl = false } = {}) {
  const id = shown.rows.find(r => r.line === line)?.id;
  if(id === undefined) return false;

  if(ctrl) {
    /* what is picked stays, the clicked one flips */
    const picked = selected();
    picked.has(id) ? picked.delete(id) : picked.add(id);
    state.marks = picked;
    state.cursor = state.anchor = null;
  } else if(shift && state.cursor !== null) {
    state.anchor ??= state.cursor;
    state.cursor = id;
  } else {
    const only = selected();
    const again = only.size === 1 && only.has(id);
    state.marks.clear();
    state.cursor = state.anchor = again ? null : id;
  }
  return true;
}
