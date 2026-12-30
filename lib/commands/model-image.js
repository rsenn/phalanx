/* model-image: /model image, the model /image uses in this session */
import { runtime } from '../session/runtime.js';
import { loadSessionState, saveSessionState } from '../session/session-cache.js';
import { note } from '../look.js';
import { red } from '../ansi.js';

/* the model chosen with /model image, null if none */
export const sessionImageModel = () => (runtime.cacheKey ? loadSessionState(runtime.cacheKey).imageModel ?? null : null);

/* the media id `name` stands for, null if `rows` (GET /api/media) has no
 * such image model; freellm/ and PROVIDER/ are cut, the gateway takes ID */
export function imageModelId(name, rows) {
  name = name.replace(/^freellm\//, '');
  const images = rows.filter(m => m.modality === 'image');
  const hit = images.find(m => m.modelId === name) ?? images.find(m => `${m.platform}/${m.modelId}` === name);
  return hit?.modelId ?? null;
}

/* /model image [ID|off]: shows, sets or lifts the choice */
export async function modelImage(name) {
  const { cacheKey, gateway } = runtime;

  if(!name) return void console.log(note(`/image uses ${sessionImageModel() ?? 'its default'} (/model image ID, /model image off)`));

  if(name === 'off') {
    saveSessionState(cacheKey, { imageModel: null });
    return void console.log(note('/image uses its default model again'));
  }

  const rows = gateway?.enabled && !gateway.isBridge ? (await gateway.api('/api/media').catch(() => null))?.models : null;
  const found = rows ? imageModelId(name, rows) : name;
  const id = rows && found ? `freellm/${found}` : found;
  if(!id) return void console.log(red(`error: no image model "${name}" (/gateway media image)`));

  saveSessionState(cacheKey, { imageModel: id });
  console.log(note(`/image now uses ${id}; the chat model stays${rows ? '' : ' (not checked, the gateway list cannot be read)'}`));
}
