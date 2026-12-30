/**
 * facts: what phalanx observed itself, one JSON line each, appended by
 * every process to `~/.cache/phalanx/facts.jsonl` (doc/23_SHARED-STATE.md).
 *
 * ```js
 * const log = new FactLog(fact => apply(fact), () => startOver());
 * appendFact({ t: 'claim', key, until, pid });
 * log.sync();    // apply() gets the lines appended since the last call
 * ```
 */
import { loadFile, open } from 'std';
import { stat, mkdir, remove, rename, getpid } from 'quickjs:os';
import { cacheDir, mkdirs } from './session-cache.js';

export const factsPath = () => `${cacheDir()}/facts.jsonl`;

const SYNC_MS = 1000;
const COMPACT_MS = 10 * 60e3;
const LOCK_STALE_MS = 60e3;

/* one line, ASCII only, so that byte and character offsets agree */
const line = fact => JSON.stringify(fact).replace(/[\u0080-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + '\n';

const append = (path, text) => {
  mkdirs(cacheDir());
  const f = open(path, 'a');
  if(!f) return;
  f.puts(text);
  f.close();
};

export const appendFact = fact => append(factsPath(), line(fact));

const parse = text => {
  const out = [];
  for(const l of text.split('\n')) {
    if(!l) continue;
    try {
      out.push(JSON.parse(l));
    } catch(e) {}
  }
  return out;
};

export class FactLog {
  #apply;
  #reset;
  #offset = 0;
  #head = null;
  #at = 0;

  /* apply(fact) per new line; reset() when the log was compacted and is read again from the start */
  constructor(apply, reset = () => {}) {
    this.#apply = apply;
    this.#reset = reset;
  }

  /* takes up new lines, at most once a second unless forced */
  sync(force = false) {
    const now = Date.now();
    if(!force && now - this.#at < SYNC_MS) return;
    this.#at = now;

    const f = open(factsPath(), 'r');
    if(!f) return;

    /* a compacted log starts with its own 'gen' line */
    const head = f.getline();
    if(this.#head !== null && head !== this.#head) {
      this.#offset = 0;
      this.#reset();
    }
    this.#head = head;

    f.seek(this.#offset, 0);
    const text = f.readAsString();
    f.close();

    /* a line still being written waits for the next call */
    const end = text.lastIndexOf('\n') + 1;
    this.#offset += end;
    for(const fact of parse(text.slice(0, end))) this.#apply(fact);
  }
}

let compactedAt = 0;

/* every COMPACT_MS: rewrites the log as the lines fold(facts) returns, when that drops obsolete ones */
export function compactFacts(fold, { everyMs = COMPACT_MS, now = Date.now() } = {}) {
  if(now - compactedAt < everyMs) return false;
  compactedAt = now;

  const path = factsPath();
  const [st, err] = stat(path);
  if(err) return false;

  const lock = `${path}.lock`;
  if(mkdir(lock) !== 0) {
    const [l] = stat(lock);
    if(l && now - l.mtime > LOCK_STALE_MS) remove(lock);
    return false;
  }

  try {
    const old = open(path, 'r');
    const facts = parse(old.readAsString()).filter(f => f.t !== 'gen');
    const kept = fold(facts);
    if(kept.length >= facts.length) {
      old.close();
      return false;
    }

    const tmp = `${path}.tmp`;
    const f = open(tmp, 'w');
    f.puts([{ t: 'gen', id: `${getpid()}-${now}` }, ...kept].map(line).join(''));
    f.close();
    rename(tmp, path);

    /* lines appended to the old file meanwhile */
    const late = old.readAsString();
    old.close();
    if(late) append(path, late);
    return true;
  } finally {
    remove(lock);
  }
}

export const readLegacy = path => {
  try {
    return JSON.parse(loadFile(path)) ?? {};
  } catch(e) {
    return {};
  }
};
