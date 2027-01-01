/**
 * looseJson: the JSON value starting at `text[at]`, repaired where a model or a
 * paste broke it (doc/35_EXTRACT.md).
 *
 * ```js
 * looseJson("{'a': True, }");   // { value: { a: true }, end: 13, repaired: true, cut: false }
 * looseJson('{"a": "x');        // cut: true, the text ends inside the value
 * ```
 *
 *   string  text  what to read
 *   number  at    index of the `{` or `[`
 *
 *   returns  { value, end, repaired, cut }, or null when it is no JSON at all
 */
const SPACE = /(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y;
const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const WORD = /[A-Za-z_$][\w$.-]*/y;
const QUOTES = { '"': '"', "'": "'", '\u201c': '\u201d', '\u2018': '\u2019' };
const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };
const WORDS = { true: true, false: false, null: null, True: true, False: false, None: null };

const FAIL = Symbol('not json');

class Reader {
  constructor(text, at) {
    this.text = text;
    this.pos = at;
    this.cut = false;
  }

  sticky(re) {
    re.lastIndex = this.pos;
    const m = re.exec(this.text);
    if(m) this.pos = re.lastIndex;
    return m?.[0];
  }

  /* the next character after blanks and comments; at the end the value is cut */
  peek() {
    this.sticky(SPACE);
    if(this.pos >= this.text.length) this.cut = true;
    return this.text[this.pos];
  }

  value() {
    const c = this.peek();
    if(c === undefined) return undefined;
    if(c === '{') return this.object();
    if(c === '[') return this.array();
    if(c in QUOTES) return this.string();

    const n = this.sticky(NUMBER);
    if(n !== undefined) return Number(n);

    const w = this.sticky(WORD);
    if(w !== undefined && Object.hasOwn(WORDS, w)) return WORDS[w];
    throw FAIL;
  }

  /* a quote closes the string only where JSON could go on: `"printf("hi")"` */
  string() {
    const close = QUOTES[this.text[this.pos++]];
    let out = '';

    while(this.pos < this.text.length) {
      const c = this.text[this.pos++];

      if(c === '\\') {
        const e = this.text[this.pos++];
        if(e === 'u') {
          out += String.fromCharCode(parseInt(this.text.slice(this.pos, this.pos + 4), 16));
          this.pos += 4;
        } else out += ESCAPES[e] ?? e ?? '';
      } else if(c === close && /^\s*([,:}\]]|\/\/|\/\*|\n|$)/.test(this.text.slice(this.pos, this.pos + 80))) return out;
      else out += c;
    }

    this.cut = true;
    return out;
  }

  list(close, item) {
    this.pos++;

    for(;;) {
      const c = this.peek();
      if(c === undefined) return;
      if(c === close) return void this.pos++;
      if(c === ',') {
        this.pos++;
        continue;
      }
      item();
      if(this.cut) return;
    }
  }

  object() {
    const out = {};

    this.list('}', () => {
      const key = this.text[this.pos] in QUOTES ? this.string() : this.sticky(WORD);
      if(key === undefined) throw FAIL;
      const c = this.peek();
      if(c === undefined) return;
      if(c !== ':' && c !== '=') throw FAIL;
      this.pos++;
      const v = this.value();
      if(v !== undefined) out[key] = v;
    });

    return out;
  }

  array() {
    const out = [];

    this.list(']', () => {
      const v = this.value();
      if(v !== undefined) out.push(v);
    });

    return out;
  }
}

export function looseJson(text, at = 0) {
  if(text[at] !== '{' && text[at] !== '[') return null;

  const r = new Reader(text, at);
  let value;

  try {
    value = r.value();
  } catch(e) {
    if(e === FAIL) return null;
    throw e;
  }

  let strict = false;
  if(!r.cut)
    try {
      JSON.parse(text.slice(at, r.pos));
      strict = true;
    } catch(e) {}

  return { value, end: r.pos, repaired: !strict, cut: r.cut };
}
