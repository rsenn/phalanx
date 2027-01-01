/* the model that writes a summary, a brief or handoff notes, of any provider.
 *
 * - an installed ollama name, ollama:X and ollama/X are local
 * - PROVIDER:X (groq:, gemini:, freellm:, bridge:, ...) goes to that provider
 * - any other name goes to the session's provider
 * - the built-in default models stay local: do not resolve them here
 */
import { providerPrefix } from '../agent/provider-prefix.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { systemMessage } from '../data/message.js';

/* where `spec` runs.
 *
 *   string    spec       the model word
 *   Object    opts       session options (provider)
 *   string[]  installed  `ollama list` names, null when ollama did not say
 *
 *   returns  { local, model, fault }, model without ollama: when local
 */
export function summaryTarget(spec, opts = {}, installed = ollamaModels()) {
  const has = n => !!installed?.some(m => m === n || m === `${n}:latest`);

  if(has(spec)) return { local: true, model: spec, fault: '' };

  const prefixed = /^ollama[/:]/.test(spec);

  if(!prefixed && (providerPrefix(spec) || (opts.provider && opts.provider !== 'ollama'))) return { local: false, model: spec, fault: '' };

  const model = spec.replace(/^ollama[/:]/, '');
  const fault = !installed || has(model) ? '' : `"${model}" is not installed in ollama (ollama list): ${installed.join(', ') || 'none'}`;

  return { local: true, model, fault };
}

/* the client for `spec`, null for a local one: the caller builds its OllamaClient as before. The
 * caller destroys the client, which also stops a chat-bridge it started. Throws on a fault.
 */
export async function summaryClient(spec, opts, installed) {
  const t = summaryTarget(spec, opts, installed);

  if(t.fault) throw new Error(t.fault);
  if(t.local) return { client: null, model: t.model };

  const { roleClient } = await import('../agent/supervisor-client.js');

  return { client: await roleClient(spec, opts, { timeoutMs: 900000 }), model: spec };
}

/* a chat client as summarize() of handoff.js takes it: chat({ system, messages }) */
export const asSummarizer = client => ({
  chat: ({ system, messages }) => client.chat([systemMessage(system), ...messages], { think: false }),
});
