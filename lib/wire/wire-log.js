/* wire-log: what went over HTTP, for the TUI's raw view (Ctrl-W).
 *
 * ```js
 * const logger = new WireLogger(path, debug);   // a RequestLogger that also records here
 * logger.request('POST', url, headers);
 * toggleRawView(tui);
 * toggleRawView(tui, 'wrap');   // or 'color', 'all', while the raw view is on
 * ```
 *
 * Only the chat exchange is shown; other requests of a client (model lists,
 * a gateway's admin API) are kept but hidden until `all`.
 * Secrets in headers and in the URL are not recorded.
 */
import { RequestLogger } from 'logger.js';
import { stripAnsi, truncate } from 'terminal';
import { TextEncoder } from 'textcode';
import { colorJson, fg, paint } from '../tui/rawcolor.js';
import { wrapLine } from '../tui/rewrap.js';
import * as P from '../palette.js';

const MAX_ENTRIES = 5000,
  MAX_CHARS = 1 << 20,
  BODY_CHARS = 16000,
  HEX_BYTES = 2048;

const SECRET_HEADER = /authorization|api-?key|cookie|token|secret/i;
const SECRET_QUERY = /([?&](?:key|api_key|apikey|access_token|token)=)[^&]+/gi;
/* anything a terminal would act on rather than show */
const BINARY = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

/* 16 bytes per line: offset, hex, printable ASCII */
export function hexDump(bytes) {
  const lines = [];

  for(let at = 0; at < Math.min(bytes.length, HEX_BYTES); at += 16) {
    const row = [...bytes.subarray(at, at + 16)];
    const hex = row.map(b => b.toString(16).padStart(2, '0')).join(' ');

    lines.push(`${at.toString(16).padStart(8, '0')}  ${hex.padEnd(47)}  |${row.map(b => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')}|`);
  }
  if(bytes.length > HEX_BYTES) lines.push(`... ${bytes.length - HEX_BYTES} more bytes`);
  return lines;
}

/* head and tail of a long body: the newest message of a request is at its end */
const cut = s => (s.length > BODY_CHARS ? `${s.slice(0, BODY_CHARS / 2)}\n... ${s.length - BODY_CHARS} more characters ...\n${s.slice(-BODY_CHARS / 2)}` : s);

/* the URL of a chat request; anything else is side traffic */
const CHAT_URL = /\/(chat\/completions|responses|messages|api\/chat|api\/generate)(\?|$)|:(streamG|g)enerateContent/;

const CUT_MARK = /(\n\.\.\. \d+ more characters \.\.\.\n)/;

/* JSON text over indented lines, without parsing it: a cut body or a fragment works too.
 *
 *   '{"a":[1,{}]}'  ->  '{', '  "a": [', '    1,', '    {}', '  ]', '}'
 */
export function indentJson(text) {
  let depth = 0,
    out = '';
  const nl = () => '\n' + '  '.repeat(depth);
  const walk = s => {
    for(const [t] of s.matchAll(/"(?:[^"\\\n]|\\.)*"?|\{\s*\}|\[\s*\]|[{}[\],:]|[^"{}[\],:]+/g)) {
      if(t === '{' || t === '[') (depth++, (out += t + nl()));
      else if(t === '}' || t === ']') ((depth = Math.max(0, depth - 1)), (out += nl() + t));
      else if(t === ',') out += t + nl();
      else if(t === ':') out += ': ';
      else out += t[0] === '"' ? t : t.replace(/\s+/g, '') && t.trim();
    }
  };
  aroundCut(text, walk, kept => (out += kept));
  return out;
}

/* `walk` gets the JSON of a body, `keep` what stays as it is: the cut mark,
   and the start of the tail, which may be inside a string */
function aroundCut(text, walk, keep) {
  const [head, mark, tail] = text.split(CUT_MARK);

  walk(head);
  if(!mark) return;

  const end = /"(?=[,:}\]])/.exec(tail),
    at = end ? end.index + 1 : 0;

  keep(mark + tail.slice(0, at));
  walk(tail.slice(at));
}

/* the dense layout: every object of an array starts its own line.
 *
 *   '[{"a":1},{"a":2}]'  ->  '[{"a":1},', '{"a":2}]'
 */
export function splitRecords(text) {
  let out = '';
  const walk = s => (out += s.replace(/("(?:[^"\\\n]|\\.)*")|\},[ \t]*(?=\{)/g, (m, str) => str ?? '},\n'));

  aroundCut(text, walk, kept => (out += kept));
  return out;
}

/* one line as coloured rows that break after a comma, never inside a key or a
   number; a following row is indented by two */
export function wrapCommas(line, width, color) {
  const rows = [];
  let row = '',
    used = 0;

  for(const [piece] of line.matchAll(/(?:"(?:[^"\\]|\\.)*"|[^",])*,?|"[^]*/g)) {
    if(!piece) continue;
    if(used && used + piece.length > width) {
      rows.push(row);
      row = '  ';
      used = 2;
    }
    row += color(piece);
    used += piece.length;
  }
  rows.push(row);
  /* a piece wider than a row, or wide characters */
  return rows.flatMap(r => wrapLine(r, width));
}

/* the lines of an entry, its JSON indented when `indent` */
function linesOf({ kind, text }, indent) {
  if(indent && kind === 'json') return indentJson(text).split('\n');
  if(indent && kind === 'text') return text.split('\n').flatMap(l => (/^data: [[{]/.test(l) ? `data: ${indentJson(l.slice(6))}`.split('\n') : [l]));
  if(kind === 'json') return splitRecords(text).split('\n');
  return text.split('\n');
}

/* whether a line of an entry is JSON, to wrap it at its commas */
const isJsonLine = (kind, line) => kind === 'json' || (kind === 'text' && /^data: [[{]/.test(line));

/* a body as { kind, text }: json (one value per line), xml, hex or text */
export function bodyEntry(value) {
  if(value instanceof ArrayBuffer) return bodyEntry(new Uint8Array(value));
  if(ArrayBuffer.isView(value)) return { kind: 'hex', text: hexDump(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)).join('\n') };
  if(typeof value !== 'string') return { kind: 'json', text: cut(JSON.stringify(value) ?? String(value)) };
  if(BINARY.test(value)) return { kind: 'hex', text: hexDump(new TextEncoder().encode(value)).join('\n') };

  const text = cut(value.replace(/\r/g, ''));

  if(/^\s*[[{]/.test(text)) return { kind: 'json', text };
  return { kind: /^\s*</.test(text) ? 'xml' : 'text', text };
}

const colorXml = line => line.replace(/<[^<>]*>?/g, tag => paint(fg(P.RAW_KEY), tag));
const COLOR = { json: colorJson, xml: colorXml, head: line => paint(fg(P.HIGHLIGHT), line) };

export class WireLog {
  entries = [];
  chars = 0;
  /* called after every new entry, while someone shows the log */
  onChange = null;
  /* how rows() lays out: off is one cut row per line, and no colours */
  wrap = true;
  color = true;
  /* also the side traffic */
  all = false;
  label = 'raw view · Ctrl-W goes back · Alt-W wrap · Alt-C colors · Alt-H all requests';

  add(entry) {
    this.entries.push(entry);
    this.chars += entry.text.length;

    while(this.entries.length > 1 && (this.entries.length > MAX_ENTRIES || this.chars > MAX_CHARS)) {
      /* side traffic goes first: it must not push the chat out */
      const at = Math.max(0, this.entries.findIndex(e => e.side && e !== entry));

      this.chars -= this.entries.splice(at, 1)[0].text.length;
    }
    this.onChange?.();
  }

  head(line, headers, dir, port, side = false) {
    const lines = [];
    const put = (v, k) => lines.push(`${k}: ${SECRET_HEADER.test(k) ? '[redacted]' : v}`);

    if(typeof headers?.forEach === 'function') headers.forEach(put);
    else for(const k in headers) put(headers[k], k);

    this.add({ kind: 'head', text: [line.replace(SECRET_QUERY, '$1[redacted]'), ...lines].join('\n'), dir, port, side });
  }

  /* the traffic with `port` since its last response began, a colour per
     direction; one row per line, cut to `width` from column `skip` on */
  traffic(port, width, skip = 0) {
    return this.#exchange(port).flatMap(e => {
      const color = fg(e.dir === 'out' ? P.NET_RAW_OUT : P.NET_RAW_IN);

      return linesOf(e, false).map(line => paint(color, truncate(line.replaceAll('\t', '  ').slice(skip), width, '…')));
    });
  }

  /* the columns of the longest line traffic() has for `port` */
  trafficWidth(port) {
    let max = 0;

    for(const e of this.#exchange(port)) for(const line of linesOf(e, false)) max = Math.max(max, line.replaceAll('\t', '  ').length);
    return max;
  }

  #exchange(port) {
    const own = this.entries.filter(e => e.port === port);
    const last = own.findLastIndex(e => e.kind === 'head' && e.dir === 'in');

    return own.slice(Math.max(0, last));
  }

  /* the log as coloured rows of at most `width` cells, oldest first; `indent`:
     JSON over indented lines, a wrapped line goes on under itself */
  rows(width, indent = false) {
    const out = [];

    for(const e of this.entries) {
      if(e.side && !this.all) continue;

      const layout = `${width} ${indent} ${this.wrap} ${this.color}`;

      if(e.layout !== layout) {
        const color = COLOR[e.kind] ?? (line => line);

        e.layout = layout;
        e.rows = linesOf(e, indent).flatMap(line => {
          if(!this.wrap) return [color(truncate(line.replaceAll('\t', '  '), width, '…'))];
          if(!indent) return isJsonLine(e.kind, line) ? wrapCommas(line, width, e.kind === 'json' ? color : colorJson) : wrapLine(color(line), width);

          const pad = Math.min(line.length - line.trimStart().length, width >> 1);
          return wrapLine(color(line.slice(pad)), width - pad).map(row => ' '.repeat(pad) + row);
        });
        if(!this.color) e.rows = e.rows.map(stripAnsi);
      }
      for(const row of e.rows) out.push(row);
    }
    return out;
  }
}

export const wire = new WireLog();

/* 'http://h:3001/v1' -> '3001'; no port given: the one of the scheme */
export function portOf(url) {
  return /:(\d+)(?:[\/?]|$)/.exec(String(url ?? ''))?.[1] ?? (/^https:/.test(url) ? '443' : '80');
}

export class WireLogger extends RequestLogger {
  /* port of the last chat request: one client talks to one server */
  #port = null;

  /* returns { body(value) } of this request: a poll can start while a chat
     answer streams, so a side answer is not logged with this.body() */
  request(method, url, headers) {
    super.request(method, url, headers);

    const port = portOf(url),
      side = !CHAT_URL.test(url);

    if(!side) this.#port = port;
    wire.head(`→ ${method} ${url}`, headers, 'out', port, side);

    return { body: value => this.#record(value, 'in', port, side) };
  }

  response(status, statusText, headers) {
    super.response(status, statusText, headers);
    wire.head(`← ${status}${statusText ? ' ' + statusText : ''}`, headers, 'in', this.#port);
  }

  /* of the chat exchange; dir: 'out' for what is sent, else received */
  body(value, dir = 'in') {
    this.#record(value, dir, this.#port, false);
  }

  #record(value, dir, port, side) {
    super.body(value);
    wire.add({ ...bodyEntry(value), dir, port, side });
  }
}

/* the transcript area shows the wire, or the transcript again; with `option`
   ('wrap', 'color' or 'all') that switch of the shown wire is flipped */
export function toggleRawView(tui, option) {
  if(!tui?.active) return;

  if(option) {
    if(tui.rawSource !== wire) return;
    wire[option] = !wire[option];
    return tui.setRaw(wire);
  }

  const on = tui.rawSource !== wire;

  /* from the status or agents view */
  if(on && tui.rawSource) tui.rawSource.onChange = null;

  wire.onChange = on ? () => tui.rawChanged() : null;
  tui.setRaw(on ? wire : null);
}
