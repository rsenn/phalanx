/* tandem: which models take which role, and the one rule that holds them together.
 *
 * ```js
 * tandemShape(parseRoles('worker=qwen3.8-27b supervisor=gemini-flash'))
 * // { ok: true, mode: 'supervisor', doer: 'qwen3.8-27b', roles: { worker, supervisor, architect: null }, errors: [] }
 * ```
 *
 * Roles: worker (the only one that calls tools), supervisor (watches, no
 * tools), architect (plans bounded prompts, no tools). There is always a
 * worker; a tandem adds one of the other two, a triad both.
 * A model is `name` or `claude:NAME` (a Claude Code session, resolved later).
 *
 *   string  text  `worker=M supervisor=M architect=M` (any order, `off` clears)
 *
 *   returns  parseRoles: { worker, supervisor, architect, off, errors }
 */
import { resolvePin } from '../gateway/designator.js';

const ROLES = ['worker', 'supervisor', 'architect'];

/** `/tandem worker=A architect=B` -> the models named, unknown words reported */
export function parseRoles(text) {
  const out = { worker: null, supervisor: null, architect: null, off: false, errors: [] };

  for(const word of String(text ?? '').trim().split(/\s+/).filter(Boolean)) {
    if(word === 'off') {
      out.off = true;
      continue;
    }
    const m = /^(worker|supervisor|architect)=(\S+)$/.exec(word.replace(/^planner=/, 'architect=').replace(/^reviewer=/, 'supervisor='));
    if(!m) out.errors.push(`${word}: expected ROLE=MODEL with ROLE one of ${ROLES.join(', ')}, or off`);
    else if(!/^(claude:[\w.-]+|[\w./:@+-]+)$/.test(m[2])) out.errors.push(`${m[1]}=${m[2]}: not a model name`);
    else out[m[1]] = m[2];
  }

  return out;
}

/* `provider/model` roles read as /model reads a pin: the provider is checked and dropped.
 *
 *   object  roles  { worker, supervisor, architect }
 *   object  ctx    pinContext(...) of lib/gateway/designator.js
 *
 *   returns  { roles } or { error } naming the role
 */
export function resolveRoles(roles, ctx) {
  const out = { ...roles };

  for(const role of ROLES) {
    if(!roles[role] || claudeRef(roles[role])) continue;
    const pin = resolvePin(roles[role], ctx);
    if(pin.error) return { error: `${role}: ${pin.error}` };
    out[role] = pin.model;
  }

  return { roles: out };
}

/** `claude:NAME` -> NAME, else null */
export const claudeRef = model => /^claude:([\w.-]+)$/.exec(String(model ?? ''))?.[1] ?? null;

/**
 * tandemShape: the mode of a set of roles and whether it is allowed.
 *
 *   object  roles  { worker, supervisor, architect } model names or null
 *
 *   returns  { ok, mode: 'solo'|'supervisor'|'architect'|'triad', doer, roles, errors }
 */
export function tandemShape({ worker = null, supervisor = null, architect = null, errors: parseErrors = [] } = {}) {
  const errors = [...parseErrors];

  if(!worker) errors.push('a tandem always has a worker: worker=MODEL');
  /* only the worker calls tools; a Claude session in another role must run with tools off (checked when it is started) */
  const mode = supervisor && architect ? 'triad' : architect ? 'architect' : supervisor ? 'supervisor' : 'solo';

  return { ok: !errors.length, mode, doer: worker, roles: { worker, supervisor, architect }, errors };
}
