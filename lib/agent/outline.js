/**
 * outline: the function, class and heading lines of a file with their line numbers, so a model finds the
 * place it wants without paging through the file.
 *
 * ```js
 * outlineOf(text, 'src/builtin/tar.c')
 * // "324: static int tar_step_create(struct tar *t, ...)\n401: static void tar_close(...)"
 * ```
 *
 *   string  text  the file's text
 *   string  path  its name; the extension picks the rules (c h cpp js mjs ts py sh md)
 *   number  max   most lines returned (default 400)
 *
 *   returns  "N: line" rows, one per definition, '(nothing found)' when no rule matches
 */
const RULES = {
  c: [/^[A-Za-z_][\w\s*]*[\s*]\**[A-Za-z_]\w*\s*\([^;]*$/, /^(?:typedef\s+)?(?:struct|enum|union)\s+\w+\s*\{?$/, /^#define\s+\w+/],
  js: [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+\w+/, /^\s*(?:export\s+)?class\s+\w+/, /^(?:export\s+)?(?:const|let)\s+\w+\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>/, /^\s{2}(?:async\s+)?(?:static\s+)?#?\w+\s*\([^)]*\)\s*\{$/],
  py: [/^\s*(?:async\s+)?def\s+\w+/, /^\s*class\s+\w+/],
  sh: [/^\s*(?:function\s+)?\w+\s*\(\)\s*\{?/],
  md: [/^#{1,4}\s+\S/],
};
const KIND = { c: 'c', h: 'c', cc: 'c', cpp: 'c', hpp: 'c', js: 'js', mjs: 'js', cjs: 'js', ts: 'js', py: 'py', sh: 'sh', md: 'md' };

export function outlineOf(text, path, max = 400) {
  const rules = RULES[KIND[String(path).split('.').pop().toLowerCase()]];
  if(!rules) return '(no outline for this file type: use grep -n)';

  const rows = [];
  String(text).split('\n').forEach((l, i) => {
    if(rows.length < max && rules.some(r => r.test(l)) && !/^\s*(?:if|for|while|switch|return|else)\b/.test(l)) rows.push(`${i + 1}: ${l.trim().slice(0, 140)}`);
  });

  return rows.length ? rows.join('\n') : '(nothing found)';
}
