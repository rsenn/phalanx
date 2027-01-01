/**
 * callShapes: the tool calls a JSON value holds, whatever shape it has, with
 * phalanx's own tool and argument names (doc/35_EXTRACT.md).
 *
 * ```js
 * callShapes({ calls: [{ read: 'list', in: 'lib/' }] });
 * // [{ name: 'list_directory', args: { dir: 'lib/' }, given: 'list' }]
 * ```
 *
 *   returns  [{ name, args, given }], [] when the value is no tool call;
 *            `name` may be a tool phalanx does not have, `args` null when
 *            they do not parse
 */
import { looseJson } from './loose-json.js';

const NAMES = { Write: 'write_file', Edit: 'edit_file', Bash: 'run_command', Read: 'read_file' };
const ARG_KEYS = ['input', 'arguments', 'args', 'parameters'];

const rename = (args, from, to) => {
  if(args[from] === undefined || args[to] !== undefined) return args;
  const { [from]: v, ...rest } = args;
  return { [to]: v, ...rest };
};

/* the flat form: `read` names the call, the other keys are its arguments */
function flatCall({ read, ...args }) {
  if(read === 'file') return { name: 'read_file', args: rename(rename(args, 'from', 'start'), 'to', 'end'), given: read };
  if(read === 'list') return { name: 'list_directory', args: rename(rename(args, 'in', 'dir'), 'path', 'dir'), given: read };
  return { name: read, args: read === 'grep' ? rename(args, 'in', 'path') : args, given: read };
}

const objectOf = args => {
  if(typeof args === 'string') args = looseJson(args.trim())?.value;
  return args && typeof args === 'object' && !Array.isArray(args) ? args : null;
};

function oneCall(value, flat) {
  const c = value?.function && typeof value.function === 'object' ? value.function : value;
  if(!c || typeof c !== 'object') return [];
  if(typeof c.read === 'string') return [flatCall(c)];

  const given = c.name ?? c.tool;
  if(typeof given !== 'string') return [];

  const key = ARG_KEYS.find(k => c[k] !== undefined);
  let args;

  if(key) args = objectOf(c[key]);
  else if(flat) {
    const { name, tool, type, id, ...rest } = c;
    args = rest;
  } else return [];

  if(args) args = rename(args, 'file_path', 'path');
  return [{ name: NAMES[given] ?? given, args, given }];
}

export function callShapes(value, flat = false) {
  if(Array.isArray(value)) return value.flatMap(v => callShapes(v, flat));
  if(!value || typeof value !== 'object') return [];

  const list = value.tool_calls ?? value.toolCalls;
  if(Array.isArray(list)) return callShapes(list);
  /* inside "calls" an entry needs no "arguments" */
  if(Array.isArray(value.calls)) return callShapes(value.calls, true);
  if(Array.isArray(value.content)) return value.content.filter(b => b?.type === 'tool_use').flatMap(b => oneCall(b));

  return oneCall(value, flat);
}
