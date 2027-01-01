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

const { assistantMessage, userMessage, toolResultMessage, hasToolCalls, callOf, reasoningOf, toolCall, toolCallsOf } = M;

const eq = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-data-message: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

const own = assistantMessage('', { toolCalls: [toolCall('a#0', 'grep', { pattern: 'x' })] }),
  wire = { role: 'assistant', tool_calls: [{ id: 'b', function: { name: 'read_file', arguments: '{"path":"f"}' } }] };

eq(toolCallsOf(own) === own.toolCalls, true, 'own calls are not copied');
eq(toolCallsOf(wire), [{ id: 'b', name: 'read_file', args: { path: 'f' } }], 'wire calls read');
eq([toolCallsOf(userMessage('hi')), hasToolCalls(wire)], [[], true], 'none and some');
eq(toolCall('c', 'x', undefined, { signature: 's' }), { id: 'c', name: 'x', args: {}, signature: 's' }, 'extra kept');
eq([reasoningOf({ reasoning: 'r' }), reasoningOf({ reasoning_content: 'c' }), reasoningOf({ thinking: 't' }), reasoningOf(own)], ['r', 'c', 't', ''], 'reasoning spellings');
eq([callOf([own, wire], { role: 'tool', tool_call_id: 'b' })?.name, callOf([own], toolResultMessage({ id: 'a#0', name: 'grep' }, 'out'))?.name, callOf([own], { toolCallId: 'zz' })], ['read_file', 'grep', null], 'call of a result');
