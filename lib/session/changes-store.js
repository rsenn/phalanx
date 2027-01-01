/**
 * changes-store: the file changes of the changes pane (Alt-1) outlive a
 * restart, one JSON line each in the session's `changes.jsonl`.
 *
 * ```js
 * recordChange({ title: 'edit_file a.c', diff, at: Date.now(), panels });
 * restoreChanges();   // at boot: fills `changes` from the file
 * clearChanges();     // /reset, /clear
 * ```
 *
 * Panel ids are not kept: they count per process, a restored one would
 * point at some other panel.
 */
import { loadFile, open as fopen } from 'std';
import { changes } from '../agent/state.js';
import { writeConfigFile } from '../config.js';
import { runtime } from './runtime.js';
import { sessionFile } from './session-cache.js';

/* newest changes a restart brings back; the file is cut to these then */
export const MAX_KEPT = 500;

const path = () => sessionFile(runtime.cacheKey, 'changes.jsonl');
const line = ({ panels, ...change }) => `${JSON.stringify(change)}\n`;

/* adds a change to the list and to the file */
export function recordChange(change) {
  changes.push(change);
  if(!runtime.cacheKey) return;

  const f = fopen(path(), 'a');
  f?.puts(line(change));
  f?.close();
}

/* empties the list and the file */
export function clearChanges() {
  changes.length = 0;
  if(runtime.cacheKey) writeConfigFile(path(), '');
}

/* replaces the list with the saved one; a line cut short by a kill is skipped */
export function restoreChanges() {
  const all = (loadFile(path()) ?? '').split('\n').flatMap(l => {
    try {
      return l ? [JSON.parse(l)] : [];
    } catch(e) {
      return [];
    }
  });

  changes.splice(0, changes.length, ...all.slice(-MAX_KEPT));
  if(all.length > MAX_KEPT) writeConfigFile(path(), changes.map(line).join(''));
}
