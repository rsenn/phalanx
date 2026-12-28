/* task-search: the source files a task text points at, by its words. No
 * model: the harness looks first and hands a small model the result.
 *
 * ```js
 * (await searchTask('.', 'run_command without a command', 3))[0]
 * // { path: 'lib/agent/tool-requests.js', head: '...', hits: ['12: ...'] }
 * ```
 */
import { loadFile } from 'std';
import { listFiles } from './project-brief.js';

const STOP = new Set(
  'about after again also another does done each error file files first from have into its just least make many more most must name only other over same some should than that them then there these they this those what when where which while will with without would write written value using used reads read take taken before never new want change changes function constant constants say says happens implements'.split(' '),
);
/* the benchmark's own files hold the questions and their answers */
const OWN = /^(tools\/scenario|lib\/project\/scenario)/;

/* lowercase words of 4 letters and more, without filler and plural `s` */
export const taskWords = task => [...new Set((String(task).toLowerCase().match(/[a-z][a-z0-9_]{3,}/g) ?? []).map(w => w.replace(/(?<=[^s]{3})s$/, '')).filter(w => !STOP.has(w)))];

/* first words of the header comment */
export function headOf(text) {
  const said = /(?:\/\*\*?|\/\/)[\s*]*([^\n]+)/.exec(text.slice(0, 400))?.[1]?.replace(/\*\/.*$/, '') ?? '';
  return said.slice(0, 90);
}

/* the files that fit `task` best.
 *
 *   string  root   project directory
 *   string  task   prose
 *   number  count  files to return
 *
 *   returns  [{ path, head, hits }], best first; a hit is `line: text`
 */
export async function searchTask(root, task, count = 20) {
  const words = taskWords(task);
  const paths = (await listFiles(root)).filter(p => /^((lib|tools)\/.*|repl)\.js$/.test(p) && !OWN.test(p)).sort();
  const files = paths.map(path => {
    const text = loadFile(`${root}/${path}`) ?? '';
    const lines = text.split('\n').map(l => l.toLowerCase());
    return { path, text, lines, head: headOf(text), found: words.map(w => lines.reduce((n, l) => n + l.includes(w), 0)) };
  });
  /* a rare word says more than one that is everywhere */
  const weight = words.map((_, i) => Math.log((files.length + 1) / (files.filter(f => f.found[i]).length + 1)));
  const score = f => words.reduce((sum, w, i) => sum + weight[i] * (Math.log1p(f.found[i]) + (f.path.includes(w) || f.head.toLowerCase().includes(w) ? 2 : 0)), 0);
  const best = files
    .map(f => ({ ...f, score: score(f) }))
    .filter(f => f.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, count);
  return best.map(({ path, head, lines, text }) => {
    const raw = text.split('\n');
    const rank = lines.map((l, i) => [words.reduce((sum, w, k) => sum + (l.includes(w) ? weight[k] : 0), 0), i]).filter(([s]) => s > 0);
    const hits = rank
      .sort((a, b) => b[0] - a[0] || a[1] - b[1])
      .slice(0, 2)
      .map(([, i]) => `${i + 1}: ${raw[i].trim().slice(0, 100)}`);
    return { path, head, hits };
  });
}

/* `path: head` with the hit lines below */
export const hitList = found => found.map(f => [`${f.path}: ${f.head}`, ...f.hits.map(h => `    ${h}`)].join('\n')).join('\n');
