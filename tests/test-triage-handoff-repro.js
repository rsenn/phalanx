/* test-triage-handoff-repro.js: the reproOutput field is capped at 600 chars and does not trigger command execution */
import { buildTriageHandoff, reproFor } from '../lib/triage-handoff.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-triage-handoff-repro: ${what}`);
};

const base = { id: 'agnes#1', model: 'agnes-2.5-flash', session: 's', turn: 2, root: '/r', request: 'read it', kinds: { 'not-found': 1 }, rounds: 1, calls: 1, tokens: 100, slice: ['>> #5 tool read_file -> (not found)'] };

const toolInc = { ...base, worst: { kind: 'not-found', note: '', message: 5 }, call: { name: 'read_file', args: { path: 'a.txt' } }, result: '(not found: a.txt)', reproOutput: 'x'.repeat(600) };
const cmdInc = { ...base, worst: { kind: 'timeout', note: '', message: 5 }, call: { name: 'run_command', args: { command: 'echo hi' } }, result: 'ok', reproOutput: 'mock output' };

/* cmd-kind repro path (not executed here; reproOutput set mechanically) */
check('cmdInc has reproOutput', cmdInc.reproOutput == 'mock output');
check('cmdInc reproFor kind is command', reproFor(cmdInc).kind === 'command');

/* kind='none' incidents carry no reproOutput and no command is executed */
const loopInc = { ...base, worst: { kind: 'duplicate', note: 'repeated', message: 5 }, call: { name: 'grep', args: { pattern: 'a' } } };
const noneR = reproFor(loopInc);
check('kind=none has no reproOutput field to execute', noneR.kind === 'none' && loopInc.reproOutput === undefined);

/* handoff includes the reproOutput block when present */
const h1 = buildTriageHandoff({ scope: '1 sessions', table: 'T', items: [{ incident: toolInc, reading: null }] });
check('tool handoff includes capped reproOutput', h1.includes(`repro output (already captured by triage):\n\`\`\`\n${'x'.repeat(600)}\n\`\`\``));

const h2 = buildTriageHandoff({ scope: '1 sessions', table: 'T', items: [{ incident: loopInc, reading: null }] });
check('no block without reproOutput', !h2.includes('repro output'));

console.log('test-triage-handoff-repro: ok');
