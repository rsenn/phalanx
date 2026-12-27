/* test-brief-save.js: what /brief puts in place is what /brief save writes */
import { getenv, setenv, loadFile } from 'std';
import { mkdir } from 'quickjs:os';
import { cmdBrief } from '../lib/commands/project.js';
import { runtime } from '../lib/session/runtime.js';

const base = `${getenv('TMPDIR') || '/tmp'}/test-brief-save-${Date.now()}`;
setenv('XDG_CACHE_HOME', `${base}/cache`);
setenv('XDG_CONFIG_HOME', `${base}/cfg`);
/* a directory of repositories: a brief with no model */
const root = `${base}/repos`;
for(const d of [base, root, `${root}/one`, `${root}/one/.git`, `${root}/two`, `${root}/two/.git`, `${root}/three`, `${root}/three/.git`]) mkdir(d, 0o755);

const check = (what, ok) => {
  if(!ok) throw new Error(`test-brief-save: ${what}`);
};

Object.assign(runtime, {
  agent: { messages: [], baseMessageCount: 0, abortRef: {} },
  opts: { root, model: 'm', numCtx: 8192 },
  ctxWindowNow: 8192,
  saveSession() {},
});

const out = `${base}/BRIEF.md`;
await cmdBrief('/brief');
await cmdBrief(`/brief save ${out}`);

const placed = runtime.agent.messages[0]?.content.replace('(project brief, compiled on request)\n\n', '');
check('a brief is in place', /one/.test(placed ?? ''));
check('save writes it', loadFile(out) === `${placed}\n`);

/* the web gets what show prints */
const sent = [];
runtime.control = { activity: (phase, ev) => sent.push({ phase, ...ev }) };
await cmdBrief('/brief show');
check('show reaches the web', sent.some(e => e.phase === 'panel' && e.title === '/brief show' && e.text.includes(placed)));

console.log('test-brief-save: ok');
