/* bounded prompt: what an architect hands a worker, as data, checked before it goes out.
 *
 * ```js
 * const r = parseBoundedPrompt(architectReply, { exists: p => fileMode(p) !== 0 });
 * if(r.ok) worker.send(renderBoundedPrompt(r.spec)); else architect.retry(r.errors);
 * ```
 *
 * The architect answers with one JSON object (inside a ```json fence or bare):
 *   { id, goal, files: [exact paths], tools: [names], gate: "command that exits 0 when done", tokenCap: N, notes? }
 * A prompt without a gate is accepted only with `review: true` (the architect then reviews the diff).
 */

const TOOLS = new Set(['read_file', 'edit_file', 'insert_above', 'replace_declaration', 'write_file', 'grep', 'list_directory', 'outline', 'run_command']);
export const MAX_TOKEN_CAP = 1000000;

/** the first JSON object in a reply, fenced or bare; null when none parses */
export function extractJson(reply) {
  const text = String(reply ?? '');
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];

  for(const cand of [fenced, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]) {
    if(!cand) continue;
    try {
      const v = JSON.parse(cand);
      if(v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch(e) {}
  }
  return null;
}

/* why a gate command cannot judge a job, '' when it can */
export const gateFault = gate => {
  const text = String(gate ?? '');
  if(/\b(run_command|read_file|edit_file|grep_search)\s*\(/.test(text)) return 'a shell command, not a tool call';
  /* `test ... || echo no` exits 0 whatever the test says */
  if(/\|\|\s*(echo|true\b|:)/.test(text)) return 'it must fail when the work is not done, drop the `|| ...`';
  return '';
};

/**
 * validateBoundedPrompt: the problems of a spec, empty when it is fit to send.
 *
 *   object    spec    the parsed object
 *   Function  exists  (path) => boolean, optional; every file must exist unless `create` lists it
 *
 *   returns  string[] of problems
 */
export function validateBoundedPrompt(spec, { exists } = {}) {
  const errors = [];
  const s = spec ?? {};

  if(!/^[\w.-]{1,40}$/.test(String(s.id ?? ''))) errors.push('id: 1-40 chars of letters, digits, . _ -');
  if(!String(s.goal ?? '').trim()) errors.push('goal: one sentence naming the change');
  if(!Array.isArray(s.files) || !s.files.length) errors.push('files: exact paths the worker may touch');
  else
    for(const f of s.files) {
      if(typeof f !== 'string' || !f || f.startsWith('/') || f.includes('..')) errors.push(`files: ${JSON.stringify(f)} must be a relative path inside the project`);
      else if(exists && !exists(f) && !(s.create ?? []).includes(f)) errors.push(`files: ${f} does not exist (list it in create to make it)`);
    }

  const tools = s.tools ?? [];
  if(!Array.isArray(tools) || !tools.length) errors.push('tools: the tool names the worker may use');
  else for(const t of tools) if(!TOOLS.has(t)) errors.push(`tools: ${JSON.stringify(t)} is not a worker tool`);

  if(!String(s.gate ?? '').trim() && s.review !== true) errors.push('gate: a command that exits 0 when the work is done (or review: true)');
  if(gateFault(s.gate)) errors.push(`gate: ${gateFault(s.gate)}`);
  if(!Number.isInteger(s.tokenCap) || s.tokenCap < 1000 || s.tokenCap > MAX_TOKEN_CAP) errors.push(`tokenCap: an integer from 1000 to ${MAX_TOKEN_CAP}`);

  return errors;
}

/** reply text -> { ok, spec, errors } */
export function parseBoundedPrompt(reply, opts) {
  const spec = extractJson(reply);
  if(!spec) return { ok: false, spec: null, errors: ['no JSON object in the reply'] };
  const errors = validateBoundedPrompt(spec, opts);
  return { ok: !errors.length, spec, errors };
}

/** the text the worker receives */
export function renderBoundedPrompt(spec) {
  const hasRun = (spec.tools ?? []).includes('run_command');
  const doneWhen = spec.gate
    ? hasRun ? `DONE WHEN this command exits 0: ${spec.gate}`
             : `DONE WHEN this command exits 0: ${spec.gate} - the harness runs it after your report; do not ask for the tool or its result.`
    : 'DONE WHEN you report the change; the architect reviews the diff.';
  const report = hasRun
    ? 'Work only on this task. Report: what changed, what you ran, and the result of the gate.'
    : 'Work only on this task. Report: what changed and what you ran; the harness runs the gate after your report.';
  return [
    `TASK ${spec.id}: ${spec.goal}`,
    `FILES (touch only these): ${spec.files.join(', ')}`,
    `TOOLS: ${spec.tools.join(', ')}`,
    doneWhen,
    `TOKEN CAP: ${spec.tokenCap}`,
    ...(spec.notes ? [`NOTES: ${spec.notes}`] : []),
    report,
  ].join('\n');
}
