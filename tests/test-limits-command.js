/* test-limits-command.js: /limits, settings.json limits, the 0 = off detectors */
import { getenv, setenv, loadFile } from 'std';
import { cmdLimits } from '../lib/commands/limits.js';
import { expose } from '../lib/session/runtime.js';
import { globalSettings, setLimitSetting, settingsPath, writeConfigFile } from '../lib/config.js';
import { limitsFor, limitOf, hits } from '../lib/agent/limits.js';
import { createStopGate, createReadStreak, stopLine } from '../lib/agent/loop-control.js';
import { isLoopWaste } from '../lib/agent/loop-budget.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-limits-command: ${what}`); process.exit(1); }
};

setenv('XDG_CONFIG_HOME', getenv('PHALANX_TEST_DIR') ?? '/mnt/data/tmp/phalanx-limits-test');
const opts = { maxRounds: 40, maxStale: undefined, tokenBudget: 0 };
expose({ opts: [() => opts], statsRef: [() => null] });

let out = [];
const log = console.log;
console.log = (...a) => out.push(a.join(' '));
const run = async line => { out = []; await cmdLimits(line, { model: 'x' }); return out.join('\n').replace(/\x1b\[[0-9;]*m/g, ''); };

check('table lists names', /readStreak\s+3\s+default/.test(await run('/limits')));
await run('/limits set readStreak 5');
check('set', opts.limits.readStreak === 5 && limitsFor(opts)('readStreak') === 5 && /readStreak\s+5\s+session/.test(await run('/limits')));
await run('/limits off stopGate');
check('off', limitsFor(opts)('stopGate') === 0);
check('off refused where 0 is no switch', /no off switch/.test(await run('/limits off maxNudges')) && opts.limits.maxNudges === undefined);
check('min', /number >= 1/.test(await run('/limits set maxRounds 0')));
check('bad input', /unknown limit/.test(await run('/limits set nope 1')) && /number/.test(await run('/limits set readStreak abc')) && /number/.test(await run('/limits set readStreak -2')));
await run('/limits reset readStreak');
check('reset', opts.limits.readStreak === undefined && limitsFor(opts)('readStreak') === 3);

await run('/limits set maxRounds 20');
check('maxRounds keeps its option', opts.maxRounds === 20 && opts.maxRoundsExplicit === true);
await run('/limits reset maxRounds');
check('maxRounds reset', opts.maxRounds === 40 && !opts.maxRoundsExplicit);
await run('/limits set maxStale 2');
check('maxStale option', opts.maxStale === 2);
await run('/limits reset maxStale');

await run('/limits group detectors off');
check('group off', ['maxStale', 'repeatRounds', 'wasteRounds', 'readStreak', 'stopGate'].every(n => limitsFor(opts)(n) === 0) && limitsFor(opts)('maxNudges') === 2);
await run('/limits group detectors on');
check('group on', limitsFor(opts)('stopGate') === 3 && limitsFor(opts)('maxStale') === 4);
await run('/limits group bounded off');
check('group bounded', opts.bounded === false);

/* settings.json */
check('save', (await run('/limits save readStreak 6'), globalSettings().limitsSettings?.readStreak === 6));
opts.limitsSettings = globalSettings().limitsSettings;
check('settings layer', limitsFor(opts)('readStreak') === 6 && /readStreak\s+6\s+settings/.test(await run('/limits')));
check('session beats settings', (await run('/limits set readStreak 2'), limitsFor(opts)('readStreak') === 2));
check('wrong values ignored', (() => { setLimitSetting('stopGate', 4); const bad = JSON.parse(loadFile(settingsPath())); Object.assign(bad.limits, { nope: 1, wasteRounds: -3, maxRounds: 0, readStreak: 'x' }); writeConfigFile(settingsPath(), JSON.stringify(bad)); const l = globalSettings().limitsSettings; return l.stopGate === 4 && !('nope' in l) && !('wasteRounds' in l) && !('maxRounds' in l) && !('readStreak' in l); })());
await run('/limits unsave readStreak');
await run('/limits unsave stopGate');
check('unsave empties', globalSettings().limitsSettings === undefined);

/* 0 = off in the detectors */
check('hits', !hits(9, 0) && hits(3, 3) && !hits(2, 3));
const g = createStopGate(0);
check('stop gate off', g.result('t', 'error: x') === null && g.result('t', 'error: x') === null);
check('stop gate on', createStopGate(2).result('t', 'error: x') === null);
check('waste off', !isLoopWaste({ recent: ['repeat', 'repeat', 'repeat'], limit: 0 }));
check('read streak off', (() => { const s = createReadStreak({ limit: 0 }); const r = [{ name: 'read_file', args: { path: 'a' } }]; for(let i = 0; i < 9; i++) if(s.round(r, { change: true })) return false; return true; })());
check('stopLine, repeat off', !/repeated/.test(stopLine({ round: 0, maxRounds: 40, repeatRounds: 5, maxRepeat: 0, staleRounds: 0, stalled: false })));

console.log = log;
console.log('ok test-limits-command');
