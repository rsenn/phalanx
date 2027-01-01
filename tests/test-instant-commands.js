/* test-instant-commands.js: which commands run at once beside a running request */
import { HELP_TEXT } from '../lib/commands/help-text.js';
import { isInstant } from '../lib/tui/instant-commands.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-instant-commands: ${what}`);
};

const NOW = [
  '/delegate', '/delegate models', '/delegate ban x', '/delegate pin docs x', '/mode plan', '/think off', '/limits set readBytes 1',
  '/route fast', '/diff', '/log', '/ledger', '/done', '/failed', '/attach a.png', '/tools', '/tools off', '/proxy probe', '/skill', '/skill list',
  '/goal', '/task', '/tandem worker=x', '/triage here', '/image jobs', '/review agent-1', '/model', '/context all',
];
const WAITS = [
  '/clear', '/reset', '/undo', '/compact', '/handoff', '/brief', '/each ls :: x', '/skill x', '/skill off x', '/restart',
  '/goal do it', '/task run f', '/system off', '/provider ollama', '/tools probe', '/proxy keyless fix', '/tandem run x',
  '/triage handoff', '/report by=main', '/agent', '/review', '/image', '/apply x', 'hello',
];

for(const l of NOW) check(`at once: ${l}`, isInstant(l));
for(const l of WAITS) check(`waits: ${l}`, !isInstant(l));

/* a command added to /help is listed above: it says which kind it is */
const listed = new Set([...NOW, ...WAITS].map(l => l.split(' ')[0]));
const named = [...HELP_TEXT.matchAll(/^(\/[a-z-]+)/gm)].map(m => m[1]);
const unsaid = named.filter(n => !listed.has(n) && !['', ' list', ' x y'].some(a => isInstant(n + a)) && !['/stop', '/exit', '/brief', '/js'].includes(n));
check(`neither at once nor waiting: ${[...new Set(unsaid)].join(' ')}`, unsaid.length === 0);

console.log('test-instant-commands ok');
