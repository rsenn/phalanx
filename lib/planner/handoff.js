/**
 * plannerHandoff: the document that primes a planner chat by hand: rules,
 * then this project, the goals and the first recon request. No model call.
 *
 * ```js
 * const text = plannerHandoff({ base, root: '/src/x', files: 'lib/ (3)', goals: 'fix the build', model, lessons });
 * ```
 *
 *   string    base     the user's own rules; empty: RULES
 *   string    root     project directory
 *   string    files    the short file list of recon's index()
 *   string    goals    what the user wants; empty: the planner asks
 *   string    model    the model that does the tasks
 *   string[]  lessons  what was learned about steering it
 *
 *   returns  the text to paste
 */
import { loadFile } from 'std';
import { realpath } from 'quickjs:os';
import { configDir } from '../config.js';
import { listWithSubmodules } from '../project/project-brief.js';
import { lessonStore } from '../agent/lessons.js';
import { createRecon } from './recon.js';
import { makeOutbound, neverSendLines } from './outbound.js';

export const RULES = `You plan, another model does the work. You cannot reach this machine: you see only what is pasted to you.

- recon first. ask for bounded commands, one per line (rg, grep, ls, cat, head, git log/status/diff), no pipes
- never assume a file, a function or a line: quote what recon showed
- then write tasks, one per file, as \`cat >task-N-slug.txt <<'EOF'\` ... \`EOF\`
- a task starts with the lines id:, files:, create:, check:, depends:, then a blank line and the text
- the text names exact anchors (file, symbol, quoted line) and leaves no choice open
- if an anchor is not found the worker stops and reports it, it does not guess`;

const ASK = 'Start with recon: give the commands you want run, in one code block. Plan nothing yet.';

export function plannerHandoff({ base = '', root, files = '', goals = '', model = '', lessons = [] }) {
  const part = (title, body) => (body ? `## ${title}\n\n${body}` : null);

  return [
    base.trim() || RULES,
    part('Project', `root: ${root}\n\n${files}`.trim()),
    part(`Worker${model ? `: ${model}` : ''}`, lessons.map(l => `- ${l}`).join('\n')),
    part('Goals', goals.trim() || 'Not given: ask what I want before any recon.'),
    part('First step', ASK),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/* plannerHandoff() for the project at root: its file list, the lessons of
 * the worker model, ~/.config/phalanx/planner-handoff.md as the rules.
 * names in .phalanx-never-send are left out and the text is redacted */
export async function projectHandoff({ root, model = '', goals = '' }) {
  const outbound = makeOutbound({ root: realpath(root)[0], neverSend: neverSendLines(loadFile(`${root}/.phalanx-never-send`)) });
  const { files, submodules, tracked } = await listWithSubmodules(root);
  const recon = createRecon({ root, submodules, tracked, hidden: outbound.hidden, files: files.filter(p => !outbound.hidden(p)), read: p => loadFile(`${root}/${p}`), realpath: p => (realpath(p)[1] ? null : realpath(p)[0]) });
  const [full, short] = recon.index().variants;

  return outbound.clean(
    plannerHandoff({
      base: loadFile(`${configDir()}/planner-handoff.md`) ?? '',
      root,
      files: (full.text.length > 4000 ? short.text.slice(0, 4000) : full.text),
      goals,
      model,
      lessons: lessonStore(model).list(),
    }),
  );
}
