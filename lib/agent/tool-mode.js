/**
 * tool-mode: native, emulated or no tool calling per model (doc/05_TOOL-MODES.md).
 *
 * ```js
 * const mode = toolMode(opts.tools, gradeOf(grades, model));   // 'native' | 'emulated' | 'none'
 * const msgs = emulatedMessages(messages, tools);              // sent without `tools`
 * const msgs = chatMessages(messages);                         // none: chat only
 * gradeFromReply(reply, tools);                                // 'emulated' | 'none'
 * ```
 */
import { loadFile } from 'std';
import { writeConfigFile } from '../config.js';
import { cacheDir } from '../session/session-cache.js';
import { extractTextToolCalls } from '../clients/text-tool-calls.js';
import { NOTOOLS_PROMPT } from './system-prompt.js';
import { assistantMessage, isAssistant, isSystem, isToolResult, systemMessage, userMessage, hasToolCalls, toolCallsOf } from '../data/message.js';

export const SETTINGS = ['auto', 'on', 'off', 'emulated'];

const MAX_AGE = 30 * 86400e3;

export const gradesPath = () => `${cacheDir()}/tool-grades.json`;

export function loadGrades() {
  try {
    return JSON.parse(loadFile(gradesPath())) ?? {};
  } catch(e) {
    return {};
  }
}

const saveGrades = grades => writeConfigFile(gradesPath(), JSON.stringify(grades, null, 1) + '\n');

let cache;

/** the grade cache of this run (read from disk once) */
export const grades = () => (cache ??= loadGrades());

/** remembers a probe verdict */
export function setGrade(model, grade) {
  grades()[model] = { grade, at: Date.now() };
  saveGrades(cache);
}

/** 'native' | 'emulated' | 'none' from a probe verdict younger than 30 days, else 'emulated' for a model the exploration flagged `tools: false`, else undefined */
export function gradeOf(grades, model, { toolsFalse = false, now = Date.now() } = {}) {
  const g = grades?.[model];
  if(g && now - g.at < MAX_AGE) return g.grade;
  return toolsFalse ? 'emulated' : undefined;
}

/** the mode of one round: the setting wins unless it is `auto` */
export function toolMode(setting = 'auto', grade) {
  if(setting === 'on') return 'native';
  if(setting === 'off') return 'none';
  if(setting === 'emulated') return 'emulated';
  return grade === 'emulated' || grade === 'none' ? grade : 'native';
}

const sig = t => {
  const p = t.parameters?.properties ?? {};
  const req = new Set(t.parameters?.required ?? []);
  return Object.entries(p)
    .map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${v.type ?? 'any'}`)
    .join(', ');
};

/** the system-prompt block that teaches the text protocol */
export function emulationPrompt(tools) {
  return `

You can call tools, written as text because this endpoint has no tool field.
To call one, answer with exactly this and nothing after it:

<tool_call>{"name": "TOOL", "arguments": {"ARG": "value"}}</tool_call>

The result comes back in the next message as <tool_response>. Call one
tool per answer. When no tool is needed, answer in plain text.

Tools:
${tools.map(t => `- ${t.name}(${sig(t)}) - ${String(t.description ?? '').split('\n')[0]}`).join('\n')}`;
}

const asText = c => (typeof c === 'string' ? c : JSON.stringify(c));

/** the history as plain chat: calls and results as text; attachments stay */
function flatten(messages) {
  return messages.map(m => {
    if(isAssistant(m) && hasToolCalls(m)) {
      const calls = toolCallsOf(m).map(tc => `<tool_call>${JSON.stringify({ name: tc.name, arguments: tc.args })}</tool_call>`).join('\n');
      return assistantMessage(`${m.content ? m.content + '\n' : ''}${calls}`);
    }
    if(isToolResult(m)) return userMessage(`<tool_response name="${m.name ?? ''}">\n${asText(m.content)}\n</tool_response>`);
    const { toolCalls, toolCallId, name, ...rest } = m;
    return rest;
  });
}

const withSystem = (messages, f) => (isSystem(messages[0]) ? [{ ...messages[0], content: f(messages[0].content) }, ...messages.slice(1)] : [systemMessage(f('')), ...messages]);

/** `messages` for an emulated round: the protocol appended to the system prompt, calls and results as text */
export const emulatedMessages = (messages, tools) => withSystem(flatten(messages), s => s + emulationPrompt(tools));

/** `messages` for a chat-only round: the chat system prompt, calls and results as text */
export const chatMessages = messages => withSystem(flatten(messages), () => NOTOOLS_PROMPT);

export const PROBE_ASK = 'List the files in the current directory.';

/** the grade a probe reply earns: a readable call of an offered tool -> 'emulated', else 'none' */
export const gradeFromReply = (content, tools) => (extractTextToolCalls(content ?? '', tools).toolCalls?.length ? 'emulated' : 'none');
