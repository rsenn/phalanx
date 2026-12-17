/* test-likely-models.js: likelyModelsNow (lib/gateway/model-pick.js) must not read main()'s local `opts`:
   the request reserve is a parameter. Reproduced by running the function in a scope without `opts`
   and routes that carry quota data (then the filter reaches the reserve expression). */
import { loadFile } from 'std';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-likely-models: ${what}`);
};

const src = loadFile('lib/gateway/model-pick.js');
check('model-pick.js found', !!src);

/* extract the whole function (brace matching from its opening brace) */
const at = src.indexOf('function likelyModelsNow(');
check('function found', at > 0);
let i = src.indexOf('{', at), depth = 0, end = -1;

for(let j = i; j < src.length; j++) {
  if(src[j] === '{') depth++;
  else if(src[j] === '}') {
    depth--;
    if(!depth) { end = j + 1; break; }
  }
}
check('function body found', end > i);
const fnSrc = src.slice(at, end);

check('does not read `opts`', !/\bopts\b/.test(fnSrc));

/* every module-level identifier the function touches, stubbed here: none of them is `opts` */
const left = new Map([
  ['g/m', 500],
  ['a/m', 10],
  ['b/m', 1],
]);
const S = {
  loadModalities: () => new Map(),
  exploration: null,
  standbyReady: () => false,
  standby: { id: null, bad: new Set() },
  modelInfo: () => ({}),
  capabilitiesOf: () => [],
  availability: {
    byModel: new Map([
      ['g/m', { left: 500 }],
      ['a/m', { left: 10 }],
      ['b/m', { left: 1 }],
    ]),
  },
  /* the real one returns a number (or null): requests left on the freest key of the day */
  requestsLeftOf: (avail, entry) => entry?.left ?? null,
  tightestLimit: () => null,
  rateOf: () => 0,
  fmtNum: n => String(n),
  dim: t => t,
  ago: () => '',
  fmtAgo: () => '',
  ratingCell: r => String(r),
  strengthColor: t => t,
  fgHex: (c, t) => t ?? '',
  ACCENT: '',
  OK: '',
  SPENT: '',
  ERROR: '',
  WARN: '',
  leftCell: id => String(left.get(id) ?? 0),
  quotaMark: () => '(m)',
  routeQueue: { queue: [] },
};

S.runtime = { availability: S.availability, exploration: null }; /* the function reads both from runtime */

const NAMES = [...Object.keys(S), 'leftStub'];
const make = new Function(...NAMES, `${fnSrc}\nreturn likelyModelsNow;`);
const likelyModelsNow = make(...Object.values(S), left);

const list = [
  { name: 'g/m', rowKeys: ['g/m'] },
  { name: 'a/m', rowKeys: ['a/m'] },
  { name: 'b/m', rowKeys: ['b/m'] },
];
const now = Date.now();

/* all=true so the rating filter passes; the reserve filters by the freest key's requests left */
const kept = likelyModelsNow(list, 8, now, true, 3).map(x => x.name);
check('reserve 3 keeps left 500 and 10', JSON.stringify(kept) === JSON.stringify(['a/m', 'g/m']));
check('reserve 10 keeps only left 500', likelyModelsNow(list, 8, now, true, 10).length === 1);
check('reserve 0 keeps every route', likelyModelsNow(list, 8, now, true, 0).length === 3);
