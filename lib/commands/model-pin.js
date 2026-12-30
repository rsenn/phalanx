import { excludesTools, formatSelector, matchesSelector, parseSelector, selectorContext } from '../gateway/selector.js';
import { note } from '../look.js';
import { red } from '../ansi.js';
import { emit } from '../events.js';
import { runtime } from '../session/runtime.js';
import { getFilteredModels, modelScope } from '../gateway/state.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { pinModel } from '../failover/pin.js';
import { baseName, matchesMask } from '../failover/failover-mask.js';
import { refreshStandby } from '../failover/standby.js';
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

/* the best rated usable model matching `mask`, undefined when none is.
 * one without native tool calling only when `mask` is its full name
 */
async function findMatch(mask, { client, known, remote }) {
  const { gateway, opts } = runtime;
  const fresh = gateway?.enabled ? await client.listModels().catch(() => remote) : remote;
  const usable = getFilteredModels(known, fresh).filter(m => !routed(m.name) && matchesMask(mask, m.name) && m.available && !m.limited?.blocked && m.status !== 'exhausted');

  return (usable.find(m => m.tools !== false || opts.noTools || excludesTools(mask)) ?? usable.find(m => m.name === mask))?.name;
}

/* at the start of a session: the restored model has to match the restored mask.
 * --model wins and drops the mask.
 */
export async function enforcePin() {
  const { client, control, opts, repl } = runtime;
  const mask = opts.failoverMask;
  if(mask?.includes('/') && !runtime.availability) runtime.availability = await loadAvailability(runtime.gatewayRef).catch(() => null);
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

/* the typed selector as it is stored: `"kilo/a, b*"` -> `kilo/a,b*`.
 *
 *   string  given   what follows 'pin'
 *   object  state   { known, remote } what the endpoint lists
 *
 *   returns  { mask }, or { error } naming what no model answers to
 */
async function readMask(given, { known, remote }) {
  const { gatewayRef } = runtime;
  const names = known ?? remote?.map(m => m.name) ?? null;

  if(!given) return { mask: '' };
  if(!runtime.availability && given.includes('/')) runtime.availability = await loadAvailability(gatewayRef).catch(() => null);

  const ctx = selectorContext(names ?? []);
  const sel = parseSelector(given, ctx);
  if(sel.error) return { error: sel.error };

  /* every item has to name something, so a typo is not hidden by the rest */
  const none = sel.models.find(m => names && !names.some(n => matchesSelector({ ...sel, models: [m], need: [], not: [] }, n, ctx)));
  if(none) return { error: `no model matches "${sel.providers.length ? `${sel.providers.join(',')}/` : ''}${none}" (/model list)` };

  const mask = formatSelector(sel);
  if(names && !names.some(n => matchesSelector(sel, n, ctx))) return { error: `no model matches "${mask}" (/model list)` };

  return { mask };
}

/* /model pin [MASK] and /model unpin: keep automatic switches to matching
 * models.
 *
 *   string  arg    'pin', 'pin MASK' or 'unpin'; a bare 'pin' pins the model
 *                  list if the model is on it, else the model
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
  /* a bare pin takes the whole list of /model a,b,c, when the model is on it */
  const listed = !given && modelScope.set?.has(chosen ?? opts.model) ? [...new Set(modelScope.names.map(baseName))].join(',') : '';
  const mask = given || listed || baseName(chosen ?? opts.model);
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
