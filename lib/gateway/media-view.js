/* media-view: the gateway's media models (GET /api/media) as text
 *
 * ```js
 * mediaText(rows, ['image', 'flux*'], 100);  // usable image models named flux*
 * mediaText(rows, [], 100);                  // how many of each kind
 * mediaText(rows, ['tts'], 100, usage);      // with requests per model
 * ```
 */

import { compactTable } from '../session/usage-stats.js';
import { modelGlobRe, isModelGlob } from '../match.js';

/* the command's word for each modality of the dashboard */
export const MEDIA_KINDS = { image: 'image', video: 'video', tts: 'audio', stt: 'transcription' };

const usable = m => m.enabled && m.keyCount > 0;

/* what an image model does with a source picture: 'mask' (edits, also a
 * region of it), 'yes' or '-'. No endpoint reports it: this mirrors
 * canEditImageRow of the gateway. */
export const editsImages = m => (m.platform === 'aihorde' ? 'mask' : m.platform === 'cloudflare' && /flux-2/.test(m.modelId) ? 'yes' : '-');

/* `text` in lines of `width` columns at most, broken between words */
function wrap(text, width) {
  const lines = [''];
  for(const word of String(text).split(/\s+/).filter(Boolean)) {
    const at = lines.length - 1;
    if(!lines[at]) lines[at] = word;
    else if(lines[at].length + 1 + word.length <= width) lines[at] += ` ${word}`;
    else lines.push(word);
  }
  return lines;
}

/* the model ids are what /image takes, so only the quota label gives way */
function mediaTable(found, { kind, all, used, width }) {
  const word = m => Object.keys(MEDIA_KINDS).find(k => MEDIA_KINDS[k] === m.modality);
  const columns = [
    ['model', m => m.modelId],
    ['provider', m => m.platform],
    !kind && ['kind', word],
    kind === 'image' && ['edit', editsImages],
    used && ['today', m => String(used.get(m.id)?.requestsToday ?? 0)],
    used && ['month', m => String(used.get(m.id)?.requestsMonth ?? 0)],
    all && ['usable', m => (usable(m) ? 'yes' : m.enabled ? 'no key' : 'off')]
  ].filter(Boolean);
  const head = [...columns.map(c => c[0]), 'quota'];
  const cells = found.map(m => columns.map(c => c[1](m)));
  const left = head.slice(0, -1).reduce((sum, h, c) => sum + Math.max(h.length, ...cells.map(r => r[c].length)) + 1, 0);
  const room = Math.max(24, width - left);
  const body = found.flatMap((m, i) => wrap(m.quotaLabel ?? '', room).map((line, n) => [...(n ? columns.map(() => '') : cells[i]), line]));

  return compactTable([head, ...body], left + room, head.length - 1, [], (r, c, text) => (r === 0 ? `\x1b[1m${text}\x1b[0m` : text)).join('\n');
}

export function mediaText(rows, words = [], width = 100, usage = null) {
  const kind = MEDIA_KINDS[words[0]] ? words[0] : null;
  const rest = words.slice(kind ? 1 : 0);
  const all = rest.includes('all');
  const filter = rest.filter(w => w !== 'all').join(' ');

  if(!kind && !filter) {
    const body = Object.entries(MEDIA_KINDS).map(([k, modality]) => {
      const of = rows.filter(m => m.modality === modality);
      return [k, String(of.filter(usable).length), String(of.length)];
    });
    const counts = compactTable([['kind', 'usable', 'listed'], ...body], width, 0, [0, 7, 7], (r, c, text) => (r === 0 ? `\x1b[1m${text}\x1b[0m` : text)).join('\n');
    return `${counts}\n\n/gateway media image|video|tts|stt [FILTER] [all]`;
  }

  const re = filter && isModelGlob(filter) ? modelGlobRe(filter) : null;
  const named = m => !filter || [m.modelId, m.platform, m.displayName ?? ''].some(t => (re ? re.test(t) : t.toLowerCase().includes(filter.toLowerCase())));
  const found = rows
    .filter(m => (kind ? m.modality === MEDIA_KINDS[kind] : Object.values(MEDIA_KINDS).includes(m.modality)) && (all || usable(m)) && named(m))
    .sort((a, b) => a.modality.localeCompare(b.modality) || a.modelId.localeCompare(b.modelId) || a.platform.localeCompare(b.platform));

  if(!found.length) return `no ${all ? '' : 'usable '}media model matches${all ? '' : ' (add "all" for those without a key or disabled)'}`;

  const used = usage && new Map(usage.map(u => [u.id, u]));
  const hint = kind === 'image' ? '\n/image --model ID uses one, /model image ID keeps it; edit: it takes a source picture, mask: also a region' : '';

  return `${mediaTable(found, { kind, all, used, width })}\n\n${found.length} model(s)${hint}`;
}
