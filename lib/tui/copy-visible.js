/* copy what the transcript shows: replies, reasoning and tool calls as plain text.
 *
 *   const s = visibleSlice(hist, kinds, soft, owner, scrollOff, height, verbose);
 *   joinBlocks(extractBlocks(hist, kinds, soft, owner, s.first, s.last, { replyMark: '≋≈☼ ', verbose }))
 */
import { stripAnsi } from 'terminal';

/* a line of kind 0 always shows, 1 only in the verbose view, 2 only outside it */
const shows = (kind, verbose) => kind === 0 || (kind === 1) === !!verbose;

/* the rows that are on screen, as an index range of the history
 *
 *   Array   hist, kinds, soft, owner  the parallel transcript arrays
 *   number  scrollOff                 rows up from the bottom, 0 follows the end
 *   number  height                    rows of transcript on screen
 *   boolean verbose                   the verbose view is on
 *
 *   returns  { first, last } indices into hist, or null when nothing shows
 */
export function visibleSlice(hist, kinds, soft, owner, scrollOff, height, verbose) {
  const shown = [];
  for(let i = 0; i < hist.length; i++) if(shows(kinds[i], verbose)) shown.push(i);

  const end = shown.length - Math.max(0, scrollOff | 0);
  if(end <= 0 || height <= 0) return null;
  return { first: shown[Math.max(0, end - height)], last: shown[end - 1] };
}

const REASONING = '◌ reasoning';
const RESULT = /^\s*⎿/;

/* the blocks of hist[first..last] in order
 *
 *   returns  [{ type: 'reply'|'reasoning'|'toolcall', text }]
 */
export function extractBlocks(hist, kinds, soft, owner, first, last, { replyMark = '', verbose = false } = {}) {
  const mark = stripAnsi(replyMark).trimEnd();
  const blocks = [];
  let cur = null;
  let curOwner = 0;

  for(let i = first; i <= last; i++) {
    if(!shows(kinds[i], verbose)) continue;
    const text = stripAnsi(hist[i] ?? '');

    /* a soft-wrapped row continues the row before it */
    if(soft[i] && cur) {
      cur.text += text;
      continue;
    }

    if(text.startsWith(REASONING)) {
      cur = { type: 'reasoning', text };
      curOwner = owner[i] ?? 0;
      blocks.push(cur);
    } else if(text.startsWith('● ')) {
      cur = { type: 'toolcall', text };
      blocks.push(cur);
    } else if(mark && text.startsWith(mark)) {
      cur = { type: 'reply', text: text.slice(mark.length).trimStart() };
      curOwner = 0;
      blocks.push(cur);
    } else if(RESULT.test(text)) {
      cur = null;
    } else if(cur?.type === 'toolcall' && text.startsWith('  ')) {
      /* an argument of the call on its own row */
      cur.text += `\n${text}`;
    } else if(cur?.type === 'reasoning' && curOwner && owner[i] === curOwner) {
      cur.text += `\n${text}`;
    } else if(cur?.type === 'reply' && !owner[i]) {
      cur.text += `\n${text}`;
    } else cur = null;
  }

  return blocks.map(b => ({ ...b, text: b.text.replace(/\s+$/, '') })).filter(b => b.text);
}

/** the blocks as one text, a blank line between them */
export const joinBlocks = blocks => blocks.map(b => b.text).join('\n\n');
