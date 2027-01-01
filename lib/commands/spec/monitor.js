/* the words of /monitor: plain data, shown as a form by lib/form/monitor.js. */
import { choice, spin, text } from './fields.js';
import { BRIDGES } from '../../planner/agent-options.js';

/* `off` goes alone, ticking it takes the others along */
const ON = { field: 'off', not: 'on' };
const flag = (name, help) => ({ ...choice('flag', name, ['on', 'off'], 'off', help), when: ON });
const size = (what, key, start, help) => ({ ...text('key', `${what}-chars`, help), key, spin: spin(100, 0, start, 999999), when: ON });

export const MONITOR = {
  command: '/monitor',
  once: ['target', 'off'],
  fields: [
    { ...choice('word', 'target', ['agent-1', ...BRIDGES], '', 'open planner ID, MODEL or bridge:SITE'), free: true, first: true, match: 'any' },
    choice('flag', 'off', ['on', 'off'], 'off', 'stop watching'),
    { ...choice('word', 'act', ['show', 'ask', 'auto'], '', 'what its advice does'), when: ON },
    { ...choice('word', 'every', ['turn', 'rounds:3'], '', 'turn or rounds:N'), free: true, match: 'rounds', when: ON },
    flag('replies', 'send it the replies; none ticked keeps both'),
    flag('tools', 'send it the tool calls'),
    flag('recap', 'send it what it missed, now'),
    size('reply', 'replies', 4000, 'characters of a reply'),
    size('call', 'tools', 200, 'characters of a call'),
    size('result', 'results', 800, 'characters of a result'),
    size('reasoning', 'reasoning', 0, 'characters of reasoning, 0 none'),
    { ...text('key', 'role', 'preset, your own text or @file'), when: ON },
    { ...text('key', 'system', '"text" or @file added to the role prompt'), when: ON },
  ],
};
