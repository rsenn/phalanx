/* test-tool-schemas.js: the tool schemas moved from tool-requests.js */
import { TOOLS, DONE_TOOL, withDoneTool, unboundedTools, READ_FILE_BOUNDED } from '../lib/agent/tool-schemas.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-tool-schemas: ${what}`);
};

check('read_file is in TOOLS', TOOLS.some(t => t.name === 'read_file'));
check('read_file is the bounded version', TOOLS.find(t => t.name === 'read_file')?.parameters?.required?.includes('start') === true);
check('READ_FILE_BOUNDED exported', READ_FILE_BOUNDED.name === 'read_file' && READ_FILE_BOUNDED.parameters.required.includes('start'));
check('DONE_TOOL is the done tool', DONE_TOOL.name === 'done');
check('withDoneTool adds done when enabled', withDoneTool(TOOLS, true).some(t => t.name === 'done'));
check('withDoneTool does not add done twice', withDoneTool(withDoneTool(TOOLS, true), true).filter(t => t.name === 'done').length === 1);
check('withDoneTool does not add done when disabled', !withDoneTool(TOOLS, false).some(t => t.name === 'done'));
check('unboundedTools makes read_file unbounded', JSON.stringify(unboundedTools(TOOLS).find(t => t.name === 'read_file')?.parameters?.required) === JSON.stringify(['path']));

console.log('test-tool-schemas: ok');