/* test-model-glob.js: isModelGlob and modelGlobRe of lib/match.js */
import * as std from 'std';
import { isModelGlob, modelGlobRe } from '../lib/match.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-model-glob: ${what}`);
    std.exit(1);
  }
};

check('star is a glob', isModelGlob('gpt-*'));
check('question mark is a glob', isModelGlob('gpt-?'));
check('bracket is a glob', isModelGlob('gpt-[45]'));
check('plain name is not', !isModelGlob('freellm/auto'));

check('star crosses / and :', modelGlobRe('a*:b').test('a/x/y:b'));
check('question mark is one char', modelGlobRe('a?c').test('abc') && !modelGlobRe('a?c').test('abbc'));
check('dot is literal', modelGlobRe('a.b').test('a.b') && !modelGlobRe('a.b').test('axb'));
check('anchored', !modelGlobRe('abc').test('xabcx'));

console.log('ok test-model-glob');
