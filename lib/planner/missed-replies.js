/* missed-replies: the chat's replies phalanx has not handled, from chat-bridge's
 * watch journal
 *
 *   const r = await missedReplies({ bridgeUrl, conversation, after: 'c_3' });
 *   // { replies: [{ id, seq, text }], cursor: 'c_6', expired: false }
 */

/* 'c_6' is the cursor after the turn with seq 6 */
export const cursorAfter = seq => `c_${seq}`;

const textOf = turn => (Array.isArray(turn.content) ? turn.content.map(part => part.text ?? '').join('') : String(turn.content ?? ''));
const whole = turn => turn.complete !== false && !turn.flags?.includes('truncated');

/* GET as { status, body }, the body parsed */
async function getJson(url) {
  const r = await fetch(url);

  return { status: r.status, body: await r.json() };
}

/* the assistant turns after a cursor, oldest first
 *
 *   string    bridgeUrl     chat-bridge, with or without /v1
 *   string    conversation  its id at the bridge
 *   string    after         cursor, 'c_0' for all the bridge has seen
 *   function  get           url -> { status, body }
 *
 *   returns  { replies, cursor, expired }; `cursor` stops before a turn that
 *            is not complete
 *   throws   Error for any other answer than a page or an expired cursor
 */
export async function missedReplies({ bridgeUrl, conversation, after = 'c_0', get = getJson }) {
  const base = `${bridgeUrl.replace(/\/v1\/?$/, '')}/v1/conversations/${encodeURIComponent(conversation)}/watch`,
    replies = [];
  let cursor = after;

  for(;;) {
    const { status, body } = await get(`${base}?after=${cursor}&wait=0`);

    if(status === 410) return { replies: [], cursor: body.error.cursor, expired: true };
    if(status !== 200) throw new Error(`watch: ${status} ${body?.error?.message ?? ''}`.trim());

    for(const turn of body.data) {
      if(turn.role !== 'assistant') continue;
      if(!whole(turn)) return { replies, cursor: cursorAfter(turn.seq - 1), expired: false };

      replies.push({ id: turn.id, seq: turn.seq, text: textOf(turn) });
    }

    const more = body.has_more && body.cursor !== cursor;
    cursor = body.cursor;
    if(!more) return { replies, cursor, expired: false };
  }
}
