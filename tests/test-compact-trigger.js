/* test-compact-trigger.js: the compaction trigger reads the model's own token count */
import { usedTokens, shouldCompact } from '../lib/failover/compact-trigger.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-compact-trigger: ${what}`); process.exit(1); }
};

check('the larger wins', usedTokens({ estimate: 21000, lastPrompt: 27500 }) === 27500 && usedTokens({ estimate: 30000, lastPrompt: 27500 }) === 30000);
check('unknown count', usedTokens({ estimate: 5 }) === 5 && usedTokens({ estimate: 5, lastPrompt: 0 }) === 5 && usedTokens({ estimate: 5, lastPrompt: NaN }) === 5);
check('84% of 32768 compacts at 80', shouldCompact({ used: 27500, window: 32768, compactAt: 80 }));
check('the estimate alone would not', !shouldCompact({ used: usedTokens({ estimate: 21000 }), window: 32768, compactAt: 80 }));
check('no window, compactAt 0', !shouldCompact({ used: 9e9, window: 0, compactAt: 80 }) && !shouldCompact({ used: 9e9, window: 100, compactAt: 0 }));
console.log('ok test-compact-trigger');
