/**
 * PromptBroker: the open approvals and questions of a session, keyed by promptId.
 *
 * ```js
 * const broker = new PromptBroker(ev => control?.event(ev));
 * const id = broker.open({ kind: 'choose', title: 'Apply this change?', options: ['Yes', 'No'] }, r => ...);
 * broker.reply(id, { choice: 0 }, 'web');   // { ok: true }; a second reply is { ok: false }
 * ```
 *
 *   open(info, settle)       info { kind, title, message?, options?, detail?, secret? }, kind is
 *                            'choose' | 'confirm' | 'ask'; settle(result, by) runs once
 *   reply(id, result, by)    result { choice } (index) or { text }, plus an optional note
 *   cancelAll(by)            every open prompt takes its decline: last option, '' for ask
 *   pending()                the ask_open event of every open prompt, oldest first
 *
 * Emits ask_open when a prompt opens and ask_resolved when it settles, so
 * every client sees both, whoever answered. A `secret` ask never puts
 * the answer in ask_resolved (only settle gets it).
 */
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
const plain = s => String(s ?? '').replace(ANSI, '');

export class PromptBroker {
  #open = new Map(); // promptId -> { ev, settle }
  #seq = 0;
  #tag = Date.now().toString(36); // ids stay unique across a /restart
  #emit;

  /** @param {(ev: object) => void} emit  called for every ask_open / ask_resolved */
  constructor(emit = () => {}) {
    this.#emit = emit;
  }

  /** @returns {string} the promptId */
  open({ kind, title, message, options = [], detail, secret }, settle) {
    const promptId = `p${this.#tag}-${++this.#seq}`;
    const ev = { type: 'ask_open', promptId, kind, title: plain(title), message: plain(message), options: options.map(plain), detail: plain(detail), ...(secret && { secret: true }), at: Date.now() };

    this.#open.set(promptId, { ev, settle });
    this.#emit(ev);
    return promptId;
  }

  /** @returns {{ok: boolean, error?: string}} not ok: unknown or already settled, or a choice out of range */
  reply(promptId, result = {}, by = 'tui') {
    const p = this.#open.get(promptId);

    if(!p) return { ok: false, error: 'not pending' };

    const { kind, options } = p.ev;

    if(kind == 'ask') result = { ...result, text: String(result.text ?? '').trim() };
    else if(!Number.isInteger(result.choice) || result.choice < 0 || result.choice >= options.length) return { ok: false, error: `choice must be 0-${options.length - 1}` };

    /* out of the map first: a second reply, even from inside settle, finds nothing */
    this.#open.delete(promptId);

    const { choice, text, note } = result;

    this.#emit({ type: 'ask_resolved', promptId, by, ...(choice !== undefined && { choice }), ...(text !== undefined && !p.ev.secret && { text }), ...(note && { note: String(note) }) });

    try {
      p.settle(result, by);
    } catch(e) {
      /* a broken teardown must not leave the prompt half open */
    }

    return { ok: true };
  }

  cancelAll(by = 'cancel') {
    for(const [id, { ev }] of [...this.#open]) this.reply(id, ev.kind == 'ask' ? { text: '' } : { choice: ev.options.length - 1 }, by);
  }

  pending() {
    return [...this.#open.values()].map(p => p.ev);
  }
}
