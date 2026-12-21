/* test-g4-config-cleanup.js: session cache helpers for the G4 cleanup — the
   cache-backed brief path, the model-cycle round-trip through saved state, and
   recursive removal. Only pure helpers; /rename and /brief need the REPL and are
   not spawned here. */
import { sessionKey, sessionDir, sessionFile, saveSessionState, loadSessionState, briefFile, rmrf } from '../lib/session/session-cache.js';
import { getenv, setenv, open, exit, loadFile } from 'std';
import { mkdir, realpath, stat } from 'quickjs:os';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-g4-config-cleanup: ${what}`);
};

const base = `${getenv('TMPDIR') || '/tmp'}/test-g4-config-cleanup-${Date.now()}`;
mkdir(base, 0o755);
setenv('XDG_CACHE_HOME', `${base}/cache`);
mkdir(`${base}/proj`, 0o755);
const root = realpath(`${base}/proj`)[0];
const put = (p, t) => {
  const f = open(p, 'w');
  f.puts(t);
  f.close();
};

/* (1) keys and dirs honour the temp XDG_CACHE_HOME */
const key = sessionKey({ root });
check('key is basename-hash', /^proj-[0-9a-z]+$/.test(key));
check('session dir is under the temp cache', sessionDir(key).startsWith(`${base}/cache/phalanx/sessions/`));
check('state path is under the session dir', sessionFile(key, 'state.json') === `${sessionDir(key)}/state.json`);

/* (2) the /model cycle survives a save/load round-trip through saved state */
saveSessionState(key, { modelCycle: { pattern: 'qwen*', matches: ['qwen3', 'qwen2.5'], index: 1 } });
check('modelCycle round-trips', loadSessionState(key).modelCycle.index === 1 && loadSessionState(key).modelCycle.pattern === 'qwen*');
saveSessionState(key, { modelCycle: null });
check('modelCycle null round-trips', loadSessionState(key).modelCycle === null);

/* (3) rmrf removes a nested dir tree */
mkdir(`${base}/tree`, 0o755);
mkdir(`${base}/tree/a`, 0o755);
mkdir(`${base}/tree/a/b`, 0o755);
put(`${base}/tree/a/b/f.txt`, 'x');
put(`${base}/tree/top.txt`, 'y');
rmrf(`${base}/tree`);
check('rmrf removes the nested dir', !stat(`${base}/tree`)[0]);

/* (4) briefFile returns a path under cacheDir()/sessions/<key>/brief.json */
check('briefFile is under the session dir', briefFile(root) === `${sessionDir(key)}/brief.json`);
check('briefFile path ends in brief.json', briefFile(root).endsWith(`${sessionDir(key)}/brief.json`));

exit(0);
