/* hallucination: what a worker's report claims and its round log does not back.
 *
 * ```js
 * unbacked({ report: 'fixed lib/x.js', messages, spec: { files: ['lib/x.js'] }, exists });
 * // ['claims a change, nothing was written']
 * ```
 *
 *   string    report    the worker's last answer
 *   Array     messages  the run: assistant toolCalls and tool results
 *   object    spec      the bounded prompt; files / create: the task is a change
 *   Function  exists    (path) => boolean, optional: without it no file is called made up
 *
 * A command of the worker's own that passed counts as a possible write.
 *
 *   returns  Array of findings, [] when the log backs the report
 */
import { writtenPaths } from './critique.js';
import { WRITE_TOOLS } from './modes.js';
import { isAssistant, isToolResult, toolCallsOf } from '../data/message.js';

const PATH = /(?<![\w/.-])(?:\.\/)?((?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:c|h|cpp|js|mjs|ts|py|sh|md|json|yaml|yml|txt|cmake))(?![\w/-])/g;
const PRODUCT = /^[A-Z][a-z]+\.js$/; /* Node.js in prose is no file */
const CLAIM = /\b(fixed|added|implemented|changed|updated|created|wrote|renamed|removed|replaced|edited)\b/i;
const DENIAL = /\b(not|nothing|no change|unable|could ?n[o']t|cannot|failed to)\b/i;
const FAILED = /^(error|\(declined|\(exit [1-9])/i;

export const claimsChange = report => CLAIM.test(report) && !DENIAL.test(report);

export function unbacked({ report = '', messages = [], spec = {}, exists }) {
  const out = [];
  const calls = new Map();
  const broken = new Map();
  let log = '';
  let ran = false; // a command of the worker's own may have written

  for(const m of messages) {
    if(isAssistant(m))
      for(const c of toolCallsOf(m)) {
        calls.set(c.id, c);
        log += `\n${JSON.stringify(c.args ?? {})}`;
      }
    if(!isToolResult(m)) continue;

    log += `\n${m.content ?? ''}`;
    const c = calls.get(m.toolCallId);
    if(c?.name === 'run_command' && !FAILED.test(String(m.content ?? '')) && !(spec.gate && String(c.args?.command ?? c.args?.cmd ?? '').includes(spec.gate))) ran = true;
    const path = String(c?.args?.path ?? c?.args?.file ?? '').replace(/^\.\//, '');
    if(!path || !WRITE_TOOLS.has(c.name)) continue;
    if(FAILED.test(String(m.content ?? ''))) broken.set(path, c.name);
    else broken.delete(path);
  }

  for(const [path, name] of broken) out.push(`${name} of ${path} failed and was not repeated`);

  if(exists) for(const path of new Set([...report.matchAll(PATH)].map(m => m[1]))) if(!PRODUCT.test(path) && !log.includes(path) && !exists(path)) out.push(`names ${path}, which no call touched and which does not exist`);

  const changes = (spec.files?.length ?? 0) + (spec.create?.length ?? 0) > 0;
  if(changes && !ran && claimsChange(report) && !writtenPaths(messages).some(p => !broken.has(p))) out.push('claims a change, nothing was written');

  return out;
}
