/* test-file-edit.js: lib/agent/file-edit.js, the write side of the file tools */
import { exit } from 'std';
import { snippet, writeProblem, resetJournal, journalPaths } from '../lib/agent/file-edit.js';

let failed = 0;
function eq(name, got, want) {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
}

eq('snippet shows the line at the offset', snippet('a\nb\nc', 2, 1).includes('b'), true);
eq('writeProblem is exported', typeof writeProblem, 'function');
resetJournal();
eq('an empty journal', journalPaths(), []);

console.log(failed ? `${failed} failed` : 'file-edit: all ok');
exit(failed ? 1 : 0);
