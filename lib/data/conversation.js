/* conversation: the messages of one conversation and how many of them are
 * its base (doc/32_MESSAGE.md).
 *
 * ```js
 * const c = new Conversation();
 * c.setSystem('be brief');                    // base 1
 * c.addBase(userMessage('scan'));             // base 2
 * c.messages.push(userMessage('hi'));
 * c.turns.length;                             // 1
 * c.dropTurns();                              // [system, scan]
 * ```
 *
 * `messages` stays the same array: it and its messages are recognised by
 * identity. pure: imports only lib/data
 */
import { isSystem, systemMessage } from './message.js';

/* the base of `messages`: the agent's own count for its array, else the
 * system message alone
 */
export const baseOf = (messages, agent) => (messages === agent.messages ? agent.baseMessageCount : isSystem(messages[0]) ? 1 : 0);

export class Conversation {
  /* `base` leading messages are not turns: system prompt, scan or brief */
  constructor(messages = [], base = 0) {
    this.messages = messages;
    this.base = base;
  }

  get turns() {
    return this.messages.slice(this.base);
  }

  get system() {
    return isSystem(this.messages[0]) ? this.messages[0] : null;
  }

  /* an empty `text` removes the system message */
  setSystem(text) {
    const system = this.system;

    if(!text) {
      if(!system) return;

      this.messages.shift();
      this.base = Math.max(0, this.base - 1);
    } else if(system) system.content = text;
    else {
      this.messages.unshift(systemMessage(text));
      this.base++;
    }
  }

  addBase(...messages) {
    this.messages.splice(this.base, 0, ...messages);
    this.base += messages.length;
  }

  dropTurns() {
    this.messages.length = Math.min(this.messages.length, this.base);
  }

  clear() {
    const system = this.system;

    this.messages.length = 0;
    if(system) this.messages.push(system);
    this.base = this.messages.length;
  }
}
