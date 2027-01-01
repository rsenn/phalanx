/* missed-replies: the chat's replies phalanx has not handled, from chat-bridge's
 * watch journal
 *
 *   const r = await missedReplies({ bridgeUrl, conversation, after: 'c_3' });
 *   // { replies: [{ id, seq, text }], cursor: 'c_6', cut: [], expired: false, behind: false, switched: false }
 */

/* 'c_6' is the cursor after the turn with seq 6 */
export const cursorAfter = seq => `c_${seq}`;

const textOf = turn => (Array.isArray(turn.content) ? turn.content.map(part => part.text ?? '').join('') : String(turn.content ?? ''));

/* GET as { status, body }, the body parsed */
async function getJson(url) {
  const r = await fetch(url);

  return { status: r.status, body: await r.json() };
}

/* a yes to "Resume?" that no longer holds once the replies were acted on
 * while the question was open, e.g. by /agent replay
 *
 *   const guard = resumeGuard();
 *   guard.acted();                          // replies are being acted on
 *   await guard.ask(() => choose());        // false if acted() ran meanwhile
 */
export function resumeGuard() {
  let acted = 0;

  return {
    acted: () => void acted++,
    async ask(question) {
      const seen = acted,
        yes = await question();

      return yes && acted === seen;
    },
  };
}

/* the assistant turns after a cursor, oldest first
 *
 *   string    bridgeUrl     chat-bridge, with or without /v1
 *   string    conversation  its id at the bridge
 *   string    after         cursor, 'c_0' for all the bridge has seen
 *   function  get           url -> { status, body }
 *
 *   returns  { replies, open, cursor, cut, expired, behind }; `open` are the
 *            replies no user turn follows; `cut` names the replies
 *            that are not complete and so not in `replies`; `behind` says the
 *            page, which is not scrolled, has moved past what was read, `switched`
 *            that the site changed the model in one of them
 *   throws   Error for any other answer than a page or an expired cursor
 */
export async function missedReplies({ bridgeUrl, conversation, after = 'c_0', get = getJson }) {
  const base = `${bridgeUrl.replace(/\/v1\/?$/, '')}/v1/conversations/${encodeURIComponent(conversation)}/watch`,
    replies = [],
    cut = [];
  let switched = false;
  let cursor = after,
    open = []; /* the replies no user turn follows */

  for(;;) {
    const { status, body } = await get(`${base}?after=${cursor}&wait=0&scroll=0`);

    if(status === 410) return { replies: [], open: [], cursor: body.error.cursor, cut: [], expired: true, behind: false, switched };
    if(status !== 200) throw new Error(`watch: ${status} ${body?.error?.message ?? ''}`.trim());

    for(const turn of body.data) {
      if(turn.role !== 'assistant') {
        if(turn.role === 'user') open = [];
        continue;
      }
      switched ||= !!turn.flags?.includes('model_switched');
      if(turn.complete === false) cut.push(turn.id);
      else {
        const reply = { id: turn.id, seq: turn.seq, text: textOf(turn) };

        replies.push(reply);
        open.push(reply);
      }
    }

    const more = body.has_more && body.cursor !== cursor;
    cursor = body.cursor;
    if(!more) return { replies, open, cursor, cut, expired: false, behind: !!body.behind, switched };
  }
}
