/**
 * resume-picker: the "Resume session" screen of `-r` without an ID, shown before boot.
 *
 * ```js
 * const key = await pickSession({ sessions: listSavedSessions(), root: '/home/a/proj', live });
 * // 'proj-1k3f9a', or null when closed
 * ```
 *
 * ResumePicker is the screen and its keys, pickSession() gives it the terminal.
 * Decided in doc/17_ARCHITECTURE.md, "Resume from the command line".
 */
import { pad, stringWidth, truncate, ttyRead, ttySetRaw, ttyWrite, windowSize, decodeKeys } from 'terminal';
import { out as stdout, getenv } from 'std';
import { realpath, stat, setReadHandler, signal } from 'quickjs:os';
import { SIGWINCH } from 'quickjs:util';
import { Pager } from './pager.js';
import { ageText, transcriptText } from './session-browser.js';
import { sessionDir, readSession, renameSession, deleteSession } from '../session/session-cache.js';

const CSI = '\x1b[';
const ENTER = `${CSI}?1049h${CSI}?1007h${CSI}?25l`;
const LEAVE = `${CSI}?25h${CSI}?1007l${CSI}?1049l`;

/** "1016.7KB", "2.8MB" */
export const sizeText = n => (n < 1024 * 1024 ? `${+(n / 1024).toFixed(1)}KB` : `${+(n / 1048576).toFixed(1)}MB`);

const oneLine = s => String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
/* a directory that is gone stays as it is: realpath() then returns only a part of it */
const real = dir => {
  if(!dir) return dir;
  const [path, error] = realpath(dir);
  return error ? dir : path;
};

export class ResumePicker {
  query = '';
  cursor = 0;
  offset = 0;
  note = '';
  /** what the key line asks: { kind: 'delete' } or { kind: 'rename', text } */
  ask = null;
  cols = 80;
  rows = 24;
  #preview = null;

  /* the picker over `sessions`, with those of `root` shown first.
   *
   *   Array     sessions  listSavedSessions()
   *   string    root      the directory phalanx was started in
   *   function  live      key -> pid of the process running it, or null
   *   function  onDone    gets the picked key, or null
   */
  constructor({ sessions, root, out = stdout, live = () => null, onDone, home = getenv('HOME') ?? '', size = key => stat(`${sessionDir(key)}/session.json`)[0]?.size ?? 0, read = readSession, rename = renameSession, remove = deleteSession }) {
    const here = real(root);
    this.sessions = sessions.map(s => ({ ...s, size: size(s.key), here: real(s.root) === here })).filter(s => s.size > 0);
    this.all = !this.sessions.some(s => s.here);
    Object.assign(this, { out, live, onDone, home, read, rename, remove });
  }

  /** the sessions the scope and the search leave */
  get shown() {
    const words = this.query.toLowerCase().split(/\s+/).filter(Boolean);
    return this.sessions.filter(s => {
      if(!this.all && !s.here) return false;
      const text = [s.name, s.key, s.title, s.root, s.model].join(' ').toLowerCase();
      return words.every(w => text.includes(w));
    });
  }

  get current() {
    return this.shown[this.cursor] ?? null;
  }

  /** the screen as lines, at most `rows` of `cols` cells */
  lines(now = Date.now()) {
    const shown = this.shown;
    const n = shown.length;
    const fit = l => truncate(l, this.cols - 1);
    const keys = `space to preview · enter to resume · ctrl+a to show ${this.all ? 'this project only' : 'all projects'} · ctrl+r to rename · ctrl+d to delete · esc to close`;
    const foot = this.ask
      ? this.ask.kind === 'delete'
        ? `${CSI}1;91mdelete ${this.current?.key}? y deletes, any other key keeps it${CSI}0m`
        : `new name: ${CSI}33m${this.ask.text}▏${CSI}0m ${CSI}2m· Enter renames · Esc cancels${CSI}0m`
      : this.note
        ? `${CSI}33m${this.note}${CSI}0m`
        : `${CSI}2m${keys}${CSI}0m`;
    const height = Math.max(1, Math.floor((this.rows - 7) / 3));

    this.cursor = Math.max(0, Math.min(this.cursor, n - 1));
    if(this.cursor < this.offset) this.offset = this.cursor;
    if(this.cursor >= this.offset + height) this.offset = this.cursor - height + 1;
    this.offset = Math.max(0, Math.min(this.offset, n - height));

    const out = [`  ${CSI}1mResume session${CSI}0m ${CSI}2m(${n ? this.cursor + 1 : 0} of ${n})${CSI}0m`, '', `  ⌕ ${this.query || `${CSI}2mtype to search${CSI}0m`}`, ''];

    for(let i = this.offset; i < Math.min(n, this.offset + height); i++) {
      const s = shown[i];
      const on = i === this.cursor;
      const name = s.name ?? s.key;
      const title = oneLine(s.title);
      const pid = this.live(s.key);
      const root = this.home && s.root?.startsWith(this.home) ? `~${s.root.slice(this.home.length)}` : s.root;
      const meta = [`${ageText(now - s.at)} ago`, root, sizeText(s.size)].filter(Boolean).join(' · ');
      const running = pid ? ` ${CSI}1;93m● running in pid ${pid}${CSI}0m` : '';

      out.push(fit(`${on ? `${CSI}1;94m❯ ` : '  '}${name}${CSI}0m${title ? `  ${CSI}2m${title}${CSI}0m` : ''}`), fit(`  ${CSI}2m${meta}${CSI}0m${running}`), '');
    }

    if(!n) out.push(`  ${CSI}2m(no session matches)${CSI}0m`);
    else if(n > this.offset + height) out.push(`  ${CSI}2m↓ ${n - this.offset - height} more${CSI}0m`);

    while(out.length < this.rows - 2) out.push('');
    out.length = this.rows - 2;

    /* the key line takes two rows on a narrow terminal */
    const cut = !this.ask && !this.note && stringWidth(keys) >= this.cols ? keys.lastIndexOf(' · ', this.cols - 2) : -1;
    out.push(...(cut > 0 ? [`${CSI}2m${keys.slice(0, cut)}${CSI}0m`, fit(`${CSI}2m${keys.slice(cut + 3)}${CSI}0m`)] : ['', fit(foot)]));
    return out;
  }

  draw() {
    ttyWrite(this.out, this.lines().map((l, i) => `${CSI}${i + 1};1H${CSI}2K${l}`).join(''));
  }

  open() {
    ttyWrite(this.out, ENTER);
    this.resize();
    return this;
  }

  resize() {
    [this.cols, this.rows] = windowSize(this.out);
    if(this.#preview) this.#preview.resize();
    else this.draw();
  }

  #finish(key) {
    ttyWrite(this.out, LEAVE);
    this.onDone?.(key);
  }

  #open() {
    const s = this.current;
    if(!s) return;
    this.#preview = new Pager({
      title: `session ${s.name ?? s.key}`,
      text: transcriptText(this.read(s.key).messages, { width: Math.max(40, this.cols - 2) }),
      out: this.out,
      mouse: false,
      header: (cols, label) => `${CSI}7m${pad(` ${label}`, cols)}${CSI}0m`,
      onClose: () => {
        this.#preview = null;
        ttyWrite(this.out, ENTER);
        this.resize();
      },
    }).open();
  }

  /* why the session cannot be resumed, renamed or deleted, null when it can */
  #busy(s) {
    const pid = this.live(s.key);
    return pid ? `${s.key} is running in pid ${pid}` : null;
  }

  #answer(k) {
    const s = this.current;
    const { kind } = this.ask;

    if(kind === 'delete') {
      this.ask = null;
      if(k !== 'y') return;
      this.remove(s.key);
      this.sessions = this.sessions.filter(x => x !== s);
    } else if(k === '\x1b' || k === '\x03') this.ask = null;
    else if(k === '\r') {
      const name = this.ask.text;
      this.ask = null;
      const r = this.rename(s.key, name);
      if(r.error) this.note = r.error;
      else Object.assign(s, { key: r.key, name });
    } else if(k === '\x7f' || k === '\b') this.ask.text = this.ask.text.slice(0, -1);
    else if(/^[^\x00-\x1f\x7f]+$/.test(k)) this.ask.text += k;
  }

  /** one key, the bytes of one key press */
  key(k) {
    if(this.#preview) return void this.#preview.key(k === '\x1b' ? 'q' : k);

    const s = this.current;
    const page = Math.max(1, Math.floor((this.rows - 7) / 3));
    const move = by => (this.cursor = Math.max(0, Math.min(this.shown.length - 1, this.cursor + by)));
    const search = q => ((this.query = q), (this.cursor = this.offset = 0));

    if(this.ask) this.#answer(k);
    else {
      this.note = '';

      if(k === '\x03' || (k === '\x1b' && !this.query)) return this.#finish(null);

      if(k === '\x1b') search('');
      else if(k === '\x1b[A' || k === '\x1bOA' || k === '\x10') move(-1);
      else if(k === '\x1b[B' || k === '\x1bOB' || k === '\x0e') move(1);
      else if(k === '\x1b[5~') move(-page);
      else if(k === '\x1b[6~') move(page);
      else if(k === '\x1b[H' || k === '\x1b[1~') this.cursor = 0;
      else if(k === '\x1b[F' || k === '\x1b[4~') move(Infinity);
      else if(k === '\x7f' || k === '\b') search(this.query.slice(0, -1));
      else if(k === '\x15') search('');
      else if(k === '\x01') (this.all = !this.all), (this.cursor = this.offset = 0);
      else if(k === ' ' && !this.query) return void this.#open();
      else if(s && (k === '\r' || k === '\x12' || k === '\x04') && this.#busy(s)) this.note = this.#busy(s);
      else if(s && k === '\r') return this.#finish(s.key);
      else if(s && k === '\x12') this.ask = { kind: 'rename', text: s.name ?? s.key };
      else if(s && k === '\x04') this.ask = { kind: 'delete' };
      else if(/^[^\x00-\x1f\x7f]+$/.test(k)) search(this.query + k);
    }

    this.draw();
  }
}

/** runs the picker on the terminal of stdin and stdout; resolves to the picked key, or null */
export function pickSession(o) {
  return new Promise(resolve => {
    const buf = new ArrayBuffer(4096);
    const text = new TextDecoder();
    let done = false;

    const picker = new ResumePicker({
      ...o,
      onDone: key => {
        done = true;
        setReadHandler(0, null);
        signal(SIGWINCH, null);
        ttySetRaw(0, true);
        resolve(key);
      },
    });

    ttySetRaw(0);
    picker.open();
    signal(SIGWINCH, () => picker.resize());
    setReadHandler(0, () => {
      const n = ttyRead(0, buf, 0, buf.byteLength);
      if(n === 0 || n === -5) return picker.key('\x03'); // the terminal is gone (-5: EIO)
      if(n < 0) return;
      for(const { s } of decodeKeys(text.decode(new Uint8Array(buf, 0, n)), true).keys) if(!done) picker.key(s);
    });
  });
}
