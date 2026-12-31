/* brief-spec: what `/brief ...` asks for, as data.
 *
 * ```js
 * const s = parseBrief('recon 4000 only=desc,tags');
 * // { mode: 'recon', chars: 4000, sections: ['desc', 'tags'], state: false, preload: 3, ctx: 2 }
 * sectionPrompt(s);          // the part of the system prompt that names the sections
 * parseBrief('explore "the /agent command"').focus   // 'the /agent command'
 * isStateFile('doc/TODO.md') // true
 * ```
 */

import { isCount, parseCount } from '../count-arg.js';

export const SECTIONS = ['desc', 'arch', 'comp', 'state', 'tags'];
export const DEFAULT_SECTIONS = ['desc', 'arch', 'comp', 'tags'];
export const MODES = ['explore', 'recon', 'condense', 'show', 'save', 'copy', 'from', 'report'];
export const PRELOAD = 3;
export const CONTEXT_LINES = 2;

const ASK = {
  desc: 'Description: 1-2 precise sentences, then the languages and the build system or runtime.',
  arch: 'Architecture: the main parts and where they are, with exact repo-relative paths.',
  comp: 'Components, only those the facts show: the tech and the path of each, marked "implemented" or "specified only".',
  state: 'State: open tasks, known gaps and recent changes.',
  tags: 'Tags: one comma separated line of categories, then short feature bullets.',
};

const STATE_FILE = /(^|\/)((todo|bugs|status|changelog|changes|roadmap|prompts)(\.(md|txt|rst|markdown))?)$/i;

export const isStateFile = path => STATE_FILE.test(path);

export const sectionPrompt = spec => `Write these sections, in this order, and nothing else:\n${spec.sections.map(s => `- ${ASK[s]}`).join('\n')}${spec.focus ? `\nFocus on: ${spec.focus}\nEvery section is about that; leave out the parts of the project that do not touch it.` : ''}`;

/* a whole word in quotes is the focus; after save and from it is the path */
const QUOTED = /(^|\s)(?:"([^"]*)"|'([^']*)')(?=\s|$)/g;
const PATH_MODE = /^\s*(?:(?:[\w-]+=\S*|\d\S*)\s+)*(?:save|from)(?:\s|$)/;

const number = (flag, v) => (isCount(v) ? parseCount(v) : { error: `${flag} takes a number, not "${v}"` });

/* parseBrief: the words after /brief.
 *
 *   string  text  'explore 6000 state=off'
 *
 *   returns  { mode, chars, sections, state, noState, preload, ctx, refresh, file, model } or { error };
 *            mode null is the default (explore, then recon); focus is the quoted
 *            text, null without
 */
export function parseBrief(text) {
  const spec = { mode: null, chars: null, sections: DEFAULT_SECTIONS, state: false, noState: false, preload: PRELOAD, ctx: CONTEXT_LINES, refresh: false, file: null, focus: null };
  let line = String(text ?? '');

  if(!PATH_MODE.test(line)) {
    const quoted = [...line.matchAll(QUOTED)];

    if(quoted.length > 1) return { error: 'one focus text, in one pair of quotes' };
    spec.focus = (quoted[0]?.[2] ?? quoted[0]?.[3])?.trim() || null;
    line = line.replace(QUOTED, ' ');
  }

  const words = line.trim().split(/\s+/).filter(Boolean);
  const plain = [];

  for(const w of words) {
    if(w.startsWith('--')) return { error: `options are written name=value: ${w.slice(2)}` };
    const option = /^(state|only|preload|ctx|max-chars|model)=(.*)$/s.exec(w);
    if(!option) {
      plain.push(w);
      continue;
    }

    const [, name, value] = option;
    if(name === 'state') {
      if(value !== 'on' && value !== 'off') return { error: `state is on or off, not "${value}"` };
      spec[value === 'off' ? 'noState' : 'withState'] = true;
    } else if(name === 'model') {
      if(!value) return { error: 'model= takes a local ollama model' };
      spec.model = value;
    } else if(name === 'only') {
      const list = value.split(',').filter(Boolean);
      const bad = list.find(x => !SECTIONS.includes(x));
      if(!list.length || bad) return { error: `only= takes ${SECTIONS.join(',')}${bad ? `, not "${bad}"` : ''}` };
      spec.sections = SECTIONS.filter(x => list.includes(x));
    } else {
      const n = number(`${name}=`, value);
      if(n.error) return n;
      spec[name === 'max-chars' ? 'chars' : name] = n;
    }
  }

  if(MODES.includes(plain[0])) spec.mode = plain.shift();

  /* save FILE and from FILE [CHARS]: the rest is a path, spaces allowed */
  if(spec.mode === 'save' || spec.mode === 'from') {
    if(spec.mode === 'from' && plain.length > 1 && isCount(plain[plain.length - 1])) spec.chars = parseCount(plain.pop());
    spec.file = plain.join(' ') || null;
    if(spec.mode === 'from' && !spec.file) return { error: 'usage: /brief from FILE [CHARS]' };
  } else if(spec.mode === 'report') {
    spec.turns = plain[0] === 'all' || !plain.length ? Infinity : +plain[0];
    if(plain.length > 1 || (plain.length && !/^(all|[1-9]\d*)$/.test(plain[0]))) return { error: 'usage: /brief report [N|all]' };
  } else {
    for(const w of plain) {
      if(w === 'refresh') spec.refresh = true;
      else if(isCount(w)) spec.chars = parseCount(w);
      else return { error: `"${w}" is not a mode, a size or refresh (/help brief)` };
    }
  }

  if(spec.model && ['show', 'save', 'copy', 'report'].includes(spec.mode)) return { error: `model= is for a brief a model writes, not ${spec.mode}` };
  if(spec.focus && spec.mode && spec.mode !== 'explore' && spec.mode !== 'recon') return { error: `a focus text is for explore or recon, not ${spec.mode}` };

  if(spec.withState && !spec.sections.includes('state')) spec.sections = SECTIONS.filter(s => s === 'state' || spec.sections.includes(s));
  if(spec.noState) spec.sections = spec.sections.filter(s => s !== 'state');
  spec.state = spec.sections.includes('state');

  return spec;
}

/** 'can call tools' | 'cannot call tools' | 'tool support unknown', as the server lists it */
export async function toolSupport(client) {
  const caps = await client.capabilities?.();
  return caps ? (caps.includes('tools') ? 'can call tools' : 'cannot call tools') : 'tool support unknown';
}
