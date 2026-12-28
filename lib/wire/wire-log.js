/* wire-log: what went over HTTP, for the TUI's raw view (Ctrl-W).
 *
 * ```js
 * const logger = new WireLogger(path, debug);   // a RequestLogger that also records here
 * logger.request('POST', url, headers);
 * toggleRawView(runtime.tui);
 * ```
 *
 * Secrets in headers and in the URL are not recorded.
 */
import { RequestLogger } from 'logger.js';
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

  add(entry) {
    this.entries.push(entry);
    this.chars += entry.text.length;

    while(this.entries.length > 1 && (this.entries.length > MAX_ENTRIES || this.chars > MAX_CHARS)) this.chars -= this.entries.shift().text.length;
    this.onChange?.();
  }

  head(line, headers) {
    const lines = [];
    const put = (v, k) => lines.push(`${k}: ${SECRET_HEADER.test(k) ? '[redacted]' : v}`);

    if(typeof headers?.forEach === 'function') headers.forEach(put);
    else for(const k in headers) put(headers[k], k);

    this.add({ kind: 'head', text: [line.replace(SECRET_QUERY, '$1[redacted]'), ...lines].join('\n') });
  }

  /* the log as coloured rows of at most `width` cells, oldest first */
  rows(width) {
    const out = [];

    for(const e of this.entries) {
      if(e.width !== width) {
        const color = COLOR[e.kind] ?? (line => line);

        e.width = width;
        e.rows = e.text.split('\n').flatMap(line => wrapLine(color(line), width));
      }
      for(const row of e.rows) out.push(row);
    }
    return out;
  }
}

export const wire = new WireLog();

export class WireLogger extends RequestLogger {
  request(method, url, headers) {
    super.request(method, url, headers);
    wire.head(`→ ${method} ${url}`, headers);
  }

  response(status, statusText, headers) {
    super.response(status, statusText, headers);
    wire.head(`← ${status}${statusText ? ' ' + statusText : ''}`, headers);
  }

  body(value) {
    super.body(value);
    wire.add(bodyEntry(value));
  }
}

/* the transcript area shows the wire, or the transcript again */
export function toggleRawView(tui) {
  if(!tui?.active) return;

  const on = !tui.rawSource;

  wire.onChange = on ? () => tui.rawChanged() : null;
  tui.setRaw(on ? wire : null);
}
