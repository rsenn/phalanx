/* test-context-pane.js: the lines of /split context */
import { contextPaneLines } from '../lib/tui/context-pane.js';
import { inspectPayload } from '../lib/agent/inspect.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-context-pane: ${what}`);
};

const messages = [{ role: 'system', content: 'You are a worker' }, { role: 'user', content: 'hello there' }, { role: 'assistant', content: 'hi' }];
const text = contextPaneLines(60, inspectPayload({ messages, baseMessageCount: 1, window: 1000, compactAt: 80 }).context).join('\n').replace(/\x1b\[[0-9;]*m/g, '');

check('total line', /tokens in use of 1\.0k/.test(text));
check('a category row', /system prompt/.test(text) && /free space/.test(text));
check('message rows', /user/.test(text) && /hello there/.test(text));
const tool = contextPaneLines(60, inspectPayload({ messages: [{ role: 'user', content: 'x' }, { role: 'tool', name: 'run_command', content: 'out' }], window: 1000 }).context).join('\n');
check('the index is coloured', /\x1b\[[0-9;]*m {2}\d\x1b\[/.test(tool));
check('the tool name sits in its own colour', /\x1b\[[0-9;]*mrun_command\x1b\[/.test(tool));
const plainRows = contextPaneLines(60, inspectPayload({ messages: [{ role: 'user', content: 'aaa' }, { role: 'tool', name: 'run_command', content: 'bbb' }, { role: 'assistant', content: 'ccc' }], window: 1000 }).context).map(l => l.replace(/\x1b\[[0-9;]*m/g, '')).filter(l => /^ +\d /.test(l));
check('previews start in one column', new Set(plainRows.map(l => l.search(/aaa|bbb|ccc/))).size === 1);
check('the size is coloured', /\x1b\[[0-9;]*m {0,4}\d+(\.\d)?k?\x1b\[/.test(tool));
const long = [{ role: 'user', content: `${'word '.repeat(60)}END` }];
check('the preview is 80 characters for the web page', inspectPayload({ messages: long }).context.messages[0].preview.length === 80);
check('the pane can ask for a longer one', contextPaneLines(60, inspectPayload({ messages: long, previewChars: 1000 }).context).join('\n').includes('word END'));
check('no data', contextPaneLines(40, null).join('\n').includes('no data yet'));
console.log('test-context-pane: ok');
