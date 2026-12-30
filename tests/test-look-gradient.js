/* test-look-gradient.js: gradientRule caches by cols and label, and the cache goes stale when the theme changes
   (the colours are SGR only on a tty: the theme part is SKIPped when piped, as in test-theme-sample) */
import { exit } from 'std';
import { piped } from '../lib/ansi.js';
import { gradientRule, gradientRuleComputes } from '../lib/look.js';
import { setColor, loadTheme } from '../lib/palette.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-look-gradient: ${what}`);
};

/* the same arguments give the identical string (the cache), different arguments do not */
const n0 = gradientRuleComputes;
const a = gradientRule(40, 'x');
check('the first computation ran', gradientRuleComputes === n0 + 1);
check('same arguments, no recomputation', a === gradientRule(40, 'x') && gradientRuleComputes === n0 + 1);
check('different args compute again', gradientRule(41, 'x') !== a && gradientRule(40, 'y') !== a && gradientRuleComputes === n0 + 3);

if(piped) {
  console.log('test-look-gradient: SKIP the theme part, stdout is not a tty (run under script -qec)');
  exit(0);
}

/* a theme change: the cache is empty again and the new colours of STOPS are used */
const before = gradientRule(40, 'x');
setColor('STOPS.0', '#123456');
const after = gradientRule(40, 'x');
check('after a theme change the rule carries the new colours', after !== before && after !== a);
check('the same arguments cache again', after === gradientRule(40, 'x'));
loadTheme({});

console.log('test-look-gradient: ok');
