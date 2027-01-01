import { isEmptyReply, EmptyReplyError } from '../clients/empty-reply.js';
import { assistantMessage, isAssistant, systemMessage } from '../data/message.js';

/* chat-target: which web chat a planner talks to, and taking over one that
 * already has replies.
 *
 * ```js
 * const t = await chatTarget('Phalanx harness', { site: 'deepseek', bridgeUrl, cdpUrl });
 * t.header;                                  // 'https://chat.deepseek.com/a/chat/s/…'
 * const transport = chatTransport(client, { existing: !!t.header, log });
 * await transport(messages);                 // reply text
 * ```
 */
const ADDRESS = /^(https?:\/\/|cb-|conv_)\S+$/;
const ID = /^(?=.*\d)[\w-]{8,}$/;

/* what a chat= value is: 'none' (no header), 'ref' (sent as is) or 'title' */
export function chatKind(value) {
  if(!value || value === 'resume' || value === 'new') return 'none';

  return ADDRESS.test(value) || ID.test(value) ? 'ref' : 'title';
}

const squash = t => String(t ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
/* 'Phalanx harness - DeepSeek' also answers to 'Phalanx harness' */
const named = (title, want) => squash(title) === want || squash(String(title ?? '').replace(/\s+[-–—|]\s+[^-–—|]*$/, '')) === want;

const hostOf = url => /^https?:\/\/([^/:?#]+)/.exec(url ?? '')?.[1] ?? '';

async function getJson(url) {
  try {
    const r = await fetch(url);
    return r.status === 200 ? await r.json() : null;
  } catch(e) {
    return null;
  }
}

/* the address of the one chat of `site` titled `title`.
 *
 *   string    title      as the site shows it
 *   string    site       deepseek, gemini, ...
 *   string    host       part of its tabs' host name, the site's name if unset
 *   string    bridgeUrl  chat-bridge API, for the chats it has a record of
 *   string    cdpUrl     its Chrome's debugging port, for the open tabs
 *   function  get        url -> parsed JSON or null
 *
 *   returns  the chat's URL
 *   throws   Error when none or several chats have that title
 */
export async function findChat(title, { site, host = site, bridgeUrl, cdpUrl, get = getJson }) {
  const want = squash(title),
    recorded = (bridgeUrl && (await get(`${bridgeUrl.replace(/\/v1\/?$/, '')}/v1/chats?model=${site}`))?.data) || [],
    tabs = (cdpUrl && (await get(`${cdpUrl}/json/list`))) || [];
  const found = new Set([
    ...recorded.filter(c => c.url && named(c.title, want)).map(c => c.url),
    ...tabs.filter(t => t.type === 'page' && hostOf(t.url).includes(host) && named(t.title, want)).map(t => t.url),
  ]);

  if(found.size === 1) return [...found][0];
  if(found.size) throw new Error(`${found.size} chats are titled "${title}", give chat=URL: ${[...found].join(' ')}`);

  throw new Error(`no chat titled "${title}": open it in the bridge's Chrome, or give chat=URL`);
}

/* the chat= value as the header to send, a title looked up first.
 *
 *   returns  { header: string | null }
 */
export async function chatTarget(value, where) {
  const kind = chatKind(value);

  if(kind === 'none') return { header: null };

  return { header: kind === 'ref' ? value : await findChat(value, where) };
}

/* the last reply a chat_ahead error reports, null for any other error */
export function lastReplyOf(e) {
  if(e?.code !== 'chat_ahead') return null;

  let turns;
  try {
    turns = JSON.parse(e.body).error.turns;
  } catch(x) {
    return null;
  }
  return turns?.filter(t => isAssistant(t)).pop()?.content ?? null;
}

/* send a planner's history through `client`.
 *
 *   object    client    has chat(messages, options)
 *   boolean   existing  the chat was named by the user, it may hold replies
 *   boolean   fresh     chat=new: not the session's chat, start another
 *   function  log       told which chat the first reply came from
 *   function  goOn      async () -> send after turns the chat got by hand?
 *
 *   returns  async (messages) => reply text
 *   throws   what client.chat() throws; chat_ahead when goOn() says no, or
 *            when there is no reply of ours in a chat the user did not name
 */
export function chatTransport(client, { existing = false, fresh = false, log = () => {}, goOn = async () => true, system = () => '' } = {}) {
  /* the chat's own last reply, ahead of the history ever after */
  let seed = [],
    first = true;

  /* each request with it starts another chat: dropped after a reply */
  if(fresh) client.extraHeaders = { ...client.extraHeaders, 'x-chat-bridge-chat': 'new' };

  /* chat-bridge says whether it went on in a chat or started one */
  const opened = () => {
    if(!first) return;
    first = false;
    if(fresh) delete client.extraHeaders['x-chat-bridge-chat'];

    const context = client.lastMeta?.headers?.['x-chat-bridge-context'];

    if(context && !existing) log(context === 'continued' ? "resumed this session's chat" : 'started a new chat');
  };

  const send = async request => {
    /* ahead of the history, never part of it */
    const prompt = system(),
      reply = await client.chat([...(prompt ? [systemMessage(prompt)] : []), ...request.map(({ role, content }) => ({ role, content }))], { think: false });

    /* an empty one says why (finish reason, tokens, thinking), not '' */
    if(isEmptyReply(reply)) throw new EmptyReplyError(reply);
    opened();

    return reply.content;
  };

  return async messages => {
    const request = [...seed, ...messages];

    try {
      return await send(request);
    } catch(e) {
      /* the bridge compares the request's last reply with the chat's */
      const k = request.findLastIndex(m => isAssistant(m)),
        last = k >= 0 || (existing && messages.length === 1) ? lastReplyOf(e) : null;

      if(last == null || !(await goOn())) throw e;

      const reply = assistantMessage(last);

      if(k < 0) seed = [reply];
      log('the chat has newer turns: going on after its last reply');

      return await send(k < 0 ? [reply, ...request] : request.with(k, reply));
    }
  };
}
