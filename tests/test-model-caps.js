/* test-model-caps.js: declared capability tags, /model caps and /gateway media (no network) */
import { capsOfEntry, capsOfOllama, capsList, capsOk, learnCaps, noteModelCaps } from '../lib/gateway/capabilities.js';
import { capsSummary, capsDetail, modelCaps } from '../lib/commands/model-caps.js';
import { mediaText } from '../lib/gateway/media-view.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, got, want) => {
  if(JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`test-model-caps: ${what}: ${JSON.stringify(got)}`);
};

check('freellm entry', capsOfEntry({ supports_tools: true, supports_vision: true }), ['tools', 'img']);
check('openrouter entry', capsOfEntry({ architecture: { input_modalities: ['text', 'audio', 'video'], output_modalities: ['text', 'image'] } }), ['aud', 'vid', 'imggen']);
check('ollama words', capsOfOllama(['completion', 'vision', 'audio', 'speech', 'tools']), ['img', 'aud', 'tts', 'tools']);

await learnCaps({ capabilities: async n => (n === 'oll-v' ? ['vision'] : null) }, null, ['oll-v', 'oll-x']);
check('learned from ollama', [capsList('oll-v', { models: {} }), capsList('oll-x', { models: {} })], [['img'], []]);
await learnCaps(null, [{ name: 'p/remote-a:free', caps: ['tools', 'aud'] }], null);
check('learned from a list, by bare id', capsList('remote-a', { models: {} }), ['tools', 'aud']);
check('a probed no beats the declaration', capsList('p/remote-a:free', { models: { 'p/remote-a:free': { audio: { ok: false, at: Date.now() } } } }), ['tools']);

runtime.gatewayRef = { modelsCached: () => [{ id: 'gw-a', supports_tools: true, supports_vision: true }, { id: 'gw-b', supports_tools: false }] };
check('gateway catalog', [capsOk('gw-a', { need: ['tools', 'img'], not: [] }), capsOk('gw-b', { need: ['tools'], not: [] })], [true, false]);

const tags = { a: ['img'], b: ['img', 'tools'], c: [] };
check('summary', capsSummary(['a', 'b', 'c'], n => tags[n]).map(r => [r[0], r[2], r[3]]), [['tools', '1', 'b'], ['img', '2', 'a, b']]);
check('detail', capsDetail(['img']).filter(r => r[2] === 'yes').map(r => r[0]), ['img']);

noteModelCaps('cap-x', ['img']);
const lines = [];
modelCaps('+img', ['cap-x', 'cap-y'], 'ollama', t => lines.push(t));
check('filtered summary', [lines[0], lines.some(l => /img .*reads images .*1 +cap-x/.test(l))], ['Capabilities of 1 ollama model(s):', true]);

const rows = [
  { modelId: 'flux-1', platform: 'cloudflare', modality: 'image', enabled: true, keyCount: 1 },
  { modelId: 'flux-2', platform: 'nvidia', modality: 'image', enabled: true, keyCount: 0 },
  { modelId: 'whisper', platform: 'groq', modality: 'transcription', enabled: true, keyCount: 2 },
  { modelId: 'jina', platform: 'jina', modality: 'search', enabled: true, keyCount: 1 }
];
check('counts', /image +1 +2/.test(mediaText(rows)), true);
check('usable of a kind', [/flux-1/.test(mediaText(rows, ['image'])), /flux-2/.test(mediaText(rows, ['image'])), /flux-2 .*no key/.test(mediaText(rows, ['image', 'all']))], [true, false, true]);
check('filter over all kinds', [/whisper .*stt/.test(mediaText(rows, ['whis*'])), /jina/.test(mediaText(rows, ['jina']))], [true, false]);
console.log('ok');
