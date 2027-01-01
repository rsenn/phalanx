/* test-planner-rolling.js: a rolling review's laps and verdicts. */
import { exit } from 'std';
import { decide, lapMessage, parseLap, reprompt, ROLLING_RULES } from '../lib/planner/rolling.js';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};

eq('first lap has the rules', lapMessage(1, 'did x'), `» Lap 1\n\n${ROLLING_RULES}\n\ndid x`);
eq('a later lap does not', lapMessage(2, 'did y'), '» Lap 2\n\ndid y');

eq('verdict and body', parseLap('LAP 3: stop\nsame grep again'), { lap: 3, verb: 'stop', text: 'same grep again' });
eq('on one line, marked up', parseLap('**LAP 4: Nudge** — run the test'), { lap: 4, verb: 'nudge', text: 'run the test' });
eq('in a fence', parseLap('```\nLAP 2: ok\n```'), { lap: 2, verb: 'ok', text: '' });
eq('the newest line counts', parseLap('LAP 1: ok\nLAP 2: note\nlate').lap, 2);
eq('the rules quoted back are none', parseLap('LAP <number>: ok|note|nudge'), null);
eq('prose is none', parseLap('looks fine'), null);

const at = (verb, text = 'why', lap = 3) => ({ lap, verb, text });
const now = { sent: 3 };

eq('no verdict is shown', decide(null, now), { do: 'show' });
eq('ok', decide(at('ok'), now), { do: 'none' });
eq('nudge goes out, even for an older lap', decide(at('nudge', 'go', 1), now), { do: 'nudge', text: 'go' });
eq('stop needs no approval', decide(at('stop'), now), { do: 'stop', text: 'why' });
eq('a stale stop does nothing', decide(at('stop', 'why', 2), now).do, 'show');
eq('nor with a report waiting', decide(at('stop'), { sent: 3, pending: 1 }).do, 'show');
eq('clear asks', decide(at('clear'), now).do, 'ask-clear');
eq('takeover asks', decide(at('takeover'), now).do, 'ask-takeover');
eq('clear without a handoff', decide(at('clear', ''), now).do, 'show');

eq('reprompt', reprompt('fix a\n', 'a.js is half done'), "fix a\n\nA first attempt was cleared. The reviewer's handoff:\na.js is half done");

console.log(failed ? `test-planner-rolling: ${failed} failed` : 'test-planner-rolling: ok');
exit(failed ? 1 : 0);
