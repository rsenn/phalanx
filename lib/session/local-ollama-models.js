/** the models `ollama list` shows, for Tab completion: asked again after 30 s, not at every Tab */

import { OllamaClient, ollamaModels } from '../clients/ollama-client.js';

export let localModelsCache = { at: 0, names: [] };

// Moved from repl.js
export function localOllamaModels() {
  if(Date.now() - localModelsCache.at > 30000) localModelsCache = { at: Date.now(), names: ollamaModels() ?? [] };
  return localModelsCache.names;
}
