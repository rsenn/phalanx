/* test-life.js: the Game of Life engine, its creatures and the window on them */
import { exit } from 'std';
import { CREATURES, cellsOf, Life, LifeShow, WATCH } from '../lib/tui/life.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-life: ${what}`);
};

check('rle', JSON.stringify(cellsOf('bo$2bo$3o!')) === '[[1,0],[2,1],[0,2],[1,2],[2,2]]');

const shape = w => [...w.alive].sort((a, b) => a - b).join();
const blinker = new Life({ rle: '3o!', width: 5, height: 5, at: [[1, 2]] });
const before = shape(blinker);
check('blinker turns', shape(blinker.step()) !== before && blinker.has(2, 1) && blinker.has(2, 3));
check('and back', shape(blinker.step()) === before);

/* never ends and never decays: within some turns it repeats itself, still
   changing and no smaller than it began */
for(const c of CREATURES) {
  const world = new Life(c);
  const seen = new Map();
  let period = 0;

  while(world.generation < 3000 && !period) {
    const s = shape(world.step());

    if(seen.has(s)) period = world.generation - seen.get(s);
    seen.set(s, world.generation);
  }

  check(`${c.name}: goes round (${period})`, period > 1);
  check(`${c.name}: keeps changing`, world.step().changed.length > 0);
  check(`${c.name}: whole (${world.alive.size})`, world.alive.size >= cellsOf(c.rle).length * c.at.length * 0.8);
  console.log(`  ${c.name}: period ${period}, ${world.alive.size} cells`);
}

const show = new LifeShow(10, 3);
const frames = [];
const names = new Set();

for(let n = 0; n < WATCH * CREATURES.length; n++) {
  show.step();
  names.add(show.name);
  frames.push(Array.from({ length: 30 }, (_, i) => (show.has(i % 10, Math.floor(i / 10)) ? 'o' : '.')).join(''));
}

const full = frames.filter(f => f.includes('o')).length / frames.length;
const moved = frames.filter((f, i) => i && f !== frames[i - 1]).length / frames.length;
console.log(`  window: ${Math.round(100 * full)}% lit, ${Math.round(100 * moved)}% changed`);
check('every creature gets its turn', names.size === CREATURES.length);
check('the window is rarely empty', full > 0.9);
check('and keeps changing', moved > 0.85);

console.log('test-life: ok');
exit(0);
