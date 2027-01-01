/* data conversation: the base moves with the array, the array stays itself */
import { Agent } from '../lib/agent/agent.js';
import { baseOf, Conversation } from '../lib/data/conversation.js';
import { assistantMessage, systemMessage, userMessage } from '../lib/data/message.js';

const same = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-data-conversation: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const roles = c => c.messages.map(m => m.role);

const c = new Conversation(),
  array = c.messages;

same([c.system, c.base, c.turns], [null, 0, []], 'empty');
c.setSystem('');
same([c.messages.length, c.base], [0, 0], 'nothing to remove');
c.setSystem('one');
same([c.system.content, c.base], ['one', 1], 'added');
const system = c.system;

c.setSystem('two');
same([c.system === system, system.content, c.base], [true, 'two', 1], 'changed in place');
c.addBase(userMessage('scan'), assistantMessage('got it'));
same([c.base, roles(c)], [3, ['system', 'user', 'assistant']], 'base added');
c.messages.push(userMessage('hi'));
c.addBase(userMessage('late'));
same([c.base, c.messages[3].content, c.turns.map(m => m.content)], [4, 'late', ['hi']], 'added before the turns');
c.dropTurns();
same([c.messages.length, c.base], [4, 4], 'turns dropped');
c.setSystem('');
same([c.system, c.base, c.messages.length], [null, 3, 3], 'system removed');
c.setSystem('three');
c.clear();
same([roles(c), c.base], [['system'], 1], 'cleared');
same(c.messages === array, true, 'same array throughout');

const own = [userMessage('a')];

same([baseOf(own, { messages: own, baseMessageCount: 1 }), baseOf([userMessage('b')], { messages: own }), baseOf([systemMessage('s')], { messages: own })], [1, 0, 1], 'base of an array');

const agent = new Agent(),
  loaded = [userMessage('saved')];

agent.messages = loaded;
agent.baseMessageCount = 1;
same([agent.conversation.messages === loaded, agent.conversation.base, agent.messages === loaded, agent.baseMessageCount], [true, 1, true, 1], 'agent reads and writes through');
same(new Agent().messages === new Agent().messages, false, 'one array per agent');

console.log('ok test-data-conversation');
