/* test-site-chat.js: deleting a planner's chat through chat-bridge */
import { deleteSiteChat } from '../lib/planner/site-chat.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-site-chat: ${what}`);
};
const asked = [];
const answers = (...list) => async (url, how) => {
  asked.push(`${how?.method ?? 'GET'} ${url}`);
  const [status, body] = list.shift();
  return { status, json: async () => body };
};
const where = { bridgeUrl: 'http://b/v1', site: 'gemini', chat: 'be5' };

let r = await deleteSiteChat({ ...where, request: answers([200, { id: 'conv_1' }], [200, { deleted: true }]) });
check('deleted', r.deleted && !r.why);
check('confirmed with the chat id', asked.join() === 'GET http://b/v1/conversations/be5?model=gemini,DELETE http://b/v1/conversations/conv_1/chat?confirm=be5');

r = await deleteSiteChat({ ...where, request: answers([200, { id: 'conv_1' }], [501, { error: { code: 'delete_unsupported', message: 'no menu' } }]) });
check('a refusal is said, never forced', !r.deleted && r.why === 'delete_unsupported: no menu' && !asked.at(-1).includes('force'));

r = await deleteSiteChat({ ...where, request: answers([404, { error: { code: 'chat_not_found', message: 'x' } }]) });
check('unknown chat', !r.deleted && r.why.startsWith('chat_not_found'));

console.log('test-site-chat: ok');
