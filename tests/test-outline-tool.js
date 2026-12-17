/* test-outline-tool.js: the outline tool runs through executeTool on a project file */
import { executeTool } from '../lib/agent/tool-requests.js';

const out = await executeTool('outline', { path: 'lib/agent/outline.js' }, '.', undefined, undefined, undefined, undefined, {});
if(!/export function outlineOf/.test(out)) throw new Error(`test-outline-tool: ${out.slice(0, 200)}`);
const missing = await executeTool('outline', { path: 'nope/none.c' }, '.', undefined, undefined, undefined, undefined, {});
if(!/^error/.test(missing)) throw new Error('test-outline-tool: a missing file is an error');
console.log('test-outline-tool: ok');
