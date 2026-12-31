/* Transcript: what the TUI log shows besides the conversation (panels, notes, reasoning), kept as JSON lines in
 * `transcript.jsonl` of the session's cache directory, for the web console's history (web/history.js).
 *
 *   {"n": 12, "at": 1765380000000, "id": "p3", "title": "◌ reasoning", "text": "...", "vonly": false}   a panel
 *   {"n": 12, "at": ..., "note": true, "text": "brief: 50000 chars ...", "kind": "info"}                  a note
 *
 *   {"n": 13, "at": ..., "id": "...", "reply": true, "text": "...", "model": "x"}         a reply; web skips it
 *
 * every line has an id. n = number of messages in the conversation when it was printed (places it between them); a later line with the
 * same id replaces the earlier one (a live panel that grew). vonly = the TUI shows it only while verbose. */
import { open as fopen } from 'std';

const run = Date.now().toString(36);
let seq = 0;

export class Transcript {
  #file;

  constructor(path) {
    this.#file = fopen(this.path = path, 'a');
  }

  add(ev) {
    if(!this.#file) return;
    this.#file.puts(`${JSON.stringify({ at: Date.now(), id: `t${run}-${++seq}`, ...ev })}\n`);
    this.#file.flush();
  }

  close() {
    this.#file?.close();
    this.#file = null;
  }
}
