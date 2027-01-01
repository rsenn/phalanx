/* /plan-take [FILE]: lists what a planner reply asks for; the reply is the
 * file, the text after the command, or else the clipboard
 */
import { loadFile, out } from 'std';
import { takeReply } from '../planner/take.js';
import { readClipboardText } from '../attach/clipboard.js';

/* the text after the command -> { reply } or { error } */
export function takeSource(rest, load = loadFile, clip = readClipboardText) {
  const arg = rest.trim();

  if(/[\n`{]/.test(arg)) return { reply: arg };

  const reply = arg ? load(arg) : clip();

  if(reply && reply.trim()) return { reply };
  return { error: arg ? `${arg}: cannot read` : 'the clipboard holds no text' };
}

export async function cmdPlanTake(prompt) {
  const { reply, error } = takeSource(prompt.replace(/^\s*\/plan-take/, ''));

  console.log(error ? `/plan-take: ${error}` : takeReply(reply, p => loadFile(p)).join('\n'));
  out.flush();
}
