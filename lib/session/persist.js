/**
 * persist: what the harness learns about the gateways outlives the process, all of it under
 * `~/.cache/phalanx/` (lib/session/session-cache.js):
 *
 * | file              | content                                                          | writer                    |
 * | exploration.json  | what the async exploration found out per model                   | lib/gateway/exploration.js        |
 * | ratings.json      | the rating state per model                                       | lib/gateway/rating.js             |
 * | usage.jsonl       | one line per request: model, route, tokens, time, error          | appendUsage()             |
 * | quota.json        | the last quota snapshot per gateway (usage, limits, budgets)     | saveQuota()               |
 * | quota.jsonl       | a line per gateway every 15 minutes: the month's use per platform | saveQuota()               |
 * | cooldowns.json    | learned cooldowns and the local shadow blocks                    | lib/gateway/availability.js       |
 *
 * ```js
 * appendUsage(origin, session, record);              // after a request
 * readUsage({ origin, sinceMs: 7 * 86400e3 });       // [{ at, model, usage, ... }]
 * saveQuota(origin, { usage, budget, rate });        // throttled, safe to call on every refresh
 * loadQuota(origin);                                 // { at, usage, budget, rate } | null
 * flushPersist();                                    // at exit
 * ```
 *
 * The jsonl files are trimmed at startup (trimLogs): usage.jsonl and turns.jsonl keep 90 days, quota.jsonl 180, events.jsonl 30.
 */

import { buildId } from '../build-id.js';
import { loadFile, open as fopen } from 'std';
import { setTimeout, clearTimeout, stat } from 'quickjs:os';
import { writeConfigFile } from '../config.js';
import { cacheDir, saveSessionState, pickSettings } from './session-cache.js';
import { timed } from '../lag.js';
import { saveCooldowns } from '../gateway/availability.js';
import { runtime } from './runtime.js';
import { captureEnv, writeEnvRecord } from './session-env.js';
import { ui } from './ui-state.js';
import { savedTask } from './task.js';
import { skippedModels } from '../gateway/state.js';

export const usagePath = () => `${cacheDir()}/usage.jsonl`;
export const quotaPath = () => `${cacheDir()}/quota.json`;
export const quotaLogPath = () => `${cacheDir()}/quota.jsonl`;
export const eventsPath = () => `${cacheDir()}/events.jsonl`;
export const turnsPath = () => `${cacheDir()}/turns.jsonl`;
export const critiquesPath = () => `${cacheDir()}/critiques.jsonl`;
export const cooldownsPath = () => `${cacheDir()}/cooldowns.json`;

const QUOTA_LOG_EVERY_MS = 15 * 60e3;

/** adds a line to a jsonl file (the directory is made first) */
function appendLine(path, obj) {
  let f = fopen(path, 'a');
  if(!f) {
    writeConfigFile(path, '');
    f = fopen(path, 'a');
  }
  if(!f) return false;
  f.puts(`${JSON.stringify(obj)}\n`);
  f.close();
  return true;
}

/* rows are appended as requests end, so `at` grows with the file; processes writing at once are out of order by seconds */
const AT_SLACK_MS = 120e3;
const SEEK_SET = 0;
const SEEK_END = 2;
const readCache = new Map(); /* path|minute -> { size, at, rows }: what readLines parsed, valid while the file has not grown */
const READ_CACHE_MS = 20e3;

/** the `at` of the first line that has one at or after byte `pos` (a partial line is skipped), Infinity at the end of the file */
function atFrom(f, pos) {
  f.seek(pos, SEEK_SET);
  if(pos > 0) f.getline();

  for(let i = 0; i < 5; i++) {
    const line = f.getline();
    if(line === null) return Infinity;
    const m = /^\{"at":(\d+)/.exec(line);
    if(m) return +m[1];
  }

  return Infinity;
}

/** the text of a jsonl file from the first line that can be at or after sinceMs: a binary search by `at`, not a read of 90 days */
function tailSince(path, sinceMs) {
  const f = fopen(path, 'r');
  if(!f) return null;

  try {
    f.seek(0, SEEK_END);
    const size = f.tell();
    const target = sinceMs - AT_SLACK_MS;
    let lo = 0;
    let hi = size;

    while(hi - lo > 8192) {
      const mid = Math.floor((lo + hi) / 2);
      if(atFrom(f, mid) < target) lo = mid;
      else hi = mid;
    }

    f.seek(lo, SEEK_SET);
    if(lo > 0) f.getline();

    return { text: f.readAsString(), size };
  } finally {
    f.close();
  }
}

/** the lines of a jsonl file, those that parse, those at or after sinceMs (the `at` field); the file is read from where sinceMs begins */
function readLines(path, sinceMs = 0) {
  const key = `${path}|${Math.floor(sinceMs / 60e3)}`;
  const now = Date.now();
  const kept = readCache.get(key);
  const st = stat(path)[0];

  if(kept && st && kept.size === st.size && now - kept.at < READ_CACHE_MS) return kept.rows.filter(o => (o.at ?? 0) >= sinceMs);

  let tail = null;
  try {
    tail = sinceMs > 0 ? tailSince(path, sinceMs - (sinceMs % 60e3)) : null;
  } catch(e) {}

  const text = tail ? tail.text : loadFile(path);
  if(!text) return [];

  const floor = sinceMs - (sinceMs % 60e3);
  const rows = [];
  const re = /^\{"at":(\d+)/;

  for(const line of text.split('\n')) {
    if(!line) continue;
    const m = re.exec(line);
    if(m && +m[1] < floor) continue; /* too old: no parse */
    try {
      const o = JSON.parse(line);
      if((o.at ?? 0) >= floor) rows.push(o);
    } catch(e) {}
  }

  readCache.set(key, { size: st?.size ?? -1, at: now, rows });
  if(readCache.size > 12) readCache.delete(readCache.keys().next().value);

  return rows.filter(o => (o.at ?? 0) >= sinceMs);
}

/** the part of a request record worth keeping: no messages, no raw usage */
export function usageRow(origin, session, r, label) {
  return {
    at: r.at ?? Date.now(),
    origin,
    session,
    label: label && label !== 'main' ? label : undefined, /* who asked: explore, standby, sub-agent, local fallback; absent for the main client */
    kind: r.kind || undefined, /* the delegate kind of a sub-agent row: docs, edit, ... */
    model: r.model,
    requested: r.requested,
    routedVia: r.routedVia,
    platform: r.platform,
    usage: r.usage ? { prompt: r.usage.prompt, completion: r.usage.completion, reasoning: r.usage.reasoning, cached: r.usage.cached, total: r.usage.total } : undefined,
    ms: r.ms,
    ttfbMs: r.ttfbMs,
    fallbacks: r.fallbacks,
    status: r.status,
    proxied: r.proxied ?? undefined, /* true: upstream went through the gateway's socks proxy, false: direct, absent: not known */
    build: buildId(), /* the code that made the request (git describe, or the install's BUILD_ID) */
    attempt: r.attempt || undefined, /* 0 (the first try) is the default, not written */
    error: r.error ? String(r.error.message ?? r.error).split('\n')[0].slice(0, 160) : undefined,
    /* price where the provider has published per‑token rates */
    price: r.price ?? undefined, /* { prompt: number, completion: number } in USD, or a single number for simple providers */
  };
}

export const appendUsage = (origin, session, r, label) => appendLine(usagePath(), usageRow(origin, session, r, label));

/** the kinds of event worth keeping after the session (the others are noise of the moment): written to events.jsonl */
export const PERSISTED_EVENTS = new Set(['quota', 'failover', 'proxy']);

/** adds an event of a kept kind to events.jsonl; false when it is not kept or could not be written */
export const appendEvent = ev => PERSISTED_EVENTS.has(ev?.kind) && appendLine(eventsPath(), { at: ev.at, kind: ev.kind, level: ev.level, text: ev.text });

/** @returns {object[]} the kept events since sinceMs, oldest first */
export const readEvents = ({ sinceMs = 0 } = {}) => readLines(eventsPath(), sinceMs);

/** one line per tool loop: the outcome of a turn (lib/agent/turn-record.js); `type` marks a user signal such as an undo */
export const appendTurn = (origin, session, row) => appendLine(turnsPath(), { origin, session, ...row });

/** one critique row per bounded prompt run (lib/agent/critique.js) */
export const appendCritique = row => appendLine(critiquesPath(), row);

/** the critique rows since sinceMs, oldest first */
export const readCritiques = ({ sinceMs = 0 } = {}) => readLines(critiquesPath(), sinceMs);

/** the turn rows (and user signals) since sinceMs, optionally of one session */
export const readTurns = ({ sinceMs = 0, session } = {}) => readLines(turnsPath(), sinceMs).filter(r => !session || r.session === session);

/** @returns {object[]} the usage rows of a gateway origin since sinceMs, oldest first */
export const readUsage = ({ origin, sinceMs = 0 } = {}) => readLines(usagePath(), sinceMs).filter(r => !origin || r.origin === origin);

const snaps = new Map(); /* origin -> the snapshot waiting to be written */
const timers = new Map();
const lastLogged = new Map();
const quotaCache = { all: null, mtime: null }; /* quota.json as this process wrote it, and its mtime then */

/** the quota snapshot of a gateway, written at most every 20 s; a line of the history every 15 minutes */
export function saveQuota(origin, snap) {
  snaps.set(origin, snap);
  if(timers.has(origin)) return;
  timers.set(origin, setTimeout(() => timed('writeQuota', () => writeQuota(origin)), 20000));
}

function writeQuota(origin) {
  clearTimeout(timers.get(origin));
  timers.delete(origin);
  const snap = snaps.get(origin);
  snaps.delete(origin);
  if(!snap) return;

  const now = Date.now();
  /* the file is read back only when another session wrote it since this one did (its mtime moved): parsing 200 KB every 20 s is a stall */
  const mtime = stat(quotaPath())[0]?.mtime;
  let all = quotaCache.all;
  if(!all || mtime !== quotaCache.mtime) {
    all = {};
    try {
      all = JSON.parse(loadFile(quotaPath())) ?? {};
    } catch(e) {}
  }
  all[origin] = { at: now, ...snap };
  writeConfigFile(quotaPath(), JSON.stringify(all));
  Object.assign(quotaCache, { all, mtime: stat(quotaPath())[0]?.mtime });

  if(now - (lastLogged.get(origin) ?? 0) >= QUOTA_LOG_EVERY_MS) {
    lastLogged.set(origin, now);
    appendLine(quotaLogPath(), {
      at: now,
      origin,
      month: snap.usage?.month,
      tokens: snap.usage?.tokens,
      requests: snap.usage?.requests,
      byPlatform: snap.usage?.byPlatform,
      budget: snap.budget ? { totalUsed: snap.budget.totalUsed, totalBudget: snap.budget.totalBudget } : undefined,
    });
  }
}

/** @returns {{at: number, usage?: object, budget?: object, rate?: object[]}|null} the last snapshot of a gateway */
export function loadQuota(origin) {
  try {
    return JSON.parse(loadFile(quotaPath()))?.[origin] ?? null;
  } catch(e) {
    return null;
  }
}

/** @returns {object[]} the quota history lines of a gateway since sinceMs */
export const readQuotaLog = ({ origin, sinceMs = 0 } = {}) => readLines(quotaLogPath(), sinceMs).filter(r => !origin || r.origin === origin);

/** writes what is waiting (at exit) */
export function flushPersist() {
  for(const origin of [...snaps.keys()]) writeQuota(origin);
}

/** drops the old lines of the jsonl files; called once at startup */
export function trimLogs(now = Date.now()) {
  for(const [path, days] of [[usagePath(), 90], [turnsPath(), 90], [critiquesPath(), 90], [quotaLogPath(), 180], [eventsPath(), 30]]) {
    const text = loadFile(path);
    if(!text) continue;
    const since = now - days * 86400e3;
    const lines = text.split('\n').filter(Boolean);
    const keep = lines.filter(l => {
      try {
        return (JSON.parse(l).at ?? 0) >= since;
      } catch(e) {
        return false;
      }
    });
    if(keep.length !== lines.length) writeConfigFile(path, keep.length ? `${keep.join('\n')}\n` : '');
  }
}

/** writes what waits for a timer: ratings, the quota snapshot, the cooldowns (exit, /restart, SIGTERM) */
export function flushState() {
  const { ratings } = runtime;
  try {
    ratings?.flush();
    flushPersist();
    saveCooldowns();
  } catch(e) {}
}

/* a request goes into usage.jsonl whichever way it went: through the gateway (its origin), or straight to a provider
   (cerebras, gemini, a local ollama: the endpoint of the client as origin, the provider name as platform), so /usage history
   and the spend of a session on a direct provider can be read back */
export function logUsage(client, session, meta, label) {
  const { gatewayRef, usageProvider } = runtime;
  if(!session) return;
  if(runtime.boundedPrompt?.id) meta = { ...meta, promptId: runtime.boundedPrompt.id };
  if(gatewayRef?.enabled) return void appendUsage(gatewayRef.origin, session, meta, label);

  const origin = client.baseUrl ?? (client.host ? `ollama://${client.host}:${client.port}` : usageProvider);
  appendUsage(origin, session, meta.platform ? meta : { ...meta, platform: usageProvider }, label);
}

/** a turn row goes to turns.jsonl with the same origin as the usage rows of the session */
export function logTurn(client, session, row) {
  const { gatewayRef, usageProvider } = runtime;
  if(!session) return;
  appendTurn(gatewayRef?.enabled ? gatewayRef.origin : client.baseUrl ?? (client.host ? `ollama://${client.host}:${client.port}` : usageProvider), session, row);
}

/* the session's metadata and settings (state.json): written whenever one of them changed, after every turn and every command */
export function persistState() {
  const { agent, cacheKey, envNames, opts, realRoot, startRoot, tui } = runtime;
  const now = Date.now();
  const skipped = [];
  for(const [name, info] of skippedModels) if(info.until > now) skipped.push({ name, until: info.until, reason: info.reason });

  const first = agent.messages.find(m => m.role === "user" && typeof m.content === "string" && !m.content.startsWith("(automatic project scan"));
  const patch = {
    name: opts.name,
    provider: opts.label ?? opts.provider,
    model: opts.model,
    root: realRoot(opts.root),
    startRoot,
    roots: agent.rootsList,
    messages: agent.messages.length,
    settings: pickSettings(opts, { verbose: ui.verbose, paneFrac: tui ? Math.round(tui.paneFrac * 1000) / 1000 : opts.paneFrac }),
    skippedModels: skipped,
  };
  const task = savedTask();
  if(task !== undefined) patch.task = task;
  if(first) patch.title = first.content.replace(/\s+/g, " ").trim().slice(0, 60);

  /* the environment the run uses: the values go to env.json (0600), state.json only has the names */
  const vars = captureEnv(envNames);
  patch.env = Object.keys(vars);
  const envNow = JSON.stringify(vars);
  if(envNow !== agent.envSig) {
    agent.envSig = envNow;
    if(patch.env.length) writeEnvRecord(cacheKey, vars);
  }

  const sig = JSON.stringify(patch);
  if(sig === agent.stateSig) return;
  agent.stateSig = sig;
  saveSessionState(cacheKey, patch);
}
