/**
 * skills: instructions the user keeps in files, loaded into the
 * conversation on demand (`/skill NAME`).
 *
 * A skill is a directory with a SKILL.md (the Claude Code layout) or, in
 * the first directory only, a plain NAME.md:
 *
 *   ~/.config/phalanx/skills/   phalanx's own, wins on a name clash
 *   ~/.claude/skills/               the Claude Code skills (directories or symlinks to them)
 *
 * ```js
 * listSkills();                    // [{ name, description, path, dir, source }]
 * const s = findSkill('comment');  // exact name, else the one name starting with it
 * s.body;                          // SKILL.md without its front matter
 * ```
 *
 * The front matter is the `---` block at the top: `name:` and
 * `description:` (one line, or folded over indented lines) are read, other
 * keys are ignored.
 */
import { getenv, loadFile } from 'std';
import { readdir } from 'quickjs:os';
import { configDir } from '../config.js';

/** bigger bodies are cut: they would use up a small model's window; the files stay readable with read_file */
export const MAX_SKILL_CHARS = 30000;

/* 0.9.0 before 0.10.0: compare the dotted parts as numbers */
export const byVersion = (a, b) => {
  const x = a.split(/[.-]/);
  const y = b.split(/[.-]/);

  for(let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (parseInt(x[i], 10) || 0) - (parseInt(y[i], 10) || 0);
    if(d) return d;
  }

  return a.localeCompare(b);
};

/**
 * The skills of installed Claude Code plugins: `~/.claude/plugins/cache/MARKET/PLUGIN/VERSION/skills`, the newest
 * version of each plugin; a skill is called `PLUGIN:NAME`.
 */
export function pluginSkillDirs(home = getenv('HOME')) {
  const out = [];
  const list = dir => (readdir(dir)[0] ?? []).filter(n => !n.startsWith('.')).sort();

  for(const market of list(`${home}/.claude/plugins/cache`))
    for(const plugin of list(`${home}/.claude/plugins/cache/${market}`)) {
      const base = `${home}/.claude/plugins/cache/${market}/${plugin}`;
      const version = list(base).sort(byVersion).filter(v => readdir(`${base}/${v}/skills`)[0]?.length).pop();

      if(version) out.push({ path: `${base}/${version}/skills`, source: 'plugin', plainFiles: false, prefix: `${plugin}:` });
    }

  return out;
}

export const skillDirs = () => [
  { path: `${configDir()}/skills`, source: 'config', plainFiles: true },
  { path: `${getenv('HOME')}/.claude/skills`, source: 'claude', plainFiles: false },
  ...pluginSkillDirs(),
];

/** splits a SKILL.md into its front matter fields and the rest */
export function parseSkill(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text ?? '');
  if(!m) return { meta: {}, body: String(text ?? '') };

  const meta = {};
  let key = null;

  for(const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);

    if(kv) {
      key = kv[1];
      meta[key] = kv[2].replace(/^(>|\|)[-+]?$/, '').replace(/^(["'])(.*)\1$/, '$2');
    } else if(key && /^\s+\S/.test(line)) meta[key] = `${meta[key]} ${line.trim()}`.trim();
  }

  return { meta, body: m[2] };
}

const oneLine = s =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Every skill found, sorted by name; a name in an earlier directory hides
 * the same name in a later one.
 *
 * @returns {{name: string, description: string, path: string, dir: string, source: string}[]}
 */
export function listSkills() {
  const found = new Map();

  for(const { path: root, source, plainFiles, prefix = '' } of skillDirs()) {
    const [names] = readdir(root);

    for(const entry of (names ?? []).filter(n => !n.startsWith('.')).sort()) {
      const candidates = [[entry, `${root}/${entry}/SKILL.md`, `${root}/${entry}`]];
      if(plainFiles && entry.endsWith('.md')) candidates.push([entry.slice(0, -3), `${root}/${entry}`, root]);

      for(const [bare, path, dir] of candidates) {
        const name = prefix + bare;
        if(found.has(name)) continue;

        const text = loadFile(path);
        if(text == null) continue;

        const { meta } = parseSkill(text);
        found.set(name, { name, description: oneLine(meta.description), path, dir, source, argumentHint: oneLine(meta['argument-hint']) || undefined, allowedTools: oneLine(meta['allowed-tools']) || undefined });
      }
    }
  }

  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The skill called `name`: the exact name, else the only one whose name
 * starts with it.
 *
 * @returns {{name: string, description: string, path: string, dir: string, source: string, body: string, cut: boolean}|{ambiguous: string[]}|null}
 */
export function findSkill(name) {
  const all = listSkills();
  const hit = all.find(s => s.name === name) ?? (all.filter(s => s.name.startsWith(name)).length === 1 ? all.find(s => s.name.startsWith(name)) : null);

  if(!hit) {
    const many = all.filter(s => s.name.startsWith(name));
    return many.length > 1 ? { ambiguous: many.map(s => s.name) } : null;
  }

  const { body } = parseSkill(loadFile(hit.path));
  const cut = body.length > MAX_SKILL_CHARS;

  return { ...hit, body: cut ? body.slice(0, MAX_SKILL_CHARS) : body, cut };
}

/** the user message that puts a skill into the conversation */
export const skillMessage = skill =>
  `(skill "${skill.name}" loaded from ${skill.path}: follow these instructions for the rest of this task; files the skill mentions are relative to ${skill.dir})${skill.argumentHint ? `\nargument hint: ${skill.argumentHint}` : ''}${skill.allowedTools ? `\nthe skill expects these tools: ${skill.allowedTools}` : ''}\n\n${skill.body.trim()}${skill.cut ? `\n\n[... the skill is longer than ${MAX_SKILL_CHARS} characters, the rest: read_file ${skill.path}]` : ''}`;

/** the marker every loaded skill message starts with, to find (and unload) it again */
export const skillMarker = name => `(skill "${name}" loaded from `;

/** starts the skills note: whatever follows it in a system prompt is that note */
export const SKILL_NOTES_HEAD = '\n\nSkills (instruction files for a kind of task)';
const NOTE_MAX = 15; /* skills named in the system prompt */
const NOTE_DESC = 60; /* characters of a description there */

/**
 * The system-prompt note that names the skills, so the model can load one
 * with `load_skill` (the user's `/skill NAME` does the same by hand).
 *
 *   Array  skills  [{ name, description }], as listSkills() returns
 *
 *   returns  '' when there are none, else a short list (15 names at most)
 */
export function skillNotes(skills = listSkills()) {
  if(!skills.length) return '';

  /* plugin skills come last, so a long plugin list does not crowd out the user's own */
  const ordered = [...skills.filter(s => s.source !== 'plugin'), ...skills.filter(s => s.source === 'plugin')];
  const lines = ordered.slice(0, NOTE_MAX).map(s => `- ${s.name}${s.description ? `: ${s.description.length > NOTE_DESC ? `${s.description.slice(0, NOTE_DESC - 3)}...` : s.description}` : ''}`);

  return `${SKILL_NOTES_HEAD}: when one fits the task, load it once with load_skill (name) before you start, and follow it. Do not load one that does not fit.\n${lines.join('\n')}${skills.length > NOTE_MAX ? `\n(${skills.length - NOTE_MAX} more: load_skill with an unknown name lists them all)` : ''}`;
}

/**
 * What `load_skill` answers: the skill's text, or the list of skills when
 * the name matches none or several.
 *
 *   string  name  a skill name, or the unique start of one
 *
 *   returns  the skill message (same text as `/skill NAME`), or an error line naming the choices
 */
export function loadSkillResult(name) {
  const all = listSkills();
  const list = all.map(s => s.name).join(', ') || '(none installed)';
  if(typeof name !== 'string' || !name.trim()) return `error: the name argument is missing - skills: ${list}`;

  const sk = findSkill(name.trim());
  if(!sk) return `error: no skill "${name}" - skills: ${list}`;
  if(sk.ambiguous) return `error: "${name}" matches ${sk.ambiguous.join(', ')} - give the full name`;

  return skillMessage(sk);
}
