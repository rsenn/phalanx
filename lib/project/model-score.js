/* model-score: mechanical checks of a text a local model wrote, against what
 * it was written from. They count paths, not whether the text is right.
 *
 * ```js
 * scorePaths('see `lib/a.js`, lib/no.js', new Set(['lib/a.js']))
 * // { named: 2, real: 1, invented: ['lib/no.js'] }
 * ```
 */
const PATH = /(?<![\w/.~-])(?:~?\/)?[\w.-]*[\w-](?:\/[\w.-]*[\w-])*\.(?:c|h|cpp|js|mjs|ts|py|md|txt|json|sh|cmake|html|css|yaml|yml)(?![\w/])/g;

/** the file names with a known extension in `text`, each once */
export const pathsIn = text => [...new Set(String(text).match(PATH) ?? [])];

/** `name` is one of `known`, or the tail of one */
const isKnown = (name, known) => known.has(name) || [...known].some(k => k.endsWith(`/${name}`) || name.endsWith(`/${k}`));

/* how many of the paths `text` names are in `known`, and which are not.
 *
 *   string  text   what the model wrote
 *   Set     known  the paths that exist
 */
export function scorePaths(text, known) {
  const named = pathsIn(text);
  const invented = named.filter(n => !isKnown(n, known));
  return { named: named.length, real: named.length - invented.length, invented };
}

/** how many of the `wanted` files `text` mentions, by their base name */
export const recall = (text, wanted) => wanted.filter(w => String(text).includes(w.slice(w.lastIndexOf('/') + 1))).length;

/** where `model` sits, from `ollama ps` output: '100% GPU', '12%/88% CPU/GPU', null when not loaded */
export function placement(ps, model) {
  const name = model.includes(':') ? model : `${model}:latest`;
  const line = String(ps).split('\n').find(l => l.startsWith(`${name} `));
  return line?.match(/\d+%(\/\d+%)? (CPU\/GPU|GPU|CPU)/)?.[0] ?? null;
}

/* the file size of `model` in MiB from `ollama list` output, null if absent.
 *
 * ```js
 * fileMiB('a:latest  x1  7.9 GB  2 days ago', 'a') // 7534
 * ```
 */
export function fileMiB(list, model) {
  const name = model.includes(':') ? model : `${model}:latest`;
  const m = String(list).split('\n').find(l => l.startsWith(`${name} `))?.match(/([\d.]+) (MB|GB)/);
  return m ? Math.round((m[1] * (m[2] === 'GB' ? 1e9 : 1e6)) / 2 ** 20) : null;
}
