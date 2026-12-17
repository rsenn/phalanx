/* build-id: which code wrote a log row, as a short string.
 *
 *   buildId()  "fb88019" or "fb88019-dirty" (git, source tree), the text
 *              of BUILD_ID next to the install (cmake --install writes
 *              it), else "unknown"
 */
import * as std from 'std';
import * as os from 'quickjs:os';

let cached;

export function buildId() {
  if(cached) return cached;

  const dir = import.meta.url.replace(/^file:\/\//, '').replace(/\/[^/]*$/, '');

  /* installed: <prefix>/lib/phalanx/[<group>/]x.js, BUILD_ID in <prefix>/share/phalanx; source root: ../BUILD_ID */
  for(const rel of ['../../share/phalanx/BUILD_ID', '../../../share/phalanx/BUILD_ID', '../BUILD_ID', '../../BUILD_ID', '../share/phalanx/BUILD_ID']) {
    const t = std.loadFile(`${dir}/${rel}`);
    if(t) return (cached = t.trim());
  }

  try {
    const f = std.popen(`git -C '${dir}' describe --always --dirty 2>/dev/null`, 'r');
    const out = f.readAsString().trim();
    f.close();
    if(out) return (cached = out);
  } catch(e) {}

  return (cached = 'unknown');
}
