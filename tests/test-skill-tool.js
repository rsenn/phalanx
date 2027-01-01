/* test-skill-tool.js: the skills note for the system prompt and the load_skill answer */
import { skillNotes, loadSkillResult, SKILL_NOTES_HEAD } from '../lib/agent/skills.js';
import { TOOLS } from '../lib/agent/tool-schemas.js';
import { toolAllowed } from '../lib/agent/modes.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-skill-tool: ${what}`);
};

check('no skills: no note', skillNotes([]) === '');

const many = Array.from({ length: 20 }, (_, i) => ({ name: `s${i}`, description: 'x'.repeat(100) }));
const note = skillNotes(many);
check('starts with the head', note.startsWith(SKILL_NOTES_HEAD));
check('15 names at most', note.includes('- s14:') && !note.includes('- s15:') && note.includes('5 more'));
check('descriptions are cut', !note.includes('x'.repeat(61)));

check('unknown name lists the skills', /^error: no skill "zzz-none"/.test(loadSkillResult('zzz-none')));
check('missing name is an error', /^error: the name argument is missing/.test(loadSkillResult(undefined)));
check('the tool is offered', TOOLS.some(t => t.name === 'load_skill'));
check('plan mode keeps it', toolAllowed('plan', 'load_skill'));
console.log('ok');
