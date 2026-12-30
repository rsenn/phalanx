/* test-tty-hangup.js: a terminal that is gone ends the session, the read handler must not spin on it */
import { open, dup2, O_RDONLY } from 'os';
import { ChatREPL } from '../lib/tui/chat-repl.js';

const check = (ok, what) => {
  if(!ok) throw new Error(`test-tty-hangup: ${what}`);
};

/* fd 0 at end of input, as a closed pty reads */
dup2(open('/dev/null', O_RDONLY), 0);

const exits = [];
const repl = { piped: false, readBuf: new Uint8Array(64), exit: code => exits.push(code) };
ChatREPL.prototype.termReadHandler.call(repl);

check(exits.join() === '129', `end of input exits with 129 (${exits})`);
console.log('test-tty-hangup: ok');
