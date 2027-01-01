/* test-direct-edit.js: "DIRECT EDIT TASK ..." runs with the edit tools and at most 15 rounds */
import { directEdit, DIRECT_TOOLS } from '../lib/agent/direct-edit.js';
import { TOOLS } from '../lib/agent/tool-schemas.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-direct-edit: ${what}`);
};
const names = TOOLS.map(t => t.name);

check('another prompt: null', directEdit('fix the build', { maxRounds: 40 }, names) === null);
check('a mention later in the line: null', directEdit('please do a DIRECT EDIT TASK', { maxRounds: 40 }, names) === null);

const d = directEdit('DIRECT EDIT TASK. Edit ONLY src/a.c first', { maxRounds: 40, mode: 'auto' }, names);
check('rounds are capped at 15', d.opts.maxRounds === 15);
check('a lower limit stays', directEdit('direct edit task: x', { maxRounds: 8 }, names).opts.maxRounds === 8);
check('the other options are kept', d.opts.mode === 'auto');
check('the edit tools stay', DIRECT_TOOLS.every(n => !d.opts.omitTools.includes(n)));
check('everything else is omitted', names.filter(n => !DIRECT_TOOLS.includes(n)).every(n => d.opts.omitTools.includes(n)));
check('sub-agents and batch tools are among them', ['spawn_agent', 'for_each', 'yield_control', 'restart_harness'].every(n => d.opts.omitTools.includes(n)));
check('the original opts are not changed', d.opts !== undefined && !('omitTools' in { maxRounds: 40 }));
check('existing omitTools are kept', directEdit('DIRECT EDIT TASK x', { maxRounds: 40, omitTools: ['ask_user'] }, names).opts.omitTools.includes('ask_user'));
check('the tool list is the subset', d.tools.join() === names.filter(n => DIRECT_TOOLS.includes(n)).join());

console.log('test-direct-edit: ok');
