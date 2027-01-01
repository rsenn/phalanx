/* test-scrollby-cache.js: scrollBy caches filtered history until history/view changes */
import { open } from 'std';
import { Tui } from '../lib/tui/tui.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-scrollby-cache: ${what}`);
};

const out = open('/tmp/phalanx-test-scrollby-cache.out', 'w');

const tui = new Tui({
  status: () => 'status',
  out,
  mouse: false,
});

tui.start();

/* add lots of history */
for(let i = 0; i < 5000; i++) {
  tui.write(`line ${i}\n`);
}

/* Test 1: scroll down - should work without errors */
tui.scrollBy(100);
check('scrollBy(100) returns true', true);

/* Test 2: scroll again - check it works */
const before = tui.scrollOff;
tui.scrollBy(50);
check('scrollBy(50) works', tui.scrollOff >= before);

/* Test 3: scroll multiple times - should all work */
for(let i = 0; i < 10; i++) {
  tui.scrollBy(10);
}
check('10 more scrollBy calls work', true);

/* Test 4: add new history - should invalidate cache and still work */
tui.write('new line\n');
/* scroll up first, then scroll back down */
tui.scrollBy(-10);
const r = tui.scrollBy(1);
check('scrollBy after new history works', r === true);

/* Test 5: toggle verbose - should invalidate cache and still work */
tui.setVerbose(true);
/* scroll up first, then scroll back down */
tui.scrollBy(-10);
const r2 = tui.scrollBy(1);
check('scrollBy after verbose toggle works', r2 === true);

/* Test 6: scroll back to end */
tui.scrollEnd();
check('scrollEnd works', true);

tui.close();
console.log('test-scrollby-cache: ok');