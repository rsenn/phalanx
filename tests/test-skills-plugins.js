/* test-skills-plugins.js: skills of Claude Code plugins, argument-hint and allowed-tools */
import { listSkills, findSkill, skillMessage, skillNotes } from '../lib/agent/skills.js';
import { exec, mkdir } from 'quickjs:os';
import { open, setenv } from 'std';

const root = `/mnt/data/tmp/test-skills-plugins-${Date.now()}`;
const check = (what, ok) => {
  if(!ok) throw new Error(`test-skills-plugins: ${what}`);
};
const write = (path, text) => {
  const f = open(path, 'w');
  f.puts(text);
  f.close();
};
const dirs = p => p.split('/').reduce((acc, d) => { acc.push(`${acc.at(-1) ?? ''}/${d}`); return acc; }, []).slice(1);
const make = p => { for(const d of dirs(p.slice(1))) mkdir(d, 0o755); };

const plug = `${root}/home/.claude/plugins/cache/mk/pl`;
make(`${plug}/0.9.0/skills/old`);
make(`${plug}/0.10.0/skills/new`);
make(`${plug}/0.10.0/skills/hinted`);
make(`${root}/home/.claude/skills/mine`);
make(`${root}/cfg/phalanx/skills`);
write(`${plug}/0.9.0/skills/old/SKILL.md`, '---\ndescription: old version\n---\nold\n');
write(`${plug}/0.10.0/skills/new/SKILL.md`, '---\ndescription: new version\n---\nnew\n');
write(`${plug}/0.10.0/skills/hinted/SKILL.md`, '---\ndescription: with hints\nargument-hint: [file] [mode]\nallowed-tools: Read, Grep\n---\nhinted body\n');
write(`${root}/home/.claude/skills/mine/SKILL.md`, '---\ndescription: mine\n---\nmine\n');
setenv('HOME', `${root}/home`);
setenv('XDG_CONFIG_HOME', `${root}/cfg`);

try {
  const names = listSkills().map(s => s.name).join();
  check(`names: ${names}`, names === 'mine,pl:hinted,pl:new');
  check('the newest version only (0.10.0 beats 0.9.0)', !listSkills().some(s => s.name === 'pl:old'));
  check('source plugin', listSkills().find(s => s.name === 'pl:new').source === 'plugin');
  check('findSkill by the full name', findSkill('pl:new').body.trim() === 'new');

  const h = findSkill('pl:hinted');
  check('hints are read', h.argumentHint === '[file] [mode]' && h.allowedTools === 'Read, Grep');
  check('the message shows them', /argument hint: \[file\] \[mode\]/.test(skillMessage(h)) && /expects these tools: Read, Grep/.test(skillMessage(h)));
  check('no hints, no lines', !/argument hint/.test(skillMessage(findSkill('mine'))));

  const notes = skillNotes(listSkills());
  check('the user skill comes before plugin ones', notes.indexOf('- mine') < notes.indexOf('- pl:hinted'));
  console.log('test-skills-plugins ok');
} finally {
  exec(['rm', '-rf', root]);
}
