/* test-history-draft.js: an edited line survives Up/Down in the history */
import { ChatREPL } from '../lib/tui/chat-repl.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-history-draft: ${what}`);
};

const repl = new ChatREPL('m', () => {}, '/tmp', () => false, `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-hd-${Date.now()}.hist`);
repl.historyAdd('one');
repl.historyAdd('two');

/* edit a recalled entry, leave it and come back */
repl.historyPrevious();
check('recalls newest', repl.cmd === 'two');
repl.cmd = 'two edited';
repl.historyPrevious();
check('older entry', repl.cmd === 'one');
repl.historyNext();
check('edit kept after Up then Down', repl.cmd === 'two edited');

/* edit the newest entry, Down starts a new line, Up gets the edit back */
repl.cmd = 'two edited more';
repl.historyNext();
check('Down at newest gives empty line', repl.cmd === '');
repl.historyPrevious();
check('edit of newest kept', repl.cmd === 'two edited more');

/* a submitted line clears the drafts */
repl.historyAdd('three');
repl.historyPrevious();
check('after add: plain entry', repl.cmd === 'three');
repl.historyPrevious();
check('after add: older entry is original', repl.cmd === 'two');
console.log('ok');
