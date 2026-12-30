/**
 * recorder: the one terminal recording of this process, as asciicast v2.
 *
 * ```js
 * startRecording(tui.fd, 'demo.cast');  // true, false when unwritable
 * stopRecording();                      // 'demo.cast', null if none
 * ```
 *
 * Every ttyWrite() to the descriptor becomes one line of the file at once,
 * so a killed process leaves a recording that plays up to there, and a long
 * one takes no memory.
 */
import { open } from 'std';
import { windowSize } from 'terminal';
import { tapTtyWrite } from 'terminal/internal';

let current = null;

export const recordingPath = () => current?.path ?? null;

/** the status bar item that shows a running recording, '' without one */
export const recordingBadge = () => (current ? '\x1b[31m● rec\x1b[39m' : '');

/* records what is written to the descriptor `fd` from now on */
export function startRecording(fd, path) {
  const file = open(path, 'w');
  if(!file) return false;

  const start = Date.now();
  let size = windowSize(fd),
    last = 0;
  const line = value => {
    file.puts(JSON.stringify(value) + '\n');
    file.flush();
  };
  const event = (code, data) => {
    /* a clock set back must not make the times run backwards */
    last = Math.max(last, (Date.now() - start) / 1000);
    line([last, code, data]);
  };

  line({ version: 2, width: size[0], height: size[1], timestamp: Math.floor(start / 1000) });

  const untap = tapTtyWrite((to, str) => {
    if((typeof to === 'number' ? to : to?.fileno?.()) !== fd || typeof str !== 'string') return;

    const [w, h] = windowSize(fd);
    if(w !== size[0] || h !== size[1]) event('r', `${(size = [w, h])[0]}x${h}`);

    /* the tty turns \n into \r\n after this point, a player needs both */
    event('o', str.replace(/\r?\n/g, '\r\n'));
  });

  current = { path, file, untap };
  return true;
}

export function stopRecording() {
  if(!current) return null;

  const { path, file, untap } = current;
  current = null;
  untap();
  file.close();
  return path;
}
