/**
 * apply-block: the pure parts of the scripted apply (doc/33_APPLY.md): the `handoff` block of a task
 * file, the lines of status.md and the record edits.
 *
 * ```js
 * parseBlock(taskText, 'BF6b')     // the block, null without one; throws on a bad one
 * parseStatus(statusText)          // [{ state: ' ', id: 'BF6b', file: 'task-BF6b.md', note, line }]
 * markStatus(text, 'BF6b', 'x', 'check ok')
 * addChangelog(text, { heading: '{date}:', text: '- fixed it' }, '2027-01-01')
 * applyEdit(text, { delete_line: '    BF6b exports' })   // throws when the target is not there
 * ```
 */
const LINE = /^- \[(.)\] (\S+) (\S+)(?: -- (.*))?$/;
const BLOCK = /^```handoff[ \t]*\n([\s\S]*?)^```[ \t]*$/m;
const PUSH = /^[\w./][\w./-]* [\w./][\w./-]*$/;

const strings = v => Array.isArray(v) && v.every(s => typeof s === 'string' && s);

export function parseBlock(taskText, id) {
  const found = String(taskText).match(BLOCK);
  if(!found) return null;

  const block = JSON.parse(found[1]);
  const bad = what => {
    throw new Error(`handoff block of ${id}: ${what}`);
  };

  block.patch ??= `${id}.patch`;
  block.steps ??= [];
  block.edits ??= [];
  block.push ??= [];
  block.env ??= {};

  if(!strings(block.files) || !block.files.length) bad('"files" must list the patch\'s files');
  if(typeof block.commit !== 'string' || !block.commit) bad('"commit" is missing');
  if(!block.steps.every(s => typeof s?.run === 'string')) bad('every step needs "run"');
  if(!strings(block.push) || !block.push.every(p => PUSH.test(p))) bad('"push" takes "REMOTE BRANCH" only');
  if(block.changelog && !(block.changelog.file && block.changelog.text)) bad('"changelog" needs "file" and "text"');
  if(!block.edits.every(e => e.file && (e.delete_line || e.delete_entry || (e.replace_entry && typeof e.with === 'string')))) bad('an edit needs "file" and one action');
  if(!Object.keys(block.env).every(k => /^[A-Za-z_]\w*$/.test(k))) bad('bad name in "env"');

  return block;
}

export const parseStatus = text =>
  String(text)
    .split('\n')
    .flatMap((raw, line) => {
      const m = raw.match(LINE);
      return m ? [{ state: m[1], id: m[2], file: m[3], note: m[4] ?? '', line }] : [];
    });

export function markStatus(text, id, state, note) {
  const lines = String(text).split('\n');
  const task = parseStatus(text).find(t => t.id === id);
  if(!task) throw new Error(`no task ${id} in the status file`);

  const what = note ?? task.note;
  lines[task.line] = `- [${state}] ${id} ${task.file}${what ? ` -- ${what}` : ''}`;
  return lines.join('\n');
}

/* the ids of the "Needs:" line of a task file */
export const needs = taskText => (String(taskText).match(/^Needs:(.*)$/m)?.[1] ?? '').split(/[\s,]+/).filter(w => /^[A-Za-z]*\d[\w.]*$/.test(w));

/* the local day as 2027-01-31; QuickJS has no locale formats */
export const isoDate = (d = new Date()) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');

export function addChangelog(text, { heading = '{date}:', text: entry }, date) {
  const head = heading.replace('{date}', date);
  const lines = String(text).split('\n');
  const at = lines.indexOf(head);
  const body = entry.replace(/\n+$/, '').split('\n');

  if(at < 0) return [head, '', ...body, '', ...lines].join('\n');

  /* below the blank line that follows the heading */
  const to = lines[at + 1] === '' ? at + 2 : at + 1;
  lines.splice(to, 0, ...body, '');
  return lines.join('\n');
}

export function applyEdit(text, edit) {
  const lines = String(text).split('\n');
  const target = edit.delete_line ?? edit.delete_entry ?? edit.replace_entry;
  const at = lines.indexOf(target);
  if(at < 0) throw new Error(`${edit.file}: no line ${JSON.stringify(target)}`);

  if(edit.delete_line !== undefined) {
    lines.splice(at, 1);
    return lines.join('\n');
  }

  let end = at + 1;
  while(end < lines.length && (lines[end] === '' || /^\s/.test(lines[end])))
    end++;

  const body = edit.delete_entry === undefined ? [...edit.with.replace(/\n+$/, '').split('\n'), ''] : [];
  lines.splice(at, end - at, ...body);
  return lines.join('\n');
}
