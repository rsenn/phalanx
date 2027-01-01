/* test-brief-save.js: what /brief puts in place is what /brief save writes and copy copies */
import { getenv, setenv, unsetenv, loadFile, open, popen } from 'std';
import { isInstant } from '../lib/tui/instant-commands.js';
import { mkdir } from 'quickjs:os';
import { cmdBrief } from '../lib/commands/project.js';
import { runtime } from '../lib/session/runtime.js';
import { Agent } from '../lib/agent/agent.js';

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
  agent: Object.assign(new Agent(), { abortRef: {} }),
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

/* show, save and copy never queue */
for(const l of ['/brief show', '/brief save', `/brief save ${out}`, '/brief copy']) check(`at once: ${l}`, isInstant(l));
check('a brief run waits', !isInstant('/brief') && !isInstant('/brief recon'));

/* copy: what save writes, through the clipboard tool */
const bin = `${base}/bin`;
mkdir(bin, 0o755);
const tool = open(`${bin}/xclip`, 'w');
tool.puts(`#!/bin/sh\ncat > ${base}/clip\n`);
tool.close();
popen(`chmod +x ${bin}/xclip`, 'r').close();
setenv('PATH', `${bin}:${getenv('PATH')}`);
unsetenv('WAYLAND_DISPLAY');
await cmdBrief('/brief copy');
check('copy fills the clipboard', loadFile(`${base}/clip`) === `${placed}\n`);

/* the web gets what show prints */
const sent = [];
runtime.control = { activity: (phase, ev) => sent.push({ phase, ...ev }) };
await cmdBrief('/brief show');
check('show reaches the web', sent.some(e => e.phase === 'panel' && e.title === '/brief show' && e.text.includes(placed)));

console.log('test-brief-save: ok');
