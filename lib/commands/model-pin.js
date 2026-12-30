import { splitSpec, excludesTools } from '../gateway/capabilities.js';
import { note } from '../look.js';
import { red } from '../ansi.js';
import { emit } from '../events.js';
import { runtime } from '../session/runtime.js';
import { getFilteredModels } from '../gateway/state.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { isModelGlob } from '../match.js';
import { pinModel } from '../failover/pin.js';
import { baseName, matchesMask } from '../failover/failover-mask.js';
import { refreshStandby } from '../failover/standby.js';
import { listItems, pinContext, resolvePin } from '../gateway/designator.js';
import { loadAvailability } from '../gateway/availability.js';

/* the failover mask is saved at once and the standby slot probed again */
function changed(mask) {
  const { opts, saveSession, tui } = runtime;
  opts.failoverMask = mask;
  saveSession();
  refreshStandby(true)?.catch(() => {});
  tui?.drawStatus();
}

const routed = id => /^(auto(:|$)|fusion$)/.test(id);

/* the best rated usable model matching `mask`, undefined when none is */
async function findMatch(mask, { client, known, remote }) {
  const { gateway, opts } = runtime;
  const fresh = gateway?.enabled ? await client.listModels().catch(() => remote) : remote;
  return getFilteredModels(known, fresh).find(
    m => !routed(m.name) && matchesMask(mask, m.name) && m.available && !m.limited?.blocked && m.status !== 'exhausted' && (m.tools !== false || opts.noTools || excludesTools(mask)),
  )?.name;
}

/* at the start of a session: the restored model has to match the restored mask.
 * --model wins and drops the mask.
 */
export async function enforcePin() {
  const { client, control, opts, repl } = runtime;
  const mask = opts.failoverMask;
  if(!mask || (matchesMask(mask, opts.model) && !routed(opts.model))) return;
  if(opts.modelGiven) {
    opts.failoverMask = undefined;
    return void console.log(note(`--model ${opts.model} is outside the pin "${mask}": unpinned`, 'warn'));
  }

  const remote = opts.provider === 'openai' ? await client.listModels().catch(() => null) : null;
  const known = opts.provider === 'ollama' ? ollamaModels() : remote?.map(m => m.name) ?? null;
  const target = await findMatch(mask, { client, known, remote });
  if(!target) return void console.log(note(`no usable model matches the pin "${mask}", ${opts.model} stays (/model unpin, or /model pin MASK)`, 'warn'));

  opts.model = client.model = target;
  repl.setPromptName(target);
  control?.update({ model: target });
  console.log(note(`model: ${target}, to match the pin "${mask}"`));
}

/* the typed mask as it is stored: `"kilo/a, b*"` -> `a,b*`.
 *
 *   string  given   what follows 'pin'
 *   object  state   { known, remote } what the endpoint lists
 *
 *   returns  { mask }, or { error } naming the item no model answers to
 */
async function readMask(given, { known, remote }) {
  const { gatewayRef } = runtime;
  const items = listItems(given);
  const names = known ?? remote?.map(m => m.name) ?? null;

  if(!items.length) return { mask: '' };
  if(!runtime.availability && items.some(i => i.includes('/'))) runtime.availability = await loadAvailability(gatewayRef).catch(() => null);

  const ctx = pinContext(runtime.availability?.byModel, names ?? []);
  const out = [];

  for(const item of items) {
    const spec = splitSpec(item);
    if(spec.error) return { error: spec.error };
    const pin = isModelGlob(spec.name) ? { model: spec.name } : resolvePin(spec.name, ctx);
    if(pin.error) return { error: pin.error };
    if(names && !names.some(n => matchesMask(pin.model, n))) return { error: `no model matches "${item}" (/model list)` };
    const words = item.split(/\s+/).filter(w => /^[+-]/.test(w));
    const full = [pin.model, ...words].join(' ');
    if(names && words.length && !names.some(n => matchesMask(full, n))) return { error: `no model matches "${item}" (/model list)` };
    out.push(full);
  }

  return { mask: [...new Set(out)].join(',') };
}

/* /model pin [MASK] and /model unpin: keep automatic switches to matching
 * models.
 *
 *   string  arg    'pin', 'pin MASK' or 'unpin'
 *   object  state  { client, known, remote }
 *
 *   returns  the model to switch to when the current one does not match
 */
export async function modelPin(arg, state) {
  const { opts } = runtime;

  if(arg === 'unpin') {
    if(!opts.failoverMask) return void console.log(note('no model is pinned'));
    changed(undefined);
    emit('failover', 'the failover mask is lifted');
    return void console.log(note(opts.noFailover ? 'unpinned; failover stays off (/config session noFailover off)' : 'unpinned: failover picks from every model again'));
  }

  const { mask: given, error } = await readMask(arg.slice(3).trim(), state);
  if(error) return void console.log(red(`error: ${error}`));
  if(!given && routed(opts.model)) return void console.log(red(`error: ${opts.model} is routed by the gateway: /model pin NAME or MASK`));
  /* failover moved off the user's choice: that one is meant, the next turn goes back to it */
  const chosen = opts.pin?.displacedTo === opts.model ? opts.pin.model : null;
  const mask = given || baseName(chosen ?? opts.model);
  let target = null;

  if(chosen && matchesMask(mask, chosen) && !routed(chosen)) {
    changed(mask);
    emit('failover', `failover is restricted to ${mask}`);
    return void console.log(note(`pinned "${mask}": the next turn goes back to ${chosen} (/model unpin lifts it)`));
  }

  if(!matchesMask(mask, opts.model) || routed(opts.model)) {
    target = await findMatch(mask, state);
    if(!target) return void console.log(red(`error: no usable model matches "${mask}" (/model list)`));
  }

  pinModel(opts, target ?? opts.model); /* an older displaced choice may not match */
  changed(mask);
  emit('failover', `failover is restricted to ${mask}`);
  console.log(note(`pinned "${mask}": automatic switches go only to matching models (/model unpin lifts it)`));
  return target;
}
