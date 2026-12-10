/* test-note-sink.js: note(), card() and waveNote() copy their text to the sink (the web Monitor's 'note' activity):
   plain when piped, as painted in the TUI (SGR colours) on a terminal */
import { note, card, waveNote, setNoteSink } from '../lib/look.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-note-sink: ${what}`);
};
const got = [];

const plain = t => t.replace(/\x1b\[[0-9;]*m/g, '');

setNoteSink((t, k) => got.push([t, k]));
note('hello', 'warn');
waveNote('brief done');
card('x', 'Title', ['a', 'b']);
setNoteSink(null);
note('silent');

check('note', plain(got[0][0]).endsWith('hello') && got[0][1] === 'warn');
check('wave', plain(got[1][0]).endsWith('brief done') && got[1][1] === 'wave');
check('card', /Title/.test(plain(got[2][0])) && /a/.test(plain(got[2][0])) && /b/.test(plain(got[2][0])) && got[2][1] === 'card');
if(!process.env.NO_TTY_CHECK && !/\x1b\[/.test(got[0][0]) && got[0][0] !== 'hello') throw new Error('test-note-sink: unpainted');
check('removed sink', got.length === 3);
console.log('test-note-sink: ok');
