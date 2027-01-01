/* web/bridge-tabs.js: which ports are asked and which tabs are shown.
 * run: qjsm tests/test-web-bridge-tabs.js */
import * as std from 'std';
import { debugPorts, chatTab } from '../web/bridge-tabs.js';

let failed = 0;
const eq = (what, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${what}: ${JSON.stringify(got)}`);
};

const files = {
  '/proc/1/cmdline': 'chrome\0--remote-debugging-port=9223\0--user-data-dir=/a\0',
  '/proc/2/cmdline': 'chrome --type=renderer --remote-debugging-port=9223',
  '/proc/3/cmdline': 'chrome\0--remote-debugging-port=0\0--user-data-dir=/b\0',
  '/b/DevToolsActivePort': '41000\n/devtools/browser/x\n',
  '/proc/4/cmdline': 'bash\0',
};
const read = p => {
  if(!(p in files)) throw new Error('no file');
  return files[p];
};

eq('every browser once, port 0 from its profile', debugPorts(read, ['1', '2', '3', '4', '5']), [9223, 41000]);

const page = (url, title) => chatTab({ type: 'page', id: 'i', url, title });
const shown = t => t && [t.site, t.chatTitle];

eq('the site is cut off the title', shown(page('https://gemini.google.com/app/1?hl=de', 'Planner - Google Gemini')), ['gemini', 'Planner']);
eq('a site name alone is no chat title', [shown(page('https://chat.qwen.ai/c/1', 'Qwen')), shown(page('https://www.kimi.com/chat/1', 'Fix it - Kimi'))], [['qwen', ''], ['kimi', 'Fix it']]);
eq('other pages and workers are left out', [page('https://example.org/', 'x'), page('https://transistorisiert.ch/phalanx/', 'p'), chatTab({ type: 'worker', url: 'https://chat.qwen.ai/' })], [null, null, null]);

console.log(failed ? `test-web-bridge-tabs: ${failed} failed` : 'test-web-bridge-tabs: ok');
if(failed) std.exit(1);
