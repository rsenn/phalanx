/* primed: whether a web chat already holds the planner's rules
 *
 * ```js
 * await chatPrimed({ bridgeUrl, site: 'qwen', chat: 'https://chat.qwen.ai/c/be5…' });
 * // true: send the goal alone
 * ```
 */

/* the first sentence of primingText() in protocol.js */
export const RULES_START = 'You are the planner for a coding harness.';

/* first line of what makes a chat the reviewer (review-report.js) */
export const REVIEWER_START = 'You are now the reviewer of this session';

/* the first lines of the instructions that replace the planner rules: a
   review request, a monitor report and the reviewer's role */
const OTHER = new RegExp(`^» (Review the changes of this session|What the main model just did|${REVIEWER_START})$`, 'm');
const RULES = new RegExp(`^${RULES_START.replaceAll('.', '\\.')}`, 'm');

const textOf = content => (typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('\n'));

/* the line on top of the rules sent again, by chatState's project */
export const MOVED = {
  other: '» This chat worked on another project before. Forget its files, paths, directories and tasks: only what follows holds.',
  unknown: '» The rules are sent again, the project may have changed: look before you use a path seen earlier in this chat.',
};

/* whose rules the newest instructions of a chat gave.
 *
 *   object[]  items  turns, oldest first: { role, content }
 *
 *   returns  'planner', 'other', or null when no user turn gave any
 */
export function rulesInForce(items) {
  for(let i = items.length - 1; i >= 0; i--) {
    if(items[i].role !== 'user') continue;

    const text = textOf(items[i].content);

    if(RULES.test(text)) return 'planner';
    if(OTHER.test(text)) return 'other';
  }
  return null;
}

export const primedIn = items => rulesInForce(items) === 'planner';

/* whether the newest instructions are the reviewer's role */
export function briefedIn(items) {
  const last = items.findLast(m => m.role === 'user' && rulesInForce([m]));

  return !!last && textOf(last.content).includes(`» ${REVIEWER_START}`);
}

async function getJson(url) {
  const r = await fetch(url);

  return r.status === 200 ? r.json() : null;
}

/* the site's id of a chat given as its URL or id */
export const chatId = chat => (/^https?:/.test(chat) ? chat.split(/[?#]/)[0].split('/').filter(Boolean).pop() : chat);

/* the turns of a chat, none when it cannot be read */
async function chatItems({ bridgeUrl, site, chat, get = getJson }) {
  const base = `${bridgeUrl.replace(/\/v1\/?$/, '')}/v1/conversations`,
    id = chatId(chat);

  try {
    const conv = await get(`${base}/${encodeURIComponent(id)}?model=${site}`);

    return conv ? ((await get(`${base}/${conv.id}/items`))?.data ?? []) : [];
  } catch(e) {
    return [];
  }
}

/* reads the chat's history through chat-bridge
 *
 *   string    bridgeUrl  chat-bridge, with or without /v1
 *   string    site       qwen, gemini, ...
 *   string    chat       its URL or id
 *   function  get        url -> parsed JSON or null
 *
 *   returns  false also when the history cannot be read
 */
export const chatPrimed = async where => primedIn(await chatItems(where));

/* the directories the newest dirRules() of a chat named, null for none */
export function dirsIn(items) {
  for(let i = items.length - 1; i >= 0; i--) {
    if(items[i].role !== 'user') continue;

    const text = textOf(items[i].content),
      project = /^[-•*]?[ \t]*project:[ \t]+(.+?)[ \t]+\(relative paths start here\)/m.exec(text)?.[1];

    if(project) return { project, scratch: /^[-•*]?[ \t]*scratch:[ \t]+(.+?)[ \t]*$/m.exec(text)?.[1] ?? '' };
  }
  return null;
}

/* what a chat was told, against where this session works.
 *
 *   object  where           chatPrimed's arguments
 *   object  dirs            { root, scratch } of this session
 *
 *   returns  { primed, project, newScratch }; project is 'same', 'other',
 *            'unknown' (rules without directories) or 'none' (no rules)
 */
export async function chatState(where, { root, scratch = '' }) {
  const items = await chatItems(where),
    told = dirsIn(items),
    project = rulesInForce(items) === null ? 'none' : !told ? 'unknown' : told.project === root ? 'same' : 'other';

  return { primed: primedIn(items), project, newScratch: project === 'same' && told.scratch !== scratch };
}

/* chatPrimed's arguments; whether the chat was told it is the reviewer */
export const chatBriefed = async where => briefedIn(await chatItems(where));
