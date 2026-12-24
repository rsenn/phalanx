/* own-cache: imported first by a test that records events, cooldowns or
 * ratings, so those go to a directory of its own and not the user's cache.
 */
import { getenv, setenv } from 'std';
import { getpid, mkdir } from 'quickjs:os';

export const ownCache = `${getenv('TMPDIR') || '/tmp'}/phalanx-test-cache-${getpid()}`;

mkdir(ownCache, 0o700);
setenv('XDG_CACHE_HOME', ownCache);
