/* test-reply-trim.js: a streamed reply loses blank runs at its ends, not inside */
import { replyTrimmer, callHider } from '../lib/reply-trim.js';

const run = toks => { const cut = replyTrimmer(); return toks.map(cut).join(''); };
const check = (what, got, want) => {
  if(got !== want) throw new Error(`test-reply-trim: ${what}: ${JSON.stringify(got)}`);
};

check('both ends', run(['\n\nHello ', 'world.\n', '\n']), 'Hello world.');
check('inside kept', run(['a', '\n\n', 'b\n\n']), 'a\n\nb');
check('blank first token', run(['\n', '  ', 'x']), 'x');
check('plain', run(['abc']), 'abc');
/* callHider: the XML call is kept off the screen, a split marker too, plain text and other tags pass */
const hid = toks => { const h = callHider(); return toks.map(t => h.push(t)).join('') + h.flush(); };
check('hide: text before kept', hid(['Launching: ', '<tool_call>\n<function=spawn_agent>\n', '<parameter=a>1</parameter>']), 'Launching: ');
check('hide: split marker', hid(['Go <tool_', 'call>\n<function=x>']), 'Go ');
check('hide: attribute form', hid(['Go <tool_calls>\n<tool_call name="read_file">']), 'Go ');
check('hide: invoke, split', hid(['Go <invo', 'ke name="x">']), 'Go ');
check('hide: split function', hid(['ok <func', 'tion=run_command>', 'x']), 'ok ');
check('hide: only a call', hid(['<function=x>', 'y']), '');
check('hide: plain', hid(['a < b and c', ' > d']), 'a < b and c > d');
check('hide: other tag', hid(['use <b>bold</b> here']), 'use <b>bold</b> here');
check('hide: held tail flushed', hid(['x <fun']), 'x <fun');
console.log('ok');

/* a lone DSML wrapper tag (beside native calls) is hidden, split or not */
const TAG = '<\uff5c\uff5cDSML\uff5c\uff5c calls>';
check('hide: lone DSML tag', hid(['\n\n', TAG]), '\n\n');
check('hide: lone DSML tag, split', hid([TAG.slice(0, 7), TAG.slice(7)]), '');
console.log('ok dsml');
