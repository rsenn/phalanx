/* test-declared.js: what is generated from lib/commands/spec/.
 * `UPDATE=1 qjsm tests/test-declared.js` writes web/commands.js */
import * as std from 'std';
import { loadFile } from 'std';
import { completeDeclared, synopsisOf, commandOf, webSource, allNames, takesLine, parseDeclared, usageOf } from '../lib/commands/declared.js';
import { COMMANDS } from '../lib/commands/spec/commands.js';
import { HELP_TEXT } from '../lib/commands/help-text.js';
import { commands } from '../lib/commands/index.js';
import { completeArgs } from '../lib/tui/complete-args.js';

let bad = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) !== JSON.stringify(want)) {
    bad++;
    console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
  }
};
const web = import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '') + '../web/commands.js';

if(std.getenv('UPDATE')) {
  const f = std.open(web, 'w');
  f.puts(webSource());
  f.close();
}
eq('web/commands.js is what the declarations give', loadFile(web), webSource());

/* the lists the hand-written switch gave */
const OLD = [
  ['/mode', [], ['plan', 'auto', 'manual', 'edits']],
  ['/verbose', [], ['on', 'off']],
  ['/noattach', [], ['on', 'off']],
  ['/stream', [], ['on', 'off']],
  ['/mouse', [], ['on', 'off']],
  ['/usage', [], ['day', 'week', 'month', 'stats', 'history']],
  ['/proxy', [], ['on', 'off', 'inherit', 'global', 'auto', 'probe', 'exit', 'keyless']],
  ['/proxy', ['global'], ['on', 'off']],
  ['/proxy', ['auto'], ['on', 'off']],
  ['/proxy', ['keyless'], ['apply', 'clear', 'fix']],
  ['/split', [], ['diff', 'git', 'status', 'net', 'quota', 'context', 'report', 'proxy', 'off', 'next', 'prev']],
  ['/provider', [], ['ollama', 'gemini', 'openai', 'freellm', 'bridge']],
  ['/bounded', [], ['on', 'off', 'auto']],
  ['/queue', [], ['list', 'next', 'clear', 'drop', 'flush', 'pick']],
  ['/sessions', [], ['list', 'prune']],
  ['/theme', [], ['list', 'reset']],
  ['/env', [], ['forget']],
  ['/restart', [], ['force']],
  ['/tools', [], ['auto', 'on', 'off', 'emulated', 'probe']],
  ['/budget', [], ['requests', 'off']],
  ['/budget', ['requests'], ['off']],
  ['/log', [], ['tools']],
];

for(const [cmd, args, want] of OLD) eq(`${cmd} ${args.join(' ')}`, completeArgs(cmd, args, ''), want);

const names = COMMANDS.flatMap(c => [c.name, ...(c.aliases ?? [])]);
eq('names are unique', names.length, new Set(names).size);
eq('an alias finds its command', commandOf('/quit').name, '/exit');
eq('a synopsis from the words', synopsisOf(commandOf('/env')), '/env [forget]');
eq('nothing past the second argument', completeDeclared('/proxy', ['keyless', 'fix']), []);
eq('a word like toString is not a list', completeDeclared('/proxy', ['toString']), []);

/* what dispatch takes after the name */
const takes = [
  ['/diff', '/diff', true], ['/diff', '/diff x', false],
  ['/mouse', '/mouse off', true], ['/mouse', '/mouse maybe', false],
  ['/clear', '/clear msg:3-7', true], ['/clear', '/clear all', false],
  ['/model', '-m next', true], ['/exit', '/quit', true],
  ['/think', '/set think off', true], ['/run', '/run', false], ['/run', '/run ls', true], ['/js', '/js\n1', true],
  ['/usage history', '/usage history 30', true], ['/context *', '/context 3', true], ['/context *', '/context all', false],
];

for(const [path, line, want] of takes) eq(`${path} takes ${JSON.stringify(line)}`, takesLine(path, line), want);

eq('a word of a closed command', parseDeclared('/theme', '/theme  list'), { args: ['list'], error: null });
eq('another word is an error', parseDeclared('/theme', '/theme x').error, 'usage: /theme [list|reset]');
eq('so are two words', parseDeclared('/theme', '/theme list reset').error, 'usage: /theme [list|reset]');
eq('the usage of /task', usageOf('/task'), 'usage: /task [run FILE check=CMD | check]');
eq('a command that is not closed takes any word', parseDeclared('/budget', '/budget 500'), { args: ['500'], error: null });

/* Tab, the /help list and dispatch name the same commands */
const helped = new Set([...HELP_TEXT.matchAll(/(?:^|, )(\/[a-z-]+)/gm)].map(m => m[1]));
eq('/help names only declared commands', [...helped].filter(n => !allNames().includes(n)), []);
eq('declared but not in /help', allNames().filter(n => !helped.has(n)), ['/listen', '/ping', '/quota', '/supervisor']);
/* a declared help line that ORDER does not name would be dropped silently */
const lines = HELP_TEXT.split('\n').slice(0, -1);
eq('every declared help line is in /help', COMMANDS.flatMap(c => c.help ?? []).filter(l => !lines.includes(l)), []);
eq('every dispatched command is declared', commands.map(c => c[0]).filter(k => !commandOf(`/${k}`)), [
  'outcome', 'usageHistory', 'planTake', 'handoffModel', 'contextTools', 'logTools', 'contextCompact', 'contextArg', 'contextAll',
]);

console.log(bad ? `test-declared: ${bad} failed` : 'test-declared: ok');
std.exit(bad ? 1 : 0);
