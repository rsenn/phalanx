/**
 * test-architect-client: the architect client. No network - a fake client is
 * injected; only the prompt/parse helpers and the client wiring are exercised.
 */
import { makeArchitect, architectPrompt, parseArchitectDecision, nextTaskPrompt, parseNextTask } from "../lib/agent/architect-client.js";

let pass = 0, fail = 0;
const check = (what, ok) => { ok ? pass++ : fail++; if(!ok) console.log("FAIL:", what); };

// fake client: records the payload it receives and returns canned replies
const fake = (replies) => {
  const sent = [];
  let i = 0;
  return {
    sent,
    chat: async (messages, o) => { sent.push({ messages, o }); return { content: replies[i++ % replies.length] }; },
  };
};

// (a) analyze returns none when calls >= maxCalls
{
  const c = makeArchitect({ model: "fake-model", opts: {}, maxCalls: 1, client: fake(["RESET: p"]) });
  await c.analyze({});   // uses the single call
  const out = await c.analyze({});
  check("architect: budget exhausted -> none", JSON.stringify(out) === JSON.stringify({ action: "none" }));
}

// (b) RESET reply -> reset with newSystemPrompt
{
  const c = makeArchitect({ model: "fake-model", opts: {}, client: fake(["RESET: new prompt"]) });
  const out = await c.analyze({});
  check("architect: RESET parsed", out.action === "reset" && out.newSystemPrompt === "new prompt");
}

// (c) REFINE reply -> refine with summary
{
  const c = makeArchitect({ model: "fake-model", opts: {}, client: fake(["REFINE: fix anchors"]) });
  const out = await c.analyze({});
  check("architect: REFINE parsed", out.action === "refine" && out.summary === "fix anchors");
}

// (d) garbage reply -> none
{
  const c = makeArchitect({ model: "fake-model", opts: {}, client: fake(["asdf qwer"]) });
  const out = await c.analyze({});
  check("architect: garbage -> none", out.action === "none");
}

// (e) throwing client -> none and does not throw
{
  const c = makeArchitect({ model: "fake-model", opts: {}, client: { chat: async () => { throw new Error("boom"); } } });
  let threw = false;
  let out;
  try { out = await c.analyze({}); } catch { threw = true; }
  check("architect: throwing client gives none, no throw", threw === false && out.action === "none");
}

// (f) payload sent to the client has no tools field
{
  const f = fake(["NONE"]);
  const c = makeArchitect({ model: "fake-model", opts: {}, client: f });
  await c.analyze({ taskId: 7 });
  const o = f.sent[0].o || {};
  check("architect: no tools field in call opts", !("tools" in o));
  check("architect: single user message sent", f.sent[0].messages.length === 1 && f.sent[0].messages[0].role === "user");
}

// (g) nextTask returns a bounded task back; NONE when done
{
  const c = makeArchitect({ model: "fake-model", opts: {}, client: fake(["TASK: fix lib/parser.js read()"]) });
  const next = await c.nextTask("fixed parser");
  check("architect: nextTask returns the bounded task", typeof next === "string" && next.includes("lib/parser.js"));

  const d = makeArchitect({ model: "fake-model", opts: {}, client: fake(["NONE"]) });
  const done = await d.nextTask("all done");
  check("architect: nextTask NONE -> done", done.action === "none");
}

// (h) prompt helpers
{
  check("architectPrompt: is a system-style report prompt", architectPrompt({ taskId: 1 }).includes("You are the Architect"));
  check("architectPrompt: anchors by class/member", architectPrompt({}).includes("file:class:member"));
  check("parseArchitectDecision: lowercase reset", parseArchitectDecision("reset: x").action === "reset");
  check("parseNextTask: NONE -> none", parseNextTask("NONE").action === "none");
}

console.log(`architect-client: ${pass} passed, ${fail} failed`);
if(fail > 0) process.exitCode = 1;
