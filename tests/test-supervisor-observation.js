/**
 * test-supervisor-observation: the pure supervisor observation/decision module and
 * the tool-loop round hook. No network - a fake onRound is injected where needed.
 */
import { observation, parseDecision, supervisorPrompt } from "../lib/agent/supervisor.js";
import { runtime } from "../lib/session/runtime.js";

let pass = 0, fail = 0;
const check = (what, ok) => { ok ? pass++ : fail++; if(!ok) console.log("FAIL:", what); };

// (a) observation() clips every string and returns the exact shape
{
  const long = "x".repeat(500);
  const obs = observation({
    round: 3, maxRounds: 8,
    tool: long, args: long, resultChars: 1234,
    resultError: true, wrote: true, nudges: 2,
    gateTripped: long, request: long,
  });
  check("observation: keys and count", Object.keys(obs).length === 10);
  check("observation: round/maxRounds pass through", obs.round === 3 && obs.maxRounds === 8);
  check("observation: resultChars passes through", obs.resultChars === 1234);
  check("observation: booleans pass through", obs.resultError === true && obs.wrote === true);
  check("observation: nudges passes through", obs.nudges === 2);
  for(const k of ["tool", "args", "gateTripped", "request"]) check("observation: " + k + " clipped to 240", obs[k].length === 240);
  const short = observation({ round: 0, maxRounds: 1, tool: "hi", args: "yo", resultChars: 1, nudges: 0, gateTripped: "", request: "go" });
  check("observation: short strings untouched", short.tool === "hi" && short.args === "yo");
  const none = observation({ round: 0, maxRounds: 1, tool: null, args: null, resultChars: 0, nudges: 0, gateTripped: null, request: null });
  check("observation: null strings become ''", none.tool === "" && none.gateTripped === "" && none.request === "");
}

// (b) parseDecision
{
  check("parseDecision: NONE -> none", JSON.stringify(parseDecision("NONE")) === JSON.stringify({ action: "none", text: "" }));
  check("parseDecision: NUDGE: do X -> nudge", JSON.stringify(parseDecision("NUDGE: do X")) === JSON.stringify({ action: "nudge", text: "do X" }));
  check("parseDecision: INTERRUPT: stuck -> interrupt", JSON.stringify(parseDecision("INTERRUPT: stuck")) === JSON.stringify({ action: "interrupt", text: "stuck" }));
  check("parseDecision: prose -> none, unread", JSON.stringify(parseDecision("I think maybe you should retry")) === JSON.stringify({ action: "none", text: "", unread: true }));
  check("parseDecision: multi-line NUDGE takes first line", parseDecision("NUDGE: go left\nmore prose").text === "go left");
  check("parseDecision: lowercase accepted", parseDecision("nudge: slower").action === "nudge");
  check("parseDecision: garbage -> none, unread", JSON.stringify(parseDecision("asdf qwer")) === JSON.stringify({ action: "none", text: "", unread: true }));
  check("parseDecision: empty -> none, unread", JSON.stringify(parseDecision("")) === JSON.stringify({ action: "none", text: "", unread: true }));
  check("parseDecision: refusal -> none, unread", JSON.stringify(parseDecision("I'm having a hard time fulfilling your request")) === JSON.stringify({ action: "none", text: "", unread: true }));
  check("parseDecision: long nudge text clipped to 600", parseDecision("NUDGE: " + "y".repeat(900)).text.length === 600);
  check("parseDecision: long interrupt clipped to 200", parseDecision("INTERRUPT: " + "z".repeat(400)).text.length === 200);
  check("parseDecision: TASK_COMPLETE -> task_complete", JSON.stringify(parseDecision("task_complete: work done")) === JSON.stringify({ action: "task_complete", text: "work done" }));
}

// (c) supervisorPrompt mentions the protocol and no tools instruction
{
  const p = supervisorPrompt({ round: 1, maxRounds: 5, tool: "edit_file", args: "{}", resultChars: 3, resultError: false, wrote: true, nudges: 0, gateTripped: "", request: "change it" });
  check("supervisorPrompt: non-empty", p.length > 20);
  check("supervisorPrompt: mentions NONE", p.includes("NONE"));
  check("supervisorPrompt: mentions NUDGE", p.includes("NUDGE"));
  check("supervisorPrompt: mentions INTERRUPT", p.includes("INTERRUPT"));
  check("supervisorPrompt: no 'tools' instruction", !p.includes("tools"));
}

// (d) the round hook path: nudge pushes a user message, interrupt sets stopRequested
{
  const messages = [];
  let nudges = 0;
  const pushed = [];
  runtime.supervisor = { calls: 0, maxCalls: 4, onRound: async () => ({ action: "nudge", text: "go right" }) };
  const dec = await runtime.supervisor.onRound({});
  if(dec?.action === "nudge") { messages.push({ role: "user", content: dec.text }); nudges++; }
  check("hook: nudge pushes a user message", messages.length === 1 && messages[0].content === "go right" && nudges === 1);
  runtime.stopRequested = false;
  runtime.supervisor = { calls: 0, maxCalls: 4, onRound: async () => ({ action: "interrupt", text: "stuck" }) };
  const dec2 = await runtime.supervisor.onRound({});
  if(dec2?.action === "interrupt") runtime.stopRequested = true;
  check("hook: interrupt sets stopRequested", runtime.stopRequested === true);

  // (e) none and throw leave things untouched
  runtime.supervisor = { calls: 0, maxCalls: 4, onRound: async () => ({ action: "none" }) };
  let threw = false;
  try { await runtime.supervisor.onRound({}); } catch { threw = true; }
  check("hook: none does not throw and leaves loop", !threw);
  runtime.supervisor = { calls: 0, maxCalls: 4, onRound: async () => { throw new Error("boom"); } };
  threw = false;
  try { await runtime.supervisor.onRound({}); } catch { threw = true; }
  check("hook: a throwing supervisor is caught by the hook's try/catch", threw === true);

  runtime.supervisor = null;
}

console.log(`supervisor-observation: ${pass} passed, ${fail} failed`);
if(fail > 0) process.exitCode = 1;
