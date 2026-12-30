import { matchesSelector, parseSelector, selectorContext } from '../gateway/selector.js';
import { modelPin } from './model-pin.js';
import { mayFailover } from '../failover/failover-mask.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { isModelGlob } from '../match.js';
import { emit } from '../events.js';
import { rateOf, ratingCell, sortByRating } from '../gateway/rating.js';
import { saveSessionState, loadSessionState, thinkForModel } from '../session/session-cache.js';
import { thinkSetting } from '../config.js';
import { loadAvailability, kindsText, backText } from '../gateway/availability.js';
import { formatModelWhenDoesItComeBack } from '../gateway/command-views.js';
import { fgHex } from '../tui/rawcolor.js';
import { note, card } from '../look.js';
import { dim, red } from '../ansi.js';
import { ACCENT } from '../palette.js';
import { runtime } from '../session/runtime.js';
import { modelExplore, modelHealth } from './model-explore.js';
import { modelNext, modelSkip } from './model-skip.js';
import { bold, keyScope, modelName, modelScope, modelsForGlob, standby, strengthColor, tierOf } from '../gateway/state.js';
import { keyScopeCommand, likelyCommand } from './model-key.js';
import { showModelList } from './model-list.js';
import { modelCaps } from './model-caps.js';
import { learnCaps } from '../gateway/capabilities.js';
import { thinkNote } from '../clients/think-note.js';
import { updateCtxWindow } from './gateway.js';
import { pinModel } from '../failover/pin.js';
import { modelApi, modelDirect } from './model-api.js';
import { modelImage } from './model-image.js';
import { listItems, pinContext, resolvePin } from '../gateway/designator.js';

/* /model a,b,c and /model scope SELECTOR: the choice is these models */
function restrictTo(names) {
  const { cacheKey, tui } = runtime;

  modelScope.names = names;
  modelScope.set = new Set(names);
  saveSessionState(cacheKey, { modelScope: names }); /* F10: keep the list with the session */
  emit("failover", `the model choice is restricted to ${names.length} models: ${names.join(", ")}`);
  console.log(
    card(
      "📋",
      `model list: ${bold(String(names.length))} models`,
      [...names.map(n => `${fgHex(strengthColor(tierOf(n)), n)} ${ratingCell(rateOf(n))}`), dim("/model next, /model skip and the failover pick from these; /model scope off lifts it")],
      ACCENT,
    ),
  );
  tui?.drawStatus();
}

/* the models of a typed list of names, undefined with the error said */
async function pinnedNames(joined, av, known) {
  const ctx = pinContext(av?.byModel ?? runtime.availability?.byModel, known ?? []);
  const pins = listItems(joined).map(n => resolvePin(n, ctx));
  const bad = pins.find(p => p.error);
  if(bad) return void console.log(red(`error: ${bad.error}`));

  const names = [...new Set(pins.map(p => p.model))];
  const unknown = names.filter(n => (av ? !av.byModel.has(n) : known ? !known.includes(n) : false));
  if(unknown.length) return void console.log(red(`error: not a model of the endpoint: ${unknown.join(", ")} (/model list)`));

  return names;
}

/* pattern-cycling state of /model: the glob, its matches, the one
   selected, so repeating `/model qwen*` steps through every match */
let modelCycle = null;

export async function cmdModel(prompt, client) {
  const { cacheKey, control, endpoint, gateway, gatewayRef, opts, rememberModel, repl, tui } = runtime;

  /* G4: restore the glob cycle from the saved session state so it survives a
     restart; an exact switch (below) still resets it. */
  if(!modelCycle) {
    const savedCycle = loadSessionState(cacheKey).modelCycle;
    if(savedCycle?.pattern && Array.isArray(savedCycle.matches) && savedCycle.matches.length) modelCycle = savedCycle;
  }
  /* F10: restore the persisted /model a,b,c list and the last sweep so both survive a restart */
  const savedState = loadSessionState(cacheKey);
  if(Array.isArray(savedState.modelScope) && savedState.modelScope.length) {
    modelScope.names = savedState.modelScope;
    modelScope.set = new Set(savedState.modelScope);
  }
  if(Array.isArray(savedState.lastSweep)) runtime.lastSweep = savedState.lastSweep;
  let arg = prompt.replace(/^(\/model|-m)\s*/, "").trim();

  if(arg === "when" || arg === "when-does-it-come-back" || arg.startsWith("when ")) {
    const filter = arg.startsWith("when ") ? arg.slice(5).trim() : "";
    return void console.log(formatModelWhenDoesItComeBack(runtime.availability, filter));
  }

  const [verb, ...words] = arg.split(/\s+/);
  if(verb === "api") return void (await modelApi(words, client));
  if(verb === "direct") return void (await modelDirect(words[0]));
  if(verb === "image") return void (await modelImage(words.join(" ")));

  if(!arg) return void console.log(`${opts.provider}/${opts.model} @ ${endpoint}`);

  /* openai: whatever the endpoint lists, if it lists at all (a
     chat-bridge does, with availability; plain servers may not) */
  const remote = opts.provider === "openai" ? await client.listModels().catch(() => null) : null;
  const known = opts.provider === "ollama" ? ollamaModels() : remote ? remote.map(m => m.name) : null;

  runtime.unavailableModels = new Set((remote ?? []).filter(m => m.available === false).map(m => m.name));
  if(remote && !gatewayRef?.enabled) runtime.modelNamesCache = remote.filter(m => m.available !== false).map(m => m.name);

  /* Ollama is asked per model, so only for a command that reads the tags */
  if(remote || arg === "caps" || arg.startsWith("caps ") || arg.startsWith("list") || /(^|\s)[+-][a-z]/i.test(arg)) await learnCaps(client, remote, known);

  if(arg === "caps" || arg.startsWith("caps ")) return void modelCaps(arg.slice(4).trim(), remote ? remote.map(m => m.name) : known, opts.provider);

  if(arg === "list" || arg === "list all" || arg.startsWith("list ") || arg.startsWith("list all ")) {
    /* F12: /model list [all] FILTER — a substring/glob on the model name */
    const rest = arg.replace(/^list\s*(all)?\s*/, "");
    const filter = rest;
    if(remote) return void (await showModelList(remote, null, opts.provider, arg.startsWith("list all "), filter));
    if(known) return void (await showModelList(null, known, opts.provider, arg.startsWith("list all "), filter));
    return void console.log(note("model list is only available for --provider ollama and openai endpoints that serve /models"));
  }

  if(arg === "key" || arg.startsWith("key:")) return void (await keyScopeCommand(arg));

  /* /model scope [off]: show or lift the list set by /model a,b,c */
  if(arg.startsWith("scope ") && arg !== "scope off") {
    const ctx = selectorContext(known ?? []);
    const sel = parseSelector(arg.slice(6), ctx);
    if(sel.error) return void console.log(red(`error: ${sel.error}`));
    const names = modelsForGlob("*", known ?? []).filter(n => matchesSelector(sel, n, ctx));
    if(!names.length) return void console.log(red(`error: no model matches "${arg.slice(6)}" (/model list)`));
    restrictTo(names);
    if(names.includes(opts.model)) return;
    arg = sortByRating(names)[0];
  }

  if(arg === "scope" || arg === "scope off") {
    if(arg === "scope off") {
      modelScope.names = [];
      modelScope.set = null;
      saveSessionState(cacheKey, { modelScope: null }); /* F10: forget the saved /model a,b,c list */
      emit("failover", "the model list restriction is lifted");
      tui?.drawStatus();
      return void console.log(note("the model list restriction is lifted: /model next and the failover pick from every model again"));
    }
    return void console.log(
      modelScope.set
        ? card(
            "📋",
            `model list: ${modelScope.names.length} models`,
            [...modelScope.names.map(n => `${fgHex(strengthColor(tierOf(n)), n)} ${ratingCell(rateOf(n))}`), dim("/model scope off lifts it")],
            ACCENT,
          )
        : note("no model list is set: /model a,b,c restricts /model next, /model skip and the failover to those models"),
    );
  }

  /* /model sweep: /model a,b,c with the usable models of the last /model explore sweep */
  if(arg === "sweep") {
    if(!runtime.lastSweep.length) return void console.log(note("no sweep has found usable models yet: /model explore PATTERN sweeps some"));
    if(runtime.lastSweep.length === 1) arg = runtime.lastSweep[0];
    else {
      arg = runtime.lastSweep.join(",");
      console.log(dim(`/model ${arg}`));
    }
    saveSessionState(cacheKey, { lastSweep: runtime.lastSweep }); /* F10: keep the sweep with the session */
  }

  /* /model a,b,c: the first becomes the model, /model next, /model skip, the standby and the failover pick from these only */
  /* F10: a comma list may be split over lines (pasted) — join continuation lines with commas before matching */
  if(/\n|\r/.test(arg) && !/,/.test(arg)) arg = arg.split(/\s*\n\s*/).filter(Boolean).join(",");
  const joined = arg.replace(/\s*,\s*/g, ",");
  /* a selector that is more than a name, a pattern or a list of names (doc/15_DESIGNATORS.md) */
  const sub = /^(pin|unpin|skip|unskip|explore|next|health|likely)\b/.test(arg);
  const ctx = selectorContext([...(known ?? []), ...(remote ?? []).map(m => m.name)]);
  const sel = sub ? null : parseSelector(joined, ctx);
  const masked = !!sel?.models?.some(m => /[*?]/.test(m));
  const wide =
    !!sel &&
    (/(^|\s)[+-][a-z]/i.test(joined) || (sel.providers?.length > 0 && (masked || sel.models.length > 1 || sel.providers.length > 1)) || (masked && sel.models.length > 1));
  if(wide && sel.error) return void console.log(red(`error: ${sel.error}`));
  const found = wide ? sortByRating(modelsForGlob("*", known ?? []).filter(n => matchesSelector(sel, n, ctx))) : null;
  if(found && !found.length) return void console.log(red(`error: no model matches "${arg}" (/model list)`));
  /* one pattern is cycled through below, a list restricts to every match */
  const listed = wide ? sel.models.length > 1 : /^[^\s,*?]+(,[^\s,*?]+)+,?$/.test(joined);

  if(listed) {
    const av = await loadAvailability(gatewayRef).catch(() => null);
    const names = wide ? found : await pinnedNames(joined, av, known);
    if(!names) return;
    if(wide) {
      const none = sel.models.find(m => !found.some(n => matchesSelector({ ...sel, models: [m] }, n, ctx)));
      if(none) return void console.log(red(`error: no model matches "${none}" (/model list)`));
    }
    restrictTo(names);
    arg = names.includes(opts.model) ? opts.model : sortByRating(names)[0];
    if(arg === opts.model) return;
  }

  if(arg === "explore" || arg.startsWith("explore ")) return void (await modelExplore(arg));

  if(arg === "health") return void (await modelHealth());

  if(arg === "likely" || arg.startsWith("likely ")) return void (await likelyCommand(arg));

  if(arg === "pin" || arg === "unpin" || arg.startsWith("pin ")) {
    const target = await modelPin(arg, { client, known, remote });
    if(!target) return;
    arg = target;
  }

  if(arg === "next" || arg.startsWith("next ")) {
    const built = await modelNext(client, { known, remote }, arg.slice(4).trim());
    return built ? cmdModel(built, client) : undefined;
  }

  if(arg === "skip" || arg.startsWith("skip ") || arg === "unskip" || arg.startsWith("unskip ")) return void (await modelSkip(arg, client, { known, remote }));

  /* PROVIDER/MODEL: the provider is checked and dropped (the gateway picks the route); PROVIDER/* and masks are no pin (doc/15_DESIGNATORS.md) */
  let viaProvider = null;
  if(!/^\d+$/.test(arg) && !wide) {
    const pin = resolvePin(arg, pinContext(runtime.availability?.byModel, [...(known ?? []), ...(remote ?? []).map(m => m.name)]));
    if(pin.error) return void console.log(red(`error: ${pin.error}`));
    arg = pin.model;
    viaProvider = pin.provider ?? null;
  }

  /* glob pattern: /model qwen* cycles through every matching model on each
     repeat, /model qwen* again picks the next one */
  if(keyScope.models && !wide && !isModelGlob(arg) && !/^\d+$/.test(arg) && !keyScope.models.has(arg))
    return void console.log(red(`error: ${arg} is outside the key selection ${keyScope.label} (/model key:off lifts it)`));

  /* a list that became the model is a plain name by now */
  const pattern = wide && !listed;
  if(pattern || isModelGlob(arg)) {
    const hits = pattern ? found : modelsForGlob(arg, known);
    if(!hits.length) return void console.log(red(`error: no model matches "${arg}" (/model list shows the installed ones)`));

    /* an exhausted model is not cycled to: only how many were left out is said */
    if(gateway?.hasLimits && (!runtime.availability || Date.now() - runtime.availability.at > 30000)) runtime.availability = await loadAvailability(gateway).catch(() => runtime.availability);
    const matches = hits.filter(n => !runtime.availability?.byModel.get(n)?.blocked && !runtime.exploration?.spentUntil(n));
    const left = hits.length - matches.length;
    if(!matches.length)
      return void console.log(
        red(
          `error: all ${hits.length} model${hits.length === 1 ? "" : "s"} matching "${arg}" ${hits.length === 1 ? "is" : "are"} exhausted right now (/gateway limited ${arg.replace(/\*/g, "")} shows when they are back)`,
        ),
      );

    /* advance within the same pattern; a fresh pattern (or one now
       matching a different set) restarts at the first match */
    if(!modelCycle || modelCycle.pattern !== arg || modelCycle.matches.join("\0") !== matches.join("\0")) {
      modelCycle = { pattern: arg, matches, index: 0 };
      saveSessionState(cacheKey, { modelPattern: arg, modelCycle }); /* G4: persist so the cycle survives /restart */
    } else {
      modelCycle.index = (modelCycle.index + 1) % matches.length;
      saveSessionState(cacheKey, { modelCycle }); /* G4 */
    }
    arg = matches[modelCycle.index];

    const ofN = matches.length === 1 ? " (only model matching)" : ` (${modelCycle.index + 1} of ${matches.length})`;
    console.log(note(`pattern "${modelCycle.pattern}" matched: ${matches.map(modelName).join(", ")}${left ? ` (${left} exhausted left out)` : ""} - switching to ${modelName(arg)}${ofN}`));
  } else {
    if(gateway?.hasLimits && (!runtime.availability || Date.now() - runtime.availability.at > 30000)) runtime.availability = await loadAvailability(gateway).catch(() => null);
    const lim = runtime.availability?.byModel.get(arg);
    if(lim?.blocked) return void console.log(red(`error: ${arg} is limited right now (${kindsText(lim)}), back: ${backText(lim, runtime.availability.at)} - /model list shows when`));

    if(gatewayRef && runtime.unavailableModels.has(arg)) return void console.log(red(`error: ${arg} has no key or is disabled in the gateway - /model list all shows such models`));

    /* only models already installed (or offered): switching never pulls one */
    if(known && !known.includes(arg) && !known.includes(`${arg}:latest`)) return void console.log(red(`error: no such model "${arg}" (/model list shows the installed ones)`));
    modelCycle = null; /* an exact switch resets any pattern cycle */
    saveSessionState(cacheKey, { modelCycle }); /* G4 */
  }

  if(!mayFailover(opts, arg)) return void console.log(red(`error: ${arg} is outside the pin "${opts.failoverMask}" (/model unpin lifts it)`));

  opts.model = arg;
  client.model = arg;
  pinModel(opts, arg);
  opts.think = thinkSetting(arg) ?? thinkForModel(loadSessionState(cacheKey).thinkByModel, arg, opts.think);
  if(client.think !== undefined && opts.think !== undefined) client.think = opts.think;
  rememberModel();
  repl.setPromptName(arg);
  control?.update({ model: arg });
  await updateCtxWindow();
  console.log(note(`model: ${opts.provider}/${arg} - the conversation so far is kept${viaProvider ? ` (${viaProvider} checked, the gateway picks the route)` : ""}`));
  if(opts.provider === "ollama") console.log(dim(await thinkNote(client)));
  return;
}
