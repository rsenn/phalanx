/* model-route: a model's own network route on the gateway, which wins over
 * the global proxy switch (needs a dashboard session).
 *
 * ```js
 * await setModelRoute(gateway, 'gemini-3.8-flash', 'off');
 * // { model: 'gemini-3.8-flash', platforms: ['google', 'puter'] }
 * ```
 *
 *   string  model  model id, or platform/model for one platform
 *   string  state  on: through the proxy, off: direct, inherit: no own route
 *
 *   returns  the platforms of the rows that were set, [] for an unknown model
 *   throws   what the gateway answers to a refused change
 */
import { groupId } from './availability.js';

const EGRESS = { on: { mode: 'proxy', proxyUrl: '' }, off: { mode: 'direct' }, inherit: null };

/* every provider row that serves the model, grouped as the gateway does */
export const rowsOfModel = (rows, model) => rows.filter(r => r.modelId === model || `${r.platform}/${r.modelId}` === model || groupId(r.displayName) === model);

export async function setModelRoute(gateway, model, state) {
  const rows = rowsOfModel(await gateway.api('/api/fallback'), model);

  for(const r of rows) await gateway.api(`/api/models/${r.modelDbId}`, { method: 'PATCH', body: { egress: EGRESS[state] } });

  return { model, platforms: [...new Set(rows.map(r => r.platform))] };
}
