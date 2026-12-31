/* sextant: text from a bit matrix, with the Unicode sextant characters; a
 * character cell holds 2 x 3 pixels
 *
 *   sextant(0b000001)                    // '\u{1FB00}', top left
 *   const m = new SextantMatrix(2);      // 2 cells: 4 x 3 pixels
 *   m.set(0, 0).set(3, 2);
 *   m.toString()                         // '\u{1FB00}\u{1FB1E}'
 *   m.toString(cell => [255, 0, 0])      // the same, in red
 *
 * the bits of a cell:   1  2
 *                       4  8
 *                      16 32
 */

export const CELL_WIDTH = 2;
export const CELL_HEIGHT = 3;

const LEFT_HALF = 0b010101;
const RIGHT_HALF = 0b101010;
const FULL = 0b111111;

/* the one-column character of 6 pixel bits; unicode has no sextant for the
   empty, half and full cells, which older block characters cover */
export function sextant(bits) {
  const v = bits & FULL;

  if(v === 0) return ' ';
  if(v === LEFT_HALF) return '\u258c';
  if(v === RIGHT_HALF) return '\u2590';
  if(v === FULL) return '\u2588';

  return String.fromCodePoint(0x1fb00 + v - 1 - (v > LEFT_HALF) - (v > RIGHT_HALF));
}

/* SextantMatrix: a row of character cells addressed by pixel
 *
 *   const m = SextantMatrix.from(['#..#', '.##.', '#..#']);
 *
 *   number  cells    width in characters
 *   number  rows     height in characters (1)
 *   number  width    in pixels, 2 * cells
 *   number  height   in pixels, 3 * rows
 *
 * pixels outside the matrix are ignored by set() and read as off
 */
export class SextantMatrix {
  constructor(cells = 1, rows = 1) {
    this.cells = cells;
    this.rows = rows;
    this.width = cells * CELL_WIDTH;
    this.height = CELL_HEIGHT * rows;
    this.bits = new Array(cells * rows).fill(0);
  }

  /* rows of text, top first; '.' and ' ' are off, anything else is on */
  static from(rows) {
    const width = Math.max(...rows.map(r => r.length));

    return new SextantMatrix(Math.ceil(width / CELL_WIDTH)).fill((x, y) => !'. '.includes(rows[y]?.[x] ?? '.'));
  }

  has(x, y) {
    if(!this.#inside(x, y)) return false;

    return (this.bits[this.#at(x, y)] & mask(x, y)) !== 0;
  }

  set(x, y, on = true) {
    if(!this.#inside(x, y)) return this;

    if(on) this.bits[this.#at(x, y)] |= mask(x, y);
    else this.bits[this.#at(x, y)] &= ~mask(x, y);

    return this;
  }

  /* every pixel set to what fn(x, y) says */
  fill(fn) {
    for(let y = 0; y < this.height; y++) for(let x = 0; x < this.width; x++) this.set(x, y, !!fn(x, y));

    return this;
  }

  /* one character per cell, rows joined by newlines; color(column) gives
     [r, g, b] or null, and each row ends with the foreground colour reset */
  toString(color) {
    return Array.from({ length: this.rows }, (_, row) => this.#row(row, color)).join('\n');
  }

  #row(row, color) {
    let out = '',
      painted = false;

    for(let cell = 0; cell < this.cells; cell++) {
      const bits = this.bits[row * this.cells + cell];
      const rgb = bits ? color?.(cell) : null;

      if(rgb) {
        out += `\x1b[38;2;${rgb.join(';')}m`;
        painted = true;
      }

      out += sextant(bits);
    }

    return painted ? `${out}\x1b[39m` : out;
  }

  #at(x, y) {
    return Math.floor(y / CELL_HEIGHT) * this.cells + (x >> 1);
  }

  #inside(x, y) {
    return x >= 0 && x < this.width && y >= 0 && y < this.height;
  }
}

const mask = (x, y) => 1 << ((y % CELL_HEIGHT) * CELL_WIDTH + (x & 1));
