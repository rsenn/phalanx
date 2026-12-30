/* test-update.js: a new CODE_ID shows as updated, the restart is offered once, the status command is clickable */
import { open } from 'std';
import { getenv } from 'std';
import { watchInstall } from '../lib/session/update.js';
import { commandAt } from '../lib/tui/status-click.js';

const path = `${getenv('TMPDIR') || '/tmp'}/test-update-${Date.now()}`;
const write = text => {
  const f = open(path, 'w');
  f.puts(text);
  f.close();
};
const check = (what, ok) => {
  if(!ok) throw new Error(`test-update: ${what}`);
};

write('a\n');
const w = watchInstall(path, 0);
check('unchanged is not updated', !w.updated() && !w.offer('/usage'));
write('b\n');
check('a new id is updated', w.updated());
check('a prompt or /restart is never held back', !w.offer('hello') && !w.offer('/restart') && !w.offer('/exit'));
check('offered for the first command', w.offer('/usage'));
check('and not again', !w.offer('/usage'));
write('c\n');
check('a further install offers again', w.offer('/model list'));
check('a source run is never updated', !watchInstall(`${path}-none`, 0).updated());

const row = '\x1b[2m✗ 4 failed │ ~/help-x │ \x1b[33m⟳ /restart\x1b[0m';
const plain = '✗ 4 failed │ ~/help-x │ ⟳ /restart';
const x = plain.indexOf('/restart') + 1;
check('click on the command', commandAt(row, x) === '/restart' && commandAt(row, x + 7) === '/restart');
check('click on its mark', commandAt(row, x - 2) === '/restart');
check('click beside it', commandAt(row, x + 8) === '' && commandAt(row, plain.indexOf('help-x') + 1) === '');
check('help is clickable', commandAt('mode · /help', 8) === '/help');
console.log('test-update: ok');
