/* test-compact-receipt.js: the bounded receipt /context compact prints, and its excerpt stays capped */
import { compactReceipt } from '../lib/failover/compact-hook.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-compact-receipt: ${what}`);
};

/* the summary lives in the note user message; the receipt must find and strip it */
const handoffResult = () => ({
  by: 'gpt-mini',
  cut: 5,
  kept: 2,
  messages: [
    { role: 'user', content: '[compacted](5 messages; 7,000 chars)\nDid the thing. Then the next thing. Then another, and one more, and a last one.' },
    { role: 'user', content: 'the kept tail' },
  ],
});

let r = compactReceipt({ force: true, h: handoffResult(), beforeChars: 90000, beforeMsgs: 12, afterMsgs: 4, afterChars: 3000 });
check('reason is force when forced', r.reason === 'force');
check('by is the summarizer', r.by === 'gpt-mini');
check('cut is the cut count', r.cut === 5);
check('before counts', r.before.messages === 12 && r.before.chars === 90000);
check('after counts', r.after.messages === 4 && r.after.chars === 3000);
check('the marker is stripped from the excerpt', !r.excerpt.startsWith('[compacted') && r.excerpt.includes('Did the thing.'));
check('when is an ISO timestamp', !Number.isNaN(Date.parse(r.when)));

/* the window trigger, not force */
r = compactReceipt({ force: false, h: handoffResult(), beforeChars: 1000, beforeMsgs: 3, afterMsgs: 2, afterChars: 500 });
check('reason is window when not forced', r.reason === 'window');

/* a handoff with no note message gives an empty excerpt */
r = compactReceipt({ force: false, h: { by: 'm', cut: 0, messages: [{ role: 'user', content: 'no note here' }] }, beforeChars: 1, beforeMsgs: 1, afterMsgs: 1, afterChars: 1 });
check('no note message: empty excerpt', r.excerpt === '');

/* the excerpt is capped at 400 chars even for a long summary */
const longText = 'x'.repeat(10000);
const longHandoff = { by: 'm', cut: 1, messages: [{ role: 'user', content: `[compacted](1 message)\n${longText}` }] };
r = compactReceipt({ force: false, h: longHandoff, beforeChars: 1, beforeMsgs: 1, afterMsgs: 1, afterChars: 1 });
check('a long summary is capped at 400 chars', r.excerpt.length === 400 && r.excerpt === 'x'.repeat(400));

/* a null handoff (nothing was cut) still yields a safe receipt */
r = compactReceipt({ force: false, h: null, beforeChars: 10, beforeMsgs: 2, afterMsgs: 2, afterChars: 10 });
check('null handoff: no crash, zero cut', r.cut === 0 && r.by === undefined && r.excerpt === '');

console.log('test-compact-receipt: ok');
