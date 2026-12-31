/* test-model-profiles.js: family profiles, the wider stop gate, output clipping at ingestion and the limits executeTool takes */
import { profileFor, toolLimits, PROFILE_NOTES, WORK_STYLE, SEAM_RULE, resolvePromptTier, tierOptions } from '../lib/agent/model-profiles.js';
import { promptNotes } from '../lib/agent/state.js';
import { createStopGate, isFailure, createProgress } from '../lib/agent/loop-control.js';
import { executeTool } from '../lib/agent/tool-requests.js';
import { clipMiddle, TIMEOUT_HINT } from '../lib/agent/command-output.js';
import { open } from 'std';
import { getcwd, mkdir } from 'quickjs:os';
import { rmSync } from 'fs';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-model-profiles: ${what}`);
};

/* profiles */
check('agnes', profileFor('agnes-2.5-flash')?.family === 'agnes' && profileFor('freellm/agnes-2.5-flash')?.family === 'agnes');
check('nemotron-3-ultra by route', profileFor('kilo/nvidia/nemotron-3-ultra-550b-a55b:free')?.family === 'nemotron-3-ultra' && profileFor('nemotron-3-ultra-550b')?.family === 'nemotron-3-ultra');
check('others get none', profileFor('gpt-oss-120b') === null && profileFor('nemotron-3-nano') === null && profileFor(undefined) === null && profileFor('auto') === null);
check('tool limits', toolLimits(profileFor('agnes-x')).readBytes < 64 * 1024 && toolLimits(null, false).readBytes === 64 * 1024 && toolLimits(profileFor('agnes-x'), false).whole === true && toolLimits(profileFor('agnes-x')).whole === undefined);
check('notes are known to the default-prompt check', PROFILE_NOTES.includes(WORK_STYLE) && WORK_STYLE.includes('yield_control'));

/* stop gate: failures the old gate did not see */
check('error is a failure', isFailure('error: x'));
check('timeout is a failure', isFailure('(exit 9, timed out)\n...'));
check('command not found (raw wait status) is a failure', isFailure('(exit 32512)\nsh: 1: source: not found') && isFailure('(exit 127)\n'));
check('grep finding nothing is not', !isFailure('(exit 1)\n') && !isFailure('(exit 256)\n') && !isFailure('(exit 0)\nok'));
const gate = createStopGate();
check('three timeouts trip the default gate', gate.result('run_command', '(exit 9, timed out)') === null && gate.result('run_command', '(exit 9, timed out)') === null && gate.result('run_command', '(exit 9, timed out)') === 'run_command');
const g2 = createStopGate();
check('a profile trips it at two', g2.result('run_command', '(exit 32512)', 2) === null && g2.result('run_command', '(exit 32512)', 2) === 'run_command');
check('a success resets it', (g2.result('run_command', '(exit 0)\nok', 2), g2.result('run_command', '(exit 32512)', 2) === null));

/* stale limit given per call */
const p = createProgress({ limit: 4 });
for(let i = 0; i < 3; i++) { p.result('same line'); p.endRound(); p.result('same line', { repeat: true }); p.endRound(); }
check('stalled with a tighter limit', p.stalled(3) === true && p.stalled(99) === false);

/* clipping at ingestion keeps the tail */
const long = `${'a'.repeat(5000)}THE-END-ERROR`;
const c = clipMiddle(long, 600);
check('clipped, tail kept', c.length < 800 && c.endsWith('THE-END-ERROR') && /chars cut/.test(c));
check('short text unchanged', clipMiddle('abc', 600) === 'abc');
check('timeout hint', /time limit/.test(TIMEOUT_HINT));

/* executeTool: limits are used */
const root = getcwd()[0];
const dir = `${root}/tests/.tmp-profile`;
rmSync(dir, { recursive: true, force: true });
mkdir(dir, 0o755);
const f = open(`${dir}/mid.txt`, 'w');
for(let i = 0; i < 1500; i++) f.puts(`line ${i} ${'x'.repeat(20)}\n`); // about 36 KB
f.close();

let out = await executeTool('read_file', { path: `${dir}/mid.txt` }, root);
check('default limit reads 36 KB whole', !/too large/.test(out));
out = await executeTool('read_file', { path: `${dir}/mid.txt` }, root, null, null, null, null, { readBytes: 24 * 1024 });
check('a profile limit refuses it', /too large/.test(out) && /limit is 24KB/.test(out));

out = await executeTool('run_command', { command: `i=0; while [ $i -lt 2000 ]; do echo "row $i xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"; i=$((i+1)); done; echo FINAL-LINE` }, root, null, null, null, null, { cmdBytes: 4000 });
check('command output clipped, final line kept', out.length < 4400 && out.includes('FINAL-LINE') && /chars cut/.test(out));


/* prompt tiers (lib/agent/model-profiles.js, state.js promptNotes) */
const tiers = [['ollama/qwen3.5:9b', 'tier2_small'], ['llama3.2:3b', 'tier2_small'], ['qwen3:14b', 'tier2_small'], ['qwen3:32b', 'tier1_mid'], ['gemma-27b-it', 'tier1_mid'], ['gpt-oss-120b', 'tier0_heavy'], ['nemotron-3-ultra-550b-a55b', 'tier0_heavy'], ['claude-sonnet-5-5', 'tier0_heavy']];
for(const [m, t] of tiers) check(`tier of ${m}`, resolvePromptTier(m) === t);
check('explicit tier wins', resolvePromptTier('qwen3.5:9b', { promptTier: 'tier0_heavy' }) === 'tier0_heavy');
check('small tier turns thinking off', tierOptions('tier2_small').think === false && !('think' in tierOptions('tier0_heavy')));

const count = (t, s) => t.split(s).length - 1;
const heavy = promptNotes('agnes-2.5-flash', true);
check('heavy: the rule appears once', count(heavy, SEAM_RULE) === 1 && /spawn_agent/.test(heavy) && /Work style:/.test(heavy));
check('no profile: delegation note alone', count(promptNotes('gpt-oss-120b', true), SEAM_RULE) === 1);
check('delegation off: the style note keeps the rule', count(promptNotes('agnes-2.5-flash', false), SEAM_RULE) === 1);
check('mid: one short delegation rule', count(promptNotes('qwen3:32b', true), 'Delegation:') === 1 && promptNotes('qwen3:32b', true).length < heavy.length);
const small = promptNotes('qwen3.5:9b', true);
check('small: strict rules, no delegation essay', /exact paths/.test(small) && /placeholders/.test(small) && !/spawn_agent/.test(small) && count(small, SEAM_RULE) === 1);

rmSync(dir, { recursive: true, force: true });
console.log('test-model-profiles: ok');
