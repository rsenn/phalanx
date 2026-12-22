/* test-model-pin.js: a model chosen by name is asked again on the next turn after failover moved the last one (lib/failover/pin.js). */
import { pinModel, noteDisplaced, pinRestore } from '../lib/failover/pin.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-model-pin: ${what}`);
};

const o = { model: 'gemini' };
check('no pin: nothing to restore', pinRestore(o) === null);
pinModel(o, 'gemini');
check('pinned, not displaced', pinRestore(o) === null);

noteDisplaced(o, 'gemini', 'qwen');
o.model = 'qwen';
check('failover moved off the pin: restore it', pinRestore(o) === 'gemini');

noteDisplaced(o, 'qwen', 'glm'); /* a second hop */
o.model = 'glm';
check('chained failover still restores the pin', pinRestore(o) === 'gemini');

o.model = 'other'; /* the user switched meanwhile (/model next) */
check('a later user switch cancels the restore', pinRestore(o) === null);

pinModel(o, 'a');
noteDisplaced(o, 'x', 'y'); /* a round that never started on the pin */
o.model = 'y';
check('unrelated hop does not restore', pinRestore(o) === null);

noteDisplaced(o, 'a', 'a');
check('no move, no note', pinRestore(o) === null);
console.log('test-model-pin: ok');
