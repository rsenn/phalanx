/* test-text-tool-calls.js: a call a model wrote as text (XML form with newlines, JSON) becomes a tool call */
import { extractTextToolCalls, stripCallTags, unwrapArgs } from '../lib/clients/text-tool-calls.js';

const check = (what, got, want) => {
  if(JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`test-text-tool-calls: ${what}: ${JSON.stringify(got)}`);
};

const tools = [{ name: 'run_command', parameters: { type: 'object', properties: { command: { type: 'string' } } } }];

const xml = `Let me get the full project list:

<tool_call>
<function=run_command>
<parameter=command>
sed -n '1,143p' /tmp/newprojects.txt | nl
</parameter>
</function>
</tool_call>`;
const r = extractTextToolCalls(xml, tools);
check('xml call', r.toolCalls.map(c => [c.name, c.args]), [['run_command', { command: "sed -n '1,143p' /tmp/newprojects.txt | nl" }]]);
check('xml text kept, call removed', r.content, 'Let me get the full project list:');

const noClose = extractTextToolCalls('<function=run_command>\n<parameter=command>ls</parameter>', tools);
check('unclosed xml', noClose.toolCalls?.[0]?.args, { command: 'ls' });

const json = extractTextToolCalls('```json\n{"name":"run_command","arguments":{"command":"ls"}}\n```', tools);
check('json fence', json.toolCalls?.[0]?.args, { command: 'ls' });

check('not offered', extractTextToolCalls('<function=nope><parameter=a>1</parameter></function>', tools).toolCalls, undefined);
const read = [{ name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' }, start: { type: 'integer' }, end: { type: 'integer' } } } }];

/* as DeepSeek wrote it: no `">` after string=", no </tool_call> */
const garbled = `<tool_calls>
<tool_call name="read_file">
<parameter name="path" string="utilities/jsonpp.js</parameter>
<parameter name="start" string="1</parameter>
<parameter name="end" string="110</parameter>
</tool_calls>`;
const g = extractTextToolCalls(garbled, read);
check('attribute form, garbled', g.toolCalls?.map(c => [c.name, c.args]), [['read_file', { path: 'utilities/jsonpp.js', start: 1, end: 110 }]]);
check('wrapper removed', g.content, '');

const dsml = `<\uff5cDSML\uff5cfunction_calls>
<\uff5cDSML\uff5cinvoke name="read_file">
<\uff5cDSML\uff5cparameter name="path" string="true">a.js</\uff5cDSML\uff5cparameter>
</\uff5cDSML\uff5cinvoke>
<\uff5cDSML\uff5cinvoke name="read_file">
<\uff5cDSML\uff5cparameter name="path" string="true">b </tool_call> c</\uff5cDSML\uff5cparameter>
</\uff5cDSML\uff5cinvoke>
</\uff5cDSML\uff5cfunction_calls>`;
const d = extractTextToolCalls(dsml, read);
check('DSML, two calls', d.toolCalls?.map(c => c.args.path), ['a.js', 'b </tool_call> c']);
check('DSML removed', d.content, '');

/* a space after the mark and the wrapper `calls`, as deepseek-v4-flash sends it */
const M = '\uff5c\uff5cDSML\uff5c\uff5c ';
const spaced = `\n<${M}calls>\n<${M}invoke name="read_file">\n<${M}parameter name="path" string="true">a.js</${M}parameter>\n</${M}invoke>\n</${M}calls>`;
const sp = extractTextToolCalls(spaced, read);
check('spaced DSML', sp.toolCalls?.map(c => c.args.path), ['a.js']);
check('spaced DSML removed', sp.content, '');

check('attribute form, not offered', extractTextToolCalls('<invoke name="nope"></invoke>', read).toolCalls, undefined);

/* native arguments wrapped once more, and a wrapper tag left in the content */
const wrapped = { id: 'x', name: 'run_command', args: { arguments: '{"command": "ls"}', name: 'run_command' } };
check('unwrapped', unwrapArgs(wrapped).args, { command: 'ls' });
check('unwrapped object', unwrapArgs({ name: 'grep', args: { arguments: { pattern: 'a' } } }).args, { pattern: 'a' });
check('other name kept', unwrapArgs({ name: 'grep', args: wrapped.args }).args, wrapped.args);
check('plain kept', unwrapArgs({ name: 'run_command', args: { command: 'ls' } }).args, { command: 'ls' });
check('insert_above takes new_string as text', unwrapArgs({ name: 'insert_above', args: { path: 'a', anchor: 'b', new_string: 'c' } }).args, { path: 'a', anchor: 'b', text: 'c' });
check('edit_file keeps new_string', unwrapArgs({ name: 'edit_file', args: { new_string: 'c' } }).args, { new_string: 'c' });
check('not JSON kept', unwrapArgs({ name: 'a', args: { arguments: 'x' } }).args, { arguments: 'x' });
check(
  'wrapped in a text call',
  extractTextToolCalls('<invoke name="run_command"><parameter name="arguments">{"command": "ls"}</parameter><parameter name="name">run_command</parameter></invoke>', [{ name: 'run_command' }]).toolCalls[0].args,
  { command: 'ls' },
);
check('tags stripped', stripCallTags('ok\n<\uff5c\uff5cDSML\uff5c\uff5c calls>'), 'ok');
/* the planner's read form, and broken JSON */
const recon = [{ name: 'grep' }, { name: 'list_directory' }];
const asked = '```json\n{"calls": [{"read": "grep", "pattern": "a", "in": "src/"}, {"read": "list", "in": "include/"}]}\n```';
const got = extractTextToolCalls(asked, recon);
check('read calls', got.toolCalls.map(c => [c.name, c.args]), [['grep', { path: 'src/', pattern: 'a' }], ['list_directory', { dir: 'include/' }]]);
check('nothing left over', got.content, '');
check('a trailing comma is repaired', extractTextToolCalls('{"name": "grep", "arguments": {"pattern": "a",}}', recon).toolCalls[0].args, { pattern: 'a' });
check('a JS literal is no call', extractTextToolCalls("{ name: 'grep', args: { pattern: 'a' } }", recon).toolCalls, undefined);
check('a half call is no call', extractTextToolCalls('{"name": "grep", "arguments": {"pattern": "a"', recon).toolCalls, undefined);
console.log('ok');
