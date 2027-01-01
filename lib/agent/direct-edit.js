/**
 * direct-edit: a prompt that starts with "DIRECT EDIT TASK" is a bounded job whose edits the user spelled out; it runs
 * with the tools an edit needs, at most 15 rounds (doc/17_ARCHITECTURE.md, "Context trimming"). Less schema to send in every
 * request, no sub-agents or batch tools to wander off to.
 *
 * ```js
 * const turn = directEdit(prompt, opts, TOOLS.map(t => t.name));
 * runToolLoop(client, messages, turn?.opts ?? opts, ...);
 * ```
 *
 *   string    prompt     the line as typed
 *   object    opts       the session's options
 *   string[]  toolNames  every tool there is
 *
 *   returns  { opts, tools } (opts copied with omitTools and maxRounds set), or null for any other prompt
 */
import { limitOf } from './limits.js';

export const DIRECT_TOOLS = ['list_directory', 'read_file', 'outline', 'grep', 'insert_above', 'edit_file', 'replace_declaration', 'write_file', 'run_command'];
export const DIRECT_ROUNDS = limitOf('directRounds');

const START = /^\s*DIRECT EDIT TASK\b/i;

export function directEdit(prompt, opts, toolNames) {
  if(!START.test(prompt ?? '')) return null;

  const omit = toolNames.filter(n => !DIRECT_TOOLS.includes(n));

  return {
    opts: { ...opts, omitTools: [...new Set([...(opts.omitTools ?? []), ...omit])], maxRounds: Math.min(opts.maxRounds ?? DIRECT_ROUNDS, DIRECT_ROUNDS), autoExtend: false },
    tools: toolNames.filter(n => DIRECT_TOOLS.includes(n)),
  };
}
