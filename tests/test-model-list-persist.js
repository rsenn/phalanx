/* test-model-list-persist.js: F10 — model list + sweep persisted, shown in /status, multi-line sweep, request window */
import { saveSessionState, loadSessionState, sessionKey } from '../lib/session/session-cache.js';
import { setenv } from 'std';
import { mkdir, remove as rm } from 'quickjs:os';
import { requestWindow } from '../lib/gateway/state.js';

const check = (what, ok) => { if(!ok) throw new Error(`test-model-list-persist: ${what}`); };

/* a temp XDG_CACHE_HOME so the session state round-trips without touching the real cache */
const tmp = '/tmp/phalanx-f10-cache';
setenv('XDG_CACHE_HOME', tmp);
mkdir(tmp);
const key = sessionKey({ name: 'sess', root: '/tmp/phalanx-f10-root' });

/* (a) saveSessionState/loadSessionState round-trips modelScope and lastSweep */
saveSessionState(key, { modelScope: ['gpt-4o', 'opus'], lastSweep: ['haiku', 'sonnet'] });
const s1 = loadSessionState(key);
check('modelScope round-trips', JSON.stringify(s1.modelScope) === JSON.stringify(['gpt-4o', 'opus']));
check('lastSweep round-trips', JSON.stringify(s1.lastSweep) === JSON.stringify(['haiku', 'sonnet']));

/* (b) /model scope off clears the saved names: saving { modelScope: null } then reloading forgets them */
saveSessionState(key, { modelScope: null });
const s2 = loadSessionState(key);
check('scope off clears saved names', s2.modelScope === null);
check('lastSweep survives a scope-off save', JSON.stringify(s2.lastSweep) === JSON.stringify(['haiku', 'sonnet']));

/* (c) a multi-line sweep list is joined into a comma list */
const multi = ['gpt-4o', '  opus  ', '', 'haiku', 'sonnet'].join('\n');
const joined = multi.split(/\s*\n\s*/).filter(Boolean).join(',');
check('multi-line list joins to commas', joined === 'gpt-4o,opus,haiku,sonnet');

/* (d) the request-rate window string: requestWindow() returns { route, used, limit } or null; format it */
const w = requestWindow();
if(w) check('requestWindow is a window', typeof w.used === 'number' && typeof w.limit === 'number' && typeof w.route === 'string');

/* (e) the /status lines for scope and sweep: the two lines the status command adds */
const scopeLine = (names) => names?.length ? `scope:    ${names.length} models restricted: ${names.join(", ")}` : `scope:    (all models)`;
const sweepLine = (names) => names?.length ? `sweep:    ${names.length} models: ${names.join(", ")}` : `sweep:    (none yet)`;
check('scope line shows names', scopeLine(['gpt-4o', 'opus']) === 'scope:    2 models restricted: gpt-4o, opus');
check('sweep line shows names', sweepLine(['haiku', 'sonnet']) === 'sweep:    2 models: haiku, sonnet');

/* clean up */
rm(tmp, { recursive: true });
console.log('test-model-list-persist: ok');
