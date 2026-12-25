/**
 * paste: what a bracketed paste of several lines becomes (doc/17_ARCHITECTURE.md, "Paste").
 *
 * ```js
 * splitPaste('/cd /tmp\n/rename x\n/model a')
 *   // { commands: ['/cd /tmp', '/rename x'], rest: '/model a', prompt: null }   all commands: the last stays in the input line
 * splitPaste('/cd /tmp\n/system Be brief\nTask: list\n1. files')
 *   // { commands: ['/cd /tmp', '/system Be brief'], rest: '', prompt: 'Task: list\n1. files' }
 * splitPaste('fix this\nand that')     // null: one multi-line prompt, inserted as it is
 * ```
 *
 * Leading lines that start with / or ! are commands, one line each (so /system is always a single line: the text of a
 * system prompt that goes on in the next lines belongs to the prompt, not to /system). The first other line starts the
 * prompt, which takes every line after it, blank lines and indentation kept. Commands run in order, the prompt last.
 */

/** { commands, rest, prompt } for a paste that starts with commands, null for one that does not or has a single line */
export function splitPaste(text) {
  const lines = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');

  while(lines.length && lines.at(-1).trim() === '') lines.pop();

  const commands = [];
  let i = 0;

  for(; i < lines.length; i++) {
    const l = lines[i];
    if(l.trim() === '') continue;
    if(!/^\s*[/!]/.test(l)) break;
    commands.push(l.trim());
  }

  if(!commands.length || (i >= lines.length && commands.length < 2)) return null;

  if(i >= lines.length) return { commands: commands.slice(0, -1), rest: commands.at(-1), prompt: null };

  return { commands, rest: '', prompt: lines.slice(i).join('\n').trimEnd() };
}
