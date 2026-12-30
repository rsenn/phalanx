/* model-image: /model image, the model /image uses in this session */
import { runtime } from '../session/runtime.js';
import { loadSessionState, saveSessionState } from '../session/session-cache.js';
import { note } from '../look.js';
import { red } from '../ansi.js';
import { editsImages } from '../gateway/media-view.js';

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

/* the gateway's usable image models, [] if the list cannot be read; their
 * ids are kept for Tab */
export async function imageRows() {
  const { gateway } = runtime;
  const all = gateway?.enabled && !gateway.isBridge ? (await gateway.api('/api/media').catch(() => null))?.models : null;
  const rows = (all ?? []).filter(m => m.modality === 'image' && m.enabled && m.keyCount > 0);

  if(rows.length) runtime.imageModels = [...new Set(rows.map(m => `freellm/${m.modelId}`))];
  return rows;
}

function choose(id) {
  saveSessionState(runtime.cacheKey, { imageModel: id });
  console.log(note(id ? `/image now uses ${id}; the chat model stays` : '/image uses its default model again'));
}

/* /model image [ID|off]: sets or lifts the choice; bare, the TUI offers the
 * gateway's image models with what they take */
export async function modelImage(name) {
  const { repl, tui } = runtime;

  if(!name) {
    const rows = tui?.active ? await imageRows() : [];
    const now = `/image uses ${sessionImageModel() ?? 'its default'} (/model image ID, /model image off)`;

    if(!rows.length) return void console.log(note(now));

    const items = ['default', ...rows.map(m => `${m.modelId}  ${m.platform}  edit: ${editsImages(m)}`)];
    const k = await repl.choose('Image model', items);
    return void (k === 0 ? choose(null) : rows[k - 1] ? choose(`freellm/${rows[k - 1].modelId}`) : console.log(note(now)));
  }

  if(name === 'off') return choose(null);

  const rows = await imageRows();
  const found = rows.length ? imageModelId(name, rows) : name;
  if(!found) return void console.log(red(`error: no image model "${name}" (/gateway media image)`));

  const id = rows.length ? `freellm/${found}` : found;
  saveSessionState(runtime.cacheKey, { imageModel: id });
  console.log(note(`/image now uses ${id}; the chat model stays${rows.length ? '' : ' (not checked, the gateway list cannot be read)'}`));
}
