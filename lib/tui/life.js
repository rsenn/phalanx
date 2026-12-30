/* life: Conway's Game of Life on a world larger than what is shown
 *
 *   const world = new Life(CREATURES[0]);
 *   world.step();                         // one generation
 *   world.has(x, y)                       // is that cell alive
 *
 * a creature: { name, rle, width, height, wrap, at }; `wrap` makes the world
 * a torus, else cells past its edge are gone; `at` lists top left corners
 */

/* every one runs for ever: the test steps each through thousands of turns */
export const CREATURES = [
  {
    name: 'glider gun',
    rle: '24bo$22bobo$12b2o6b2o12b2o$11bo3bo4b2o12b2o$2o8bo5bo3b2o$2o8bo3bob2o4bobo$10bo5bo7bo$11bo3bo$12b2o!',
    width: 80,
    height: 48,
    at: [[4, 4]],
  },
  { name: 'queen bee shuttle', rle: '9bo$7bobo$6bobo$2o3bo2bo11b2o$2o4bobo11b2o$7bobo$9bo!', width: 40, height: 24, at: [[9, 8]] },
  {
    name: 'glider flock',
    rle: 'bo$2bo$3o!',
    width: 32,
    height: 16,
    wrap: true,
    at: [[1, 1], [12, 7], [22, 2], [27, 11]],
  },
  { name: 'pulsar', rle: '2b3o3b3o2$o4bobo4bo$o4bobo4bo$o4bobo4bo$2b3o3b3o2$2b3o3b3o$o4bobo4bo$o4bobo4bo$o4bobo4bo2$2b3o3b3o!', width: 19, height: 19, at: [[3, 3]] },
  {
    name: 'spaceship fleet',
    rle: 'bo2bo$o$o3bo$4o!',
    width: 36,
    height: 18,
    wrap: true,
    at: [[2, 1], [14, 8], [26, 13]],
  },
  { name: 'pentadecathlons', rle: '2bo4bo$2ob4ob2o$2bo4bo!', width: 36, height: 16, at: [[3, 6], [21, 6]] },
];

/* [[x, y], ...] of a run length encoded pattern: b dead, o alive, $ row */
export function cellsOf(rle) {
  const out = [];
  let x = 0,
    y = 0;

  for(const [, count, tag] of rle.matchAll(/(\d*)([bo$])/g)) {
    const n = Number(count || 1);

    if(tag === '$') [x, y] = [0, y + n];
    else
      for(let i = 0; i < n; i++, x++) if(tag === 'o') out.push([x, y]);
  }

  return out;
}

/* Life: a world with one creature's pattern in it
 *
 *   number   generation   steps taken
 *   Set      alive        cells as y * width + x
 *   number[] changed      cells born or died in the last step
 */
export class Life {
  constructor({ rle, width, height, wrap = false, at = [[0, 0]] }) {
    Object.assign(this, { width, height, wrap, generation: 0 });

    const cells = cellsOf(rle);

    this.alive = new Set(at.flatMap(([left, top]) => cells.map(([x, y]) => (top + y) * width + left + x)));
    this.changed = [...this.alive];
  }

  has(x, y) {
    if(this.wrap) [x, y] = [((x % this.width) + this.width) % this.width, ((y % this.height) + this.height) % this.height];
    else if(x < 0 || y < 0 || x >= this.width || y >= this.height) return false;

    return this.alive.has(y * this.width + x);
  }

  step() {
    const { width, height, wrap, alive } = this;
    const count = new Map();

    for(const id of alive) {
      const x = id % width,
        y = (id - x) / width;

      for(let dy = -1; dy <= 1; dy++)
        for(let dx = -1; dx <= 1; dx++) {
          let nx = x + dx,
            ny = y + dy;

          if(!dx && !dy) continue;
          if(wrap) [nx, ny] = [(nx + width) % width, (ny + height) % height];
          else if(nx < 0 || ny < 0 || nx >= width || ny >= height) continue;

          const k = ny * width + nx;
          count.set(k, (count.get(k) ?? 0) + 1);
        }
    }

    const next = new Set();
    for(const [k, n] of count) if(n === 3 || (n === 2 && alive.has(k))) next.add(k);

    this.changed = [...next].filter(k => !alive.has(k)).concat([...alive].filter(k => !next.has(k)));
    this.alive = next;
    this.generation++;

    return this;
  }
}

/* steps one creature is watched before the next one takes over */
export const WATCH = 300;

/* LifeShow: the creatures in turn, seen through a small window
 *
 *   const show = new LifeShow(10, 3);
 *   show.step();
 *   show.has(x, y)          // pixel of the window
 *
 * the window moves one cell a step towards where cells are changing
 */
export class LifeShow {
  constructor(width, height, creatures = CREATURES) {
    Object.assign(this, { width, height, creatures, index: -1 });
    this.#next();
  }

  get name() {
    return this.creatures[this.index].name;
  }

  has(x, y) {
    return this.world.has(this.x + x, this.y + y);
  }

  step() {
    if(this.world.step().generation >= WATCH) return this.#next();

    if(!this.#sees(this.goal)) this.goal = this.#nearest();

    /* half way there is enough: the goal then lies well inside the window */
    const [gx, gy] = this.goal;

    this.x += Math.sign(gx - (this.x + (this.width >> 1)));
    this.y += Math.sign(gy - (this.y + (this.height >> 1)));

    return this;
  }

  /* is something still changing at or next to p, seen from the window */
  #sees([x, y]) {
    const { width } = this.world;

    return this.world.changed.some(k => Math.abs((k % width) - x) < this.width >> 1 && Math.abs(Math.floor(k / width) - y) < this.height);
  }

  /* the changing cell closest to the middle of the window */
  #nearest() {
    const { width, changed } = this.world;
    const cx = this.x + (this.width >> 1),
      cy = this.y + (this.height >> 1);
    let best = [cx, cy],
      far = Infinity;

    for(const k of changed) {
      const x = k % width,
        y = (k - x) / width,
        d = Math.abs(x - cx) + Math.abs(y - cy);

      if(d < far) [best, far] = [[x, y], d];
    }

    return best;
  }

  #next() {
    this.index = (this.index + 1) % this.creatures.length;
    this.world = new Life(this.creatures[this.index]);

    const { width } = this.world;
    const first = this.world.changed[0];

    this.goal = [first % width, Math.floor(first / width)];
    this.x = this.goal[0] - (this.width >> 1);
    this.y = this.goal[1] - (this.height >> 1);

    return this;
  }
}
