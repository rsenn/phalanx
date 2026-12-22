/**
 * turn-record: the ground truth of one tool loop (a user turn or a sub-agent run), for fitting the rating and the limits
 * (doc/ARCHITECTURE.md "Turn outcomes").
 *
 * ```js
 * const facts = createTurnFacts();            // runToolLoop fills it while it runs
 * const row = turnRow({ facts, messages, from, records, opts, result, error, startAt, writes, request, profile, build });
 * appendTurn(origin, session, row);            // lib/session/persist.js
 * ```
 *
 *   object    facts     what only the loop knows: stopText, nudges, jobNudges, gate, yielded, extended, grace, roundKinds, editRounds
 *   object[]  messages  the conversation; from is the index where this loop started, so the tool traffic is read from it
 *   object[]  records   the usage records (UsageStats) of this loop's requests
 *   string    result    what the loop returned (text), or the thrown error in `error`
 *
 *   returns  a plain JSON row, see the table in ARCHITECTURE.md; nothing in it is a secret, `task` is the first 200
 *            characters of the request (to group similar tasks)
 *
 * Everything that can be read from the messages and the usage records is read there, so the loop itself only sets a few
 * facts at the points where it decides something.
 */
import { isFailure } from './loop-control.js';
import { gatewayFault } from '../failover/gateway-errors.js';
import { WRITE_TOOLS } from './modes.js';

export const createTurnFacts = () => ({ stopText: null, nudges: 0, jobNudges: 0, gate: null, yielded: false, extended: 0, grace: 0, roundKinds: [], editRounds: 0, maxRounds: 0 });

/** why the loop ended: one word */
export function stopOf({ facts, result, error }) {
  if(error) return error.stopped || /interrupt/i.test(String(error.message)) ? 'interrupted' : 'error';

  const text = String(result ?? '');
  if(/^STOP GATE TRIGGERED/.test(text)) return 'gate';
  if(/^token budget reached/.test(text)) return 'budget';
  if(/^request reserve reached/.test(text)) return 'reserve';
  if(facts.yielded) return 'yield';
  const s = String(facts.stopText ?? '');
  if(/^stopped: no change after/.test(text) || /^stopped: no change after/.test(s)) return 'no-change';
  if(/the same calls repeated/.test(s)) return 'repeat';
  if(/no new information for/.test(s)) return 'stale';
  if(/loop waste/.test(s)) return 'waste';
  if(/round limit/.test(s)) return 'round-limit';

  return 'ok';
}

const firstLine = e => String(e?.message ?? e ?? '').split('\n')[0].slice(0, 200);
const exitOf = text => {
  const m = /^\(exit (\d+)/.exec(String(text ?? ''));
  return m ? +m[1] : null;
};

/* the gateway fault that ended a failed turn: the error of the turn, else of the last request; null for a model error */
const infraOf = (stop, error, records) => {
  if(stop !== 'error' && stop !== 'interrupted') return null;
  const last = records.at(-1);
  return gatewayFault({ error: firstLine(error), ttfbMs: last?.ttfbMs, usage: last?.usage }) ?? gatewayFault({ error: last?.error, ttfbMs: last?.ttfbMs, usage: last?.usage });
};

export function turnRow({ facts, messages = [], from = 0, records = [], opts = {}, result, error, startAt, endAt = Date.now(), writes = 0, request = '', profile = null, build, change = false, sinceLastMs, promptId }) {
  const mine = messages.slice(from);
  const stop = stopOf({ facts, result, error });
  const infra = infraOf(stop, error, records);
  const tools = {};
  const seq = [];
  let calls = 0, failed = 0, editCalls = 0, editFailed = 0, runs = 0, runFailed = 0, lastExit = null, spawned = 0;
  let firstEditRound = null, firstRunRound = null, lastEditAt = -1, lastGoodRunAt = -1;
  let rounds = 0;
  let last = null;

  mine.forEach((m, i) => {
    if(m.role === 'assistant') {
      last = m;
      if(m.toolCalls?.length) {
        rounds++;
        if(seq.length < 60) seq.push(m.toolCalls.map(t => t.name).join(','));
      }
    } else if(m.role === 'tool') {
      const name = m.name ?? '?';
      const bad = isFailure(m.content);
      calls++;
      tools[name] = (tools[name] ?? 0) + 1;
      if(bad) failed++;
      if(name === 'spawn_agent') spawned++;
      if(WRITE_TOOLS.has(name) || name === 'for_each' || name === 'shell_splice') {
        editCalls++;
        if(bad || /^error/.test(String(m.content ?? ''))) editFailed++;
        else {
          firstEditRound ??= rounds;
          lastEditAt = i;
        }
      }
      if(name === 'run_command') {
        runs++;
        firstRunRound ??= rounds;
        const code = exitOf(m.content);
        lastExit = code;
        if(code !== null && code !== 0) runFailed++;
        if(code === 0) lastGoodRunAt = i;
      }
    }
  });

  const sum = (f) => records.reduce((n, r) => n + (f(r) ?? 0), 0);
  const models = [...new Set(records.map(r => r.routedVia ?? r.model ?? r.requested).filter(Boolean))];
  /* the final reply: the last assistant message when it was plain text, else what the loop returned */
  const reply = String(last && !last.toolCalls?.length ? last.content ?? '' : typeof result === 'string' ? result : '');

  return {
    v: 1,
    at: endAt,
    startAt,
    ms: endAt - startAt,
    ...(opts.agentId ? { agent: opts.agentId } : {}),
    ...(promptId ? { promptId } : {}),
    build,
    requested: opts.model,
    models,
    family: profile?.family,
    mode: opts.mode,
    ...(opts.direct ? { direct: true } : {}),
    task: String(request ?? '').slice(0, 200),
    taskChars: String(request ?? '').length,
    change,
    ...(sinceLastMs != null ? { sinceLastMs } : {}),
    rounds,
    requests: records.length,
    retries: records.filter(r => r.attempt > 0).length,
    failedRequests: records.filter(r => r.error).length,
    fallbacks: sum(r => r.fallbacks),
    tokens: { prompt: sum(r => r.usage?.prompt), completion: sum(r => r.usage?.completion), reasoning: sum(r => r.usage?.reasoning), cached: sum(r => r.usage?.cached) },
    peakPrompt: Math.max(0, ...records.map(r => r.usage?.prompt ?? 0)),
    requestMs: sum(r => r.ms),
    ttfbMs: records[0]?.ttfbMs,
    calls,
    failed,
    tools,
    seq,
    edits: writes,
    editCalls,
    editFailed,
    editRounds: facts.editRounds,
    firstEditRound,
    runs,
    firstRunRound,
    runFailed,
    lastExit,
    verified: lastEditAt >= 0 && lastGoodRunAt > lastEditAt,
    spawned,
    roundKinds: facts.roundKinds.slice(0, 60),
    nudges: facts.nudges,
    jobNudges: facts.jobNudges,
    ...(facts.gate ? { gate: facts.gate } : {}),
    extended: facts.extended,
    grace: facts.grace,
    maxRounds: facts.maxRounds,
    stop,
    ...(error ? { error: firstLine(error) } : {}),
    ...(infra ? { infra } : {}),
    replyChars: reply.length,
    endedInProse: !!last && !last.toolCalls?.length,
    codeBlocks: (reply.match(/```/g) ?? []).length >> 1,
    ...(opts.limits && Object.keys(opts.limits).length ? { limits: opts.limits } : {}),
    ...(opts.bounded !== undefined ? { bounded: opts.bounded } : {}),
  };
}
