/**
 * agent-selection.js: dynamic agent role selection by strength and tool
 * support. Pure module (no I/O, no network) so it is unit-testable in qjsm:
 * the caller injects the gateway/availability objects and we only read them
 * through a context argument (default globalThis).
 *
 * Each role pins a profile: whether the agent may call tools and the band of
 * model tiers (modelStrength tier 0..9, 0 strongest) it is allowed to use.
 * selectModelForRole() walks the gateway's cached models, applies the
 * profile's constraints and returns the best match; relaxedSelect() widens
 * the tier band by one, then drops the tool constraint, so the caller can
 * always get *a* model instead of nothing.
 */

import { modelStrength } from '../gateway/rating.js';

/** fixed profiles per agent role */
export const AGENT_PROFILES = {
  worker:     { tools: true,  minTier: 0, maxTier: 1, label: 'Worker' },
  supervisor: { tools: false, minTier: 2, maxTier: 3, label: 'Supervisor' },
  architect:  { tools: false, minTier: 0, maxTier: 1, label: 'Architect', canResetWorker: true },
};

/* candidate record built from one gateway model + profile */
const candidateOf = (m, ctx, profile) => {
  const intelligence = ctx.availability?.byModel?.get(m.id)?.intelligence ?? null;
  const tier = modelStrength(m.id, intelligence).tier;
  const backoffUntil = m.health?.backoffUntil;
  return {
    id: m.id,
    tier,
    costPerM: m.costPerM ?? 0,
    capabilities: { tools: m.capabilities?.tools === true },
    skip: !!backoffUntil && Date.now() < backoffUntil,
  };
};

/* order: preferred id first, then lower tier, then lower cost */
const better = (a, b, preferred) => {
  const pa = a.id === preferred ? 0 : 1;
  const pb = b.id === preferred ? 0 : 1;
  if(pa !== pb) return pa < pb;
  if(a.tier !== b.tier) return a.tier < b.tier;
  return a.costPerM < b.costPerM;
};

/** select the best model for `role` from the gateway's cached models */
export function selectModelForRole(role, opts = {}, ctx = globalThis) {
  const profile = AGENT_PROFILES[role];
  if(!profile) return null;
  const models = ctx.gateway?.modelsCached?.() ?? [];
  const preferred = typeof opts.preferred === 'string' ? opts.preferred : null;

  let best = null;
  for(const m of models) {
    const c = candidateOf(m, ctx, profile);
    if(c.skip) continue;                               /* in backoff */
    if(c.capabilities.tools !== profile.tools) continue; /* exact tool match */
    if(c.tier < profile.minTier || c.tier > profile.maxTier) continue; /* tier band */
    if(!best || better(c, best, preferred)) best = c;
  }
  return best;
}

/**
 * relaxedSelect: if nothing matches, widen the tier band by +1 on both ends,
 * then as a last resort drop the tool constraint. Never returns null while
 * any model exists.
 */
export function relaxedSelect(role, opts = {}, ctx = globalThis) {
  const profile = AGENT_PROFILES[role];
  if(!profile) return null;
  const base = selectModelForRole(role, opts, ctx);
  if(base) return base;
  const models = ctx.gateway?.modelsCached?.() ?? [];
  const preferred = typeof opts.preferred === 'string' ? opts.preferred : null;

  /* pass 1: same tools, tier band widened by one on each side */
  let best = null;
  for(const m of models) {
    const c = candidateOf(m, ctx, profile);
    if(c.skip) continue;
    if(c.capabilities.tools !== profile.tools) continue;
    if(c.tier < profile.minTier - 1 || c.tier > profile.maxTier + 1) continue;
    if(!best || better(c, best, preferred)) best = c;
  }
  if(best) return best;

  /* pass 2: last resort, drop the tool constraint entirely */
  best = null;
  for(const m of models) {
    const c = candidateOf(m, ctx, profile);
    if(c.skip) continue;
    if(!best || better(c, best, preferred)) best = c;
  }
  return best;
}
