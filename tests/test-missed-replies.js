/* test-missed-replies.js: what is read back from chat-bridge's watch journal */
import { missedReplies, resumeGuard } from '../lib/planner/missed-replies.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-missed-replies: ${what}`);
};

const turn = (seq, role, more = {}) => ({ id: `turn_${seq}`, seq, role, content: [{ type: 'output_text', text: `text ${seq}` }], ...more });
const pages = list => {
  const asked = [];
  return { asked, get: async url => (asked.push(url), list.shift()) };
};
const page = (data, cursor, has_more = false) => ({ status: 200, body: { data, cursor, has_more } });
const where = { bridgeUrl: 'http://b/v1', conversation: 'conv_1' };

let p = pages([page([turn(4, 'user'), turn(5, 'assistant')], 'c_5', true), page([turn(6, 'assistant')], 'c_6')]);
let r = await missedReplies({ ...where, after: 'c_3', get: p.get });
check('assistant turns of every page', r.replies.map(x => x.text).join() === 'text 5,text 6' && r.cursor === 'c_6');
check('asked from the cursor', p.asked[0] === 'http://b/v1/conversations/conv_1/watch?after=c_3&wait=0&scroll=0' && p.asked[1].includes('after=c_5'));

p = pages([page([turn(5, 'assistant'), turn(6, 'user')], 'c_6', true), page([turn(7, 'assistant')], 'c_7')]);
r = await missedReplies({ ...where, get: p.get });
check('open are the replies no user turn follows', r.replies.length === 2 && r.open.map(x => x.seq).join() === '7');

p = pages([page([turn(5, 'assistant', { complete: false }), turn(7, 'assistant', { flags: ['truncated'] })], 'c_7')]);
r = await missedReplies({ ...where, get: p.get });
check('a cut reply is listed, not run', r.cut.join() === 'turn_5');
check('later turns are reached, a cut prompt is not a cut reply', r.replies.map(x => x.seq).join() === '7' && r.cursor === 'c_7');

p = pages([{ status: 200, body: { data: [], cursor: 'c_3', has_more: false, behind: true } }]);
check('a page that moved on is said', (await missedReplies({ ...where, after: 'c_3', get: p.get })).behind);

p = pages([page([turn(5, 'assistant', { flags: ['model_switched'] })], 'c_5')]);
check('a switched model is said', (await missedReplies({ ...where, get: p.get })).switched);

p = pages([{ status: 410, body: { error: { cursor: 'c_90' } } }]);
r = await missedReplies({ ...where, after: 'c_1', get: p.get });
check('an expired cursor runs nothing', r.expired && !r.replies.length && r.cursor === 'c_90');

p = pages([{ status: 404, body: { error: { message: 'chat_not_found' } } }]);
r = await missedReplies({ ...where, get: p.get }).catch(e => e.message);
check('other errors are thrown', r === 'watch: 404 chat_not_found');

const guard = resumeGuard();
let answer;
const asked = guard.ask(() => new Promise(done => (answer = done)));
guard.acted();
answer(true);
check('a yes after the replies were acted on is dropped', (await asked) === false);
check('a yes otherwise holds, a no stays no', (await guard.ask(async () => true)) === true && (await guard.ask(async () => false)) === false);

console.log('test-missed-replies: ok');
