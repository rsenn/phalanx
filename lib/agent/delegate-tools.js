/* the tools a sub-agent of a given kind may use, and the plan of its client */

import { TOOLS } from './tool-requests.js';

const READ = ["list_directory", "read_file", "outline", "grep"];

/* tools per kind when the sub-agent may write; a kind not listed is read-only */
const WRITE_KINDS = {
  docs: [...READ, "write_file", "edit_file", "insert_above"],
  build: [...READ, "write_file", "edit_file", "insert_above", "run_command"],
  repetitive: [...READ, "write_file", "edit_file", "insert_above", "for_each"],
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

/* where a sub-agent's requests go.
 *
 *   Object  opts       session options (provider, label, host, port)
 *   string  model      model id, maybe `ollama/X`, `ollama:X`, `freellm:X`
 *   boolean viaOllama  the caller already decided: local Ollama
 *
 *   returns  { kind: "ollama" | "gemini" | "openai", model, host?, port? }
 *   `ollama/qwen3` -> { kind: "ollama", model: "qwen3", host: "localhost", port: 11434 }
 *   `freellm:qwen3` on a freellm session -> { kind: "openai", model: "qwen3" }
 */
export function subAgentClientPlan(opts, model, viaOllama) {
  const m = String(model ?? "");
  const local = viaOllama || opts.provider === "ollama" || /^ollama[/:]/.test(m);
  const id = m.replace(/^(ollama|freellm|openai)[/:]/, "");

  if(local) return { kind: "ollama", model: id, host: opts.provider === "ollama" ? (opts.host ?? "localhost") : "localhost", port: opts.provider === "ollama" ? (opts.port ?? 11434) : 11434 };
  if(opts.provider === "gemini") return { kind: "gemini", model: id };
  return { kind: "openai", model: id };
}

/* the context a local delegate gets: it writes whole documents, so never below 32768 */
export const LOCAL_DELEGATE_CTX = 32768;
