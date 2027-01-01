/**
 * session-browser: the saved sessions full-screen - a list that scrolls, the highlighted row on a background, and
 * the details of that session below it. Enter or l loads the session, i inspects it (the whole conversation in the
 * pager, in colour), q goes back. The list has a header row: ←→ focus a column, typing filters it, Tab sorts it.
 * Decided in doc/17_ARCHITECTURE.md, "Session browser".
 *
 * ```js
 * const b = new SessionBrowser({ sessions: listSavedSessions(), live, ownKey, out: std.out, readSession, onLoad: key => ..., onClose });
 * b.open();
 * b.key('\x1b[B');   // keys from the line editor, until onClose
 * ```
 *
 * The layout, the row and detail texts are plain functions (splitHeights, scrollOffset, rowText, detailLines,
 * transcriptText) so they are tested without a terminal.
 */

import { decodeKeys, pad, stringWidth, truncate, ttyWrite, windowSize } from 'terminal';
import * as terminal from 'terminal';
import { Pager } from './pager.js';
import { replayEntries } from '../session/replay.js';
import { bgSgr, fgSgr } from '../ansi.js';
import { onThemeChange, SELECT_BG, TEXT, PROSE, MUTED, HEADER } from '../palette.js';
import { exit, getenv, getenviron, loadFile, open as fopen, popen, out as stdout, err as stderr } from 'std';
import { ControlSocket, controlDir, listSessions } from '../agent/control-socket.js';
import { UsageStats, emptyReplyNote, quotaData, routeLine, routeName, formatMeta, quotaText, formatTable, fitTable, fmtNum, fmtMs, formatElapsed, compactTable } from '../session/usage-stats.js';
import { sessionKey, sessionFile, sessionDir, loadSessionState, saveSessionState, setLogName, readSession, addRoot, adoptLegacySession, listSavedSessions, pruneSessions, deleteSession, renameSession, pickSettings, applySettings } from '../session/session-cache.js';
import { parseCount } from '../count-arg.js';
import { isAssistant, isUser } from '../data/message.js';

const syncWrite = terminal.syncOutput ?? ttyWrite;
const CSI = '\x1b[';
const goto = row => `${CSI}${row};1H`;
let CUR = bgSgr(SELECT_BG);
onThemeChange(() => (CUR = bgSgr(SELECT_BG)));

/* a symbol per detail label (single-width glyphs: the terminal and we agree on the cells they take) */
export const LABEL_GLYPH = { session: '◈', project: '⌂', started: '⚑', moves: '↝', model: '◇', messages: '✉', updated: '◷', settings: '≡', env: '⚿', title: '❝', history: '…', 'last you': '❯', 'last model': '≋' };

/* the glyph in front of a column title: the one of the detail label it shows */
export const COLUMN_GLYPH = { key: '◈', pid: '⚙', age: '◷', msgs: '✉', model: '◇', project: '⌂', title: '❝' };

/** "5s", "3m", "2h", "12d" */
export const ageText = ms => (ms < 90e3 ? `${Math.round(ms / 1e3)}s` : ms < 90 * 60e3 ? `${Math.round(ms / 60e3)}m` : ms < 36 * 3600e3 ? `${Math.round(ms / 3600e3)}h` : `${Math.round(ms / 86400e3)}d`);

const plain = s => String(s ?? '').replace(/\x1b\[[0-9;]*m/g, '');
const oneLine = s => String(s ?? '').replace(/\s+/g, ' ').trim();

/* rows the details pane needs for a session with its last prompt and reply: the list gets everything above them */
export const DETAIL_ROWS = 12;

/** rows of the screen -> { list, detail }: header, rule and key line take 3 (and `head` more, e.g. the column header), the details take DETAIL_ROWS (6 at least), the list the rest (3 at least) */
export function splitHeights(rows, head = 0) {
  const avail = Math.max(2, rows - 3 - head);
  let list = Math.max(3, avail - DETAIL_ROWS);
  if(avail - list < 6) list = Math.max(3, avail - 6);
  return { list, detail: Math.max(0, avail - list) };
}

/** the first row of a window of `height` rows that keeps `cursor` in it, from the current `offset` over `n` rows */
export function scrollOffset(cursor, offset, height, n) {
  let o = offset;
  if(cursor < o) o = cursor;
  if(cursor >= o + height) o = cursor - height + 1;
  return Math.max(0, Math.min(o, Math.max(0, n - height)));
}

/** column widths for `cols` terminal columns: the project and the model go first when the title would get too little */
export function columnWidths(cols, sessions) {
  const w = { key: Math.min(26, Math.max(5, ...sessions.map(s => s.key.length + 0))), pid: sessions.some(s => s.pid) ? 8 : 0, age: 5, msgs: 6, model: 22, project: 30 };
  const fixed = () => 3 + w.key + 1 + (w.pid ? w.pid + 1 : 0) + w.age + 1 + w.msgs + 1 + (w.model ? w.model + 1 : 0) + (w.project ? w.project + 1 : 0);
  if(cols - fixed() < 14) w.project = 0;
  if(cols - fixed() < 14) w.model = 0;
  if(cols - fixed() < 14) w.pid = 0;
  if(cols - fixed() < 8) w.key = Math.max(8, w.key - (8 - (cols - fixed())));
  w.title = Math.max(0, cols - 1 - fixed());
  return w;
}

const cut = (s, n) => (n <= 0 ? '' : pad(truncate(plain(s), n), n));

/** the columns of the list at the widths of columnWidths(): { id, title, width }, in screen order */
export function visibleColumns(w) {
  return [
    { id: 'key', title: 'Key', width: w.key },
    ...(w.pid ? [{ id: 'pid', title: 'Pid', width: w.pid }] : []),
    { id: 'age', title: 'Age', width: w.age },
    { id: 'msgs', title: 'Msgs', width: w.msgs },
    ...(w.model ? [{ id: 'model', title: 'Model', width: w.model }] : []),
    ...(w.project ? [{ id: 'project', title: 'Project', width: w.project }] : []),
    { id: 'title', title: 'Title', width: w.title },
  ];
}

/** the full text of each column of a session (what a filter matches; the list cuts it to the width) */
export function columnCells(s, { now = Date.now(), home = '' } = {}) {
  return {
    key: s.key,
    pid: s.pid ? String(s.pid) : '-',
    age: ageText(now - s.at),
    msgs: String(s.messages ?? '-'),
    model: s.model ?? '-',
    project: (s.root ?? '').replace(home && s.root?.startsWith(home) ? home : '\0', '~') || '-',
    title: oneLine(s.title),
  };
}

/* sort keys: text lowercased, numbers as they are; the age sorts by the update time, youngest first when ascending */
const SORT_KEY = { key: s => s.key.toLowerCase(), pid: s => s.pid ?? Infinity, age: s => -s.at, msgs: s => s.messages ?? -1, model: s => (s.model ?? '').toLowerCase(), project: s => (s.root ?? '').toLowerCase(), title: s => oneLine(s.title).toLowerCase() };

/**
 * the sessions that pass every filter, sorted: `filters` is a Map column id -> text (substring, case-insensitive, on the
 * cell text), `sort` is { id, dir } with dir 1 ascending and -1 descending, or null for the order of `sessions`
 */
export function viewOf(sessions, { filters = new Map(), sort = null, now = Date.now(), home = '' } = {}) {
  const want = [...filters].filter(([, f]) => f).map(([id, f]) => [id, f.toLowerCase()]);
  const rows = want.length ? sessions.filter(s => { const c = columnCells(s, { now, home }); return want.every(([id, f]) => String(c[id] ?? '').toLowerCase().includes(f)); }) : [...sessions];

  if(sort && SORT_KEY[sort.id]) {
    const k = SORT_KEY[sort.id];
    rows.sort((a, b) => (k(a) < k(b) ? -sort.dir : k(a) > k(b) ? sort.dir : 0));
  }

  return rows;
}

/** the next sort of a column: ascending, descending, off */
export const nextSort = (sort, id) => (sort?.id !== id ? { id, dir: 1 } : sort.dir === 1 ? { id, dir: -1 } : null);

/**
 * the column header row, aligned with rowText(): the focused header inverse, a filtered one amber with `⌕text`, the sorted
 * one with ▲ / ▼
 */
export function headerRow(columns, { focus = null, filters = new Map(), sort = null } = {}) {
  const cells = columns.map(c => {
    const f = filters.get(c.id);
    const mark = `${f ? `⌕${f}` : ''}${sort?.id === c.id ? (sort.dir === 1 ? '▲' : '▼') : ''}`;
    /* the glyph goes first when the filter and the sort mark need the room */
    const glyph = COLUMN_GLYPH[c.id] && stringWidth(`${COLUMN_GLYPH[c.id]} ${c.title}${mark}`) <= c.width ? `${COLUMN_GLYPH[c.id]} ` : '';
    const text = `${glyph}${c.title}${mark}`;
    const cell = cut(text, c.width);
    return focus === c.id ? `${CSI}7m${cell}${CSI}0m` : f ? `${CSI}1;33m${cell}${CSI}0m` : `${CSI}1m${fgSgr(HEADER)}${cell}${CSI}0m`;
  });

  return `   ${cells.join(' ')}`;
}

/**
 * the cells of a list row, cut and padded to their widths: { id, text } in screen order (no marker)
 * @param {object} s     a listSavedSessions() entry
 * @param {{key:number,age:number,msgs:number,model:number,project:number,title:number}} w
 */
export function rowCells(s, w, { now = Date.now(), home = '' } = {}) {
  const project = (s.root ?? '').replace(home && s.root?.startsWith(home) ? home : '\0', '~');
  return [
    { id: 'key', text: cut(s.key, w.key) },
    ...(w.pid ? [{ id: 'pid', text: cut(s.pid ?? '-', w.pid) }] : []),
    { id: 'age', text: cut(ageText(now - s.at), w.age) },
    { id: 'msgs', text: cut(s.messages ?? '-', w.msgs) },
    ...(w.model ? [{ id: 'model', text: cut(s.model ?? '-', w.model) }] : []),
    ...(w.project ? [{ id: 'project', text: cut(project || '-', w.project) }] : []),
    { id: 'title', text: cut(s.title ?? '', w.title) },
  ];
}

/** a cell in the theme's text gray, the title in its darker prose gray, a missing value muted */
export const paintCell = cell => `${fgSgr(cell.text.trim() === '-' ? MUTED : cell.id === 'title' ? PROSE : TEXT)}${cell.text}${CSI}0m`;

/**
 * the plain text of a list row: marker, key, age, messages, model, project, title
 * @param {{pointer?: string, marker?: string, now?: number, home?: string}} [o]  pointer: the cursor's arrow, marker: the state
 */
export function rowText(s, w, { pointer = ' ', marker = '○', now = Date.now(), home = '' } = {}) {
  return [`${pointer}${marker}`, ...rowCells(s, w, { now, home }).map(c => c.text)].join(' ');
}

const SETTING_ORDER = ['mode', 'stream', 'think', 'temperature', 'numCtx', 'maxRounds', 'scan', 'verbose', 'fallbackModel'];

/** the two first lines of a message's text, one line each */
const peek = (m, n = 2) =>
  oneLine(typeof m?.content === 'string' ? m.content : '')
    ? String(m.content)
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean)
        .slice(0, n)
    : [];

/**
 * the lines of the details pane for one session (without colour, cut to `cols` by the caller)
 * @param {{key:string,at:number,messages?:number,model?:string,root?:string,title?:string,name?:string}} s
 * @param {{state?:object,size?:number,updatedAt?:number,big?:boolean,messages?:object[]|null}} info  readSession()
 * @param {{ownKey?:string, live?:{pid:number,name?:string}|null, now?:number, home?:string}} [ctx]
 */
export function detailLines(s, info, { ownKey, live, now = Date.now(), home = '' } = {}) {
  const st = info?.state ?? {};
  const row = (k, v) => (v === undefined || v === null || v === '' ? null : `${k.padEnd(9)} ${v}`);
  const short = d => (home && d.startsWith(home) ? `~${d.slice(home.length)}` : d);
  const state = s.key === ownKey ? `this session${s.pid ? ` (pid ${s.pid})` : ''}` : live ? `running in pid ${live.pid}${live.name ? ` (${live.name})` : ''}` : 'saved';
  const root = (st.root ?? s.root ?? '').replace(home && (st.root ?? s.root ?? '').startsWith(home) ? home : '\0', '~');
  const msgs = info?.messages;
  const lastUser = msgs ? [...msgs].reverse().find(m => isUser(m) && typeof m.content === 'string' && !m.content.startsWith('(automatic project scan')) : null;
  const lastReply = msgs ? [...msgs].reverse().find(m => isAssistant(m) && typeof m.content === 'string' && m.content.trim()) : null;
  const settings = SETTING_ORDER.filter(k => st.settings?.[k] !== undefined).map(k => `${k}=${st.settings[k]}`);
  const when = info?.updatedAt ?? s.at;
  const size = info?.size ? `${info.size >= 1048576 ? `${(info.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(info.size / 1024))} KB`}` : '';

  const lines = [
    row('session', `${s.key}${st.name && st.name !== s.key ? `  (name ${st.name})` : ''}  -  ${state}`),
    row('project', root),
    st.startRoot && st.startRoot !== (st.root ?? s.root) ? row('started', short(st.startRoot)) : null,
    (st.roots?.length ?? 0) > 1 ? row('moves', `${st.roots.length - 1} directory change${st.roots.length > 2 ? 's' : ''}: ${st.roots.slice(-4).map(r => short(r.root)).join(' > ')}`) : null,
    row('model', [st.provider, st.model ?? s.model].filter(Boolean).join('/')),
    row('messages', `${st.messages ?? s.messages ?? '-'}${size ? `  (session.json ${size}${info.big ? ', too big to read here' : ''})` : ''}`),
    row('updated', `${new Date(when).toISOString().replace('T', ' ').slice(0, 16)}  (${ageText(now - when)} ago)`),
    row('settings', settings.join('  ')),
    row('env', (st.env ?? []).join(' ')),
    row('title', oneLine(st.title ?? s.title)),
  ];
  if(msgs && !msgs.length) lines.push(row('history', '(empty conversation)'));
  if(lastUser) peek(lastUser).forEach((l, i) => lines.push(`${i ? ' '.repeat(10) : 'last you  '} ${l}`));
  if(lastReply) peek(lastReply).forEach((l, i) => lines.push(`${i ? ' '.repeat(10) : 'last model'} ${l}`));
  if(!msgs && info && !info.big && info.size) lines.push(row('history', '(session.json cannot be read)'));
  return lines.filter(l => l !== null);
}


/** the whole conversation for the pager, drawn in colour as the original output was (replayEntries, compact view) */
export function transcriptText(messages, { width = 80 } = {}) {
  if(!messages?.length) return '(no conversation saved)';

  /* saved content is a string; anything else is shown as JSON */
  const plain = messages.map(m => (typeof m.content === 'string' || m.content === undefined ? m : { ...m, content: JSON.stringify(m.content) }));
  const lines = replayEntries(plain, { max: Infinity, width, frame: false })
    .filter(e => e.kind !== 1) // the verbose view's result panels are not part of the compact view
    .map(e => e.text);

  return lines.length ? lines.join('\n') : '(nothing to show: only a system prompt)';
}

export class SessionBrowser {
  #out;
  #inner = null;
  #open = false;
  #cache = new Map();
  cols = 80;
  rows = 24;
  cursor = 0;
  offset = 0;
  note = '';
  /** what the key line asks: { kind: 'delete' } or { kind: 'rename', text }, null */
  ask = null;
  /** the sessions the list shows (filtered, sorted), the focused column id, the filters (id -> text), the sort { id, dir } */
  shown = [];
  focus = null;
  filters = new Map();
  sort = null;
  #lastFocus = 'key';

  /**
   * @param {object} o
   * @param {object[]} o.sessions            listSavedSessions()
   * @param {(key: string) => {pid:number,name?:string}|null} [o.live]  the process running a session, if one does
   * @param {string} [o.ownKey]              the session of this process
   * @param {FILE} o.out
   * @param {(key: string) => object} o.readSession
   * @param {(key: string) => void} o.onLoad called after the browser closed
   * @param {() => void} [o.onClose]
   * @param {(cols: number, label: string) => string} [o.header]
   * @param {number} [o.ownPid]  pid of this process, shown for the own session
   * @param {boolean} [o.sync]
   * @param {string} [o.home]
   */
  constructor({ sessions: saved, remove = deleteSession, rename = renameSession, live = () => null, ownKey, ownPid, out, readSession, onLoad, onClose, header, sync = false, home = '' }) {
    /* the process of each session that runs: this one (ownPid) or another one (live) */
    const sessions = saved.map(s => { const pid = s.key === ownKey ? ownPid : live(s.key)?.pid; return pid ? { ...s, pid } : s; });
    this.sessions = sessions;
    this.shown = sessions;
    this.live = live;
    this.remove = remove;
    this.rename = rename;
    this.ownKey = ownKey;
    this.#out = out;
    this.readSession = readSession;
    this.onLoad = onLoad;
    this.onClose = onClose;
    this.sync = sync;
    this.home = home;
    this.header = header ?? ((cols, label) => `${CSI}7m${pad(` ${label}`, cols)}${CSI}0m`);
  }

  get isOpen() {
    return this.#open;
  }

  get current() {
    return this.shown[this.cursor] ?? null;
  }

  open() {
    this.#open = true;
    ttyWrite(this.#out, `${CSI}?1049h${CSI}?1007h${CSI}?25l`);
    this.resize();
    return this;
  }

  resize() {
    [this.cols, this.rows] = windowSize(this.#out);
    this.#inner?.resize();
    if(!this.#inner) this.draw();
  }

  #info(s) {
    if(!this.#cache.has(s.key)) this.#cache.set(s.key, this.readSession(s.key));
    return this.#cache.get(s.key);
  }

  #move(to) {
    this.cursor = Math.max(0, Math.min(this.shown.length - 1, to));
    this.note = '';
  }

  /** the columns shown at this width */
  get columns() {
    return visibleColumns(columnWidths(this.cols, this.sessions));
  }

  /** the list again after a filter or the sort changed; the cursor stays on the same session when it is still shown */
  #refresh() {
    const key = this.current?.key;
    this.shown = viewOf(this.sessions, { filters: this.filters, sort: this.sort, home: this.home });
    const at = this.shown.findIndex(s => s.key === key);
    this.cursor = at >= 0 ? at : 0;
    this.offset = 0;
    this.note = '';
  }

  /** a key while a column header has the focus: letters filter that column, Tab sorts it */
  #headerKey(keys) {
    const ids = this.columns.map(c => c.id);
    const at = Math.max(0, ids.indexOf(this.focus));
    const f = this.filters.get(this.focus) ?? '';
    const setFilter = text => (text ? this.filters.set(this.focus, text) : this.filters.delete(this.focus), this.#refresh());

    if(keys === '\x03') return this.close(), false;
    if(keys === '\x1b[D') this.focus = ids[Math.max(0, at - 1)];
    else if(keys === '\x1b[C') this.focus = ids[Math.min(ids.length - 1, at + 1)];
    else if(keys === '\t') (this.sort = nextSort(this.sort, this.focus)), this.#refresh();
    else if(keys === '\x7f' || keys === '\b') setFilter(f.slice(0, -1));
    else if(keys === '\x15') setFilter('');
    else if(keys === '\r' || keys === '\x1b[B' || keys === '\x1b\x1b' || keys === '\x1b[5~' || keys === '\x1b[6~') this.focus = null;
    else if(/^[^\x00-\x1f\x7f]+$/.test(keys)) setFilter(f + keys);

    if(this.focus) this.#lastFocus = this.focus;
    this.draw();
    return this.#open;
  }

  draw() {
    const { list, detail } = splitHeights(this.rows, 1);
    const n = this.shown.length;
    const w = columnWidths(this.cols, this.sessions);
    const columns = visibleColumns(w);
    if(this.focus && !columns.some(c => c.id === this.focus)) this.focus = 'key'; // the window got too narrow for it
    this.offset = scrollOffset(this.cursor, this.offset, list, n);
    const now = Date.now();
    const count = this.shown.length === this.sessions.length ? `${n} saved` : `${n} of ${this.sessions.length} saved`;
    let out = goto(1) + `${CSI}2K${this.header(this.cols, truncate(`sessions - ${count}`, this.cols - 4))}`;
    out += `${goto(2)}${CSI}2K${truncate(headerRow(columns, { focus: this.focus, filters: this.filters, sort: this.sort }), this.cols)}`;

    for(let k = 0; k < list; k++) {
      const i = this.offset + k;
      const s = this.shown[i];
      let line = !n && k === 0 ? `${CSI}2m (no session matches the filters)${CSI}0m` : '';

      if(s) {
        const live = this.live(s.key);
        const here = i === this.cursor;
        const marker = s.key === this.ownKey ? '◉' : live ? '●' : '○';
        const text = rowText(s, w, { pointer: here ? '▶' : ' ', marker, now, home: this.home });
        const pointer = here ? `${CSI}1;93m▶${CSI}0m` : ' ';
        const dot = marker === '◉' ? `${CSI}1;92m◉${CSI}0m` : marker === '●' ? `${CSI}1;93m●${CSI}0m` : `${CSI}2m○${CSI}0m`;
        const cells = rowCells(s, w, { now, home: this.home }).map(c => paintCell(c));
        const colored = `${pointer}${dot} ${cells.join(' ')}`;
        line = here ? `${CUR}${colored.replace(/\x1b\[0m/g, `${CSI}0m${CUR}`)}${' '.repeat(Math.max(0, this.cols - 1 - stringWidth(text)))}${CSI}0m` : colored;
      }

      out += `${goto(3 + k)}${CSI}2K${line}`;
    }

    out += `${goto(3 + list)}${CSI}2K${CSI}2m${'─'.repeat(Math.max(0, this.cols - 1))}${CSI}0m`;

    const cur = this.current;
    const lines = cur ? detailLines(cur, this.#info(cur), { ownKey: this.ownKey, live: this.live(cur.key), now, home: this.home }) : ['(no saved sessions)'];

    for(let k = 0; k < detail; k++) {
      const l = lines[k];
      const label = l === undefined ? '' : l.slice(0, 10).trim();
      const glyph = LABEL_GLYPH[label] ? `${CSI}36m${LABEL_GLYPH[label]}${CSI}0m` : ' ';
      const shown = l === undefined ? '' : `${glyph} ${CSI}2m${l.slice(0, 10)}${CSI}0m${l.slice(10)}`;
      out += `${goto(4 + list + k)}${CSI}2K ${truncate(shown, this.cols - 2)}`;
    }

    const head = this.columns.find(c => c.id === this.focus);
    const keys = this.ask
      ? this.ask.kind === 'delete'
        ? `${CSI}1;91m delete ${cur?.key}? y deletes, any other key keeps it${CSI}0m`
        : `${CSI}2m new name: ${CSI}0m${CSI}33m${this.ask.text}${CSI}5m▏${CSI}0m${CSI}2m · Enter renames · Esc cancels${CSI}0m`
      : this.note
      ? `${CSI}33m${this.note}${CSI}0m`
      : head
        ? `${CSI}2m filter ${head.title}: ${CSI}0m${CSI}33m${this.filters.get(head.id) ?? ''}${CSI}5m▏${CSI}0m${CSI}2m · type to filter · ←→ column · Tab sort · Backspace · Ctrl-U clear · ↓/Enter rows · Esc Esc unfocus${CSI}0m`
        : `${CSI}2m ↑↓ PgUp PgDn Home End · ⏎ load · i inspect · d delete · r rename · ←→ filter/sort · q back  ${CSI}0m${CSI}1;92m◉${CSI}0m${CSI}2m here ${CSI}0m${CSI}1;93m●${CSI}0m${CSI}2m running elsewhere ○ saved${CSI}0m`;
    out += `${goto(this.rows)}${CSI}2K${truncate(keys, this.cols)}`;
    (this.sync ? syncWrite : ttyWrite)(this.#out, out);
  }

  #load() {
    const s = this.current;
    if(!s) return;

    if(s.key === this.ownKey) return void (this.note = ' this is the session that is open now');

    const live = this.live(s.key);
    if(live) return void (this.note = ` running in pid ${live.pid}${live.name ? ` (${live.name})` : ''}: talk to it with phalanx-ctl -s ${live.name ?? s.key}`);

    this.close();
    this.onLoad?.(s.key);
  }

  #inspect() {
    const s = this.current;
    if(!s) return;

    const info = this.#info(s);
    this.#inner = new Pager({
      title: `session ${s.key} - ${info.messages?.length ?? 0} messages`,
      text: transcriptText(info.messages, { width: Math.max(40, this.cols - 2) }),
      out: this.#out,
      sync: this.sync,
      header: this.header,
      onClose: () => {
        this.#inner = null;
        if(!this.#open) return;
        /* the pager left the alternate screen: back in, and draw the browser again */
        ttyWrite(this.#out, `${CSI}?1049h${CSI}?1007h${CSI}?25l`);
        this.resize();
      },
    }).open();
  }

  /* why the highlighted session cannot be deleted or renamed, null when it can */
  #busy(s) {
    if(s.key === this.ownKey) return 'this is the session that is open now';

    const live = this.live(s.key);
    return live ? `running in pid ${live.pid}${live.name ? ` (${live.name})` : ''}` : null;
  }

  /* d and r: ask on the key line first, a busy session is left alone */
  #start(kind) {
    const s = this.current;
    if(!s) return;

    const why = this.#busy(s);
    if(why) return void (this.note = ` ${why}`);
    this.ask = kind === 'delete' ? { kind } : { kind, text: s.name ?? '' };
  }

  /* a key while the key line asks: y deletes, anything else does not; rename reads a name */
  #answer(keys) {
    const { kind, text } = this.ask;
    const s = this.current;

    if(kind === 'delete') {
      this.ask = null;
      if(keys === 'y' || keys === 'Y') {
        this.remove(s.key);
        this.#replace(s.key, null);
        this.note = ` deleted ${s.key}`;
      }
    } else if(keys === '\x1b' || keys === '\x1b\x1b' || keys === '\x03') this.ask = null;
    else if(keys === '\x7f' || keys === '\b') this.ask.text = text.slice(0, -1);
    else if(keys === '\x15') this.ask.text = '';
    else if(keys === '\r') {
      this.ask = null;
      if(!text) return;

      const done = this.rename(s.key, text);
      if(done.error) this.note = ` ${done.error}`;
      else {
        this.#replace(s.key, { ...s, key: done.key, name: text });
        this.note = ` renamed to ${done.key}`;
      }
    } else if(/^[^\x00-\x1f\x7f]+$/.test(keys)) this.ask.text += keys;
  }

  /* one session changed (`to`) or gone (null): the list again, the cursor where it was */
  #replace(key, to) {
    const at = this.cursor;

    this.#cache.delete(key);
    this.sessions = this.sessions.flatMap(s => (s.key !== key ? [s] : to ? [to] : []));
    this.shown = viewOf(this.sessions, { filters: this.filters, sort: this.sort, home: this.home });

    const moved = to ? this.shown.findIndex(s => s.key === to.key) : -1;
    this.cursor = moved >= 0 ? moved : Math.max(0, Math.min(at, this.shown.length - 1));
  }

  /*
   * an SGR mouse report: the wheel moves 3 rows, a press on a row selects it,
   * a press on the selected row loads it, one on a column header focuses it
   *
   *   string  raw  '\x1b[<0;10;5M'
   */
  mouse(raw) {
    if(this.#inner) return void this.#inner.mouse(raw);

    const m = decodeKeys(raw, true).keys[0]?.key?.mouse;
    if(!m || this.ask) return;

    if(m.action === 'wheel') this.#move(this.cursor + (m.button === 'wheelup' ? -3 : m.button === 'wheeldown' ? 3 : 0));
    else if(m.action !== 'press' || m.button !== 'left') return;
    else if(m.y === 2) {
      /* the columns start at cell 4, one blank between them */
      let x = 4;
      const hit = this.columns.find(c => m.x < (x += c.width + 1));
      if(!hit) return;
      this.focus = this.#lastFocus = hit.id;
    } else {
      const i = this.offset + m.y - 3;
      if(m.y < 3 || m.y >= 3 + splitHeights(this.rows, 1).list || i >= this.shown.length) return;

      this.focus = null;
      if(i === this.cursor) this.#load();
      else this.#move(i);
    }

    if(this.#open && !this.#inner) this.draw();
  }

  /** one key from the line editor; returns false once the browser closed */
  key(keys) {
    if(this.#inner) {
      this.#inner.key(keys);
      return true;
    }

    if(this.ask) {
      this.#answer(keys);
      this.draw();
      return true;
    }

    if(this.focus) return this.#headerKey(keys);

    const page = Math.max(1, splitHeights(this.rows, 1).list - 1);

    if(keys === '\x1b\x1b' && this.filters.size) {
      this.filters.clear();
      this.#refresh();
      this.draw();
      return true;
    }

    if(keys === '\x03' || keys === 'q' || keys === 'Q' || keys === '\x1b\x1b') return this.close(), false;

    if(keys === '\x1b[A' || keys === 'k') this.#move(this.cursor - 1);
    else if(keys === '\x1b[B' || keys === 'j') this.#move(this.cursor + 1);
    else if(keys === '\x1b[5~' || keys === 'b') this.#move(this.cursor - page);
    else if(keys === '\x1b[6~' || keys === ' ') this.#move(this.cursor + page);
    else if(keys === '\x1b[H' || keys === '\x1b[1~' || keys === 'g') this.#move(0);
    else if(keys === '\x1b[F' || keys === '\x1b[4~' || keys === 'G') this.#move(this.shown.length - 1);
    else if(keys === '\x1b[D' || keys === '\x1b[C' || keys === 'f' || keys === '/') this.focus = this.#lastFocus;
    else if(keys === '\r' || keys === 'l') this.#load();
    else if(keys === 'i') this.#inspect();
    else if(keys === 'd') this.#start('delete');
    else if(keys === 'r') this.#start('rename');
    else return true;

    if(this.#open && !this.#inner) this.draw();
    return this.#open;
  }

  close() {
    if(!this.#open) return;

    this.#open = false;
    this.#inner?.close();
    this.#inner = null;
    ttyWrite(this.#out, `${CSI}?1007l${CSI}?25h${CSI}?1049l`);
    this.onClose?.();
  }
}

/**
 * /sessions and --sessions: the saved sessions, newest first, or `prune [DAYS]` to delete
 * the ones not used for DAYS (30). Running sessions are kept: `ownKey` and what listSessions() knows.
 */
export function sessionsCommand(args, ownKey) {
  const keep = new Set(ownKey ? [ownKey] : []);
  for(const s of listSessions()) {
    keep.add(s.name);
    if(s.root) keep.add(sessionKey({ root: s.root }));
  }

  if(args[0] === "prune") {
    const days = parseCount(args[1]) || 30;
    const gone = pruneSessions({ days, keep });
    return gone.length ? `deleted ${gone.length} session${gone.length > 1 ? "s" : ""} not used for ${days} days: ${gone.join(", ")}` : `(no session older than ${days} days)`;
  }

  const rows = listSavedSessions();
  if(!rows.length) return "(no saved sessions)";

  const home = getenv("HOME") ?? "";
  const now = Date.now();
  const short = (t, n) => (t && t.length > n ? `${t.slice(0, n - 1)}…` : (t ?? ""));
  return (
    formatTable([
      ["key", "age", "msgs", "model", "project", "title"],
      ...rows.map(r => [
        r.key + (keep.has(r.key) ? " *" : ""),
        ageText(now - r.at),
        r.messages ?? "-",
        short(r.model, 28) || "-",
        short((r.root ?? "").replace(home, "~"), 36) || "-",
        short(r.title, 40) || "-",
      ]),
    ]) + "\n(* = running)"
  );
}
