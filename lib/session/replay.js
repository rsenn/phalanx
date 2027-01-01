/**
 * replay: the saved messages of a resumed session as transcript entries, to fill the scrollback.
 *
 * ```js
 * for(const { kind, text } of replayEntries(messages, { max: 200, width: tui.width }))
 *   inKind(kind, () => console.log(text));
 * ```
 *
 *   Array   messages  the session's messages (role, content, toolCalls)
 *   number  max       newest messages shown, older ones are one note (200)
 *   number  width     columns of the transcript (80)
 *   boolean frame     the "earlier in this session" and "now" lines (true)
 *
 *   returns  [{ kind, text, fold? }]: fold { compact(width), box(width) } for a
 *            tool line a click opens; kind 0 always shown, 1 verbose view only (the result panel), 2 outside it (the
 *            one-line result); empty when there is nothing to show
 *
 * A prompt is drawn as typed (`request`), not with the files the harness attached to it. What was never saved (panels, slash command output) is not drawn; a result the context trimmer elided shows
 * its stub, compacted turns show one note.
 */
import { messageClick } from '../tui/open-message.js';
import { relPaths } from '../rel-path.js';
import { panel, replyMark, toolCallLine, toolResult } from '../look.js';
import { renderReply } from '../tui/markdown.js';
import { runtime } from './runtime.js';
import { colorArgs, colorContent } from '../tui/rawcolor.js';
import { toolBox } from '../tui/tool-card.js';
import { lineWindow } from '../tui/line-window.js';
import { assistantMessage, isAssistant, isSystem, isToolResult, isUser, toolResultMessage, toolCallsOf } from '../data/message.js';

const dim = s => `\x1b[2m${s}\x1b[0m`;
const SCAN = '(automatic project scan';
const SYNTHETIC = /^\((ran \/each|automatic project scan)/;
const SUMMARY = /^\[(compacted|handoff)\]/;

/** messages worth drawing: no system prompt, no project scan pair, no "Understood" ack after a summary */
function visible(messages) {
  const out = [];

  for(let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if(isSystem(m)) continue;

    if(isUser(m) && typeof m.content === 'string' && m.content.startsWith(SCAN)) {
      i++; // its "Got it" answer
      continue;
    }

    if(isUser(m) && SUMMARY.test(m.content ?? '')) {
      out.push({ ...m, summary: true });
      i++; // "Understood - I will continue ..."
      continue;
    }

    out.push(m);
  }

  return out;
}

/* `text` marked so that a click opens the message it shows */
const clickable = (m, text) => (runtime.tui?.active ? runtime.tui.clickText(text, messageClick(m.role, m.request ?? m.content)) : text);

/* what a click on a replayed tool line opens: the call and its result */
function replayBox(call) {
  const win = lineWindow();
  const box = width => replayRows(call, width, win);
  box.scroll = d => win.scroll(d);

  return box;
}

function replayRows({ name, args, output }, width, win) {
  const code = name === 'read_file';
  const result = output === undefined ? '(no result saved)' : output ? colorContent(code ? output : relPaths(output), { code }) : '(empty)';

  return toolBox(runtime.tui, `⚙ ${name}`, `${colorArgs(args)}\n${dim('─'.repeat(20))}\n${result}`, width, { win });
}

/** the entries of messages that went through visible() already: no frame, no cap */
function render(shown, width) {
  const entries = [];
  const add = (kind, text, fold) => entries.push(fold ? { kind, text, fold } : { kind, text });
  const calls = new Map();

  for(const m of shown) {
    if(m.summary) {
      add(0, dim('(older turns were summarized here)'));
    } else if(isUser(m)) {
      if(!SYNTHETIC.test(m.content ?? '')) add(0, clickable(m, `\n\x1b[38;2;45;212;191m❯\x1b[0m \x1b[1;97m${m.request ?? m.content}\x1b[0m`) + '\n');
    } else if(isAssistant(m)) {
      if(m.content?.trim()) add(0, clickable(m, `\n${replyMark()}${renderReply(m.content, runtime.tui?.width, { reflow: !!runtime.tui?.active })}`) + '\n');

      for(const tc of m.toolCalls ?? m.tool_calls ?? []) {
        const call = { ...tc };
        calls.set(tc.id, call);
        const line = w => toolCallLine(call.name, call.args, w);
        add(2, line(width), { compact: line, box: replayBox(call) });
      }
    } else if(isToolResult(m)) {
      const output = String(m.content ?? '');
      const user = /^The user ran the shell command: (.*)/.exec(output);

      const call = calls.get(m.toolCallId) ?? (user && m.toolCallId === '!-user' ? { name: 'run_command', args: { command: user[1] } } : { name: m.name ?? 'tool', args: {} });
      call.output = output;
      const fold = compact => ({ compact, box: replayBox(call) });
      const line = w => toolCallLine(call.name, call.args, w);

      if(!calls.has(m.toolCallId)) add(2, line(width), fold(line));

      add(2, toolResult(output), fold(() => toolResult(output)));
      const title = `⎿ ${m.name ?? 'tool'} result · ${output.split('\n').length} lines, ${output.length} chars`,
        text = output ? colorContent(m.name === 'read_file' ? output : relPaths(output), { code: m.name === 'read_file' }) : '(empty)',
        win = lineWindow(),
        box = w => panel(title, win.view(text, 20), w, { type: /^error/.test(output) ? 'error' : 'tool' });
      box.scroll = d => win.scroll(d);
      entries.push({ kind: 1, text: box(width), render: box });
    }
  }

  return entries;
}

const earlier = (all, shown) => dim(`── earlier in this session (${all.length} messages${all.length > shown.length ? `, the last ${shown.length} shown` : ''}) ──`);

export function replayEntries(messages, { max = 200, width = 80, frame = true } = {}) {
  const all = visible(messages ?? []);
  if(!all.length) return [];

  const shown = all.slice(-max);
  const entries = render(shown, width);
  return frame ? [{ kind: 0, text: earlier(all, shown) }, ...entries, { kind: 0, text: dim('── now ──') }] : entries;
}

/** the lines an entry list takes in the view (the verbose-only panels are not counted) */
const linesOf = entries => entries.reduce((n, e) => n + (e.kind === 1 ? 0 : e.text.split('\n').length), 0);

/**
 * replayChunks: the newest turns now, the older ones on demand.
 *
 * ```js
 * const { newest, older } = replayChunks(messages, { width: tui.width, lines: tui.rows });
 * newest;          // entries of the last turns, about `lines` view lines, ending with the "now" rule
 * older(width);    // the next older turns, or null when none are left (the last one starts with the "earlier" rule)
 * ```
 *
 *   Array   messages  the session's messages
 *   number  max       newest messages considered, older ones are left out (200)
 *   number  width     columns of the transcript (80); older() takes its own
 *   number  lines     view lines a chunk should reach at least (24); whole turns, so it can be more
 *
 *   returns  { newest: [{ kind, text }], older: (width) => [{ kind, text }] | null }
 *
 * A chunk is cut before a user message, so a tool call and its result are never split.
 */
export function replayChunks(messages, { max = 200, width = 80, lines = 24 } = {}) {
  const all = visible(messages ?? []);
  if(!all.length) return { newest: [], older: () => null };

  const shown = all.slice(-max);
  const starts = shown.map((m, i) => (isUser(m) || m.summary ? i : -1)).filter(i => i >= 0);
  const segments = [];
  if(!starts.length || starts[0] > 0) starts.unshift(0);
  starts.forEach((a, k) => segments.push(shown.slice(a, starts[k + 1] ?? shown.length)));

  /* whole turns from the end until `lines` lines are reached; the oldest chunk gets the "earlier" rule on top */
  const take = w => {
    if(!segments.length) return null;
    let out = [];

    while(segments.length && linesOf(out) < lines) out = [...render(segments.pop(), w), ...out];
    return segments.length ? out : [{ kind: 0, text: earlier(all, shown) }, ...out];
  };

  return { newest: [...take(width), { kind: 0, text: dim('── now ──') }], older: w => take(w) };
}

/* A clean, plain-text full transcript of the conversation for /export -
   each message with its speaker label and any tool calls alongside, no
   clipping (unlike handoff's renderTranscript, which truncates for a
   context summary). */
export function renderExport(msgs) {
  const out = [];

  for(const m of msgs) {
    const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
    const calls = toolCallsOf(m).map(tc => `  [called ${tc.name} ${JSON.stringify(tc.args ?? {})}]`);
    const label = isUser(m) ? 'You' : isToolResult(m) ? `Tool${m.name ? ` (${m.name})` : ''}` : `${m.role[0].toUpperCase()}${m.role.slice(1)}`;
    out.push(`${label}: ${content}`);
    if(calls.length) out.push(calls.join('\n'));
  }

  return out.join('\n\n');
}

/* the tool calls of the conversation with their results, for a planner that
 * did not see them.
 *
 *   object[]  msgs  the conversation
 *   number    n     the last n calls; 0: all since the last user message
 *   string    as    'text' (`=== NAME ARGS ===` and the output) or 'openai'
 *                   (each assistant call with its result, as messages JSON)
 *
 *   returns  the text, empty without a call
 */
export function renderToolExport(msgs, { n = 0, as = 'text' } = {}) {
  const from = n ? 0 : msgs.findLastIndex(m => isUser(m)) + 1,
    calls = [];

  for(let i = from; i < msgs.length; i++) {
    const open = [...toolCallsOf(msgs[i])];

    for(let j = i + 1; open.length && isToolResult(msgs[j]); j++) {
      const at = open.findIndex(c => (msgs[j].toolCallId ? c.id === msgs[j].toolCallId : c.name === msgs[j].name));

      if(at >= 0) calls.push({ ...open.splice(at, 1)[0], id: msgs[j].toolCallId ?? `call_${calls.length}`, output: String(msgs[j].content ?? '') });
    }
  }

  const picked = n ? calls.slice(-n) : calls;

  if(!picked.length) return '';

  if(as === 'openai')
    return JSON.stringify(
      picked.flatMap(c => [
        assistantMessage('', { tool_calls: [{ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } }] }),
        { role: 'tool', tool_call_id: c.id, content: c.output },
      ]),
      null,
      2,
    );

  const words = args => Object.values(args ?? {}).map(v => (typeof v === 'object' ? JSON.stringify(v) : String(v)).replaceAll('\n', '\\n'));

  return picked.map(c => `=== ${[c.name, ...words(c.args)].join(' ')} ===\n${c.output}`).join('\n\n');
}
