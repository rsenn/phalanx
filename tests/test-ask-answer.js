/* test-ask-answer.js: operator answers (index, option text, ask_user text) against the PromptBroker */
import { PromptBroker } from '../lib/agent/prompt-broker.js';
import { resolveAnswer } from '../lib/agent/ask-answer.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-ask-answer: ${what}`);
};
const OPTS = ['Yes, this edit', 'Yes, whole session', 'No'];
const run = (answer, kind = 'choose', options = OPTS) => {
  const b = new PromptBroker();
  const got = [];
  const id = b.open({ kind, title: 'Change the harness itself?', options }, r => got.push(r));
  const r = resolveAnswer(b.pending()[0], answer);
  const ok = r.error ? false : b.reply(id, r, 'ctl').ok;
  return { r, ok, got, left: b.pending().length };
};

/* harness-edit prompt: 0, 1, 2 and option text */
for(const [ans, want] of [['0', 0], ['1', 1], ['2', 2], ['Yes, this edit', 0], ['yes, whole', 1], ['no', 2]]) {
  const x = run(ans);
  check(`answer ${ans}`, x.ok && x.got[0].choice === want && x.left === 0);
}

/* invalid: refused, the prompt stays open */
for(const bad of ['3', '-1', 'maybe', 'yes', '', 'Yes,']) {
  const x = run(bad);
  check(`invalid ${JSON.stringify(bad)}`, !x.ok && x.r.error && x.got.length === 0 && x.left === 1);
}

/* ask_user takes text */
const a = run('  use bun ', 'ask', []);
check('ask_user text', a.ok && a.got[0].text === 'use bun');

/* no reply: cancelAll declines with the last option */
const b = new PromptBroker();
const got = [];
b.open({ kind: 'choose', title: 'Change the harness itself?', options: OPTS }, r => got.push(r));
b.cancelAll();
check('no reply declines', got[0].choice === 2);

/* unknown ID */
check('unknown id', new PromptBroker().reply('p0-9', { choice: 0 }).ok === false);
console.log('ok test-ask-answer');
