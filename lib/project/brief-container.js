/* brief-container: a root that only holds other projects. Walking it would
 * describe one child as the whole, so it gets one line per child instead.
 *
 * ```js
 * if(isContainerRoot(root)) console.log(await containerBrief(root, 6000));
 * ```
 */
import { readdir, stat, S_IFDIR, S_IFMT } from 'quickjs:os';
import { listToFile } from './project-brief.js';

const MIN_REPOS = 3;

const isDir = p => {
  const [st] = stat(p);
  return !!st && (st.mode & S_IFMT) === S_IFDIR;
};
const exists = p => !!stat(p)[0];

/** no .git here, and at least MIN_REPOS child directories that are repos, half of all or more */
export function isContainerRoot(root) {
  if(exists(`${root}/.git`)) return false;

  const dirs = (readdir(root)[0] ?? []).filter(n => !n.startsWith('.') && isDir(`${root}/${n}`));
  const repos = dirs.filter(n => exists(`${root}/${n}/.git`)).length;

  return repos >= MIN_REPOS && repos * 2 >= dirs.length;
}

/* name, file count, manifest, first text line of the README; one line a child */
const LOOP = `for d in */; do d=\${d%/}; [ -e "$d/.git" ] || continue
m=; for f in package.json Cargo.toml pyproject.toml CMakeLists.txt meson.build Makefile; do [ -f "$d/$f" ] && { m=$f; break; }; done
r=; for f in "$d"/README*; do [ -f "$f" ] && { r=$(sed -n 's/^[#=[:space:]]*//; /[[:alnum:]]/{p;q}' "$f" | cut -c1-90 | tr '\\t' ' '); break; }; done
printf '%s\\t%s\\t%s\\t%s\\n' "$d" "$(git -C "$d" ls-files | wc -l)" "$m" "$r"; done`;

/** the children grouped by manifest, at most `size` characters, then `+N more` */
export async function containerBrief(root, size) {
  const { text } = await listToFile(LOOP, root);
  const rows = text.split('\n').filter(Boolean).map(l => l.split('\t'));
  const groups = new Map();
  for(const r of rows) (groups.get(r[2]) ?? groups.set(r[2], []).get(r[2])).push(r);

  const head = `Project brief (a directory of ${rows.length} git repositories, not one project; one line each. To know one, /cd into it and run /brief.)`;
  const count = r => r[1].trim();

  /* every child stays named while it can: README lines go first, then counts */
  const full = [...groups].sort((a, b) => b[1].length - a[1].length).flatMap(([m, list]) => [`\n${m || 'no manifest'} (${list.length}):`, ...list.map(r => `${r[0]}/ (${count(r)} files)${r[3] ? `: ${r[3]}` : ''}`)]);
  for(const lines of [full, full.map(l => l.replace(/( files\)).*$/, '$1')), [rows.map(r => r[0]).join(', ')]]) {
    const text = [head, ...lines].join('\n');
    if(text.length <= size) return text;
  }

  const names = [];
  for(const [name] of rows) {
    if(head.length + names.join(', ').length + name.length + 20 > size) break;
    names.push(name);
  }

  return `${head}\n${names.join(', ')}\n+${rows.length - names.length} more`;
}
