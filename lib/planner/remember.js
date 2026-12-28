/* what each /agent id of this session was opened with, so /say ID can open
 * it again: state.json `planners`, ID -> { model, values }.
 *
 * ```js
 * rememberAgent('agent-1', 'bridge:qwen', { mode: 'auto', chat: 'new' });
 * remembered('agent-1'); // { model: 'bridge:qwen', values: { mode: 'auto' } }
 * ```
 *
 * chat=new is not kept: an agent opened again resumes its chat
 */
import { runtime } from '../session/runtime.js';
import { loadSessionState, saveSessionState } from '../session/session-cache.js';

export const rememberedAgents = () => (runtime.cacheKey ? (loadSessionState(runtime.cacheKey).planners ?? {}) : {});

export const remembered = id => rememberedAgents()[id];

export function rememberAgent(id, model, values) {
  if(!runtime.cacheKey) return;

  const { chat, ...rest } = values;

  if(chat !== undefined && chat !== 'new') rest.chat = chat;
  saveSessionState(runtime.cacheKey, { planners: { ...rememberedAgents(), [id]: { model, values: rest } } });
}

/* the highest agent-N remembered, 0 when none: new ids go after it */
export const lastAgentNumber = () => Math.max(0, ...Object.keys(rememberedAgents()).map(id => Number(id.slice('agent-'.length)) || 0));
