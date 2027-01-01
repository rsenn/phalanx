/* test-yield-control.js: the yield_control tool schema, and that plan mode keeps it */
import { TOOLS } from '../lib/agent/tool-schemas.js';
import { toolAllowed, needsApproval } from '../lib/agent/modes.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-yield-control: ${what}`);
};

const t = TOOLS.find(t => t.name === 'yield_control');
check('listed', !!t);
check('required fields', t.parameters.required.join() === 'summary,suggested_next_prompt');
check('plan mode keeps it', toolAllowed('plan', 'yield_control'));
check('never asks for approval', ['auto', 'manual', 'edits', 'plan'].every(m => !needsApproval(m, 'yield_control')));
console.log('test-yield-control: ok');
