/* test-delegate-shown.js: a delegate that runs on the local Ollama server is shown as ollama/NAME. */
import { shownDelegate } from '../lib/agent/delegate-candidates.js';

const have = { local: ['qwen3:4b', 'both'], gateway: ['both', 'agnes'] };

for(const [key, want] of [
  ['ollama:qwen3:4b', 'ollama/qwen3:4b'],
  ['freellm:qwen3:4b', 'ollama/qwen3:4b'],
  ['freellm:both', 'both'],
  ['freellm:agnes', 'agnes'],
  ['gemini:qwen3:4b', 'qwen3:4b'],
])
  if(shownDelegate(key, have) !== want) throw new Error(`test-delegate-shown: ${key} -> ${shownDelegate(key, have)}, not ${want}`);

console.log('test-delegate-shown: ok');
