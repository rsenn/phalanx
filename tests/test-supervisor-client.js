/* test-supervisor-client: the no-tool supervisor client and the /supervisor command. No network - inject a fake client. */
import * as std from 'std';
import { makeSupervisor } from '../lib/agent/supervisor-client.js';
import { cmdSupervisor } from '../lib/commands/view.js';
import { runtime } from '../lib/session/runtime.js';

let pass = 0, fail = 0;
const ok = (what, cond) => { cond ? pass++ : fail++; if(!cond) console.log("FAIL:", what); };

{
  let chatCalls = 0;
  const fake = { async chat() { chatCalls++; return { content: "NUDGE: hi" }; } };
  const s = makeSupervisor({ model: "m", opts: {}, maxCalls: 1, client: fake });
  await s.onRound({});
  await s.onRound({});
  ok("(a) over budget returns none without calling the client", chatCalls === 1);
  const over = await s.onRound({});
  ok("(a) over-budget reply is { action: 'none' }", over.action === "none");
}

/* (b) parse the fake reply into a decision */
{
  const fake = { async chat() { return { content: "NUDGE: do X" }; } };
  const s = makeSupervisor({ model: "m", opts: {}, client: fake });
  const nudge = await s.onRound({});
  ok("(b) NUDGE reply -> nudge with text", nudge.action === "nudge" && nudge.text === "do X");
}
{
  const fake = { async chat() { return { content: "INTERRUPT: stuck" }; } };
  const s = makeSupervisor({ model: "m", opts: {}, client: fake });
  const it = await s.onRound({});
  ok("(b) INTERRUPT reply -> interrupt with text", it.action === "interrupt" && it.text === "stuck");
}
{
  const fake = { async chat() { return { content: "I think maybe..." }; } };
  const s = makeSupervisor({ model: "m", opts: {}, client: fake });
  const none = await s.onRound({});
  ok("(b) garbage reply -> none", none.action === "none");
}

/* (c) a throwing client gives none and does not throw */
{
  const fake = { async chat() { throw new Error("boom"); } };
  const s = makeSupervisor({ model: "m", opts: {}, client: fake });
  let threw = false;
  let out;
  try { out = await s.onRound({}); } catch { threw = true; }
  ok("(c) throwing client gives none", !threw && out?.action === "none");
}

/* (e) the payload sent to the fake client has no `tools` field */
{
  let seen = null;
  const fake = { async chat(messages, o) { seen = o; return { content: "NONE" }; } };
  const s = makeSupervisor({ model: "m", opts: {}, client: fake });
  await s.onRound({});
  ok("(e) chat options carry no `tools` field", seen !== null && !("tools" in seen));
  ok("(e) chat options set think:false", seen?.think === false);
}

/* (d) cmdSupervisor with a fake runtime sets and clears runtime.supervisor + saveSession */
{
  const saved = [];
  runtime.saveSession = () => saved.push("save");
  runtime.opts = {};
  runtime.supervisor = null;

  await cmdSupervisor("/supervisor");
  ok("(d) no-arg with null prints off (no throw, no save)", runtime.supervisor === null);

  const prev = console.log;
  const logged = [];
  console.log = m => logged.push(m);

  await cmdSupervisor("/supervisor qwen2.5:14b");
  ok("(d) sets runtime.supervisor to a monitor", runtime.supervisor?.model === "qwen2.5:14b");
  ok("(d) calls saveSession on set", saved.length === 1);
  await cmdSupervisor("/supervisor");
  ok("(d) no-arg prints the model", logged.some(m => String(m).includes("qwen2.5:14b")));

  await cmdSupervisor("/supervisor off");
  ok("(d) /supervisor off clears runtime.supervisor", runtime.supervisor === null);
  ok("(d) calls saveSession on clear", saved.length === 2);

  await cmdSupervisor("/supervisor bogus??");
  ok("(d) a non-model value leaves runtime.supervisor unchanged (still null)", runtime.supervisor === null);

  console.log = prev;
  runtime.saveSession = undefined;
}

runtime.supervisor = null;
console.log(`supervisor-client: ${pass} passed, ${fail} failed`);
if(fail > 0) std.exit(1);
