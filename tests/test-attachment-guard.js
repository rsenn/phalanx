/* test-attachment-guard.js: the zero-byte override of the day-limit attachment in runPromptTurn
   the guard: modalityOf(cache, id, 'tool') !== false (unknown or true -> the zero-byte override, false -> the full caps) */
import * as std from 'std';
import { modalityOf } from '../lib/gateway/modalities.js';
import { namedFiles } from '../lib/agent/attach-files.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-attachment-guard: ${what}`);
};

/* the guard as it stands in lib/agent/turn.js */
const canCallTools = (cache, id) => modalityOf(cache, id, 'tool') !== false;

/* unknown model: no 'tool' probe exists, so modalityOf returns undefined -> treated as tool-capable */
check('unknown model takes the zero-byte override', canCallTools({ models: {} }, 'some-model'));
check('an explicit no-tools verdict disables the override', canCallTools({ models: { 'no-tools': { tool: { at: Date.now(), ok: false } } } }, 'no-tools') === false);
check('a fresh tools verdict keeps the override', canCallTools({ models: { 'with-tools': { tool: { at: Date.now(), ok: true } } } }, 'with-tools'));

/* the zero-byte override attaches nothing of a non-empty file, the full caps attach it */
const dir = `${std.getenv('TMPDIR') || '/tmp'}/phalanx-attach-guard-${Date.now()}`;
const sh = cmd => { const p = std.popen(cmd, 'r'); p.readAsString(); p.close(); };
sh(`mkdir -p '${dir}'`);
const f = std.open(`${dir}/a.js`, 'w');
f.puts('export const a = 1;\n');
f.close();

const zero = namedFiles('fix a.js', dir, { fileBytes: 0, totalBytes: 0, files: 4 });
check('zero-byte caps: the non-empty file is skipped', zero.files.length === 0 && zero.block === '' && zero.skipped.join() === 'a.js');

const full = namedFiles('fix a.js', dir, { fileBytes: 64 * 1024, totalBytes: 512 * 1024, files: 4 });
check('full caps: the same file is attached whole', full.files.length === 1 && full.block.includes('export const a = 1;'));

sh(`rm -rf '${dir}'`);
console.log('test-attachment-guard: ok');
