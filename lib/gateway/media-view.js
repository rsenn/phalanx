/* media-view: the gateway's media models (GET /api/media) as text
 *
 * ```js
 * mediaText(rows, ['image', 'flux*'], 100);  // usable image models named flux*
 * mediaText(rows, [], 100);                  // how many of each kind
 * ```
 */

import { compactTable } from '../session/usage-stats.js';
import { modelGlobRe, isModelGlob } from '../match.js';

/* the command's word for each modality of the dashboard */
export const MEDIA_KINDS = { image: 'image', video: 'video', tts: 'audio', stt: 'transcription' };

const usable = m => m.enabled && m.keyCount > 0;

export function mediaText(rows, words = [], width = 100) {
  const kind = MEDIA_KINDS[words[0]] ? words[0] : null;
  const rest = words.slice(kind ? 1 : 0);
  const all = rest.includes('all');
  const filter = rest.filter(w => w !== 'all').join(' ');
  const table = (head, body, shrink, widths) => compactTable([head, ...body], width, shrink, widths, (r, c, text) => (r === 0 ? `\x1b[1m${text}\x1b[0m` : text)).join('\n');

  if(!kind && !filter) {
    const body = Object.entries(MEDIA_KINDS).map(([k, modality]) => {
      const of = rows.filter(m => m.modality === modality);
      return [k, String(of.filter(usable).length), String(of.length)];
    });
    return `${table(['kind', 'usable', 'listed'], body, 0, [0, 7, 7])}\n\n/gateway media image|video|tts|stt [FILTER] [all]`;
  }

  const re = filter && isModelGlob(filter) ? modelGlobRe(filter) : null;
  const named = m => !filter || [m.modelId, m.platform, m.displayName ?? ''].some(t => (re ? re.test(t) : t.toLowerCase().includes(filter.toLowerCase())));
  const found = rows
    .filter(m => (kind ? m.modality === MEDIA_KINDS[kind] : Object.values(MEDIA_KINDS).includes(m.modality)) && (all || usable(m)) && named(m))
    .sort((a, b) => a.modality.localeCompare(b.modality) || a.modelId.localeCompare(b.modelId) || a.platform.localeCompare(b.platform));

  if(!found.length) return `no ${all ? '' : 'usable '}media model matches${all ? '' : ' (add "all" for those without a key or disabled)'}`;

  const word = m => Object.keys(MEDIA_KINDS).find(k => MEDIA_KINDS[k] === m.modality);
  const body = found.map(m => [m.modelId, m.platform, ...(kind ? [] : [word(m)]), ...(all ? [usable(m) ? 'yes' : m.enabled ? 'no key' : 'off'] : []), m.quotaLabel ?? '']);
  const head = ['model', 'provider', ...(kind ? [] : ['kind']), ...(all ? ['usable'] : []), 'quota'];
  return `${table(head, body, 0, [0, 14, ...(kind ? [] : [6]), ...(all ? [7] : []), 40])}\n\n${found.length} model(s)`;
}
