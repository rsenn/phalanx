/**
 * extractParts: text cut into tool calls, files, patches, shell scripts, code
 * and prose, in order (doc/35_EXTRACT.md). Pure; nothing is run.
 *
 * ```js
 * extractParts('File: a.js\n```js\nx;\n```\n');
 * // [{ kind: 'file', path: 'a.js', content: 'x;\n', cut: false, span: [0, 24] }]
 * ```
 *
 *   kind   fields beside span and cut
 *   call   name, args, given, repaired
 *   file   path, content
 *   patch  path, old, new
 *   shell  script
 *   code   lang, content
 *   text   text
 *
 *   object[]  tools  the schemas, to type the values of XML form calls
 *
 *   `cut` true: the part ends before it is whole and must not be run
 */
import { looseJson } from './loose-json.js';
import { callShapes } from './call-shapes.js';
import { xmlCalls, attrCalls } from '../clients/text-tool-calls.js';
import { hunksOf } from '../planner/file-blocks.js';

const SHELLS = /^(sh|bash|zsh|shell|console|shell-session)$/i;
const HEADER = /^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?(File|WRITE_FILE|PATCH_FILE):(?:\*\*)?[ \t]*`?([^`\n]+?)`?(?:\*\*)?[ \t]*$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*([^`\n]*)$/;
const HEREDOC = /(?<![<\d])<<-?[ \t]*(\\?)(['"]?)([A-Za-z_]\w*)\2/g;
const XML = /^[ \t]*<(?:\uff5c+DSML\uff5c+\s*)?(?:tool_call|invoke|function=|tool_calls|function_calls|calls>)/;

const PLAIN_TOOLS = ['read_file', 'list_directory', 'grep', 'outline', 'write_file', 'edit_file', 'insert_above', 'replace_declaration', 'run_command'].map(name => ({ name }));

class Scan {
  constructor(text, tools) {
    this.text = text;
    this.tools = tools;
    this.lines = text.split('\n');
    this.at = [0];
    for(const l of this.lines) this.at.push(this.at[this.at.length - 1] + l.length + 1);
    this.parts = [];
    this.prose = null; /* first line of the text not taken yet */
  }

  span(from, to) {
    return [this.at[from], Math.min(this.at[to], this.text.length)];
  }

  flush(to) {
    if(this.prose !== null) {
      const text = this.lines.slice(this.prose, to).join('\n').trim();
      if(text) this.parts.push({ kind: 'text', text, cut: false, span: this.span(this.prose, to) });
    }
    this.prose = null;
  }

  add(from, to, ...parts) {
    this.flush(from);
    for(const p of parts) this.parts.push({ cut: false, ...p, span: this.span(from, to) });
    return to;
  }

  /* the line after the one that holds index `pos` */
  lineAfter(pos) {
    let i = 0;
    while(i < this.lines.length && this.at[i] < pos) i++;
    return i;
  }

  /* the fence opened in line `i`: body lines and the line after it */
  fence(i, endFile) {
    const m = FENCE.exec(this.lines[i] ?? '');
    if(!m) return null;

    const close = new RegExp(`^[ \\t]*${m[1][0]}{${m[1].length},}[ \\t]*$`);
    const ends = j => {
      if(!close.test(this.lines[j])) return false;
      if(!endFile) return true;
      let k = j + 1;
      while(k < this.lines.length && !this.lines[k].trim()) k++;
      return /^[ \t]*END_FILE[ \t]*$/.test(this.lines[k] ?? '') && (endFile.next = k + 1);
    };

    let j = i + 1;
    while(j < this.lines.length && !ends(j)) j++;

    const cut = j >= this.lines.length;
    return { info: m[2].trim(), body: this.lines.slice(i + 1, j), cut, next: cut ? j : (endFile?.next ?? j + 1) };
  }

  /* `File: a.js` and the like, then a code block */
  header(i) {
    const m = HEADER.exec(this.lines[i]);
    if(!m) return null;

    /* blank lines and a code block label may lie between */
    let j = i + 1;
    while(j < i + 7 && j < this.lines.length && !FENCE.test(this.lines[j]) && this.lines[j].trim().length < 30) j++;

    const [, word, path] = m;
    const f = this.fence(j, word === 'File' ? null : {});
    if(!f) return null;

    const body = f.body.join('\n');
    if(word !== 'PATCH_FILE') return this.add(i, f.next, { kind: 'file', path, content: f.body.length ? `${body}\n` : '', cut: f.cut });
    return this.add(i, f.next, ...this.patches(path, f));
  }

  patches(path, f) {
    const hunks = hunksOf(f.body);
    return (hunks.length ? hunks : [{ old: '', new: '' }]).map(h => ({ kind: 'patch', path, ...h, cut: f.cut }));
  }

  /* the calls in JSON text, or null when it holds something else */
  calls(text) {
    const found = [];
    let pos = 0;

    while(pos < text.length) {
      const blank = /^[\s,]*/.exec(text.slice(pos))[0].length;
      pos += blank;
      if(pos >= text.length) break;

      const r = looseJson(text, pos);
      const calls = r && callShapes(r.value);
      if(!calls?.length) return null;
      found.push(...calls.map(c => ({ kind: 'call', ...c, repaired: r.repaired, cut: r.cut })));
      pos = r.end;
    }

    return found.length ? found : null;
  }

  block(i) {
    const f = this.fence(i);
    if(!f) return null;

    const words = f.info.split(/[\s:]+/).filter(Boolean);
    const named = f.info.match(/(?:^|[\s:=])(?:title=|file=|path=)?["']?((?:[\w@.-]+\/)*[\w@-]+\.[A-Za-z]\w{0,7})["']?\s*$/)?.[1];
    const lang = named === words[0] ? '' : (words[0] ?? '').toLowerCase();
    const content = f.body.length ? `${f.body.join('\n')}\n` : '';
    const add = (...parts) => this.add(i, f.next, ...parts.map(p => ({ cut: f.cut, ...p })));

    if(named) return add({ kind: 'file', path: named, content });

    if(/^(|json\w*|tool_call|tool|javascript|js|text)$/.test(lang)) {
      const calls = this.calls(content);
      if(calls) return add(...calls.map(c => ({ ...c, cut: c.cut || f.cut })));
    }

    const first = f.body.find(l => l.trim()) ?? '';

    if(SHELLS.test(lang) || (!lang && /^#!.*\bsh\b/.test(first))) {
      /* a console transcript: the commands are the lines with a prompt */
      const typed = /^console|session$/.test(lang) || first.startsWith('$ ');
      return add({ kind: 'shell', script: typed ? f.body.filter(l => l.startsWith('$ ')).map(l => `${l.slice(2)}\n`).join('') : content });
    }

    const path = /^(?:\+\+\+) (?:b\/)?(\S+)/m.exec(content)?.[1];
    if(/^(diff|patch)$/.test(lang) && path) return add(...this.patches(path, f));

    return add({ kind: 'code', lang, content });
  }

  /* the line after the here-documents line `i` opens; `cut` when one stays open */
  heredocEnd(i) {
    let j = i + 1,
      found = false;

    for(const [, , , word] of this.lines[i].matchAll(HEREDOC)) {
      found = true;
      while(j < this.lines.length && this.lines[j].replace(/^\t+/, '') !== word) j++;
      if(j >= this.lines.length) return { next: j, cut: true };
      j++;
    }

    return found ? { next: j, cut: false } : null;
  }

  /* an unfenced script: from a `#!` line to the end, or a run of here-document commands */
  shell(i) {
    if(/^#!\s*\/.*\bsh\b/.test(this.lines[i])) return this.add(i, this.lines.length, { kind: 'shell', script: this.lines.slice(i).join('\n') });
    if(!/^[ \t]*(?:\$ )?(?:cat|tee|(?:ba|z)?sh|python3?|qjsm?|node|patch)\b[^\n]*<</.test(this.lines[i])) return null;

    let end = this.heredocEnd(i);
    if(!end) return null;

    for(let more; !end.cut && end.next < this.lines.length && /^[ \t]*(?:cat|tee)\b[^\n]*<</.test(this.lines[end.next]) && (more = this.heredocEnd(end.next)); ) end = more;

    return this.add(i, end.next, { kind: 'shell', script: `${this.lines.slice(i, end.next).join('\n')}\n`, cut: end.cut });
  }

  /* calls that start in line `i`: bare JSON or the XML forms */
  inline(i) {
    const line = this.lines[i];

    if(/^[ \t]*(?:\{[ \t]*(?:["'\u201c]|[\w$]+[ \t]*:|\}|$)|\[[ \t]*(?:\{|$))/.test(line)) {
      const r = looseJson(this.text, this.at[i] + line.search(/[[{]/));
      const calls = r && callShapes(r.value);
      if(calls?.length) return this.add(i, this.lineAfter(r.end), ...calls.map(c => ({ kind: 'call', ...c, repaired: r.repaired, cut: r.cut })));
      return null;
    }

    if(!XML.test(line)) return null;

    const rest = this.text.slice(this.at[i]).replace(/<(\/?)\uff5c+DSML\uff5c+\s*/g, '<$1');
    const head = /^\s*(?:<(?:tool_calls|function_calls|calls)>\s*)?/.exec(rest)[0].length;
    const hit = [...xmlCalls(rest, this.tools), ...attrCalls(rest, this.tools)].sort((a, b) => a.span[0] - b.span[0])[0];
    if(!hit || hit.span[0] > head) return null;

    /* the closing tags tell whether the call is whole */
    const source = rest.slice(hit.span[0], hit.span[1]);
    const cut = !/<\/(?:tool_call|invoke|function)>\s*$/.test(source);
    const length = hit.span[1] + /^(?:\s*<\/(?:tool_call|tool_calls|function_calls|calls)>)*/.exec(rest.slice(hit.span[1]))[0].length;
    let to = i + 1;
    while(to < this.lines.length && this.at[to] - this.at[i] < length) to++;

    return this.add(i, to, { kind: 'call', name: hit.name, args: hit.args, given: hit.name, repaired: false, cut });
  }

  run() {
    for(let i = 0; i < this.lines.length; ) {
      const next = this.header(i) ?? this.shell(i) ?? this.block(i) ?? this.inline(i);

      if(next !== null && next !== undefined) i = Math.max(next, i + 1);
      else {
        this.prose ??= i;
        /* a here-document in prose keeps its body with it */
        i = this.heredocEnd(i)?.cut === false ? this.heredocEnd(i).next : i + 1;
      }
    }

    this.flush(this.lines.length);
    return this.parts;
  }
}

export const extractParts = (text, { tools = PLAIN_TOOLS } = {}) => new Scan(String(text ?? '').replace(/\r\n/g, '\n'), tools).run();
