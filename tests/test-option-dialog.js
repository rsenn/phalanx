/* test-option-dialog.js: the dialog with scripted choose() and ask(), and the lines it writes. */
import { optionDialog } from '../lib/form/dialog.js';
import { briefDialog, configDialog, runForm } from '../lib/commands/dialogs.js';
import { agentForm } from '../lib/form/agent.js';
import { briefForm } from '../lib/form/brief.js';
import { handoffForm } from '../lib/form/handoff.js';
import { parseAgent } from '../lib/planner/agent-options.js';
import { parseBrief } from '../lib/project/brief-spec.js';
import { exit, getenv, setenv } from 'std';
import { exec, getpid } from 'os';
import { globalSettings, setSetting } from '../lib/config.js';
import { helpOrder, helpRows } from '../lib/tui/help-pane.js';
import { stringWidth } from 'terminal';
import { completeArgs } from '../lib/tui/complete-args.js';
import { runtime } from '../lib/session/runtime.js';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};

const agentFields = model => agentForm.dialogFields(model),
  agentLine = (model, changed) => agentForm.lineOf(model, changed),
  briefLine = values => briefForm.lineOf(values),
  handoffLine = values => handoffForm.lineOf(values);

eq('brief asks', briefForm.dialogFields().map(f => [f.name, f.value, f.reset ?? '']), [['source', 'default', ''], ['file', '', ''], ['size', '', ''], ['focus', '', ''], ['state', 'off', ''], ['refresh', 'off', ''], ['model', '', '']]);
eq('handoff asks', handoffForm.dialogFields().map(f => [f.name, f.value]), [['local', 'off'], ['size', ''], ['replace', 'off'], ['model', ''], ['text', '']]);

/* answers are picked by the option's first words, -1 is Cancel/back (the last) */
function io(choices, texts = []) {
  const said = [];
  return {
    said,
    say: t => said.push(t),
    ask: async () => texts.shift(),
    async choose(question, options) {
      const want = choices.shift(),
        text = options.map(o => (Array.isArray(o) ? o.join(' ') : o));

      if(want === -1) return options.length - 1;
      const k = text.findIndex(o => o === want || o.startsWith(`${want} `) || o.endsWith(`] ${want}`));
      if(k < 0) throw new Error(`no option ${want} in ${JSON.stringify(text)}`);
      return k;
    },
  };
}

const spec = () => ({ title: '/agent', run: 'write the command', fields: agentFields('bridge:deepseek') });

eq('fields of a bridge', spec().fields.map(f => f.name), ['chat', 'mode', 'may', 'turns', 'max-chars', 'monitor', 'monitor-replies', 'monitor-tools']);
eq('fields of a model', agentFields('qwen').map(f => f.name), ['mode', 'may', 'turns', 'monitor', 'monitor-replies', 'monitor-tools']);
eq('cancel', await optionDialog(spec(), io([-1])), null);
eq('nothing changed', await optionDialog(spec(), io(['write the command'])), {});

eq('choosing a tick-box flips it', await optionDialog(spec(), io(['monitor', 'monitor-tools', 'write the command'])), { monitor: 'on', 'monitor-tools': 'off' });

const changed = await optionDialog(spec(), io(['mode', 'auto', 'chat', 'type a value…', 'may', 'commit', 'build', 'done', 'write the command'], ['Phalanx harness']));
eq('changed', changed, { chat: 'Phalanx harness', mode: 'auto', may: 'write_tests,testsuite,commit' });

const line = agentLine('bridge:deepseek', changed);
eq('line', line, '/agent bridge:deepseek chat="Phalanx harness" mode=auto may=write_tests,testsuite,commit');
eq('the line parses to the same', parseAgent(line.slice('/agent '.length)).values, changed);

const bad = io(['turns', 'write the command'], ['many']);
eq('a bad value is not taken', await optionDialog(spec(), bad), {});
eq('and said', bad.said.length, 1);

eq('brief', [briefLine({}), briefLine({ source: 'recon', size: '4000', state: 'off' }), briefLine({ source: 'from', file: 'a b.txt', size: '900' })], ['/brief', '/brief recon 4000 state=off', '/brief from a b.txt 900']);
eq('model= lines', [briefLine({ source: 'recon', model: 'x' }), handoffLine({ model: 'x', text: 'keep' })], ['/brief recon model=x', '/handoff model=x keep']);
eq('brief focus', briefLine({ source: 'explore', focus: 'monitor role' }), '/brief explore "monitor role"');
eq('brief line parses', parseBrief('recon 4000 state=off refresh').error, undefined);
eq('handoff', handoffLine({ local: 'on', size: '900', text: 'keep the plan' }), '/handoff local=on size=900 keep the plan');

/* /config writes into a config directory of its own */
const tmp = `${getenv('TMPDIR') || '/tmp'}/phalanx-dialog-${getpid()}`;
setenv('XDG_CONFIG_HOME', tmp);
setSetting('model', 'old');

await configDialog(io(['Cancel']));
eq('config cancel saves nothing', globalSettings(), { model: 'old' });

await configDialog(io(['stream', 'false', 'compactAt', 'unset', 'model', 'unset', 'save']));
eq('config saves and unsets', globalSettings(), { stream: false });

const worded = io(['compactAt', 'type a value…', 'save'], ['lots']);
await configDialog(worded);
eq('config keeps a number setting numeric', globalSettings(), { stream: false });

/* /config set dialogs false: no form is opened */
const form = { openForm: async c => `${c} formed` };
eq('a form by default', await runForm('/brief', form), '/brief formed');
setSetting('dialogs', 'false');
eq('dialogs off: no form', await runForm('/brief', form), undefined);

const quiet = io([]);
await briefDialog(quiet); /* would throw on a choose() */

const pane = helpRows('/brief ', { width: 60, rows: 8 });
const bare = pane.map(l => l.replace(/\x1b\[[\d;]*m/g, ''));
eq('help pane', [bare.length, bare[0].startsWith('┌ /brief '), bare[1].startsWith('│   /brief'), bare[7].startsWith('└ Tab completes')], [8, true, true, true]);
eq('help pane is one box', bare.every(l => stringWidth(l) === 60), true);
/* the marker: which words of the synopsis are yellow */
const yellow = (line, mark) => [...helpRows(line, { width: 100, rows: 12, mark }).join('\n').matchAll(/\x1b\[30;43m(.*?)\x1b\[0m/g)].map(m => m[1]);
eq('marks a word', yellow('/brief ', 'recon'), ['recon']);
eq('marks the placeholder of a size', yellow('/brief ', '4000'), ['CHARS']);
eq('marks an option', yellow('/brief ', 'preload='), ['preload=']);
eq('marks one item of a list', yellow('/brief only=', 'only=arch'), ['arch']);
eq('marks past a trailing space', yellow('/brief ', 'explore '), ['explore']);
eq('marks a site', yellow('/agent ', 'bridge:qwen'), ['qwen']);
eq('marks a model', yellow('/agent ', 'llama3:8b'), ['MODEL']);
eq('marks an option value', yellow('/agent bridge:qwen tools=', 'tools=recon'), ['recon']);
eq('marks an option name', yellow('/agent bridge:qwen ', 'monitor='), ['monitor=']);
const agent = helpRows('/agent ', { width: 100, rows: 30 }).map(l => l.replace(/\x1b\[[\d;]*m/g, ''));
eq('agent pane: no Usage, every value', [agent.join('').includes('Usage'), agent[1].startsWith('│ /agent bridge:deepseek|'), agent.join('').includes('rounds=1|3|5')], [false, true, true]);
const low = helpRows('/agent bridge:qwen ', { width: 60, rows: 5, mark: 'name=' });
eq('a mark further down scrolls the pane', [low.length, low.join('').includes('\x1b[30;43mname=')], [5, true]);
eq('synopsis order', helpOrder('/brief ', ['refresh', '4000', 'explore', 'state=off']), ['explore', '4000', 'refresh', 'state=off']);
eq('no pane for another command', helpRows('/mode ', { width: 60, rows: 8 }), []);

const tab = line => {
  const words = line.split(' ').slice(1),
    word = words.pop();
  return completeArgs(line.split(' ')[0], words, word);
};
runtime.planners = new Map([['agent-1', {}]]);
eq('planner ids', tab('/agent say '), ['agent-1']);
eq('a free number', tab('/agent bridge:qwen turns=')[1], 'turns=40');
eq('review values', tab('/review agent-1 files='), ['files=session', 'files=all']);
eq('review list values', tab('/review agent-1 include=calls,')[0], 'include=calls,prompts');
eq('review file', tab('/review agent-1 lib/'), null);
eq('handoff values', tab('/handoff local='), ['local=on', 'local=off']);
eq('handoff once', tab('/handoff local=on '), ['size=', 'replace=', 'model=']);
eq('brief size', tab('/brief recon ')[0], '4000');
eq('brief values', tab('/brief ctx='), ['ctx=0', 'ctx=2', 'ctx=5']);
exec(['rm', '-rf', tmp]);

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
