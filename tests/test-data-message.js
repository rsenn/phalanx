/* lib/data/message.js: the conversation message */
import * as std from 'std';
import * as M from '../lib/data/message.js';

const assert = (ok, what = 'assertion') => {
  if(!ok) throw new Error(`test-data-message: ${what}`);
};
const assertEqual = (a, b) => assert(a === b, `expected ${b}, got ${a}`);

assertEqual(JSON.stringify(M.systemMessage('s')), '{"role":"system","content":"s"}');
assertEqual(JSON.stringify(M.userMessage('u', { attachments: [1] })), '{"role":"user","content":"u","attachments":[1]}');
assertEqual(JSON.stringify(M.assistantMessage('a')), '{"role":"assistant","content":"a"}');
assertEqual(JSON.stringify(M.toolResultMessage({ id: 'c1', name: 'run' }, 'out')), '{"role":"tool","name":"run","toolCallId":"c1","content":"out"}');

const call = M.assistantMessage('', { toolCalls: [{ id: 'c1', name: 'run', args: {} }] });

assert(M.isAssistant(call) && M.hasToolCalls(call) && M.isToolMessage(call));
assert(!M.hasToolCalls(M.assistantMessage('a', { toolCalls: [] })));
assert(M.isToolResult({ role: 'tool' }) && M.isToolMessage({ role: 'tool' }));
assert(M.isUser({ role: 'user' }) && M.isSystem({ role: 'system' }));
assert(!M.isUser(undefined) && !M.isSystem(null) && !M.isToolMessage(undefined));

/* a provider's spelling of the call id */
assertEqual(M.toolCallIdOf({ tool_call_id: 'x' }), 'x');
assertEqual(M.toolCallIdOf({ toolCallId: 'y' }), 'y');

/* pure: imports nothing */
assert(!/^import /m.test(std.loadFile('lib/data/message.js')), 'lib/data imports nothing');

console.log('ok');
