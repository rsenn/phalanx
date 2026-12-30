/**
 * recorder: the one terminal recording of this process, as asciicast v2.
 *
 * ```js
 * startRecording(tui.fd, 'demo.cast');  // true, false when unwritable
 * stopRecording();                      // 'demo.cast', null if none
 * ```
 *
 * The file is opened at the start and written at the stop.
 */
import { open } from 'std';
import { record } from 'terminal';

let current = null;

export const recordingPath = () => current?.path ?? null;

/* records what is written to the descriptor `fd` from now on */
export function startRecording(fd, path) {
  const file = open(path, 'w');
  if(!file) return false;

  current = { path, file, recorder: record(fd) };
  return true;
}

export function stopRecording() {
  if(!current) return null;

  const { path, file, recorder } = current;
  current = null;
  recorder.stop();
  file.puts(recorder.cast());
  file.close();
  return path;
}
