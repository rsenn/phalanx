/* update: was phalanx installed anew while this process runs?
 *
 * ```js
 * const w = watchInstall();
 * w.updated();        // true once CODE_ID differs from the one at start
 * w.offer('/usage');  // true one time per update: ask to restart first
 * ```
 *
 * CODE_ID is a hash of the installed code, written by cmake --install next
 * to BUILD_ID. a run from the source tree has none and is never updated
 */
import { loadFile } from 'std';

const here = import.meta.url.replace(/^file:\/\//, '').replace(/\/[^/]*$/, '');
/* <prefix>/lib/phalanx/session -> <prefix>/share/phalanx */
const installed = `${here}/../../../share/phalanx/CODE_ID`;

/* commands that never wait for the question */
const NEVER_ASK = /^\/(restart|exit|quit|stop)\b/;

export function watchInstall(path = installed, everyMs = 2000) {
  const read = () => (loadFile(path) ?? '').trim();
  const atStart = read();
  let now = atStart,
    readAt = 0,
    asked = '';

  const updated = () => {
    if(atStart && Date.now() - readAt >= everyMs) {
      readAt = Date.now();
      now = read() || now;
    }

    return now !== atStart;
  };

  return {
    updated,
    offer(line) {
      if(!line.startsWith('/') || NEVER_ASK.test(line) || !updated() || asked === now) return false;

      asked = now;
      return true;
    },
  };
}

export const install = watchInstall();
