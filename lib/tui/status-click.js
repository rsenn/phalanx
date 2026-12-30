/* status-click: the slash command under a column of the status row */
import { stringWidth } from 'terminal';

const CSI_SEQ = /\x1b\[[0-9;?]*[A-Za-z]/g;

/* the command shown at column x (1-based) of `row`, '' for none; its ⟳
   mark counts as part of it */
export function commandAt(row, x) {
  const plain = String(row ?? '').replace(CSI_SEQ, '');

  for(const m of plain.matchAll(/(?:⟳ )?(\/(?:help|restart))(?![\w-])/g)) {
    const from = stringWidth(plain.slice(0, m.index)) + 1;

    if(x >= from && x < from + stringWidth(m[0])) return m[1];
  }

  return '';
}
