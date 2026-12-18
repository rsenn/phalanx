/* doc-stream: watches streamed tokens for an emulated write_file call and reports its content as it grows.
 *
 * ```js
 * const ds = createDocStream({ onStart: path => {}, onText: text => {}, onDone: text => {} });
 * ds.push(token); ds.finish();
 * ```
 *
 *   function  onStart  (path) once the path is known, before any text
 *   function  onText   (textSoFar) on every growth of the content
 *   function  onDone   (fullText) when the content closes
 *
 * Forms: JSON `{"name": "write_file", "arguments": {"path": ..., "content": "..."}}`
 * and XML `<function=write_file><parameter=content>...</parameter>`.
 */
const ESC = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const JSON_HEAD = /"name"\s*:\s*"write_file"/;
const JSON_CONTENT = /"content"\s*:\s*"/;
const JSON_PATH = /"path"\s*:\s*"((?:[^"\\]|\\.)*)"/;
const XML_HEAD = /<function=write_file>/;
const XML_CONTENT = /<parameter=content>\r?\n?/;
const XML_PATH = /<parameter=path>\s*([^<]*?)\s*<\/parameter>/;

const unquote = s => {
  try {
    return JSON.parse(`"${s}"`);
  } catch(e) {
    return s;
  }
};

export function createDocStream({ onStart, onText, onDone } = {}) {
  let buf = '';
  let mode = null; // null = scanning, 'json' or 'xml' = inside the content
  let text = '';

  const reset = () => {
    buf = '';
    mode = null;
    text = '';
  };

  /* decodes `buf` into `text` for the JSON form; true once the closing quote is seen */
  const decodeJson = () => {
    let i = 0;
    let out = '';
    let done = false;

    for(; i < buf.length; i++) {
      const c = buf[i];

      if(c === '"') {
        done = true;
        break;
      }
      if(c !== '\\') {
        out += c;
        continue;
      }
      const n = buf[i + 1];

      if(n === undefined) break;
      if(n === 'u') {
        const hex = buf.slice(i + 2, i + 6);

        if(hex.length < 4) break;
        out += String.fromCharCode(parseInt(hex, 16) || 0);
        i += 5;
      } else {
        out += ESC[n] ?? n;
        i++;
      }
    }
    buf = done ? '' : buf.slice(i);
    return { out, done };
  };

  /* XML form: raw text up to `</parameter>` or `<parameter=`; a partial tag at the end is held back */
  const decodeXml = () => {
    const m = /<\/parameter>|<parameter=/.exec(buf);

    if(m) {
      const out = text ? buf.slice(0, m.index) : buf.slice(0, m.index).replace(/^\r?\n/, '');

      buf = '';
      return { out, done: true };
    }
    const lt = buf.lastIndexOf('<');
    const keep = lt >= 0 && lt > buf.length - 12 ? lt : buf.length;
    let out = buf.slice(0, keep);

    if(!text) out = out.replace(/^\r?\n/, '');
    buf = buf.slice(keep);
    return { out, done: false };
  };

  const drain = () => {
    const { out, done } = mode === 'json' ? decodeJson() : decodeXml();

    if(out) {
      text += out;
      onText?.(text);
    }
    if(done) {
      const full = text;

      reset();
      onDone?.(full);
    }
    return done;
  };

  const scan = () => {
    let m;
    let path = '';
    let kind = null;
    let at = 0;

    if(JSON_HEAD.test(buf) && (m = JSON_CONTENT.exec(buf))) {
      kind = 'json';
      const p = JSON_PATH.exec(buf);

      path = p ? unquote(p[1]) : '';
      at = m.index + m[0].length;
    } else if(XML_HEAD.test(buf) && (m = XML_CONTENT.exec(buf))) {
      kind = 'xml';
      const p = XML_PATH.exec(buf);

      path = p ? p[1] : '';
      at = m.index + m[0].length;
    }
    if(!kind) {
      if(buf.length > 4096) buf = buf.slice(-1024);
      return;
    }
    mode = kind;
    buf = buf.slice(at);
    onStart?.(path);
  };

  return {
    push(token) {
      buf += token;
      if(!mode) scan();
      if(mode) drain();
    },
    finish() {
      if(mode) {
        const full = text;

        reset();
        onDone?.(full);
      }
      reset();
    },
  };
}
