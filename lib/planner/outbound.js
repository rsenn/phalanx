/* Outbound: the one filter in front of the planner, which is a website.
 *
 * ```js
 * const out = makeOutbound({ root, home, neverSend: ['secrets/', '*.csv', '=Acme GmbH'] });
 * out.hidden('secrets/a.txt');   // true
 * out.clean(`${root}/x.js Acme GmbH`); // './x.js [redacted]'
 * ```
 *
 *   never-send line  meaning
 *   dir/             everything under dir
 *   *.csv, a/b.txt   a path, `*` within one name, `**` across
 *   =some text       that text is blanked wherever it appears
 */

const KEYS = /(sk-[\w-]{20,}|gh[pousr]_\w{30,}|github_pat_\w{40,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|xox[abprs]-[\w-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$))/g;
const ASSIGNED = /((?:api[_-]?key|secret|token|passw(?:or)?d)["']?\s*[:=]\s*)(["'])[^"'\s]{8,}\2/gi;
const URL_LOGIN = /(\w+:\/\/)[^/\s:@]+:[^/\s@]+@/g;
const EMAIL = /\b[\w.+-]+@[\w-]+(\.[\w-]+)*\.[a-z]{2,}\b/gi;

export const NEVER_SEND_FILE = '.phalanx-never-send';

const glob = line => {
  const body = line
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\0/g, '.*');

  return new RegExp(line.endsWith('/') ? `(^|/)${body}` : `(^|/)${body}$`);
};

/* the lines of a never-send file, comments and blanks left out */
export const neverSendLines = text =>
  String(text ?? '')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));

export function makeOutbound({ root = '', home = '', neverSend = [] } = {}) {
  const paths = neverSend.filter(l => !l.startsWith('=')).map(glob),
    texts = neverSend.filter(l => l.startsWith('=') && l.length > 1).map(l => l.slice(1));
  const hidden = path => path === NEVER_SEND_FILE || paths.some(re => re.test(path));

  return {
    hidden,
    clean(text) {
      /* terminal colours mean nothing to a web chat */
      let s = String(text ?? '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

      /* the project and home directory name the user */
      if(root) s = s.split(root).join('.');
      if(home && home !== '/') s = s.split(home).join('~');
      for(const t of texts) s = s.split(t).join('[redacted]');

      /* a command's output can quote a hidden file line by line */
      if(paths.length) s = s.replace(/^(?:\.\/)?([^\s:]+):\d+[:-].*$/gm, (line, path) => (hidden(path) ? '[line of a file that is not sent]' : line));

      return s.replace(KEYS, '[redacted]').replace(ASSIGNED, '$1$2[redacted]$2').replace(URL_LOGIN, '$1[redacted]@').replace(EMAIL, '[email]');
    },

    /* replace `old` with `to` in `text`, tolerating that the planner saw `old` masked.
     * an exact match wins; else exactly one line compares equal to it after clean().
     * in the replacement an added `[email]` becomes the file's one address, an added
     * `[redacted]` is refused. returns { text } or { error }. */
    matchMasked(text, old, to, { newFile = false } = {}) {
      const src = String(text ?? '');
      if(newFile) {
        if(/\[redacted\]|\[email\]/.test(String(to ?? ''))) return { error: 'a new file holds a masked placeholder' };
        return { text: String(to ?? '') };
      }

      let out;
      if(src.includes(old)) {
        if(src.split(old).length !== 2) return { error: `"old" occurs ${src.split(old).length - 1} times, add context` };
        out = src.replace(old, String(to ?? ''));
      } else {
        /* the planner may have seen a masked line: an exact match is tried first */
        const lines = src.split('\n'),
          want = this.clean(old),
          place = [];
        for(let i = 0; i < lines.length; i++) if(this.clean(lines[i]) === want) place.push(i);
        if(place.length !== 1) return { error: place.length ? `${place.length} lines read the masked text, add context` : `"old" is not in the file` };

        const copy = lines.slice();
        copy[place[0]] = String(to ?? '');
        out = copy.join('\n');
      }

      /* a masked added line: an e-mail is the file's one address, a redaction is refused */
      if(/\[redacted\]/.test(out)) return { error: 'the added text holds a masked secret' };
      if(out.includes('[email]')) {
        const addrs = src.match(/\b[\w.+-]+@[\w-]+(\.[\w-]+)*\.[a-z]{2,}\b/gi) ?? [];
        if(addrs.length !== 1) return { error: addrs.length ? `${addrs.length} addresses, which one is meant` : 'no address in the file' };
        out = out.split('[email]').join(addrs[0]);
      }
      return { text: out };
    },
  };
}
