/* imports nothing: lib/planner/agent-options.js is inside an import cycle */

/* the names a model word can have in front; the aliases are PROVIDERS of openai-client.js */
export const PROVIDER_NAMES = ['ollama', 'gemini', 'freellm', 'bridge', 'openai', 'cerebras', 'groq', 'mistral', 'together', 'openrouter'];

/* the provider a model word names in front, null when it names none.
 *
 *   'groq:llama-3'  -> { provider: 'groq', id: 'llama-3' }
 *   'qwen3:4b', 'kilo/qwen3' -> null
 */
export function providerPrefix(model) {
  const m = /^([A-Za-z0-9_-]+):(.+)$/.exec(String(model ?? ''));

  return m && PROVIDER_NAMES.includes(m[1]) ? { provider: m[1], id: m[2] } : null;
}
