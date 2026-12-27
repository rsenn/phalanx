/* test-brief-rename.js: the brief stays with its root when /rename moves the session */
import { exit, getenv, setenv } from 'std';
import { mkdir, stat } from 'quickjs:os';
import { cmdRename } from '../lib/commands/session.js';
import { lastBrief, storeBrief } from '../lib/project/project-brief.js';
import { sessionKey, sessionDir } from '../lib/session/session-cache.js';
import { runtime } from '../lib/session/runtime.js';

const base = `${getenv('TMPDIR') || '/tmp'}/test-brief-rename-${Date.now()}`;
setenv('XDG_CACHE_HOME', `${base}/cache`);
setenv('XDG_CONFIG_HOME', `${base}/cfg`);
const root = `${base}/proj`;
mkdir(base, 0o755);
mkdir(root, 0o755);

const check = (what, ok) => {
  if(!ok) throw new Error(`test-brief-rename: ${what}`);
};

storeBrief(root, 'first', 'm');
Object.assign(runtime, { opts: { root }, cacheKey: sessionKey({ root }), saveSession() {} });
await cmdRename('/rename one');
check('the session moved', stat(`${sessionDir('one')}`)[0]);
check('the brief stayed', lastBrief(root)?.brief === 'first' && !stat(`${sessionDir('one')}/brief.json`)[0]);

/* a named dir with an old brief of its own, renamed: the root's newer one is kept */
storeBrief(root, 'newer', 'm');
mkdir(sessionDir('two'), 0o755);
const f = `${sessionDir('two')}/brief.json`;
const { open } = await import('std');
const h = open(f, 'w');
h.puts(JSON.stringify({ brief: 'old' }));
h.close();
runtime.cacheKey = 'two';
await cmdRename('/rename three');
check('an older copy does not replace the newer brief', lastBrief(root)?.brief === 'newer');

console.log('test-brief-rename: ok');
exit(0);
