/**
 * turn-record: the ground truth of one tool loop (a user turn or a sub-agent run), for fitting the rating and the limits
 * (doc/17_ARCHITECTURE.md "Turn outcomes").
 *
 * ```js
 * const facts = createTurnFacts();            // runToolLoop fills it while it runs
 * const row = turnRow({ facts, messages, from, records, opts, result, error, startAt, writes, request, profile, build });
 * appendTurn(origin, session, row);            // lib/session/persist.js
 * ```
 *
 *   object    facts     what only the loop knows: stopText, nudges, jobNudges, gate, yielded, extended, grace, roundKinds, editRounds,
 *                       and taskId, abort, check (lib/agent/check-state.js snapshot), shellEdits, guards
 *   object[]  messages  the conversation; from is the index where this loop started, so the tool traffic is read from it
 *   object[]  records   the usage records (UsageStats) of this loop's requests
 *   string    result    what the loop returned (text), or the thrown error in `error`
 *
 *   returns  a plain JSON row, see the table in 17_ARCHITECTURE.md; nothing in it is a secret, `task` is the first 200
 *            characters of the request (to group similar tasks)
 *
 * Everything that can be read from the messages and the usage records is read there, so the loop itself only sets a few
 * facts at the points where it decides something.
 */
import { isFailure } from './loop-control.js';
import { gatewayFault } from '../failover/gateway-errors.js';
import { WRITE_TOOLS } from './modes.js';
import { isAssistant, isToolResult, hasToolCalls, toolCallsOf } from '../data/message.js';

/* where each guard fired first: the last message at that time, so that turnRow
 * can tell whether an edit followed (facts.guards -> facts.guardAt).
 */
export function markGuards(facts, messages) {
  for(const name of Object.keys(facts.guards)) {
    facts.guardAt[name] ??= messages.at(-1);
  }
}

export const createTurnFacts = () => ({ guardAt: {}, stopText: null, nudges: 0, jobNudges: 0, gate: null, yielded: false, extended: 0, grace: 0, roundKinds: [], editRounds: 0, maxRounds: 0, guards: {} });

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
  if(/the model returned no text/.test(s)) return 'empty';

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
  const toolAt = [];
  const editAt = new Set();
  let rounds = 0;
  let last = null;

  mine.forEach((m, i) => {
    if(isAssistant(m)) {
      last = m;
      if(hasToolCalls(m)) {
        rounds++;
        if(seq.length < 60) seq.push(toolCallsOf(m).map(t => t.name).join(','));
      }
    } else if(isToolResult(m)) {
      const name = m.name ?? '?';
      const bad = isFailure(m.content);
      calls++;
      toolAt.push(i);
      tools[name] = (tools[name] ?? 0) + 1;
      if(bad) failed++;
      if(name === 'spawn_agent') spawned++;
      if(WRITE_TOOLS.has(name) || name === 'for_each' || name === 'shell_splice') {
        editCalls++;
        if(bad || /^error/.test(String(m.content ?? ''))) editFailed++;
        else {
          firstEditRound ??= rounds;
          lastEditAt = i;
          editAt.add(i);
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

  /* 1: an edit succeeded within the 6 tool calls after the guard fired; a guard
     that was not marked fired when the loop ended, one whose message is gone
     (compacted) is left out */
  const guardEdit = {};

  for(const name of Object.keys(facts.guards ?? {})) {
    const marked = facts.guardAt?.[name];
    const at = marked ? mine.indexOf(marked) : mine.length;

    if(at >= 0) guardEdit[name] = toolAt.filter(i => i > at).slice(0, 6).some(i => editAt.has(i)) ? 1 : 0;
  }

  const sum = (f) => records.reduce((n, r) => n + (f(r) ?? 0), 0);
  const models = [...new Set(records.map(r => r.routedVia ?? r.model ?? r.requested).filter(Boolean))];
  /* the final reply: the last assistant message when it was plain text, else what the loop returned */
  const reply = String(last && !hasToolCalls(last) ? last.content ?? '' : typeof result === 'string' ? result : '');

  return {
    v: 1,
    ...(facts.item ? { item: true } : {}),
    ...(facts.taskId ? { taskId: facts.taskId } : {}),
    /* who cancelled it, also when the client reported the cancel as another error */
    ...(facts.abort || stop === 'interrupted' ? { abort: facts.abort || 'harness' } : {}),
    ...(facts.check ? { check: { state: facts.check.state, cmd: facts.check.cmd, exit: facts.check.exit }, shellEdits: facts.shellEdits ?? 0, files: facts.check.files.slice(0, 20) } : {}),
    ...(Object.keys(facts.guards ?? {}).length ? { guards: facts.guards, guardEdit } : {}),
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
    endedInProse: !!last && !hasToolCalls(last),
    codeBlocks: (reply.match(/```/g) ?? []).length >> 1,
    ...(opts.limits && Object.keys(opts.limits).length ? { limits: opts.limits } : {}),
    ...(opts.bounded !== undefined ? { bounded: opts.bounded } : {}),
  };
}

const CARD_STATE = { passed: '✔ checked', failed: '✖ check failed', masked: '? check unclear', unchecked: '○ not checked' };
const short = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/**
 * the end-of-task card of a turn row, '' when the turn changed and checked nothing
 *
 *   turnCard(row)  // '✔ checked · 2 files: a.js, b.js · make (exit 0) · 7 requests · 41k tok · m'
 */
export function turnCard(row) {
  const { check, files = [] } = row;

  if(!check || (!row.edits && !row.shellEdits && !row.runs)) return '';
  if(check.state === 'none') return '';

  const tokens = (row.tokens?.prompt ?? 0) + (row.tokens?.completion ?? 0);
  const names = files.slice(0, 4).map(f => f.slice(f.lastIndexOf('/') + 1));

  return [
    CARD_STATE[check.state],
    `${files.length} file${files.length === 1 ? '' : 's'}: ${names.join(', ')}${files.length > names.length ? ', …' : ''}`,
    check.cmd && check.state !== 'unchecked' ? `${check.cmd.split('\n')[0].slice(0, 60)} (exit ${check.exit})` : '',
    `${row.requests} request${row.requests === 1 ? '' : 's'}`,
    tokens ? `${short(tokens)} tok` : '',
    row.failed ? `${row.failed} failed call${row.failed === 1 ? '' : 's'}` : '',
    row.models?.at(-1) ?? row.requested ?? '',
  ].filter(Boolean).join(' · ');
}
