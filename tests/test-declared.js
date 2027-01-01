/* test-declared.js: what is generated from lib/commands/spec/.
 * `UPDATE=1 qjsm tests/test-declared.js` writes web/commands.js */
import * as std from 'std';
import { loadFile } from 'std';
import { completeDeclared, synopsisOf, commandOf, webSource } from '../lib/commands/declared.js';
import { COMMANDS } from '../lib/commands/spec/commands.js';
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
  ['/proxy', [], ['on', 'off', 'auto', 'probe', 'exit', 'keyless']],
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

console.log(bad ? `test-declared: ${bad} failed` : 'test-declared: ok');
std.exit(bad ? 1 : 0);
