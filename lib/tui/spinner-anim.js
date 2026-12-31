/* spinner-anim: what the spinner shows: patterns (which pixels) and colour
 * sweeps (which colour), both as functions of the frame number
 *
 *   spinnerFrame(n, { pattern: 'wave', color: 'fire' })
 *   spinnerFrame(n, { color: null })      // default pattern, uncoloured
 *
 * settings: /config set spinner NAME, /config set spinnerColor NAME
 */
import { LifeShow } from './life.js';
import { SextantMatrix } from './sextant.js';

export const DEFAULT_PATTERN = 'auto';
export const DEFAULT_COLOR = 'rainbow';

/* clockwise around the edge of a w x h matrix, from the top left */
function ring(w, h = 3) {
  const top = Array.from({ length: w }, (_, x) => [x, 0]);
  const bottom = Array.from({ length: w }, (_, x) => [w - 1 - x, h - 1]);
  const right = Array.from({ length: h - 2 }, (_, i) => [w - 1, i + 1]);
  const left = right.map(([, y]) => [0, h - 1 - y]);

  return [...top, ...right, ...bottom, ...left];
}

/* around one cell, `length` pixels lit; one row high whatever the spinner's
   height is, so the prompt keeps naming the model meanwhile */
const oneCell = (length, n) => chase(1, ring(2), length, n, new SextantMatrix(1));

/* a lit run of `length` pixels moving along `path` */
function chase(cells, path, length, n, m = new SextantMatrix(cells)) {
  for(let i = 0; i < length; i++) m.set(...path[(((n - i) % path.length) + path.length) % path.length]);

  return m;
}

/* 0, 1, ... max, ... 1, 0, 1, ... */
const bounce = (n, max) => max - Math.abs((n % (2 * max)) - max);

/* the same pseudo-random number for the same arguments */
const noise = (a, b) => (((a * 374761393 + b * 668265263) ^ (a << 13)) >>> 7) & 0xff;

const SNAKE_CELLS = 5;
const SNAKE_FRAMES = 960;
const [SHORT, LONG] = [7, 14];

/* snakeRun: a game of snake on SNAKE_CELLS cells, played once
 *
 *   returns  one { body: [[x, y], ...], food: [x, y] } per step, head first
 */
export function snakeRun(rows = 1) {
  const width = SNAKE_CELLS * 2;
  const height = 3 * rows;
  const pixels = Array.from({ length: width * height }, (_, i) => [i % width, Math.floor(i / width)]);
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  const distance = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);

  let body = [6, 5, 4, 3, 2, 1, 0].map(x => [x, 1]);
  let grow = 0;
  let food = [7, 0];

  /* the neighbours of every pixel, listed once: this runs on the first frame */
  const around = pixels.map(p => pixels.flatMap((q, i) => (distance(p, q) === 1 ? [i] : [])));
  const id = ([x, y]) => y * width + x;
  const next = (from, blocked) => {
    const taken = new Set(blocked.map(id));
    return around[id(from)].filter(i => !taken.has(i)).map(i => pixels[i]);
  };

  /* pixels that can still be reached after stepping onto p */
  const room = (p, blocked) => {
    const seen = new Set(blocked.map(id)).add(id(p));
    const found = [id(p)];

    for(let i = 0; i < found.length; i++)
      for(const q of around[found[i]])
        if(!seen.has(q)) {
          seen.add(q);
          found.push(q);
        }

    return found.length;
  };

  return Array.from({ length: SNAKE_FRAMES }, (_, n) => {
    /* the tail moves away, unless the snake is growing */
    let blocked = grow ? body : body.slice(0, -1);
    let moves = next(body[0], blocked);

    /* trapped: cut to four pixels, which always have a way out */
    if(!moves.length) {
      body = body.slice(0, 4);
      grow = 0;
      blocked = body.slice(0, -1);
      moves = next(body[0], blocked);
    }

    /* no dead ends while there is a choice */
    const roomy = moves.filter(p => room(p, blocked) >= body.length);
    if(roomy.length) moves = roomy;

    /* keeps a pixel off its own body, unless there is no other way */
    const clear = moves.filter(p => !blocked.slice(1).some(b => distance(b, p) === 1));
    if(clear.length) moves = clear;

    const wander = noise(n, 3) < 56;
    const head = wander ? moves[noise(n, 4) % moves.length] : moves.reduce((a, b) => (distance(b, food) < distance(a, food) ? b : a));

    body = [head, ...blocked];
    grow = Math.max(0, grow - 1);

    if(same(head, food)) {
      grow += 2;
      if(body.length >= LONG) [body, grow] = [body.slice(0, SHORT), 0];

      const free = pixels.filter(p => !body.some(b => same(b, p)));
      food = free[noise(n, 5) % free.length];
    }

    return { body, food };
  });
}

const snakeFrames = [];

function snake(n, rows) {
  const { body, food } = (snakeFrames[rows] ??= snakeRun(rows))[n % SNAKE_FRAMES];
  const m = new SextantMatrix(SNAKE_CELLS, rows).set(...food);

  for(const p of body) m.set(...p);

  return m;
}

/* a Life generation lasts this many frames */
const LIFE_FRAMES = 2;

/* per height: { show, turn } */
const worlds = [];

/* the world goes on where the last spinner left it, so unlike every other
   pattern this is not a function of `n` alone */
function life(n, rows) {
  const m = new SextantMatrix(SNAKE_CELLS, rows);
  const turn = Math.floor(n / LIFE_FRAMES);
  const world = (worlds[rows] ??= { show: new LifeShow(m.width, m.height) });

  if(turn !== world.turn) world.show.step();
  world.turn = turn;

  return m.fill((x, y) => world.show.has(x, y));
}

/* frames the one cell is circled before it gets boring; the last of them
   ends at the left of the middle pixel row, where the way out starts */
export const BORED = 35;
export const SNAKE_UNTIL = BORED + 250;

/* the tail leaves its cell along that row and ends as the body the
   snake's run starts from; the matrix is as wide as the head has come */
function crawl(step, rows) {
  const path = ring(2);
  const out = [1, 2, 3, 4, 5, 6].map(x => [x, 1]);
  const trail = [...Array.from({ length: BORED + 1 }, (_, i) => path[i % path.length]), ...out.slice(0, step)];
  const m = new SextantMatrix((trail.at(-1)[0] >> 1) + 1, rows);

  for(const [x, y] of trail.slice(-Math.min(3 + step, SHORT))) m.set(x, y);

  return m.set(7, 0);
}

/* one cell, then the snake it turns into, then Life */
function auto(n, rows) {
  const out = SHORT - 1;

  if(n <= BORED) return oneCell(3, n);
  if(n <= BORED + out) return crawl(n - BORED, rows);
  if(n < SNAKE_UNTIL) return snake(n - BORED - out - 1, rows);

  return life(n, rows);
}

/* a matrix of `cells` x `rows` with fn(x, y, height) lit */
const lit = (cells, rows, fn) => new SextantMatrix(cells, rows).fill((x, y) => fn(x, y, 3 * rows));

/* name: [cells at most, (frame number, rows) -> matrix] */
const PATTERNS = {
  /* the default: orbit, snake, life, by the age of the wait */
  auto: [SNAKE_CELLS, auto],
  /* one pixel around one cell */
  orbit: [1, n => oneCell(1, n)],
  /* a tail of three around one cell */
  comet: [1, n => oneCell(3, n)],
  /* the game: wanders, eats, grows */
  snake: [SNAKE_CELLS, snake],
  /* a window on a Game of Life world */
  life: [SNAKE_CELLS, life],
  /* two tails opposite each other */
  twin: [
    3,
    (n, rows) => {
      const path = ring(6, 3 * rows);

      return chase(3, path, 3, n + path.length / 2, chase(3, path, 3, n, new SextantMatrix(3, rows)));
    },
  ],
  /* a sine wave scrolling left */
  wave: [4, (n, rows) => lit(4, rows, (x, y, h) => y === Math.round(((h - 1) / 2) * (1 + Math.sin(((x + n) * Math.PI) / 4))))],
  /* a column going back and forth */
  scanner: [4, (n, rows) => lit(4, rows, x => Math.abs(x - bounce(n, 7)) < 1)],
  /* equalizer bars */
  bars: [4, (n, rows) => lit(4, rows, (x, y, h) => h - 1 - y <= bounce(n + noise(x, 1), h - 1 + (x % 3)) % h)],
  /* drops falling, one per column */
  rain: [4, (n, rows) => lit(4, rows, (x, y) => (n + noise(x, 2) - y) % 5 === 0)],
  /* dots that change at random */
  sparkle: [3, (n, rows) => lit(3, rows, (x, y) => noise(x + 7 * y, n) < 64)],
  /* a ball bouncing in a box */
  ball: [4, (n, rows) => new SextantMatrix(4, rows).set(bounce(n, 7), bounce(n, 3 * rows - 1))],
  /* two strands crossing */
  helix: [4, (n, rows) => lit(4, rows, (x, y, h) => y === bounce(x + n, h - 1) || y === h - 1 - bounce(x + n, h - 1))],
  /* diagonal stripes */
  stripes: [3, (n, rows) => lit(3, rows, (x, y) => (x + y + n) % 4 < 2)],
};

/* h in turns, s and v 0..1 */
function hsv(h, s, v) {
  const f = k => {
    const a = (k + h * 6) % 6;
    return Math.round(255 * v * (1 - s * Math.max(0, Math.min(a, 4 - a, 1))));
  };

  return [f(5), f(3), f(1)];
}

/* through the stops and back to the first, t in turns */
function gradient(stops, t) {
  const at = (((t % 1) + 1) % 1) * stops.length;
  const from = stops[Math.floor(at) % stops.length];
  const to = stops[(Math.floor(at) + 1) % stops.length];

  return from.map((c, k) => Math.round(c + (to[k] - c) * (at % 1)));
}

const sweep = stops => (cell, n) => gradient(stops, n / 48 + cell / 12);

/* name: (cell, frame number) -> [r, g, b], null for the terminal's colour */
const SWEEPS = {
  none: null,
  rainbow: (cell, n) => hsv((n / 36 + cell / 10) % 1, 0.65, 1),
  aurora: sweep([
    [45, 212, 191],
    [129, 140, 248],
    [244, 114, 182],
  ]),
  fire: sweep([
    [220, 38, 38],
    [251, 146, 60],
    [253, 224, 71],
    [251, 146, 60],
  ]),
  ocean: sweep([
    [37, 99, 235],
    [34, 211, 238],
    [204, 251, 241],
  ]),
  matrix: (cell, n) => [40, 120 + noise(cell, n >> 1) / 2, 60].map(Math.round),
  pulse: (cell, n) => [167, 139, 250].map(c => Math.round(c * (0.45 + (0.55 * bounce(n, 8)) / 8))),
};

export const PATTERN_NAMES = Object.keys(PATTERNS);
export const COLOR_NAMES = Object.keys(SWEEPS);

/* width in columns of a pattern; `auto` starts at 1 and grows to it */
export const spinnerWidth = name => (PATTERNS[name] ?? PATTERNS[DEFAULT_PATTERN])[0];

/* frame `n` as text; an unknown name (an old or mistyped setting) falls back
 * to the default, a null color means uncoloured
 *
 *   number  n        frame number, from 0
 *   string  pattern  one of PATTERN_NAMES
 *   string  color    one of COLOR_NAMES, or null
 *
 *   returns  spinnerWidth(pattern) columns, fewer in `auto`'s first frames;
 *            with rows > 1 an array of that many lines, each as wide
 *            as the matrix is in this frame; a one-cell frame is one line
 */
export function spinnerFrame(n, { pattern = DEFAULT_PATTERN, color = DEFAULT_COLOR, rows = 1 } = {}) {
  const [, draw] = PATTERNS[pattern] ?? PATTERNS[DEFAULT_PATTERN];
  const paint = color === null ? null : SWEEPS[color in SWEEPS ? color : DEFAULT_COLOR];

  const m = draw(n, rows);
  const text = m.toString(paint && (cell => paint(cell, n)));

  return rows > 1 ? text.split('\n') : text;
}
