import { toolMode, gradeOf, emulatedMessages, chatMessages, gradeFromReply, emulationPrompt } from '../lib/agent/tool-mode.js';

const check = (what, got, want) => {
  if(JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`test-tool-mode: ${what}: ${JSON.stringify(got)}`);
};

check('settings', [toolMode('on', 'none'), toolMode('off', 'native'), toolMode('emulated', undefined)], ['native', 'none', 'emulated']);
check('auto', [toolMode('auto', 'emulated'), toolMode('auto', 'none'), toolMode('auto', undefined), toolMode(undefined, 'native')], ['emulated', 'none', 'native', 'native']);
check('on beats grade', [toolMode('on', 'emulated'), toolMode('emulated', 'none')], ['native', 'emulated']);
const now = Date.now();
check('grade', [gradeOf({ a: { grade: 'emulated', at: now } }, 'a'), gradeOf({}, 'b', { toolsFalse: true }), gradeOf({}, 'c'), gradeOf({ a: { grade: 'emulated', at: now - 40 * 86400e3 } }, 'a')], ['emulated', 'emulated', undefined, undefined]);

const tools = [{ name: 'read_file', description: 'read a file\nmore', parameters: { properties: { path: { type: 'string' }, start: { type: 'number' } }, required: ['path'] } }];
check('prompt', emulationPrompt(tools).includes('- read_file(path: string, start?: number) - read a file'), true);

const history = [
  { role: 'system', content: 'SYS' },
  { role: 'user', content: 'look' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'x', name: 'read_file', args: { path: 'a.js' } }] },
  { role: 'tool', name: 'read_file', toolCallId: 'x', content: 'const a = 1' },
];
const em = emulatedMessages(history, tools);
check('em system', em[0].content.startsWith('SYS') && em[0].content.includes('<tool_call>'), true);
check('em call', em[2], { role: 'assistant', content: '<tool_call>{"name":"read_file","arguments":{"path":"a.js"}}</tool_call>' });
check('em result', em[3], { role: 'user', content: '<tool_response name="read_file">\nconst a = 1\n</tool_response>' });
check('history untouched', history[2].toolCalls.length, 1);
check('chat', [chatMessages(history)[0].content.startsWith('You are a coding assistant'), chatMessages(history).length], [true, 4]);
check('probe', [gradeFromReply('<tool_call>{"name":"read_file","arguments":{"path":"."}}</tool_call>', tools), gradeFromReply('Sure, here are the files: a b c', tools)], ['emulated', 'none']);
console.log('ok');
