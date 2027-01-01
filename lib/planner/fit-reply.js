/* fitReply: the answers to all calls of a planner turn, as one message of at
 * most max characters.
 *
 * ```js
 * const r = fitReply([{ title: 'grep watchRound', variants: [wide, normal, narrow], start: 1 }], 12000);
 * r.text;         // the message
 * r.used;         // index of the variant each call ended on
 * ```
 *
 *   variants  { text, note } from the widest to the narrowest
 *   start     the variant asked for
 *
 *   an answer too long in its narrowest variant is cut after a whole line
 */

const CUT = '\n[cut: ask for a narrower range]\n';

export function fitReply(items, max) {
  const used = items.map(it => it.start ?? 0),
    block = (it, i) => {
      const v = it.variants[used[i]];
      return `## ${it.title}${v.note ? ` (${v.note})` : ''}\n${v.text}\n`;
    },
    size = () => items.reduce((n, it, i) => n + block(it, i).length, 0),
    bySize = () => items.map((it, i) => [block(it, i).length, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  /* too large: narrow the largest one that still can be */
  while(size() > max) {
    const i = bySize()
      .reverse()
      .find(([, i]) => used[i] < items[i].variants.length - 1)?.[1];

    if(i === undefined) break;
    used[i]++;
  }

  /* too small: widen, the smallest first, while it still fits */
  for(let grew = true; grew; ) {
    grew = false;

    for(const [len, i] of bySize()) {
      if(!used[i]) continue;
      used[i]--;
      if(size() <= max && block(items[i], i).length > len) {
        grew = true;
        break;
      }
      used[i]++;
    }
  }

  /* still too large: share the room, small answers go whole */
  let blocks = items.map(block);

  if(size() > max) {
    let room = max,
      left = items.length;

    for(const [len, i] of bySize()) {
      const share = Math.floor(room / left--);

      if(len > share) {
        const head = blocks[i].slice(0, Math.max(0, share - CUT.length)),
          end = head.lastIndexOf('\n');

        /* a single line longer than the room is cut inside */
        blocks[i] = ((end > head.indexOf('\n') ? head.slice(0, end) : head) + CUT).slice(0, share);
      }
      room -= blocks[i].length;
    }
  }

  return { text: blocks.join(''), used };
}
