/* control: the calls a planner or reviewer steers the main model with
 *
 * ```js
 * const c = createControl({ id: 'agent-1', allow: ['prompt'], main, confirm });
 * c.untold();                                 // 'CONTROLLING THE MAIN SESSION…'
 * await c.call({ read: 'say', text: 'run the tests' });
 * ```
 *
 *   string    id       the agent's id, named in what it sends
 *   string[]  allow    its allow= names
 *   object    main     running(), stop(), queue(line), propose(line)
 *   function  confirm  (text) -> false: the user declined
 *   boolean   told     its chat already has the rules
 */
import { CONTROL_START } from './primed.js';
import { MAX_AUTO } from './monitor.js';
import { parseReply } from './protocol.js';

const CALLS = {
  say: { allow: 'prompt', rule: "- SAY: <text>   (or PROMPT:) your worker's next instruction; mid-turn it is read after the current tool call. Further lines belong to it." },
  stop: { allow: 'interrupt', rule: '- STOP: <why>   interrupts the turn it is working on; a SAY: with it is what it does next.' },
  compact: { allow: 'compact', rule: '- COMPACT       shortens its context.' },
};

/* `prompt` is a second name of `say` */
const nameOf = c => {
  const name = String(c.read ?? c.tool);

  return name === 'prompt' ? 'say' : name;
};

export function createControl({ id, allow = [], main, confirm = async () => true, told = false }) {
  const offered = Object.keys(CALLS).filter(name => allow.includes(CALLS[name].allow));
  let held = [], /* said during a turn, not yet given to it */
    stopping = false, /* the turn was stopped, it takes nothing more */
    says = 0; /* in a row, without the user typing */

  const running = () => {
    if(!main.running()) stopping = false;
    return main.running() && !stopping;
  };

  async function run(name, c) {
    if(!offered.includes(name)) return { text: `${name}: not offered to you here` };

    if(name === 'say') {
      const text = String(c.text ?? '').trim(),
        line = `[monitor ${id}] ${text}`;

      if(!text) return { text: 'say: no text, nothing was sent' };
      if(says >= MAX_AUTO) {
        main.propose(line);
        return { text: `say: ${MAX_AUTO} in a row without the user, this one is only proposed to them` };
      }
      if(!(await confirm(line))) return { text: 'say: the user declined it' };
      says++;
      control.due = true;
      if(running()) held.push(line);
      else main.queue(line);
      return { sent: true, text: 'say: sent to your worker' };
    }

    if(name === 'stop') {
      if(!running()) return { sent: true, text: 'stop: no turn is running' };
      if(!(await confirm(`stop the main model: ${c.why ?? ''}`))) return { text: 'stop: the user declined it' };
      stopping = main.stop();
      return { sent: true, text: stopping ? 'stop: the turn is interrupted' : 'stop: no turn is running' };
    }

    if(!(await confirm('/compact'))) return { text: 'compact: the user declined it' };
    main.queue('/compact');
    return { sent: true, text: 'compact: queued' };
  }

  const control = {
    offered,
    told,
    due: false, /* it said something, the turn that answers is reported */

    /* the rules for its chat, once; '' after that or with nothing allowed */
    untold() {
      if(control.told || !offered.length) return '';
      control.told = true;
      return [
        CONTROL_START,
        'The main model of this session is your worker, and you steer it. Write these in a code block of their own, without TASK: or DONE: in it:',
        ...offered.map(name => CALLS[name].rule),
        'What your worker does with a SAY: is reported back to you. TASK: lines still go to the local worker.',
      ].join('\n');
    },

    has: name => name === 'prompt' || Object.hasOwn(CALLS, name),

    /* one steering call, answered in the shape of a recon result; `sent`:
       it took effect */
    async call(c) {
      const name = nameOf(c),
        { sent = false, text } = await run(name, c);

      return { title: name, variants: [{ text }], sent, text };
    },

    /* a reply that answers a report: its calls are run, not shown as advice.
     *
     *   returns  { rest, failed }: the reply when it steers nothing, else '';
     *            failed: why calls of it did nothing
     */
    async take(reply) {
      const r = parseReply(reply),
        failed = [];

      if(r.kind !== 'calls' || !r.value.every(c => control.has(nameOf(c)))) return { rest: reply, failed };
      for(const c of r.value) {
        const done = await control.call(c);

        if(!done.sent) failed.push(done.text);
      }
      return { rest: '', failed };
    },

    /* what a running turn is to read now, '' for nothing */
    steer() {
      const out = held.join('\n\n');

      held = [];
      return out;
    },
    /* the turn ended: what it did not read is its next prompt. true: one was
       queued */
    flush() {
      const left = control.steer();

      stopping = false;
      if(left) main.queue(left);
      return !!left;
    },
    /* the user typed: the count of messages in a row starts again */
    typed() {
      says = 0;
    },
  };

  return control;
}
