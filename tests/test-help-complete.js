import { panels } from '../lib/session/state.js';
/* test-help-complete.js: /help COMMAND [SUB] resolves for every command, and Tab offers file names only for paths. */
import { helpFor, commandNames, subcommandsOf, hasDetail } from '../lib/commands/help-detail.js';
import { completeArgs } from '../lib/tui/complete-args.js';
import { HELP_TEXT } from '../lib/commands/help-text.js';
import { matchArgs } from '../lib/tui/match-args.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-help-complete: ${what}`);
};
const names = [...commandNames(), 'listen', 'quit'];

const bare = names.filter(n => !hasDetail(n));
check(`without a detailed text: ${bare}`, !bare.length);
for(const n of names) check(`/${n} resolves`, !!helpFor(n).text && !!helpFor(`/${n}`).text);
for(const n of names) for(const s of subcommandsOf(n)) check(`/${n} ${s}`, !!helpFor(`${n} ${s}`).text);
check('the /help line stays in', helpFor('triage').text.includes('tools='));
check('unknown command', !!helpFor('nosuch').error);
check('unknown subcommand', !!helpFor('model nosuch').error);
check('usage lines are in', helpFor('model').text.includes('/model a,b,c'));

/* every fixed first argument a command offers has a subcommand help, where the command has subcommands */
for(const n of names) {
  if(n === 'help') continue;
  for(const w of completeArgs(`/${n}`, [], '') ?? []) {
    if(n === 'triage' && w === 'help') continue;
    if(/[=:/]|^-|^\d+$/.test(w) || ['model', 'route', 'standby', 'skill', 'supervisor', 'fallback', 'bg', 'agents', 'provider', 'mode', 'config', 'keys', 'shortcuts', 'events', 'listen', 'remote-control', 'limits', 'handoff-model'].includes(n) && !subcommandsOf(n).includes(w)) continue;
    check(`/${n} offers ${w} without help`, subcommandsOf(n).includes(w));
  }
}

const files = (cmd, args = [], word = '') => completeArgs(cmd, args, word) === null;
check('/brief from FILE', files('/brief', ['from']));
check('/brief save FILE', files('/brief', ['save']));
check('/brief from with a flag before', files('/brief', ['state=off', 'from']));
for(const [c, a] of [['/brief', []], ['/brief', ['explore']], ['/brief', ['from', 'x.txt']], ['/model', []], ['/think', []], ['/events', []], ['/uptime', []], ['/export', []], ['/nosuch', []], ['/js', []]])
  check(`${c} ${a.join(' ')} takes no file`, !files(c, a));
check('/cd DIR', files('/cd'));
check('/run', files('/run', ['ls']));
check('/system file PATH', files('/system', ['file']) && !files('/system'));
check('/context save SEL FILE', files('/context', ['save', 'all']) && !files('/context', ['save']));
check('/listen ./x', files('/listen', [], './x'));
check('/help model', completeArgs('/help', ['model'], '').includes('skip'));

/* every argument that takes a model offers them; typed parts match inside */
runtime.modelNamesCache = ['kilo/qwen3', 'groq/llama', 'kilo/glm'];
const offers = (line, want) => {
  const [cmd, ...args] = line.split(' ');
  const word = args.pop();
  const got = matchArgs(completeArgs(cmd, args, word) ?? [], word);
  check(`${line} offers ${want} (got ${got.slice(0, 5)})`, got.includes(want));
};
for(const [line, want] of [
  ['/model qwen', 'kilo/qwen3'],
  ['/model QWE', 'kilo/qwen3'],
  ['/model caps im', 'img'],
  ['/model caps qwe', 'kilo/qwen3'],
  ['/model caps img to', 'tools'],
  ['/model caps +im', '+img'],
  ['/model groq/llama,qwe', 'groq/llama,kilo/qwen3'],
  ['/model skip kilo/', 'kilo/*'],
  ['/fallback glm', 'kilo/glm'],
  ['/tandem worker=qwe', 'worker=kilo/qwen3'],
  ['/tandem worker=x super', 'supervisor='],
  ['/triad watch worker=lla', 'worker=groq/llama'],
  ['/triad w', 'worker='],
  ['/compact mo', 'model='],
  ['/handoff mo', 'model='],
  ['/brief recon mo', 'model='],
  ['/brief only=', 'only=desc'],
  ['/brief only=de', 'only=desc'],
  ['/brief recon st', 'state=off'],
  ['/gateway wh', 'where'],
  ['/limits bounded o', 'off'],
  ['/handoff si', 'size='],
  ['/triage sort=ed', 'sort=edits'],
  ['/gateway where glm', 'kilo/glm'],
  ['/gateway has ki', 'kilo'],
  ['/delegate pin docs qwe', 'kilo/qwen3'],
  ['/config set fallbackModel qwe', 'kilo/qwen3'],
  ['/brief only=desc,ar', 'only=desc,arch'],
]) offers(line, want);
check('a prefix match wins over a match inside', matchArgs(['glm', 'kilo/glm'], 'gl').join() === 'glm');

/* no command offers or documents a dashed option in its usage */
for(const n of names) check(`/${n} offers no --option`, !(completeArgs(`/${n}`, [], '') ?? []).some(w => w.startsWith('--')));
check('usage lines take name=value', !HELP_TEXT.split('\n').some(l => l.startsWith('/') && /\[--|\s--[a-z]+[ =]/.test(l.split(' - ')[0])));

/* /say: listed, explained, and completes the open agents */
check('/say has help', commandNames().includes('say') && helpFor('say').text.includes('/agent say ID GOAL'));
runtime.planners = new Map([['agent-1', {}]]);
const sites = ['deepseek', 'qwen', 'gemini', 'kimi', 'mistral', 'chatgpt', 'grok', 'openrouter', 'duck', 'deepai'].map(s => `bridge:${s}`);
for(const c of ['/agent', '/planner', '/review']) check(`${c} offers every bridge site`, sites.every(s => completeArgs(c, [], '').includes(s)));
check('/say ID', completeArgs('/say', [], '').join() === 'agent-1');
panels.push({ title: 'one', text: '1' }, { title: 'two', text: '2' });
check('/say ID N: panel numbers', completeArgs('/say', ['agent-1'], '').join() === '1,2' && completeArgs('/say', ['agent-1', '1'], '').join() === '1,2');
check('/say ID goal in words: none', completeArgs('/say', ['agent-1', 'fix'], '').length === 0);
check('/copy N N', completeArgs('/copy', ['1'], '').join() === '1,2');
panels.length = 0;
runtime.planners = undefined;

/* /agent monitor: explained, and completes the agent, then on|off and what it gets */
check('help /agent monitor', helpFor('agent monitor').text?.includes('monitor ID [on|off]'));
runtime.planners = new Map([['agent-1', {}]]);
const mon = (args, word = '') => completeArgs('/agent', args, word).join();
check('monitor is a subcommand', completeArgs('/agent', [], '').includes('monitor'));
check('monitor ID', mon(['monitor']) === 'agent-1');
check('monitor values', mon(['monitor', 'agent-1']) === 'on,off,monitor-replies=,monitor-tools=');
check('monitor values once', mon(['monitor', 'agent-1', 'off', 'monitor-tools=on']) === 'monitor-replies=');
check('monitor-tools=', mon(['monitor', 'agent-1'], 'monitor-tools=') === 'monitor-tools=on,monitor-tools=off');
runtime.planners = undefined;

/* model lists: the item after a comma completes, provider/model once a / is typed */
runtime.gatewayRef = null;
runtime.modelNamesCache = ['nemotron-lightning', 'nemotron-ultra'];
runtime.availability = { byModel: new Map([['nemotron-ultra', { platforms: ['kilo'] }]]) };
const tab = (args, word) => matchArgs(completeArgs('/model', args, word), word).join();
for(const args of [[], ['pin'], ['skip'], ['when']]) check(`${args} list`, tab(args, 'nemotron-lightning,nemo') === 'nemotron-lightning,nemotron-ultra');
for(const args of [[], ['pin'], ['skip']]) check(`${args} provider/model`, tab(args, 'nemotron-lightning,kilo/nem') === 'nemotron-lightning,kilo/nemotron-ultra');
check('provider/model alone', tab(['pin'], 'kilo/') === 'kilo/nemotron-ultra');

console.log('test-help-complete: ok');
