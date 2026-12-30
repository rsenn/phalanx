/* tool-exception.js: a tool call that threw. The details are for the user,
 * the model is only told to try something else.
 */
import { note } from '../look.js';

/* shows `e` in the TUI and returns the result the model gets for it.
 *
 *   string  name  the tool that was called
 *   Error   e     what it threw
 *
 *   returns  the tool result, without the details of `e`
 *   throws   `e` itself when it is an interrupt by the user
 */
export function toolThrew(name, e) {
  if(e?.stopped || /interrupted/i.test(e?.message ?? '')) throw e;

  const where = String(e?.stack ?? '').split('\n')[0].trim();

  console.log(note(`${name} threw: ${e?.message ?? e}${where ? ` (${where})` : ''}`, 'warn'));
  return `error: the ${name} call raised an internal exception; try a different tool call`;
}
