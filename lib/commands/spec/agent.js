/* the options of /agent: plain data, shown as a form by lib/form/agent.js. */
import { choice, spin } from './fields.js';
import { BRIDGES, OPTIONS } from '../../planner/agent-options.js';

/* the /agent options the planner acts on */
export const NAMES = ['chat', 'mode', 'may', 'turns', 'max-chars', 'monitor', 'monitor-replies', 'monitor-tools'];
const MONITORING = { field: 'monitor', equals: 'on' };
const BRIDGE = { field: 'model', startsWith: 'bridge:' };
const SPIN = { turns: spin(5, 1, 40, 999), 'max-chars': spin(1000, 100, 20000, 9999999) };

export const option = name => OPTIONS.find(o => o.name === name);

const field = o => ({
  spin: SPIN[o.name],
  name: o.name,
  as: 'key',
  type: o.list ? 'list' : o.values ? 'choice' : 'text',
  values: o.values,
  free: !!o.test && !!o.values,
  default: o.def ?? '',
  help: o.help,
  when: o.bridge ? BRIDGE : o.name.startsWith('monitor-') ? MONITORING : undefined,
});

export const AGENT = {
  command: '/agent',
  actions: ['list', 'show', 'say', 'close', 'monitor', 'replay', 'delete'],
  asked: NAMES,
  fields: [{ ...choice('word', 'model', BRIDGES, '', 'MODEL or bridge:SITE'), free: true, first: true, match: 'any' }, ...NAMES.map(n => field(option(n)))],
};
