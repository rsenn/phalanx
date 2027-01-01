/* test-planner-rolling.js: a rolling review's laps and verdicts. */
import { exit } from 'std';
import { createRolling, decide, lapBody, lapMessage, parseLap, reprompt, ROLLING_RULES, taskPrompt } from '../lib/planner/rolling.js';
import { createMonitor } from '../lib/planner/monitor.js';
import { resolveOptions } from '../lib/planner/agent-options.js';
import { turnReport } from '../lib/planner/review-report.js';
import { assistantMessage, userMessage } from '../lib/data/message.js';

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

eq('an earlier handoff is left out', reprompt(reprompt('fix a', 'one'), 'two'), reprompt('fix a', 'two'));

const asked = t => ({ request: t });
eq('the task is the newest real prompt', taskPrompt([asked('old'), asked('fix a'), asked('continue'), asked('[monitor agent-1] run it'), {}]), 'fix a');
eq('no task', taskPrompt([asked('go on')]), '');

eq('a lap without a report is none', lapBody({ report: '', patch: 'x' }), '');
const big = `diff --git a/b.js b/b.js\n${'+x\n'.repeat(50)}`;
const body = lapBody({ report: 'R', checks: 'passed', patch: `diff --git a/a.js b/a.js\n+a\n${big}`, max: 60 });
eq('checks, whole diffs, the rest named', body, 'R\n\nCHECKS: passed\n\nDIFF of what this lap wrote, against HEAD:\n```diff\ndiff --git a/a.js b/a.js\n+a\n```\n\ndiffs too big to send: b.js');

const msgs = [userMessage('hi'), assistantMessage('hello')];
eq('a lap report has no monitor header', turnReport(msgs, { header: false }), 'USER: hi\n\nREPLY: hello');

const opts = typed => {
  const o = resolveOptions(typed, {}, 'bridge:deepseek');
  return [o.monitor.value, o.on.value];
};
eq('a reviewer follows the work', opts({ role: 'reviewer' }), ['on', 'rounds:4']);
eq('unless told otherwise', opts({ role: 'reviewer', monitor: 'off', on: 'turn' }), ['off', 'turn']);
eq('a planner does not', opts({})[0], 'off');

/* the reviewer's verdicts through a monitor */
const done = [];
let yes = true;
const rolling = createRolling({
  id: 'agent-1',
  ui: {
    ok: lap => done.push(`ok ${lap}`),
    advice: () => {},
    held: why => done.push(`held ${why}`),
    stop: () => done.push('stop'),
    task: () => 'fix a',
    ask: async verb => (done.push(`ask ${verb}`), yes),
    restart: (verb, prompt) => done.push([verb, prompt]),
    failed: e => done.push(e.message),
  },
});
const replies = [],
  sent = [];
const monitor = createMonitor({
  id: 'agent-1',
  act: () => 'auto',
  every: () => 0,
  collect: async () => ({ text: rolling.lap('did x'), typed: false }),
  confirm: async () => true,
  send: async text => (sent.push(text), replies.shift()),
  judge: rolling.judge,
  ui: { submit: line => done.push(line), propose: () => {}, turnRuns: () => false, capped: () => {}, failed: e => done.push(e.message) },
});
const lap = async reply => {
  replies.push(reply);
  done.length = 0;
  await monitor.report();
  await monitor.drain();
  await new Promise(resolve => setTimeout(resolve, 10));
  return done;
};

eq('ok is only noted', await lap('LAP 1: ok'), ['ok 1']);
eq('a nudge goes to the agent', await lap('LAP 2: nudge\nrun\nthe test'), ['[monitor agent-1] run the test']);
eq('the rules went once', [sent[0].includes(ROLLING_RULES), sent[1].includes(ROLLING_RULES)], [true, false]);
eq('stop without asking', await lap('LAP 3: stop\nuseless'), ['stop']);
eq('a stale stop only shows', await lap('LAP 1: stop\nuseless'), ['held stop judged lap 1, newer work is there']);
eq('clear after a yes', await lap('LAP 5: clear\na.js half done'), ['ask clear', ['clear', reprompt('fix a', 'a.js half done')]]);
yes = false;
eq('no takeover after a no', await lap('LAP 6: takeover\nlost'), ['ask takeover']);

console.log(failed ? `test-planner-rolling: ${failed} failed` : 'test-planner-rolling: ok');
exit(failed ? 1 : 0);
