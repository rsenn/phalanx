/* a slash command of a control client: its output goes to that client only */
import './own-cache.js';
import * as os from 'os';
import * as std from 'std';
import { reportBusy, reportLine } from '../lib/tui/session-ui.js';
import { runtime } from '../lib/session/runtime.js';
import { cmdHelp } from '../lib/commands/view.js';
import { runLineNow } from '../lib/commands/run-line.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-remote-reply: ${what} ${JSON.stringify(got) ?? ''}`);
};

const shown = [],
  sent = [],
  others = [];
const puts = std.out.puts;
runtime.control = { output: t => others.push(t), activity: (p, d) => others.push(d) };
runtime.journal = null;
runtime.tui = null;

const say = text => async () => std.out.puts(text);
const reply = ev => sent.push(ev);
const run = async (fn, line, ...rest) => {
  shown.length = sent.length = 0;
  std.out.puts = s => (shown.push(s), true);
  try {
    await fn(line, ...rest);
  } finally {
    std.out.puts = puts;
  }
};

await run(reportLine, '/export -', reply, say('the transcript\n'));
check('nothing on the main panel', !shown.length, shown);
check('the client gets it', sent.length === 1 && sent[0].type === 'output' && sent[0].text === 'the transcript\n', sent);

await run(reportLine, '/status', reply, say('\x1b[1mfine\x1b[0m\n'));
check('a report also sends its panel', sent[0]?.text === 'fine\n' && sent[1]?.type === 'activity' && sent[1]?.phase === 'panel', sent);
check('other clients get nothing', !others.length && !shown.length, others);

await run(reportBusy, '/status', say('busy\n'), reply);
check('beside a running request too', !shown.length && sent[0]?.text === 'busy\n', { shown, sent });

for(const line of ['fix the bug', '!ls', '/say qwen hi', '/restart', '/brief', '/compact', '/report by=qwen']) {
  await run(reportLine, line, reply, say('x\n'));
  check(`${line} stays on the main panel`, shown.length === 1 && !sent.length, { shown, sent });
}
await run(reportLine, '/export -', undefined, say('typed\n'));
check('a typed command is shown', shown.length === 1 && !sent.length);

/* a /gateway view asks the gateway first: its reply is there when the line is done, or the client has left */
runtime.gateway = { enabled: true, usageText: () => new Promise(r => os.setTimeout(() => r('usage table'), 50)) };
await run(reportLine, '/gateway usage', reply);
check('the /gateway view replied before the line was done', sent[0]?.text === 'usage table', sent);

/* /help opens a panel for the terminal, a client gets the text */
runtime.tui = { active: true, width: 80, openPanel: () => check('no panel for a client', false), onPanelWidth: () => {} };
await run(reportLine, '/help', reply, () => cmdHelp('/help'));
check('the client gets the help', sent[0]?.text.includes('/image'), sent[0]?.text.slice(0, 80));
runtime.tui = null;

/* beside a running request only what is printed before the first await is sent */
await run(reportBusy, '/uptime', runLineNow, reply);
check('a command after the slash table replies too', sent[0]?.text.includes('since'), sent);

/* a client's command opens no form or pager, before and after it waits */
for(const fn of [reportLine, reportBusy]) {
  let seen;
  await run(fn, '/view', ...(fn === reportLine ? [reply] : []), async () => (await new Promise(r => os.setTimeout(r, 10)), (seen = runtime.remote)), ...(fn === reportBusy ? [reply] : []));
  check(`${fn.name}: still a client's command after an await`, seen > 0, seen);
  check(`${fn.name}: and over afterwards`, !runtime.remote, runtime.remote);
}

console.log('test-remote-reply: ok');
std.exit(0);
