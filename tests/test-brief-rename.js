/* test-brief-rename.js: the brief stays with its root when /rename moves the session */
import { exit, getenv, setenv } from 'std';
import { mkdir, stat } from 'quickjs:os';
import { cmdRename } from '../lib/commands/session.js';
import { lastBrief, storeBrief } from '../lib/project/project-brief.js';
import { sessionKey, sessionDir, sessionFile, markRunning, renameSession } from '../lib/session/session-cache.js';
import { SessionStore } from '../lib/session/session-store.js';
import { SessionLog } from '../lib/session/session-log.js';
import { Transcript } from '../lib/session/transcript.js';
import { FileExchange } from '../lib/project/file-exchange.js';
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

/* the running session holds no path of the old name afterwards */
runtime.cacheKey = 'four';
Object.assign(runtime, {
  usageSession: 'four',
  agent: {
    store: new SessionStore(sessionFile('four', 'session.json')),
    log: new SessionLog(sessionFile('four', 'session.log')),
    fileExchange: new FileExchange('m', root, `${sessionDir('four')}/diffs`),
  },
  journal: new Transcript(sessionFile('four', 'transcript.jsonl')),
  repl: { historyPath: sessionFile('four', 'history') },
});
runtime.saveSession = () => runtime.agent.store.save([], 0);
await cmdRename('/rename five');
const five = sessionDir('five');
check('the key follows the name', runtime.cacheKey === 'five' && runtime.usageSession === 'five');
check('the store follows', runtime.agent.store.path === `${five}/session.json`);
check('the log and the transcript follow', runtime.agent.log.path === `${five}/session.log` && runtime.journal.path === `${five}/transcript.jsonl`);
check('the diffs follow', runtime.agent.fileExchange.diffDir === `${five}/diffs`);
check('the history follows', runtime.repl.historyPath === `${five}/history`);
check('the pid file follows', stat(`${five}/pid`)[0]);
runtime.saveSession();
check('a later save leaves the old directory gone', !stat(sessionDir('four'))[0]);

check('/sessions cannot move the running session', !!renameSession('five', 'six').error && stat(five)[0]);

console.log('test-brief-rename: ok');
exit(0);
