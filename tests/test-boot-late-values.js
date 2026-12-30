/* test-boot-late-values.js: a boot phase may not copy out of runtime what a later phase makes; its
 * closures would keep undefined for the whole session, without an error. */
import './own-cache.js';
import { loadFile, exit } from 'std';
import { runtime } from '../lib/session/runtime.js';
import { bootClient } from '../lib/boot/client.js';

let failed = 0;
const check = (name, ok) => (console.log(`${ok ? 'ok' : 'FAIL'} ${name}`), ok || failed++);

/* in boot order; the names a phase (or what it calls) assigns for the first time */
const PHASES = [
  ['session', ['agent', 'cacheKey', 'restored', 'envRestored']],
  ['state', ['siblingHook', 'gatewayHeaders']],
  ['client', ['client']],
  ['models', ['gateway', 'gatewayRef', 'ratings', 'exploration', 'availability', 'providerHook']],
  ['resume', ['saved', 'rememberModel', 'saveSession', 'journal', 'journalN']],
  ['start', ['tui', 'typeahead', 'aboutRows']],
  ['approvals', ['keep', 'chooseRef']],
  ['repl', ['repl']],
];

PHASES.forEach(([file], i) => {
  const late = new Set(PHASES.slice(i + 1).flatMap(p => p[1]));
  /* only what is read as the phase function starts; closures read at call time. bootStart makes tui
     and typeahead itself */
  const early = [...loadFile(`lib/boot/${file}.js`).matchAll(/export async function boot\w+\(\) \{\s*(?:\/\*.*?\*\/\s*)?const \{([^}]*)\} = runtime;/g)].flatMap(m => m[1].split(',').map(s => s.trim()));
  const bad = early.filter(n => late.has(n));
  check(`${file}.js copies nothing made later${bad.length ? `: ${bad}` : ''}`, !bad.length);
});

/* the reply handler of the main client uses what was made after it was set */
runtime.opts = { provider: 'ollama', model: 'm', host: '127.0.0.1', port: 1, root: '.' };
runtime.agent = {};
runtime.cacheKey = 'test-boot-late-values';
await bootClient();

const seen = [];
runtime.tui = { drawStatus: () => seen.push('draw') };
runtime.ratings = { recordResult: () => seen.push('rate') };
runtime.gatewayRef = { enabled: true, modelsCached: () => [] };
runtime.gateway = { refresh: async () => (seen.push('refresh'), undefined), effectiveContext: async () => 1234 };
runtime.standbyHook = null;
runtime.client.onMeta({ requested: 'm', model: 'm', routedVia: 'p/m', ms: 1, usage: undefined });
await null;
await null;
await null;
check('a reply redraws the status', seen.includes('draw'));
check('a reply is rated', seen.includes('rate'));
check('a reply refreshes the gateway', seen.includes('refresh'));
check('a reply sets the context window', runtime.agent.ctxWindow === 1234);

exit(failed ? 1 : 0);
