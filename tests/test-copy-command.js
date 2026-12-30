/* test-copy-command.js: which panels /copy takes; a fake wl-copy stands in for the clipboard */
import { exit, setenv, getenv, loadFile } from 'std';
import { exec } from 'quickjs:os';
import { cmdCopy } from '../lib/commands/view.js';
import { panels } from '../lib/session/state.js';
import { isInstant } from '../lib/tui/instant-commands.js';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};

const dir = 'tests/.tmp-copy',
  board = `${dir}/board`;
exec(['rm', '-rf', dir]);
exec(['mkdir', '-p', `${dir}/bin`]);
exec(['sh', '-c', `printf '#!/bin/sh\\ncat > ${board}\\n' > ${dir}/bin/wl-copy && chmod +x ${dir}/bin/wl-copy`]);
setenv('PATH', `${dir}/bin:${getenv('PATH')}`);
setenv('WAYLAND_DISPLAY', 'test');

const lines = [],
  log = console.log;
const copied = async line => {
  exec(['rm', '-f', board]);
  console.log = (...a) => lines.push(a.join(' '));
  await cmdCopy(line);
  console.log = log;
  return loadFile(board);
};

eq('nothing shown yet', [await copied('/copy'), lines.at(-1)], [null, '(no panel shown yet)']);
panels.push({ title: 'agent-1 reply', text: 'one' }, { title: 'reasoning', text: 'two' });
eq('the last one', await copied('/copy'), 'two');
eq('by number', [await copied('/copy 1'), await copied('/copy #2')], ['one', 'two']);
eq('several numbers', await copied('/copy 2 #1'), '── reasoning\ntwo\n\n── agent-1 reply\none');
eq('several, one out of range', [await copied('/copy 1 9'), lines.at(-1)], [null, '(panels are 1-2)']);
eq('a planner: its panels', await copied('/copy agent-1'), '── agent-1 reply\none');
eq('out of range', [await copied('/copy 9'), lines.at(-1)], [null, '(panels are 1-2)']);

exec(['rm', '-rf', dir]);
eq('runs beside a request', ['/copy', '/copy 4 5', '/copy agent-1'].map(isInstant), [true, true, true]);

if(!failed) console.log('test-copy-command: ok');
exit(failed ? 1 : 0);
