import { modelInfo } from './key-models.js';
import { tightestLimit, requestsLeftOf } from './availability.js';
import { loadModalities } from './modalities.js';
import { capsList } from './capabilities.js';
import { fmtNum } from '../session/usage-stats.js';
import { rateOf, ratingCell, modelStrength } from './rating.js';
import { fgHex } from '../tui/rawcolor.js';
import { quotaMark } from '../look.js';
import { dim } from '../ansi.js';
import { ACCENT, OK, SPENT, WARN } from '../palette.js';
import { providerText } from './model-status.js';
import { modelGlobRe, isModelGlob } from '../match.js';
import { allModelNames, ollamaModels } from '../clients/ollama-client.js';
import { emit } from '../events.js';
import { skipSummary } from '../failover/skip-summary.js';
import { modelHeadroom, platformShares } from './headroom.js';
import { runtime } from '../session/runtime.js';
import { fmtAgo } from '../session/state.js';
import { leftCell } from '../tui/session-ui.js';
import { standby, standbyReady, strengthColor, inKeyScope, skippedModels, getFilteredModels, modelsForGlob, rateCacheFresh } from './state.js';

/* how long a skipped model stays skipped */
export const SKIP_COOLDOWN_MS = 10 * 60 * 1000;

export function likelyModelsNow(list, limit = 8, now = Date.now(), all = false, reserve = 3) {
  const { availability, exploration } = runtime;
  const capCache = loadModalities();

  return (
    list
      .map(m => {
        const e = exploration?.get(m.name);
        const warm = standbyReady() && standby.id === m.name && !standby.bad.has(m.name);
        const seenAt = e?.ok ? (e.live?.servedAt ?? e.at) : 0;
        const info = modelInfo(m.name);
        const caps = [...(e?.toolOk || m.tools === true || info.tools === true ? ["tools"] : []), ...capsList(m.name, capCache).filter(t => t === "img" || t === "aud" || t === "vid")];
        const entry = availability?.byModel.get(m.name);
        return {
          m,
          e,
          warm,
          caps,
          ctx: m.inputTokens || info.ctx,
          rating: rateOf(m.name),
          seenAt,
          recent: !!seenAt && now - seenAt < 24 * 3600e3,
          q: availability ? tightestLimit(availability, entry) : null,
          left: availability ? requestsLeftOf(availability, entry) : null,
        };
      })
      .filter(x => all || x.warm || x.recent || (x.rating ?? 0) >= 55)
      /* a route whose freest key is nearly out of its day requests is not suggested (the warm standby stays) */
      .filter(x => x.warm || x.left == null || x.left > reserve)
      .sort((a, b) => b.warm - a.warm || (b.rating ?? -1) - (a.rating ?? -1) || a.m.name.localeCompare(b.m.name))
      .slice(0, limit)
      .map(x => ({
        name: x.m.name,
        /* the same as plain data, for the web table (models event) */
        row: {
          name: x.m.name,
          rating: x.rating ?? null,
          warm: x.warm,
          seenAt: x.seenAt || null,
          ctx: x.ctx || null,
          platforms: availability?.byModel.get(x.m.name)?.platforms ?? [],
          caps: x.caps,
          tier: x.m.strength,
          likely: x.warm || x.recent || (x.rating ?? 0) >= 55,
        },
        /* the same as columns, for the chooser to align */
        cells: [
          `\x1b[1m${fgHex(strengthColor(x.m.strength), x.m.name)}\x1b[0m`,
          x.rating != null ? ratingCell(x.rating) : "",
          (x.warm ? fgHex(ACCENT, "warm standby") : x.seenAt ? fgHex(OK, `verified ${fgHex(WARN, fmtAgo(now - x.seenAt))}\x1b[38;2;74;222;128m ago`) : fgHex(SPENT, "not verified")) +
            (x.q ? ` ${quotaMark(x.q)}` : ""),
          leftCell(x.m.name, now),
          x.ctx ? dim(`ctx ${fmtNum(x.ctx)}`) : "",
          /* the providers that serve it, the first column to go when the terminal is narrow */
          dim((availability?.byModel.get(x.m.name)?.platforms ?? []).join(",") || "-"),
          /* what it can do besides text, the last column: tools (declared or seen working), img, aud */
          fgHex(ACCENT, x.caps.join(" ")),
        ],
        /* the name in its strength colour (the rainbow of /model list), the rating by its level, verified green, not verified orange */
        label: [
          `\x1b[1m${fgHex(strengthColor(x.m.strength), x.m.name)}\x1b[0m`,
          x.rating != null ? `rating ${ratingCell(x.rating).trim()}` : "",
          x.warm ? fgHex(ACCENT, "warm standby") : "",
          x.seenAt ? fgHex(OK, `verified ${fgHex(WARN, fmtAgo(now - x.seenAt))}\x1b[38;2;74;222;128m ago${x.e.toolOk ? ", tools" : ""}`) : fgHex(SPENT, "not verified"),
          leftCell(x.m.name, now),
          x.ctx ? dim(`ctx ${fmtNum(x.ctx)}`) : "",
          x.caps.length ? fgHex(ACCENT, x.caps.join(" ")) : "",
        ]
          .filter(Boolean)
          .join(dim(" · ")),
      }))
  );
}

export function getFilteredModelsNow(known, remote, avail = runtime.availability) {
  const now = Date.now();
  const models = [];

  if(remote) {
    for(const m of remote) {
      const skipped = skippedModels.get(m.name);
      if(skipped && skipped.until > now) continue;
      if(!inKeyScope(m.name)) continue;
      const strength = modelStrength(m.name, avail?.byModel.get(m.name)?.intelligence);
      models.push({
        name: m.name,
        displayName: m.displayName || "",
        provider: providerText(m, avail),
        available: m.available !== false,
        status: m.status,
        tools: m.tools,
        limited: avail?.byModel.get(m.name),
        strength: strength.tier,
        strengthLabel: strength.label,
        inputTokens: m.inputTokenLimit,
        outputTokens: m.outputTokenLimit,
        skipped: skipped ? true : false,
        skipUntil: skipped ? skipped.until : null,
      });
    }
  } else if(known) {
    for(const name of known) {
      const skipped = skippedModels.get(name);
      if(skipped && skipped.until > now) continue;
      const strength = modelStrength(name);
      models.push({
        name,
        displayName: "",
        provider: "ollama",
        available: true,
        strength: strength.tier,
        strengthLabel: strength.label,
        inputTokens: null,
        outputTokens: null,
        skipped: skipped ? true : false,
        skipUntil: skipped ? skipped.until : null,
      });
    }
  }

  /* best rating first (gateway models), else strongest first; then by name. The rating is looked up once per model, not
     twice per comparison: rateOf runs through the catalog and took 20 s in all of one session's 176 calls (lag.jsonl) */
  const rate = new Map(models.map(m => [m, rateOf(m.name) ?? -1]));
  return models.sort((a, b) => rate.get(b) - rate.get(a) || a.strength - b.strength || a.name.localeCompare(b.name));
}

/** Resolves a model pattern (exact, glob, or number) to a model name. */
export function resolveModel(pattern, known, remote) {
  if(/^\d+$/.test(pattern)) {
    const idx = +pattern - 1;
    const models = getFilteredModels(known, remote).filter(m => m.available && !m.limited?.blocked);
    return models[idx]?.name;
  }

  if(isModelGlob(pattern)) {
    const matches = modelsForGlob(pattern, known);
    return matches[0];
  }

  // Exact match
  const models = getFilteredModels(known, remote);
  return models.find(m => m.name === pattern)?.name;
}

/** Skips every model whose name matches `pattern` (exact or glob). Returns the
    number skipped - used by `/model skip <pattern>` to batch-skip a failing
    provider family. `names`: the models already picked for `pattern` (skipMatches), else it is matched here. */
export function skipModels(pattern, reason = "manual", known = null, ms = SKIP_COOLDOWN_MS, names = null) {
  const re = isModelGlob(pattern) ? modelGlobRe(pattern) : null;
  let n = 0;
  const hit = [];

  for(const name of names ?? allModelNames(known)) {
    if(names || (re ? re.test(name) : name === pattern)) {
      if(skipModel(name, reason, ms, true)) hit.push(name);
      n++;
    }
  }

  if(hit.length === 1) emit("failover", `${hit[0]} skipped for ${Math.ceil(ms / 60000)} min: ${reason}`, "warn");
  else if(hit.length > 1) emit("failover", skipSummary({ providers: [pattern], count: hit.length, ms, reason }), "warn");
  return n;
}

/** Marks a model as skipped with cooldown; `quiet`: the caller prints one line for the batch. Returns whether it was set. */
export function skipModel(name, reason = "manual", ms = SKIP_COOLDOWN_MS, quiet = false) {
  /* a skip that is already longer stays, with its reason: a short Retry-After must not unskip a model that was dry for longer */
  const until = Date.now() + ms;
  if(skippedModels.get(name)?.until >= until) return false;
  skippedModels.set(name, { until, reason, since: Date.now() });
  if(!quiet) emit("failover", `${name} skipped for ${Math.ceil(ms / 60000)} min: ${reason}`, "warn");
  return true;
}

export function ratingInputs(id) {
  const { availability, gatewayRef } = runtime;
  const e = availability?.byModel.get(id);
  const i = modelInfo(id, gatewayRef);
  return {
    intelligence: e?.intelligence ?? null,
    tier: modelStrength(id).tier,
    ctx: i.ctx,
    blocked: !!e?.blocked,
    permanent: !!e?.permanent,
    cooling: !e?.blocked && e?.until != null,
    quotaLeft: i.budget > 0 ? 1 - i.used / i.budget : null,
    headroom: modelHeadroom(e?.platforms, platformShares(gatewayRef?.state?.budget?.models)),
    toolsNeeded: true,
  };
}

/** the rating of a model id, null without a gateway */
export function ratingOf(id) {
  const { gatewayRef, ratings } = runtime;
  if(!ratings || !gatewayRef?.enabled) return null;

  const c = rateCacheFresh();
  if(!c.ids.has(id)) c.ids.set(id, ratings.rating(id, ratingInputs(id)));
  return c.ids.get(id);
}

/** model names that can be chosen now: the gateway's ready models, else what /model last listed, else the Ollama host */
export function completionModels() {
  const { availability, completionOllama, gatewayRef, modelNamesCache } = runtime;
  if(gatewayRef?.enabled)
    return gatewayRef
      .modelsCached()
      .filter(m => (m.execution_status ?? "ready") === "ready" && !availability?.byModel.get(m.id)?.blocked && inKeyScope(m.id))
      .map(m => m.id);
  if(modelNamesCache) return modelNamesCache;
  return completionOllama ? (runtime.ollamaModelsCache ??= ollamaModels() ?? []) : [];
}
