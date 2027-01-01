/* the tools a sub-agent of a given kind may use, and the plan of its client */

import { getenv } from 'quickjs:std';
import { TOOLS } from './tool-requests.js';
import { resolveProvider } from '../clients/openai-client.js';
import { providerPrefix as prefixOf, PROVIDER_NAMES } from './provider-prefix.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { FREELLM_URL } from '../gateway/freellm.js';

const READ = ["list_directory", "read_file", "outline", "grep"];

/* tools per kind when the sub-agent may write; a kind not listed is read-only */
const WRITE_KINDS = {
  docs: [...READ, "write_file", "edit_file", "replace_declaration", "insert_above"],
  build: [...READ, "write_file", "edit_file", "replace_declaration", "insert_above", "run_command"],
  other: [...READ, "write_file", "edit_file", "replace_declaration", "insert_above", "run_command"],
  repetitive: [...READ, "write_file", "edit_file", "replace_declaration", "insert_above", "for_each"],
};

/* never for a sub-agent, whatever the kind */
const NEVER = ["spawn_agent", "restart_harness", "yield_control", "load_skill"];

/* the tool names a sub-agent may call.
 *
 *   string   kind      docs | build | summary | repetitive | other
 *   boolean  readOnly  true: list_directory, read_file, grep only
 *
 *   returns  Array of tool names
 */
export function toolsForSubAgent(kind, readOnly) {
  return readOnly ? READ : (WRITE_KINDS[kind] ?? READ).filter(n => !NEVER.includes(n));
}

/* the tools to omit so only `toolsForSubAgent(kind, readOnly)` stay.
 *
 *   returns  Array of tool names (every other tool the harness has, plus NEVER)
 */
export function omitToolsForSubAgent(kind, readOnly) {
  const allowed = toolsForSubAgent(kind, readOnly);
  return [...new Set([...NEVER, ...TOOLS.map(t => t.name)])].filter(n => !allowed.includes(n));
}

export { PROVIDER_NAMES };

/* as prefixOf(), but a local Ollama model such as `mistral:7b` is no prefix */
export const providerPrefix = model => (prefixOf(model) && (ollamaModels() ?? []).includes(String(model)) ? null : prefixOf(model));

/* the plan for a provider that is not the session's: `over` replaces the session's endpoint and key */
function foreignPlan({ provider, id }) {
  if(provider === "bridge") return { kind: "bridge", model: id, over: {} };
  if(provider === "gemini") return { kind: "gemini", model: id, over: { apiKey: undefined } };

  const over = { provider: "openai", label: provider === "openai" ? undefined : provider, apiKey: undefined, baseUrl: undefined, apiUrlEnv: undefined, defaultBaseUrl: undefined };

  if(provider === "freellm") Object.assign(over, { baseUrl: getenv("FREELLMAPI_URL") ?? FREELLM_URL, apiKeyEnv: getenv("FREELLMAPI_KEY") ? "FREELLMAPI_KEY" : "OPENAI_API_KEY" });
  else {
    const { apiKeyEnv, apiUrlEnv, defaultBaseUrl } = resolveProvider(provider === "openai" ? "openai" : `openai:${provider}`);
    Object.assign(over, { apiKeyEnv, apiUrlEnv, defaultBaseUrl: defaultBaseUrl ?? undefined });
  }
  return { kind: "openai", model: id, over };
}

/* where a sub-agent's requests go.
 *
 *   Object  opts       session options (provider, label, host, port)
 *   string  model      model id, maybe with a provider in front: `gemini:X`, `groq:X`, `ollama/X`
 *   boolean viaOllama  the caller already decided: local Ollama
 *
 *   returns  { kind: "ollama" | "gemini" | "openai" | "bridge", model, host?, port?, over? }
 *   `ollama/qwen3` -> { kind: "ollama", model: "qwen3", host: "localhost", port: 11434 }
 *   `freellm:qwen3` on a freellm session -> { kind: "openai", model: "qwen3" }
 *   `gemini:X` on a freellm session -> { kind: "gemini", model: "X", over }
 */
export function subAgentClientPlan(opts, model, viaOllama) {
  const named = viaOllama ? null : providerPrefix(model);

  if(named && named.provider !== "ollama" && named.provider !== (opts.label ?? opts.provider)) return foreignPlan(named);

  const m = String(named && named.provider !== "ollama" ? named.id : (model ?? ""));
  const local = viaOllama || opts.provider === "ollama" || /^ollama[/:]/.test(m);
  const id = m.replace(/^(ollama|freellm|openai)[/:]/, "");

  if(local) return { kind: "ollama", model: id, host: opts.provider === "ollama" ? (opts.host ?? "localhost") : "localhost", port: opts.provider === "ollama" ? (opts.port ?? 11434) : 11434 };
  if(opts.provider === "gemini") return { kind: "gemini", model: id };
  return { kind: "openai", model: id };
}

/* a client on the shared chat-bridge for `bridge:SITE`; destroy() also stops a bridge it started */
export async function bridgeSubClient(site, opts) {
  const { plannerClient } = await import("../planner/run.js");
  const { client, stop } = await plannerClient(`bridge:${site}`, opts);
  const destroy = client.destroy?.bind(client);

  client.destroy = () => (destroy?.(), stop());
  return client;
}

/* the context a local delegate gets: it writes whole documents, so never below 32768 */
export const LOCAL_DELEGATE_CTX = 32768;
