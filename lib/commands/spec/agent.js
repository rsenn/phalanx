/* the options of /agent: plain data, shown as a form by lib/form/agent.js. */
import { choice, spin } from './fields.js';
import { BRIDGES, OPTIONS } from '../../planner/agent-options.js';

/* the /agent options the planner acts on */
export const NAMES = ['chat', 'mode', 'may', 'turns', 'max-chars', 'monitor', 'monitor-replies', 'monitor-tools'];
const MONITORING = { field: 'monitor', equals: 'on' };
const BRIDGE = { field: 'model', startsWith: 'bridge:' };
const SPIN = { turns: spin(5, 1, 40, 999), 'max-chars': spin(1000, 100, 20000, 9999999) };

export const option = name => OPTIONS.find(o => o.name === name);

/* every option is a field; NAMES are the few the question dialog asks */
export const FIELDS = ['chat', 'role', 'mode', 'may', 'turns', 'max-chars', 'monitor', 'act', 'monitor-replies', 'monitor-tools', 'monitor-reply-max', 'monitor-args-max', 'monitor-result-max', 'monitor-reasoning-max', 'style', 'live', 'on', 'allow', 'system', 'name', 'cap', 'tools', 'feed', 'rounds', 'drives', 'watches', 'write'];
/* parsed and remembered, but nothing reads them yet */
const IDLE = ['feed', 'rounds', 'drives', 'watches', 'write'];
/* what a task may do is the planner's; unset is planner too */
const PLANNING = { field: 'role', in: ['', 'planner'] };

const field = o => ({
  spin: SPIN[o.name],
  name: o.name,
  as: 'key',
  type: o.list ? 'list' : o.values ? 'choice' : 'text',
  values: o.values,
  free: !!o.test && !!o.values,
  default: o.def ?? '',
  help: IDLE.includes(o.name) ? `${o.help} (no effect yet)` : o.help,
  when: o.bridge ? BRIDGE : o.name === 'act' || o.name.startsWith('monitor-') ? MONITORING : o.name === 'may' ? PLANNING : undefined,
});

export const AGENT = {
  command: '/agent',
  actions: ['list', 'show', 'say', 'close', 'monitor', 'replay', 'delete', 'set'],
  asked: NAMES,
  fields: [{ ...choice('word', 'model', BRIDGES, '', 'MODEL or bridge:SITE'), free: true, first: true, match: 'any' }, ...FIELDS.map(n => field(option(n)))],
};
