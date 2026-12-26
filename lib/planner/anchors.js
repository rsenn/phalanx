/* anchors of a planner task, checked before the task runs.
 *
 * ```
 * anchor: lib/agent/watch.js:88
 * anchor: lib/agent/watch.js:88 | if(round.done)
 * anchor: lib/agent/watch.js  export function watchRound(state, round)
 * ```
 */

const inside = p => p && !p.startsWith('/') && !p.split('/').includes('..');
const squash = s => s.replace(/\s+/g, ' ').trim();

/* every "anchor:" line of a reply -> { path, line, text } or { path, signature } */
export function parseAnchors(reply) {
  const out = [];

  for(const [, body] of String(reply ?? '').matchAll(/^[ \t>*-]*anchor:[ \t]*(.+?)[ \t]*$/gim)) {
    /* only backticks around the whole anchor or the path are markup */
    const rest = body.replace(/^`([\s\S]*)`$/, '$1').replace(/^`([^`\s]+)`/, '$1'),
      numbered = /^(\S+?):(\d+)(?:\s*\|\s*|\s+|$)(.*)$/.exec(rest),
      named = /^(\S+)\s+(.+)$/.exec(rest);

    if(numbered) out.push({ path: numbered[1], line: +numbered[2], text: numbered[3] });
    else if(named) out.push({ path: named[1], signature: named[2] });
    else out.push({ path: rest, signature: '' });
  }
  return out;
}

/* find an anchor in the file it names.
 *
 *   object    anchor  from parseAnchors
 *   Function  read    (path) => text, or null when there is no such file
 *
 *   returns  { ok: true, path, line, text, moved } or { ok: false, path, error }
 */
export function checkAnchor(anchor, read) {
  const { path, signature, text } = anchor,
    fail = error => ({ ok: false, path, error });

  if(!inside(path)) return fail('not a path inside the project');
  const source = read(path);
  if(source == null) return fail('no such file');

  const lines = source.split('\n'),
    found = (i, moved) => ({ ok: true, path, line: i + 1, text: lines[i], moved }),
    matching = want => lines.map(squash).flatMap((l, i) => (l.includes(want) ? [i] : []));

  if(anchor.line !== undefined) {
    const at = anchor.line - 1,
      want = squash(text ?? '');

    /* without its text a stale number cannot be noticed */
    if(!want) return at >= 0 && at < lines.length ? { ...found(at, false), unverified: true } : fail(`no line ${anchor.line}`);
    if(squash(lines[at] ?? '').includes(want)) return found(at, false);

    const hits = matching(want);
    return hits.length == 1 ? found(hits[0], true) : fail(hits.length ? `${hits.length} lines read "${want}"` : `no line reads "${want}"`);
  }

  if(!signature) return fail('needs :line or a signature');
  const hits = matching(squash(signature));
  return hits.length == 1 ? found(hits[0], false) : fail(hits.length ? `${hits.length} matches for "${signature}"` : `nothing matches "${signature}"`);
}
