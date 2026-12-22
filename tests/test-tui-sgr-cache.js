import { cellMap } from '../lib/tui/theme-cellmap.js';
import { setColor, getColor } from '../lib/palette.js';
const check = (what, ok) => { if(!ok) throw new Error(`test-tui-sgr-cache: ${what}`); };

/* (a) calling cellMap twice for the same width returns an identical result */
const a = cellMap(80);
const b = cellMap(80);
check('two calls same width return identical rows', a.rows === b.rows);
check('two calls return equal width', a.width === b.width && b.width === 80);

/* (b) after a theme change (setColor) the cached result is invalidated and reflects the new colour */
const prev = getColor('NET_DOWN');
setColor('NET_DOWN', '#112233');
const c = cellMap(80);
check('theme change invalidates cache', c.rows !== a.rows);
setColor('NET_DOWN', prev);
const d = cellMap(80);
check('restore still returns valid rows', d.rows.length === a.rows.length);

console.log('test-tui-sgr-cache: ok');
