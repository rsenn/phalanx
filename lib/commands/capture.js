/* capture: /screenshot and /record, the screen kept as text or as a cast */
import { open } from 'std';
import { getcwd, stat } from 'quickjs:os';
import { copyText } from '../attach/clipboard.js';
import { expandHome, unquote } from '../paths.js';
import { runtime } from '../session/runtime.js';
import { recordingPath, startRecording, stopRecording } from '../tui/recorder.js';

/* the file a command's argument names, absolute.
 *
 *   string  arg  what follows the command: ~/a.txt, "my file.txt"
 *
 *   returns  { path }, or { error } when something is there already
 */
function target(arg) {
  const name = expandHome(unquote(arg));
  const path = name.startsWith('/') ? name : `${getcwd()[0]}/${name}`;

  return stat(path)[1] ? { path } : { error: `(${path} exists, not overwritten)` };
}

/* /screenshot [FILE] - the screen as plain text, onto the clipboard or into
 * a new FILE.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdScreenshot(prompt) {
  const { tui } = runtime,
    arg = prompt.slice('/screenshot'.length).trim();

  if(!tui?.active) return void console.log('(no screen to capture: the terminal UI is off)');

  const text = tui.screenText();
  if(!arg) return void copyText(text, 'Screen');

  const { path, error } = target(arg);
  if(error) return void console.log(error);

  const f = open(path, 'w');
  if(!f) return void console.log(`(cannot write ${path})`);

  f.puts(text);
  f.close();
  console.log(`(screen saved to ${path})`);
}

/* ends the recording, if one runs, and says where it is */
function save() {
  const path = stopRecording();
  if(!path) return false;

  console.log(`(recording saved to ${path})`);
  runtime.tui?.drawStatus();
  return true;
}

/* /record [FILE|off] - records the terminal as asciicast v2 until off, exit
 * or /restart.
 *
 *   string  prompt  the line the user typed; no FILE: TIME.cast, here
 */
export async function cmdRecord(prompt) {
  const { tui, repl } = runtime,
    arg = prompt.slice('/record'.length).trim();

  if(arg === 'off') return void (save() || console.log('(not recording)'));
  if(recordingPath()) return void console.log(`(already recording to ${recordingPath()}, /record off ends it)`);
  if(!tui?.active) return void console.log('(nothing to record: the terminal UI is off)');

  const { path, error } = target(arg || `${new Date().toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '')}.cast`);
  if(error) return void console.log(error);
  if(!startRecording(tui.fd, path)) return void console.log(`(cannot write ${path})`);

  repl?.addCleanupHandler(save);
  console.log(`(recording to ${path}; whatever is shown goes into it, /record off ends it)`);
  /* a player starts on a blank screen: draw all of it once */
  tui.redraw();
}
