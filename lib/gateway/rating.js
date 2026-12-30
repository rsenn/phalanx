/**
 * rating: a score 0..100 per gateway model that says how good a pick it is to use next. What it rests on is shared
 * by all sessions (lib/session/facts.js, key `ORIGIN|MODEL`) and adjusted by what the harness sees:
 * real requests (answered, failed, how fast), the async exploration (passed its prompts, tool calls) and
 * what the gateway reports now (limited, cooling, quota left).
 *
 * ```js
 * const r = new Ratings(gateway.origin);
 * r.recordResult('kimi-k2', { ok: true, ms: 2400 });              // a real request
 * r.recordProbe('kimi-k2', { ok: true, toolOk: true });           // the exploration
 * r.rating('kimi-k2', { intelligence: 0.8, ctx: 131072, blocked: false, quotaLeft: 0.6 });   // 74
 * setRater(id => r.rating(id, inputsOf(id)));  rateOf('kimi-k2');   // for the lists, without passing it around
 * sortByRating(ids)  // best first
 * ```
 *
 * The score adds up: what the model is (the gateway's intelligence score, else the tier guessed from its name,
 * up to 55), its context window (+4 .. -4), the learned part (an adjustment that decays with a half-life of a
 * week, and the share of requests that worked), its latency, the exploration result, and the state now (limited
 * -40, cooling -10, quota nearly used up -8, the best platform's month budget nearly used up -10 or mostly left +2). Failures that are only a limit (429, quota, cooldown) do not count
 * against the model: the availability term already says so.
 */
import { FactLog, appendFact, compactFacts, readLegacy } from '../session/facts.js';
import { cacheDir } from '../session/session-cache.js';
import { gatewayFault } from '../failover/gateway-errors.js';
import { emit } from '../events.js';
/* model family of a name (same normalisation as siblings.js, inlined to avoid an import cycle: siblings -> availability -> rating) */
const VERSION = /^\d+(\.\d+)*$/;
const NOISE = /^(preview|latest|exp|experimental)$/;
const familyOf = name => String(name).split('-').filter(p => !VERSION.test(p) && !NOISE.test(p)).join('-');

export const ratingsPath = () => `${cacheDir()}/ratings.json`;

const HALF_LIFE_MS = 7 * 86400e3;
const ADJ_CAP = 25;
/* enough to drop a 98 below an 80 that still has room */
const EXHAUSTED_PENALTY = 30;
const LIMIT_ERROR = /rate.?limit|429|quota|cooldown|exhaust|too many|credit|limited/i;

/* Model strength tiers for sorting (strongest to weakest). Keyed by model family (familyOf(name)); a model's strength is
   looked up by its family, so versioned names of the same family share one tier. */
export const BENCHMARK_FAMILIES = {
  opus: { tier: 0, label: 'Opus' },
  'gpt-4o': { tier: 0, label: 'GPT-4o' },
  'claude-sonnet': { tier: 0, label: 'Claude Sonnet' },
  gemini: { tier: 0, label: 'Gemini' },
  'gemini-pro': { tier: 0, label: 'Gemini Pro' },
  sonnet: { tier: 1, label: 'Sonnet' },
  'gpt-turbo': { tier: 1, label: 'GPT-4 Turbo' },
  'gemini-flash': { tier: 1, label: 'Gemini Flash' },
  haiku: { tier: 2, label: 'Haiku' },
  'claude-haiku': { tier: 2, label: 'Claude Haiku' },
  gpt: { tier: 2, label: 'GPT-3.5' },
  'qwen-max': { tier: 2, label: 'Qwen Max' },
  'llama-70b': { tier: 2, label: 'Llama 70B' },
  'qwen2.5-72b': { tier: 3, label: 'Qwen2.5 72B' },
  'llama-8b': { tier: 3, label: 'Llama 8B' },
  'mistral-large': { tier: 3, label: 'Mistral Large' },
  'command-r': { tier: 3, label: 'Command R' },
  'qwen2.5-32b': { tier: 4, label: 'Qwen2.5 32B' },
  codestral: { tier: 4, label: 'Codestral' },
  phi: { tier: 4, label: 'Phi-3' },
  'gemma-27b': { tier: 4, label: 'Gemma 27B' },
  'qwen2.5-14b': { tier: 5, label: 'Qwen2.5 14B' },
  'gemma-9b': { tier: 5, label: 'Gemma 9B' },
  'phi-mini': { tier: 5, label: 'Phi-3 mini' },
  'qwen2.5-7b': { tier: 6, label: 'Qwen2.5 7B' },
  'llama-3b': { tier: 6, label: 'Llama 3B' },
  'gemma-2b': { tier: 6, label: 'Gemma 2B' },
  smollm: { tier: 6, label: 'SmolLM' },
  'qwen2.5-3b': { tier: 7, label: 'Qwen2.5 3B' },
  'llama-1b': { tier: 7, label: 'Llama 1B' },
  'qwen2.5-1.5b': { tier: 8, label: 'Qwen2.5 1.5B' },
  'llama-0.5b': { tier: 8, label: 'Llama 0.5B' },
  'gemma-1b': { tier: 8, label: 'Gemma 1B' },
};


/** tier 1 (a realistic compacted context): lost facts or a refused prompt count against the model, a clean pass and speed for it */
function deepScore(d) {
  if(!d || d.transient) return 0;
  if(!d.ok) return d.error ? -6 : d.recall >= 2 ? -3 : -6;
  return 4 + (d.tps >= 40 ? 2 : d.tps >= 15 ? 1 : 0);
}
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/**
 * what the share of requests that worked adds, -10 .. +10: steep near 100 % (a 7 % failure rate is already 0), weighted
 * by how many requests it rests on, so no data gives 0
 *
 *   reliability(428, 0)     // 9.8
 *   reliability(2314, 53)   // 6.6
 */
export function reliability(ok, fail) {
  const n = ok + fail;
  if(!n) return 0;
  return (n / (n + 10)) * clamp(10 - (150 * fail) / n, -10, 10);
}

/** the pure part: the score of a record and the live inputs */
export function score(rec = {}, { intelligence = null, tier = null, ctx = null, blocked = false, permanent = false, cooling = false, quotaLeft = null, headroom = null, toolsNeeded = false } = {}, now = Date.now()) {
  const i = typeof intelligence === 'number' ? intelligence : tier != null ? ((10 - tier) / 10) * 0.8 : 0.3;
  let s = 55 * clamp(i, 0, 1);

  if(ctx) s += ctx >= 128000 ? 4 : ctx >= 32000 ? 2 : ctx < 8000 ? -4 : 0;

  const age = rec.at ? Math.max(0, now - rec.at) : 0;
  s += clamp((rec.adj ?? 0) * 0.5 ** (age / HALF_LIFE_MS), -ADJ_CAP, ADJ_CAP);

  s += reliability(rec.ok ?? 0, rec.fail ?? 0);

  if(rec.latMs != null) s += rec.latMs < 2000 ? 6 : rec.latMs < 5000 ? 3 : rec.latMs < 15000 ? 0 : rec.latMs < 30000 ? -4 : -8;

  const p = rec.probe;
  if(p) {
    if(p.ok) s += 6 + (p.toolOk ? 4 : toolsNeeded ? -4 : 0) + (p.systemOk === false ? -2 : 0) + deepScore(p.deep);
    else if(!p.stale) s -= 10;
  }

  if(blocked) s -= permanent ? 60 : 40;
  else if(cooling) s -= 10;
  if(quotaLeft != null) s -= quotaLeft < 0.1 ? 8 : quotaLeft < 0.3 ? 3 : 0;
  /* a month budget used up (<= 0 left) ranks below every usable model until it resets, whatever the static rating */
  if((quotaLeft != null && quotaLeft <= 0) || (headroom != null && headroom <= 0)) s -= EXHAUSTED_PENALTY;
  /* the best platform of the model has little or much of its month budget left (lib/gateway/headroom.js): a tie-break, not a verdict */
  if(headroom != null) s += headroom < 0.1 ? -10 : headroom < 0.3 ? -4 : headroom > 0.7 ? 2 : 0;

  return Math.round(clamp(s, 0, 100));
}

const fresh = () => ({ ok: 0, fail: 0, adj: 0 });

/* adds one 'result' or 'rated' line of the log to the records */
function applyRating(data, f) {
  if(f.t === 'rec') return void (data[f.key] = { ...f.rec });
  if(f.t !== 'result' && f.t !== 'rated') return;

  const r = (data[f.key] ??= fresh());
  const decayed = (r.adj ?? 0) * 0.5 ** (Math.max(0, f.at - (r.at ?? f.at)) / HALF_LIFE_MS);

  if(f.t === 'rated') {
    const first = !r.probe;
    r.probe = { ...f.probe, at: f.at };
    if(first || r.probe.ok !== !!f.probe.ok) r.adj = clamp((r.adj ?? 0) + (f.probe.ok ? 3 : -5), -ADJ_CAP, ADJ_CAP);
    if(f.probe.ok && f.latencyMs > 0 && r.latMs == null) r.latMs = f.latencyMs;
  } else if(f.ok) {
    r.ok++;
    r.adj = clamp(decayed + 0.5, -ADJ_CAP, ADJ_CAP);
    if(f.ms > 0) r.latMs = r.latMs == null ? f.ms : Math.round(0.7 * r.latMs + 0.3 * f.ms);
  } else {
    r.fail++;
    r.adj = clamp(decayed - (f.toolFailed ? 6 : 3), -ADJ_CAP, ADJ_CAP);
  }

  r.at = f.at;
}

/* the log as one line per model: the newest probe, the summed rating, the claims still running */
export function foldFacts(facts, legacy = readLegacy(ratingsPath()), now = Date.now()) {
  const data = legacy;
  const probes = new Map();
  const claims = new Map();
  const rated = new Set();

  for(const f of facts) {
    if(f.t === 'probe') {
      if((probes.get(f.key)?.entry.at ?? 0) <= (f.entry.at ?? 0)) probes.set(f.key, f);
      claims.delete(f.key);
    } else if(f.t === 'claim') {
      if(f.until > now) claims.set(f.key, f);
    } else {
      rated.add(f.key);
      applyRating(data, f);
    }
  }

  return [...probes.values(), ...claims.values(), ...[...rated].map(key => ({ t: 'rec', key, rec: data[key] }))];
}

export class Ratings {
  #origin;
  #data = null;
  #log = null;
  /** counts the events that moved a rating, so a cache of ratings knows when it is stale */
  version = 0;

  constructor(origin) {
    this.#origin = origin;
  }

  #load(force = false) {
    compactFacts(foldFacts);
    const first = !this.#data;
    if(first) {
      this.#data = readLegacy(ratingsPath());
      this.#log = new FactLog(
        f => {
          applyRating(this.#data, f);
          if(f.t === 'result' || f.t === 'rated' || f.t === 'rec') this.version++;
        },
        () => (this.#data = readLegacy(ratingsPath()))
      );
    }

    this.#log.sync(force || first);
    return this.#data;
  }

  get(id) {
    return this.#load()[`${this.#origin}|${id}`];
  }

  #add(id, fact) {
    this.#load(true);
    appendFact({ ...fact, key: `${this.#origin}|${id}` });
    this.#load(true);
  }

  /** a real request of the session: { ok, ms, error?, toolFailed? } */
  recordResult(id, { ok, ms, error, ttfbMs, toolFailed = false } = {}, now = Date.now()) {
    if(!ok && (LIMIT_ERROR.test(String(error ?? '')) || gatewayFault({ error, ttfbMs }))) return;

    const before = score(this.get(id) ?? fresh(), {}, now);
    this.#add(id, { t: 'result', at: now, ok: !!ok, ms, ...(toolFailed ? { toolFailed } : {}) });

    /* G1: a rating move of 10+ points is worth an event; smaller drift is not. */
    const after = score(this.get(id) ?? fresh(), {}, now);
    if(Math.abs(after - before) >= 10) emit('rating', `${id}: rating ${Math.round(before)} -> ${Math.round(after)}`, 'info');
  }

  /** the exploration's result for a model: { ok, toolOk, systemOk, latencyMs } */
  recordProbe(id, p, now = Date.now()) {
    /* the provider was busy or down when it was asked: that says nothing about the model */
    if(p.transient) return;
    this.#add(id, { t: 'rated', at: now, latencyMs: p.latencyMs, probe: { ok: !!p.ok, toolOk: !!p.toolOk, systemOk: p.systemOk, ...(p.deep ? { deep: p.deep } : {}) } });
  }

  rating(id, inputs = {}, now = Date.now()) {
    const rec = this.get(id);
    return score(rec ? { ...rec, probe: rec.probe && !rec.probe.ok && now - rec.probe.at > 3600e3 ? { ...rec.probe, stale: true } : rec.probe } : {}, inputs, now);
  }
}

let rater = () => null;

/** the lists ask for a rating without knowing where it comes from */
export const setRater = fn => (rater = fn);
export const rateOf = id => rater(id);

let provRater = () => null;

/** the rating of a provider: the mean of its best three models */
export const setProviderRater = fn => (provRater = fn);
export const rateProvider = platform => provRater(platform);

/** ids best first (unrated ones last), ties by name */
export const sortByRating = ids => {
  const rate = new Map([...ids].map(id => [id, rateOf(id) ?? -1])); /* once per id, not twice per comparison */
  return [...ids].sort((a, b) => rate.get(b) - rate.get(a) || String(a).localeCompare(String(b)));
};

/** the rating as a cell: the number coloured red .. green, `-` when unknown */
export function ratingCell(n) {
  if(n == null) return '\x1b[90m-\x1b[0m';
  const c = n >= 70 ? '74;222;128' : n >= 50 ? '163;230;53' : n >= 30 ? '251;191;36' : '248;113;113';
  return `\x1b[38;2;${c}m${String(n).padStart(3)}\x1b[0m`;
}

/** Returns strength tier (0=strongest, 9=weakest/unknown) and label for a model name. */
export function modelStrength(modelName, intelligence = null) {
  /* the gateway scores every model it routes to (0..1): that beats guessing from the name */
  if(typeof intelligence === 'number') return { tier: Math.min(8, Math.floor((1 - intelligence) * 10)), label: `${Math.round(intelligence * 100)}%` };

  const lower = modelName.toLowerCase();
  const family = familyOf(lower);
  const entry = BENCHMARK_FAMILIES[family];
  return entry ? { tier: entry.tier, label: entry.label } : { tier: 9, label: 'unknown' };
}
