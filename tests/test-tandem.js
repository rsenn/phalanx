/* test-tandem.js: roles of a tandem or triad, the one-worker rule, the bounded prompt (lib/agent/tandem.js, bounded-prompt.js). */
import { parseRoles, resolveRoles, tandemShape, claudeRef } from '../lib/agent/tandem.js';
import { pinContext, resolvePin } from '../lib/gateway/designator.js';
import { extractJson, validateBoundedPrompt, parseBoundedPrompt, renderBoundedPrompt } from '../lib/agent/bounded-prompt.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-tandem: ${what}`);
};

/* roles */
let s = tandemShape(parseRoles('worker=qwen3.8-27b'));
check('worker alone is solo', s.ok && s.mode === 'solo' && s.doer === 'qwen3.8-27b');
s = tandemShape(parseRoles('worker=a supervisor=b'));
check('worker + supervisor', s.ok && s.mode === 'supervisor' && s.roles.supervisor === 'b');
s = tandemShape(parseRoles('architect=c worker=a'));
check('worker + architect, any order', s.ok && s.mode === 'architect');
s = tandemShape(parseRoles('worker=a supervisor=b architect=claude:phalanx'));
check('triad with a claude architect', s.ok && s.mode === 'triad' && claudeRef(s.roles.architect) === 'phalanx');
s = tandemShape(parseRoles('architect=c supervisor=b'));
check('no worker is refused', !s.ok && /always has a worker/.test(s.errors[0]));
check('a stray word is reported', parseRoles('worker=a bogus').errors.length === 1);
check('off', parseRoles('off').off === true);
check('claudeRef', claudeRef('claude:x') === 'x' && claudeRef('qwen') === null);

/* bounded prompt */
const good = { id: 't1', goal: 'add X to a.js', files: ['lib/a.js'], tools: ['read_file', 'edit_file'], gate: 'qjsm tests/test-a.js', tokenCap: 50000 };
const exists = p => p === 'lib/a.js';
check('a good prompt validates', validateBoundedPrompt(good, { exists }).length === 0);
check('a missing file is caught', validateBoundedPrompt({ ...good, files: ['lib/b.js'] }, { exists }).some(e => /does not exist/.test(e)));
check('create allows a new file', validateBoundedPrompt({ ...good, files: ['lib/b.js'], create: ['lib/b.js'] }, { exists }).length === 0);
check('absolute and .. paths are refused', validateBoundedPrompt({ ...good, files: ['/etc/x', '../y'] }).length === 2);
check('no gate needs review', validateBoundedPrompt({ ...good, gate: '' }).some(e => /gate/.test(e)) && validateBoundedPrompt({ ...good, gate: '', review: true }).length === 0);
check('unknown tool refused', validateBoundedPrompt({ ...good, tools: ['rm'] }).length === 1);
check('token cap range', validateBoundedPrompt({ ...good, tokenCap: 10 }).length === 1 && validateBoundedPrompt({ ...good, tokenCap: 9e6 }).length === 1);

/* parsing and rendering */
const reply = 'Here is the task:\n```json\n' + JSON.stringify(good) + '\n```\nGo.';
check('fenced json is found', extractJson(reply)?.id === 't1');
check('bare json is found', extractJson(`ok ${JSON.stringify(good)} thanks`)?.id === 't1');
check('no json', parseBoundedPrompt('just words').errors[0] === 'no JSON object in the reply');
const p = parseBoundedPrompt(reply, { exists });
check('parse ok', p.ok);
const text = renderBoundedPrompt(p.spec);
check('render names the gate, files and cap', text.includes('qjsm tests/test-a.js') && text.includes('lib/a.js') && text.includes('TOKEN CAP: 50000'));

const ctx = pinContext(new Map([['qwen3', { platforms: ['kilo'] }], ['nvidia/x', { platforms: ['nvidia'] }], ['m2', { platforms: ['groq'] }]]), ['listed/only']);
check('pinContext knows providers and names', ctx.providers.has('kilo') && ctx.isModel('listed/only') && ctx.isModel('qwen3') && ctx.platformsOf('m2')[0] === 'groq');
let r = resolveRoles({ worker: 'kilo/qwen3', supervisor: 'claude:phalanx', architect: null }, ctx);
check('a role drops its served provider', r.roles.worker === 'qwen3' && r.roles.supervisor === 'claude:phalanx' && r.roles.architect === null);
check('a role on the wrong provider is refused', /worker: qwen3 is not served by groq/.test(resolveRoles({ worker: 'groq/qwen3' }, ctx).error));
check('a slashed model name stays whole', resolveRoles({ worker: 'nvidia/x' }, ctx).roles.worker === 'nvidia/x');
check('without a gateway nothing changes', resolveRoles({ worker: 'kilo/qwen3' }, pinContext(undefined)).roles.worker === 'kilo/qwen3');
check('/route takes the same pin, auto routes stay', resolvePin('kilo/qwen3', ctx).model === 'qwen3' && resolvePin('auto:smart', ctx).model === 'auto:smart');

console.log('test-tandem: ok');
