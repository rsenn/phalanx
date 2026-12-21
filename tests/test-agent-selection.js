/**
 * test-agent-selection: the pure role-selection module. No network - the
 * gateway/availability shape is injected as a stub runtime.
 */
import { AGENT_PROFILES, selectModelForRole, relaxedSelect } from "../lib/agent/agent-selection.js";

let pass = 0, fail = 0;
const check = (what, ok) => { ok ? pass++ : fail++; if(!ok) console.log("FAIL:", what); };

// stub runtime: gateway.modelsCached() + availability.byModel
const mkModel = (id, tools, ctx) => ({ id, capabilities: { tools }, context_window: ctx });
const mkRuntime = (models, intelligence = {}) => ({
  gateway: { modelsCached: () => models },
  availability: { byModel: new Map(Object.entries(intelligence)) },
});

// (a) AGENT_PROFILES has correct tool/tier constraints for all three roles
{
  const w = AGENT_PROFILES.worker, s = AGENT_PROFILES.supervisor, a = AGENT_PROFILES.architect;
  check("worker: tools true, tier 0-1", w.tools === true && w.minTier === 0 && w.maxTier === 1);
  check("supervisor: no tools, tier 2-3", s.tools === false && s.minTier === 2 && s.maxTier === 3);
  check("architect: no tools, tier 0-1, canResetWorker", a.tools === false && a.minTier === 0 && a.maxTier === 1 && a.canResetWorker === true);
}

// (b) worker: tool-calling model in tier 0-1
{
  const rt = mkRuntime([
    mkModel("strong-worker", true),   // tool-calling
    mkModel("weak-supervisor", false),// no tools
  ], { "strong-worker": { intelligence: 0.9 }, "weak-supervisor": { intelligence: 0.4 } });
  const got = selectModelForRole("worker", {}, rt);
  check("worker: picks the tool-calling model", got?.id === "strong-worker");
}

// (c) supervisor: no-tool model in tier 2-3
{
  const rt = mkRuntime([
    mkModel("worker", true),
    mkModel("mid-supervisor", false),
  ], { "worker": { intelligence: 0.8 }, "mid-supervisor": { intelligence: 0.7 } });
  const got = selectModelForRole("supervisor", {}, rt);
  check("supervisor: picks the no-tool model", got?.id === "mid-supervisor");
}

// (d) preferred is returned when it matches constraints
{
  const rt = mkRuntime([
    mkModel("a", true), mkModel("pref", true), mkModel("b", true),
  ], { "a": { intelligence: 0.8 }, "pref": { intelligence: 0.85 }, "b": { intelligence: 0.9 } });
  const got = selectModelForRole("worker", { preferred: "pref" }, rt);
  check("worker: preferred model wins", got?.id === "pref");
}

// (e) relaxedSelect never returns null while any model exists
{
  const rt = mkRuntime([
    mkModel("only-model", true), // tool model; supervisor wants no-tools, tier 2-3
  ], { "only-model": { intelligence: 0.2 } });
  check("relaxedSelect: no exact match, but a model is found", relaxedSelect("supervisor", {}, rt)?.id === "only-model");
  const empty = mkRuntime([]);
  check("relaxedSelect: no models at all -> null", relaxedSelect("worker", {}, empty) === null);
}

console.log(`agent-selection: ${pass} passed, ${fail} failed`);
if(fail > 0) process.exitCode = 1;
