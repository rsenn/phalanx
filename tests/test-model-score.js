/* test-model-score.js: path counting of the model comparison */
import { pathsIn, scorePaths, recall, placement, fileMiB } from '../lib/project/model-score.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-model-score: ${what}`);
};

check('paths, once each', pathsIn('`lib/a.js`, (b.h), lib/a.js. e.g. v2.5').join() === 'lib/a.js,b.h');
const s = scorePaths('see lib/a.js and lib/no.js', new Set(['x/lib/a.js']));
check('real and invented', s.named === 2 && s.real === 1 && s.invented[0] === 'lib/no.js');
check('recall by base name', recall('wrote a.js', ['lib/a.js', 'lib/b.js']) === 1);
const ps = 'NAME           ID    SIZE      PROCESSOR          CONTEXT\na:latest       x1    1.2 GB    100% GPU           4096\nb:e4b          x2    9.9 GB    31%/69% CPU/GPU    8192\n';
check('placement', placement(ps, 'a') === '100% GPU' && placement(ps, 'b:e4b') === '31%/69% CPU/GPU' && placement(ps, 'c') === null);

const list = 'NAME        ID    SIZE      MODIFIED\na:latest    x1    7.9 GB    2 days ago\nb:e4b       x2    500 MB    now\n';
check('file size', fileMiB(list, 'a') === 7534 && fileMiB(list, 'b:e4b') === 477 && fileMiB(list, 'c') === null);

console.log('test-model-score: ok');
