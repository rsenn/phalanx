/* a reply with no text: kept with its reason, asked once more, never dropped */
import * as std from 'std';
import { askForText, isEmptyReply, describeEmpty, emptyNudge, EmptyReplyError } from '../lib/clients/empty-reply.js';

let failed = 0;
const check = (name, ok, got) => {
  console.log(`${ok ? 'ok' : 'FAIL'} - ${name}${ok ? '' : ` (${JSON.stringify(got)})`}`);
  if(!ok) failed++;
};

const spent = { content: '', reasoning: 'let me think about it', meta: { finish: 'length', usage: { completion: 514 } } };
const silent = { content: '', meta: { finish: 'stop', usage: { completion: 1 } } };

function fake(...replies) {
  const sent = [];
  return { sent, ask: async m => (sent.push(m), replies.shift()) };
}

const user = [{ role: 'user', content: 'condense this' }];

(async () => {
  check('text is not empty', !isEmptyReply({ content: 'x' }));
  check('a tool call is not empty', !isEmptyReply({ content: '', toolCalls: [{}] }));
  check('the description has finish, tokens and thinking', /length/.test(describeEmpty(spent)) && /514/.test(describeEmpty(spent)) && /think about it/.test(describeEmpty(spent)), describeEmpty(spent));
  check('the nudge names the finish reason', /length.*thinking short/.test(emptyNudge(spent)), emptyNudge(spent));

  const notes = [];
  let f = fake(spent, { content: 'one' });
  let r = await askForText(f.ask, user, { prefill: true, onNote: l => notes.push(l) });
  check('length: asked again with the answer begun', f.sent[1].at(-1).role === 'assistant' && f.sent[1].at(-1).content === '- ', f.sent[1]);
  check('the begun text is part of the answer', r.content === '- one', r);
  check('the first empty reply is noted', notes.length === 1 && /length/.test(notes[0]), notes);

  f = fake(silent, { content: 'two' });
  r = await askForText(f.ask, user, { prefill: true });
  check('stop with nothing: plain second ask', f.sent[1] === user && r.content === 'two', r);

  f = fake({ content: '', meta: { finish: 'stop', usage: { completion: 1085 } } }, { content: 'hidden' });
  r = await askForText(f.ask, user, { prefill: true });
  check('stop after many tokens: asked with the answer begun', r.content === '- hidden', r);

  f = fake(spent, { content: 'three' });
  r = await askForText(f.ask, user);
  check('no prefill where the server cannot continue', f.sent[1] === user && r.content === 'three', r);

  f = fake(silent, spent);
  const e = await askForText(f.ask, user).catch(e => e);
  check('empty twice throws with the facts', e instanceof EmptyReplyError && e.finish === 'length' && e.reasoning === spent.reasoning && e.usage.completion === 514, e?.message);
  check('asked twice, not more', f.sent.length === 2, f.sent.length);

  std.exit(failed ? 1 : 0);
})();
