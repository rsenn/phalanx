/**
 * Handoff for a model failover (see lib/failover/failover.js): the model that takes
 * over has no chat state, and replaying the whole conversation to it would
 * burn the (free) quota of the next site just as fast. So the conversation
 * is compacted first:
 *
 *   - the base messages (system prompt, project scan) stay as they are
 *   - the last `keepTurns` user turns are kept as they were, except that big
 *     tool results are clipped
 *   - everything older is replaced by one summary, written by a small local
 *     ollama model - never by the site that just ran out of quota
 *
 * If that model cannot be reached, a plain digest (what the user asked, which
 * files were read or changed) stands in for the summary: nothing is silently
 * dropped.
 */

import { stat } from 'quickjs:os';
import { summaryTarget, summaryClient } from './summary-model.js';
import { OllamaClient, ollamaModels } from '../clients/ollama-client.js';
import { copyText } from '../attach/clipboard.js';
import { fmtNum } from '../session/usage-stats.js';
import { note, waveNote } from '../look.js';
import { piped, red } from '../ansi.js';
import { runToolLoop } from '../agent/tool-loop.js';
import { stepLog } from '../tui/session-ui.js';
import { workRecord } from '../session/report.js';
import { sessionReport } from '../session/session-report.js';
import { runtime } from '../session/runtime.js';
import { askUser, forEach } from '../agent/approvals.js';
import { estimateTokens, totalChars } from '../agent/state.js';
import { parseCount } from '../count-arg.js';
import { askForText, describeEmpty } from '../clients/empty-reply.js';
import { assistantMessage, isAssistant, isSystem, isToolResult, isUser, systemMessage, userMessage, toolCallsOf, toolCallIdOf } from '../data/message.js';
import { baseOf } from '../data/conversation.js';

export const HANDOFF_MODEL = 'qwen3:4b-instruct';
/* /handoff's notes are many calls; this one is faster and invents less */
export const KNOWLEDGE_MODEL = 'lfm3:latest';

/* the local model that takes /handoff's notes.
 *
 *   string    chosen     /handoff-model's name, if one is set; it wins
 *   string[]  installed  `ollama list` names, asked for when left out
 *
 *   returns  chosen, else KNOWLEDGE_MODEL if installed, else HANDOFF_MODEL
 */
export function knowledgeModel(chosen, installed) {
  if(chosen) return chosen;

  return (installed ?? ollamaModels())?.includes(KNOWLEDGE_MODEL) ? KNOWLEDGE_MODEL : HANDOFF_MODEL;
}

/* why `name` cannot write summaries, '' when it can or ollama did not say */
export function modelFault(name, installed = ollamaModels()) {
  if(!installed || installed.some(m => m === name || m === `${name}:latest`)) return '';

  return `"${name}" is not installed in ollama (ollama list): ${installed.join(', ') || 'none'}`;
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}\n... (${s.length - n} more characters cut)` : s);

/** older turns / the last `keepTurns` user turns (a turn = a user message and everything up to the next) */
export function splitTurns(rest, keepTurns) {
  const users = [];
  rest.forEach((m, i) => isUser(m) && users.push(i));
  if(keepTurns <= 0) return { head: rest, tail: [] };
  if(users.length <= keepTurns) return { head: [], tail: rest };

  const at = users[users.length - keepTurns];
  return { head: rest.slice(0, at), tail: rest.slice(at) };
}

/** a copy of the messages with tool results clipped to `toolChars` */
export function clipToolResults(msgs, toolChars) {
  return msgs.map(m => (isToolResult(m) && typeof m.content === 'string' && m.content.length > toolChars ? { ...m, content: clip(m.content, toolChars) } : m));
}

/** cut a single oversized turn at a tool-result boundary: trim trailing tool results until it
 *  fits `budgetChars`, but never below one assistant+tool pair. Returns a new array. */
export function cutAtToolBoundary(msgs, budgetChars) {
  const out = msgs.slice();
  if(totalChars(out) <= budgetChars) return out;
  let assistant = out.filter(m => isAssistant(m)).length;
  let tool = out.filter(m => isToolResult(m)).length;
  while(out.length && totalChars(out) > budgetChars) {
    const last = out[out.length - 1];
    if(isToolResult(last)) {
      if(assistant >= 1 && tool > 1) { out.pop(); tool--; continue; }
      break; /* keep the last assistant+tool pair */
    }
    break; /* do not drop user/assistant mid-turn */
  }
  return out;
}
/** the transcript as plain text, for the summarizer */
export function renderTranscript(msgs, toolChars = 400) {
  return msgs
    .map(m => {
      if(isToolResult(m)) return `TOOL ${m.name ?? ''} RESULT: ${clip(String(m.content ?? ''), toolChars)}`;
      const calls = toolCallsOf(m).map(tc => `\n  [called ${tc.name} ${clip(JSON.stringify(tc.args ?? {}), 200)}]`).join('');
      return `${m.role.toUpperCase()}: ${clip(String(m.content ?? ''), 1500)}${calls}`;
    })
    .join('\n');
}

/** no model needed: what was asked and which files were touched */
export function digest(msgs) {
  const asked = msgs.filter(m => isUser(m)).map(m => `- ${clip(String(m.content ?? '').replace(/\s+/g, ' '), 200)}`);
  const files = new Set();
  for(const m of msgs) for(const tc of toolCallsOf(m)) if(tc.args?.path) files.add(`${tc.name} ${tc.args.path}`);

  return `The user asked, in order:\n${asked.join('\n')}${files.size ? `\nFiles touched: ${[...files].join(', ')}` : ''}`;
}

/* characters of transcript one summarizer call gets (its context is 8192 tokens), and how many
   chunks of a long transcript are summarized (the newest ones; older turns are then only named) */
const CHUNK_CHARS = 12000;
const MAX_CHUNKS = 10;

const SUMMARY_PROMPT = (text, focus) =>
  `${focus ? `The user wants this kept above all, copied exactly and listed first under FACTS or GOAL: ${focus}\n` : ''}Summarize this transcript for a successor in at most 200 words of plain text, under exactly these headings:\nFACTS: everything the user told us that must be remembered - names, code words, preferences, paths, decisions - copied exactly, even if it is not a task.\nGOAL: what the user wants overall.\nDONE: only changes that a tool result in the transcript shows were actually made (file and what changed).\nREAD ONLY: files that were only read.\nNOT DONE YET: everything the user asked for that no tool result shows as done, and any open question.\nNever say something was done unless a tool result confirms it; an intention or a plan is NOT DONE YET. Keep exact file names, function names and error messages.\n\n${text}`;

const HEADINGS = ['FACTS', 'GOAL', 'DONE', 'READ ONLY', 'NOT DONE YET'];

/* the summary out of a small model's reply: its last block that has all the
 * headings, without what it wrote before and after. A reply with no such block
 * is kept as it is, or dropped (null) when it reads as the model's drafting. */
export function cleanSummary(reply) {
  const text = String(reply ?? '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
  const at = heading => new RegExp(`^[ \\t*#]*${heading}\\b[*]*:`, 'm');
  const starts = [...text.matchAll(/^[ \t*#]*FACTS\b[*]*:/gm)].map(m => m.index).reverse();

  for(const start of starts) {
    const block = text.slice(start);
    if(!HEADINGS.every(h => at(h).test(block))) continue;

    /* the last section ends at a blank line that no list line follows */
    const head = at('NOT DONE YET').exec(block);
    /* from the section's first text on: a blank line may follow the heading */
    const body = head.index + head[0].length + /^[\s*]*/.exec(block.slice(head.index + head[0].length))[0].length;
    const end = /\n[ \t]*\n(?![ \t]*([-*]|\d+\.) )/.exec(block.slice(body));
    return block.slice(0, end ? body + end.index : block.length).trim();
  }

  return /\b(we need to|we must|let'?s (craft|count|write)|word count)\b/i.test(text) ? null : text || null;
}

/* the files write_file, edit_file and insert_above results show as written,
 * whatever the summary claims; one that is gone by now says so */
export function writtenFiles(msgs, root = '.') {
  const results = new Map(msgs.filter(m => isToolResult(m)).map(m => [toolCallIdOf(m), String(m.content ?? '')]));
  const calls = msgs.flatMap(m => toolCallsOf(m)).filter(tc => /^(write_file|edit_file|insert_above|replace_declaration)$/.test(tc.name) && tc.args?.path);
  const paths = [...new Set(calls.filter(tc => results.has(tc.id) && !/^(error|\(declined|\(skipped)/i.test(results.get(tc.id))).map(tc => tc.args.path))];

  return paths.map(p => (stat(p.startsWith('/') ? p : `${root}/${p}`)[0] ? p : `${p} (no longer on disk)`));
}

/**
 * @returns {Promise<string|null>} the summary, or null if the local model could not write it
 *
 * A transcript longer than one call takes is summarized in chunks, and the
 * chunk summaries are summarized together (up to three passes), so the
 * start of a long session is not lost the way cutting the transcript to its
 * last characters lost it.
 */
const summarySystem = skillNames =>
  'You compress coding-session transcripts for a successor assistant that has not seen them. Reply with the summary only.'
  + (skillNames?.length ? ' ' + skillNames.map(n => `The next assistant must follow this skill: ${n}.`).join(' ') : '');

/* reply cap of one summary or extraction call */
const SUMMARY_TOKENS = 2048;

/**
 * @param {object} [client]  an optional gateway summarizer with chat({ system, messages }); when set the summary is written by it instead of local Ollama
 * @param {string[]} [skillNames]  names of pinned skills the successor must follow; appended to the summarizer's system message by name only
 */
export async function summarize(head, { model = HANDOFF_MODEL, host = 'localhost', port = 11434, focus, client, skillNames, onNote = line => console.log(line) } = {}) {
  const local = client ? null : new OllamaClient({ host, port, model, think: false, numCtx: 8192, temperature: 0.2, timeoutSecs: 180 });
  const system = summarySystem(skillNames);

  const once = async text => {
    let content;
    if(client) {
      const r = await client.chat({ system, model, messages: [userMessage(SUMMARY_PROMPT(text, focus))] });
      content = typeof r === 'string' ? r : (r?.content ?? r?.text);
      if(!content?.trim()) onNote(`handoff: ${describeEmpty(typeof r === 'string' ? {} : r)}`);
    } else {
      const messages = [systemMessage(system), userMessage(SUMMARY_PROMPT(text, focus))];
      /* capped: an uncapped reply that fills the window throws instead of being asked again */
      try {
        content = (await askForText(m => local.chat(m, { numPredict: SUMMARY_TOKENS }), messages, { prefill: true, onNote: line => onNote(`handoff: ${line}`) })).content;
      } catch(e) {
        if(e.name !== 'EmptyReplyError') throw e;
        onNote(`handoff: ${e.message}`);
        return null; /* this part is marked as not summarized, the others are kept */
      }
    }
    return cleanSummary(content);
  };

  try {
    let text = renderTranscript(head);

    for(let pass = 0; text.length > CHUNK_CHARS && pass < 3; pass++) {
      const parts = [];
      for(let i = 0; i < text.length; i += CHUNK_CHARS) parts.push(text.slice(i, i + CHUNK_CHARS));

      const cut = Math.max(0, parts.length - MAX_CHUNKS);
      const sums = [];
      let lost = 0;
      for(const [i, part] of parts.slice(cut).entries()) {
        const sum = (await once(part)) ?? (await once(part));
        if(!sum) lost++;
        sums.push(sum ?? `(part ${i + 1} could not be summarized)`);
      }
      if(lost === sums.length) return null;

      text = (cut ? `(${cut} older chunks of the transcript are not summarized)\n\n` : '') + sums.map((x, i) => `PART ${i + 1}:\n${x}`).join('\n\n');
    }

    return await once(text);
  } catch(e) {
    onNote(`handoff: ${String(e?.message ?? e).split('\n')[0]}`);
    return null;
  } finally {
    if(local) local.destroy();
  }
}

/**
 * @param {object[]} messages  the whole conversation
 * @param {number} base        how many leading messages are base (system prompt, project scan) and stay untouched
 * @param {object} o
 * @param {number} [o.keepTurns=3]
 * @param {number} [o.toolChars=600]
 * @param {string} [o.model]    summarizer
 * @param {string} [o.host]
 * @param {number} [o.port]
 * @param {'failover'|'compact'|'handoff'} [o.reason]  what the note tells the model about why older turns are gone
 * @param {string} [o.focus]  what the user wants kept in the summary (/handoff TEXT)
 * @param {string} [o.instructions]  the user's words for the next model, appended to the note verbatim (/handoff TEXT)
 * @param {boolean} [o.clipAlone=true]  when no older turn exists to summarize, still clip the kept turns' tool results; false returns null then
 * @param {object} [o.client]  an optional gateway summarizer client (chat({ system, messages })); when set, skills are pinned and this client writes the summary
 * @returns {Promise<{messages: object[], cut: number, kept: number, by: string}|null>} null if there is nothing to compact
 */
export async function buildHandoff(messages, base, { keepTurns = 3, toolChars = 600, model = HANDOFF_MODEL, host, port, reason = 'failover', focus, instructions, clipAlone = true, client } = {}) {
  const rest = messages.slice(base);
  const { head, tail } = splitTurns(rest, keepTurns);
  if(!head.length && !clipAlone) return null;

  const clipped = clipToolResults(tail, toolChars);

  if(!head.length && clipped.every((m, i) => m === tail[i])) return null;

  let note = [];
  let by = 'none';

  if(head.length) {
    const skillNames = [...new Set(head.flatMap(m =>
      toolCallsOf(m).filter(tc => tc?.name === 'load_skill').map(tc => tc?.args?.name)))].filter(Boolean);
    const summary = await summarize(head, { model, host, port, focus, client, skillNames });
    by = summary ? model : 'digest';
    const written = writtenFiles(head, runtime.opts?.root);
    note = [
      userMessage(`${reason === 'compact' ? '[compacted] The conversation outgrew the context window, so older turns were replaced by this summary of them' : reason === 'handoff' ? '[handoff] The user ended the conversation so far to continue with a fresh context, and you take over. Everything before was replaced by this summary of it' : '[handoff] The model that was answering reached its limit, so you take over. Older turns were cut; this is the summary of them'} (${summary ? 'written by a local model' : 'a plain digest'}):\n\n${summary ?? digest(head)}${summary && written.length ? `\n\nHarness record, written by write_file, edit_file or insert_above (not by shell commands): ${written.join(', ')}` : ''}${instructions ? `\n\nInstructions from the user for you, the next model:\n${instructions}` : ''}`),
      assistantMessage('Understood - I will continue from that summary.'),
    ];
  }

  return { messages: [...messages.slice(0, base), ...note, ...clipped], cut: head.length, kept: tail.length, by };
}

/* ------------------------------------------------------------------------------------------------
   Knowledge handoff (/handoff): a document for an assistant that has seen neither the conversation
   nor the files, e.g. a web chat. buildHandoff() above keeps a conversation going inside a small
   window and so writes a short *history* (what was asked, which files were read); this one keeps
   what was *learned*: the previous model's own analysis verbatim, and notes extracted from every
   file or command result that was read, guided by what the user wants kept.
   ------------------------------------------------------------------------------------------------ */

const EXTRACT_CHUNK = 9000;
const EXTRACT_MAX_CHUNKS = 7;

const hardCut = (text, chars) => {
  if(text.length <= chars) return text;
  const at = text.lastIndexOf('\n', chars);
  return `${text.slice(0, at > chars * 0.6 ? at : chars).trimEnd()}\n...`;
};

/* the lines a read_file result holds: "(lines 1-40 of 90)\n..." is a slice, text without a
   note is the whole file, anything else (ranges, errors, transcript tail) is not comparable */
function readSpan(content) {
  const slice = /^(?:\[Note: [^\]]*\]\n)?\(lines (\d+)-(\d+) of (\d+)[);]/.exec(content);
  if(slice) return { a: +slice[1], b: +slice[2], of: +slice[3] };

  return /^[(\[]|^Error\b|\n\.\.\. \(truncated at /.test(content) ? null : { a: 1, b: Infinity };
}

/* the read_file results that a later read of the same file covers.
 *
 * a slice covers another only while the file kept its length: after an edit the same numbers are
 * other lines
 *
 *   Array  results  tool result messages, in conversation order
 *   Map    calls    tool call id -> call, as it was when each result came
 *
 *   returns  Set of the results to leave out
 */
export function supersededReads(results, callOf) {
  const later = new Map(); /* path -> spans of the reads after this one */
  const out = new Set();

  for(const m of [...results].reverse()) {
    const tc = callOf(m);
    const span = tc?.name === 'read_file' ? readSpan(m.content) : null;
    if(!span) continue;

    const path = tc.args?.path;
    const spans = later.get(path) ?? [];
    if(spans.some(s => s.b === Infinity || (s.of === span.of && s.a <= span.a && span.b <= s.b))) out.add(m);
    else later.set(path, [...spans, span]);
  }

  return out;
}

/** one local-model call that must not fail the whole handoff: null when it does, said by onNote */
async function ask(client, system, user, onNote = line => console.log(line)) {
  try {
    const messages = [systemMessage(system), userMessage(user)];
    const res = await askForText(m => client.chat(m, { numPredict: SUMMARY_TOKENS }), messages, { prefill: client.prefills, onNote: line => onNote(`handoff: ${line}`) });
    return res.content?.trim() || null;
  } catch(e) {
    onNote(`handoff: ${String(e?.message ?? e).split('\n')[0]}`);
    return null;
  }
}

const EXTRACT_SYSTEM = 'You extract facts from source material for a successor assistant that cannot see it. Reply with plain bullet notes only, no preface, no prose. Reply exactly NONE if nothing in the text matters for the stated need.';

/** the notes of one tool result: every chunk is mined for what `focus` asks, the notes are then cut to `chars` */
async function extractNotes(client, label, text, focus, chars, signal) {
  const chunks = [];
  for(let i = 0; i < text.length && chunks.length < EXTRACT_MAX_CHUNKS; i += EXTRACT_CHUNK) chunks.push(text.slice(i, i + EXTRACT_CHUNK));

  const each = Math.max(400, Math.round((chars * 1.4) / chunks.length));
  const notes = [];

  for(const [i, chunk] of chunks.entries()) {
    if(signal.stopped) return null;

    const n = await ask(client, EXTRACT_SYSTEM, `Need: ${focus || 'what a successor must know to continue this work'}\n\nFrom this part (${i + 1}/${chunks.length}) of ${label}, list in at most ${each} characters every fact that serves the need: names of algorithms, classes, functions and files; signal flow; parameters, constants and formulas; how they combine. Keep exact names.\n\n${chunk}`);
    if(n && !/^NONE\b/i.test(n)) notes.push(n);
  }

  let out = notes.join('\n');
  if(out.length > chars * 1.3 && !signal.stopped) out = (await ask(client, EXTRACT_SYSTEM, `Need: ${focus || 'what a successor must know'}\n\nShorten these notes to at most ${chars} characters, keeping every name, number and formula and dropping duplicates:\n\n${out}`)) ?? out;

  return hardCut(out, Math.round(chars * 1.3));
}

/**
 * The document: the task, the instructions, what the previous model concluded (verbatim, newest kept
 * first when it is too long) and notes from every file or command result read in the conversation.
 *
 * @param {object[]} messages
 * @param {number} base  leading base messages (system prompt, project scan) that are left out
 * @param {object} o
 * @param {string} [o.focus]         what to keep, the user's words
 * @param {string} [o.instructions]  for the next model, verbatim
 * @param {number} [o.size=24000]    characters of document, about
 * @param {string} [o.model]         the local extractor
 * @param {(line: string) => void} [o.onProgress]
 * @param {Function} [o.onStep]  {type:'begin',text,weight} / {type:'end'} around each result's model calls; replaces onProgress for those lines
 * @param {(stop: () => void) => void} [o.register]  gets a function that stops the work
 * @returns {Promise<{doc: string, sources: number, noted: number, cancelled: boolean}|null>} null if there is nothing in the conversation
 */
export async function buildKnowledge(messages, base, { focus, instructions, size = 24000, model = HANDOFF_MODEL, host, port, record = '', client: given, onProgress = () => {}, onStep = null, register = () => {} } = {}) {
  const rest = messages.slice(base);
  if(!rest.length) return null;

  const signal = { stopped: false };
  const client = given ?? new OllamaClient({ host, port, model, think: false, numCtx: 8192, temperature: 0.2, timeoutSecs: 240 });
  register(() => {
    signal.stopped = true;
    client.abort?.();
  });

  try {
    /* call ids repeat between rounds: each result takes the latest call before it */
    const calls = new Map();
    const callOf = new Map();
    for(const m of rest) {
      for(const tc of toolCallsOf(m)) calls.set(tc.id, tc);
      if(isToolResult(m)) callOf.set(m, calls.get(toolCallIdOf(m)));
    }

    const asked = rest.filter(m => isUser(m) && !/^\((automatic project scan|project brief)|^\[(handoff|compacted)\]/.test(m.content ?? '')).map(m => `- ${hardCut(String(m.content ?? '').replace(/\s+/g, ' '), 500)}`);

    /* the previous model's own analysis: the longest replies carry the findings, the last one the conclusion */
    const replies = rest.filter(m => isAssistant(m) && String(m.content ?? '').trim().length > 300).map(m => m.content.trim());
    let findingsBudget = Math.round(size * 0.45);
    const kept = [];
    for(const r of replies.reverse()) {
      if(findingsBudget <= 300) break;
      const t = hardCut(r, findingsBudget);
      kept.unshift(t);
      findingsBudget -= t.length;
    }

    /* every result worth reading, in conversation order */
    const results = rest.filter(m => isToolResult(m) && typeof m.content === 'string' && m.content.trim().length > 0 && !/^(error\b|grep: .*No such file)/i.test(m.content) && toolCallIdOf(m) !== '!-user');
    const old = supersededReads(results, m => callOf.get(m));
    if(old.size) onProgress(`handoff: ${old.size} earlier read${old.size > 1 ? 's' : ''} skipped, a later read covers ${old.size > 1 ? 'them' : 'it'}`);
    const big = results.filter(m => m.content.length > 500 && !old.has(m));
    const per = Math.max(500, Math.min(4000, Math.round((size * 0.45) / Math.max(1, big.length))));
    const sections = [];
    let noted = 0;

    for(const [i, m] of results.entries()) {
      if(old.has(m)) continue;

      const tc = callOf.get(m);
      const label = tc ? `${tc.name} ${tc.args?.path ?? tc.args?.command ?? tc.args?.pattern ?? ''}`.trim() : m.name ?? 'result';

      if(m.content.length <= 500) {
        sections.push(`### ${label}\n${m.content.trim()}`);
        continue;
      }

      const text = `handoff: summarising old result ${i + 1}/${results.length} (${label}, ${m.content.length} chars)`;
      if(onStep) onStep({ type: 'begin', text, weight: Math.min(m.content.length, EXTRACT_CHUNK * EXTRACT_MAX_CHUNKS) });
      else onProgress(text);
      const n = await extractNotes(client, label, m.content, focus, per, signal).finally(() => onStep?.({ type: 'end' }));
      if(signal.stopped) return { doc: '', sources: results.length, noted, cancelled: true };
      if(n) {
        sections.push(`### ${label} (${m.content.length} chars read)\n${n}`);
        noted++;
      }
    }

    const doc = [
      '# Handoff',
      'This is a handoff from a coding-assistant session. You have not seen the conversation or the files; everything you need is below. The analysis is by the previous model, the notes were extracted from the files it read.',
      instructions ? `## Instructions\n${instructions}` : '',
      record ? `## Record of the work (kept by the harness)\n${record}` : '',
      asked.length ? `## What the user asked, in order\n${asked.join('\n')}` : '',
      kept.length ? `## Findings of the previous model (verbatim)\n${kept.join('\n\n---\n\n')}` : '',
      sections.length ? `## Notes from the files and commands${focus ? ` (focus: ${hardCut(focus.replace(/\s+/g, ' '), 200)})` : ''}\n\n${sections.join('\n\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    return { doc, sources: results.length, noted, cancelled: false };
  } finally {
    if(!given) client.destroy(); /* the caller's own */
  }
}

export let handoffHook = null;

export function setHandoffHook(v) {
  handoffHook = v;
  return v;
}

/* /handoff [local=on] [model=NAME] [size=N] [replace=on] TEXT: a document for another assistant (a web chat, another model): what
   this conversation found, guided by TEXT, which is also given to the reader as its instructions. The model in use
   writes it and may read more files first (tool rounds) when the knowledge is not in the conversation yet; local=on
   has the local summarizer model take notes from the results already read instead (no tool rounds, no gateway use).
   The conversation stays as it is unless replace=on swaps it for the document. */
export async function handoffNow(msgs, argText, { send = false } = {}) {
  const { agent, client, confirmRun, ctxWindowNow, opts, repl, saveSession, saveText } = runtime;
  if(agent.compacting) return void console.log(waveNote("compacting is running, try again in a moment"));

  let text = argText;
  let size = 24000;
  let replace = false;
  let local = false;
  let named = "";
  if(text.startsWith("--")) return void console.log(waveNote("handoff: options are written name=value: local=on, model=NAME, size=N, replace=on"));
  for(;;) {
    const m = /^(?:size=(\d+(?:\.\d+)?[kKmM]?)|(replace|local)=(on|off)|model=(\S+))(?:\s+|$)/.exec(text);
    if(!m) break;
    if(m[1]) size = parseCount(m[1]) || size;
    else if(m[2] === "replace") replace = m[3] === "on";
    else if(m[4]) named = m[4];
    else local = m[3] === "on";
    text = text.slice(m[0].length);
  }
  if(named) {
    const { fault } = summaryTarget(named, opts);
    if(fault) return void console.log(red(`error: ${fault}`));
    local = true; /* the named model writes, not the chat model */
  }

  agent.compacting = true;
  let doc = "";

  try {
    const base = baseOf(msgs, agent);
    const before = totalChars(msgs);
    /* what was done and is open, so the writer need not remember it */
    const record = workRecord(sessionReport({ last: Infinity, messages: msgs.slice(base) }));

    /* the model in use, unless the conversation does not fit its window */
    const window = ctxWindowNow ?? opts.numCtx;
    if(!local && estimateTokens(msgs) > window * 0.85) {
      console.log(waveNote(`the conversation (~${fmtNum(estimateTokens(msgs))} tokens) does not fit ${opts.model}'s window, the local model takes the notes`));
      local = true;
    }

    if(!local) {
      console.log(
        waveNote(
          `handoff: ${opts.model} writes a ${fmtNum(size)}-char document from ${fmtNum(before)} chars of conversation, and may read more files first${text ? ` (keeping: ${text.slice(0, 80)})` : ""} - Esc cancels ...`,
        ),
      );

      const n0 = msgs.length;
      msgs.push({
        role: "user",
        request: "(handoff)" /* what asksForChange() reads: this is not a request to change files, so no nudge to edit */,
        content: `Write a handoff document for another assistant (for example a web chat such as Gemini) that has seen neither this conversation nor the files. It must contain everything that assistant needs to continue the work${text ? `: ${text}` : ""}.\n\nUse what is already in this conversation. If a fact the document needs is not in it yet (a file you have not read, an algorithm you have only seen named), read it first with your tools - take as many tool rounds as you need - and only then write the document. Be concrete and complete: names, signal flow, parameters, constants, formulas, file and function names; no history of who did what. About ${size} characters. Begin the document with the instructions for its reader${text ? ` (${text})` : ""}. Reply with the document only.${record ? `\n\nThe harness's own record of the work (facts; use it for what was done and what is open):\n${record}` : ""}`,
      });

      try {
        doc = String(await runToolLoop(client, msgs, opts, agent.log, confirmRun, askUser, agent.abortRef, forEach)).trim();
      } catch(e) {
        if(/interrupted/i.test(e.message)) return void console.log(waveNote("handoff cancelled"));
        console.log(waveNote(`handoff: ${opts.model} failed (${String(e.message).split("\n")[0].slice(0, 100)}), the local model takes the notes`));
        local = true;
      } finally {
        msgs.length = n0; /* the question, the tool rounds and the document are not part of the conversation */
      }

      if(!local && doc.length < 500) {
        console.log(waveNote(`handoff: ${opts.model} wrote only ${doc.length} chars, the local model takes the notes`));
        local = true;
      }
    }

    if(local) {
      const other = named ? await summaryClient(named, opts) : null;
      const model = other?.model ?? knowledgeModel(opts.handoffModel);
      console.log(waveNote(`handoff: ${model} takes notes from the results in the conversation (${fmtNum(before)} chars) - Esc cancels ...`));

      let cancelled = false;
      let stop = null;
      agent.abortRef.current = () => {
        cancelled = true;
        stop?.();
        return true;
      };

      let r;
      const steps = stepLog("handoff");
      try {
        r = await buildKnowledge(msgs, base, {
          focus: text || undefined,
          instructions: text || undefined,
          size,
          model,
          host: opts.host,
          port: opts.port,
          record,
          client: other?.client ?? undefined,
          onProgress: line => steps.add(line),
          onStep: steps.onStep,
          register: fn => (stop = fn),
        });
      } finally {
        agent.abortRef.current = null;
        steps.close();
        other?.client?.destroy?.();
      }

      if(cancelled || r?.cancelled) return void console.log(waveNote("handoff cancelled"));
      if(!r) return void console.log(waveNote("nothing to hand off"));
      doc = r.doc;
    }

    console.log(waveNote(`handoff: ${fmtNum(before)} -> ${fmtNum(doc.length)} chars${replace ? "" : ", the conversation is unchanged (replace=on swaps it for the document)"}`));

    if(replace) {
      const count = msgs.length;
      msgs.splice(base, msgs.length, userMessage(doc), assistantMessage("Understood - I will continue from that handoff."));
      agent.compactedAt.set(msgs, totalChars(msgs));
      if(msgs === agent.messages) saveSession();
      console.log(waveNote(`conversation replaced: ${count} -> ${msgs.length} messages`));
    }

    /* like /export: the document itself, to paste into another tool or session */
    if(!piped && !send) {
      const k = await repl.choose("Output the handoff document", ["Copy to clipboard", "Save to file", "Both", "Neither"]);
      if(k === 0 || k === 2) copyText(doc, "Handoff");
      if(k === 1 || k === 2) saveText(doc, "handoff", "Handoff");
    }
    return doc;
  } finally {
    agent.compacting = false;
  }
}
