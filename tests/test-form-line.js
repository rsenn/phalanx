/* form-line: command lines read as form values and written back */
import { runForm } from '../lib/commands/dialogs.js';
import { runtime } from '../lib/session/runtime.js';
import { getenv, setenv } from 'std';
import { exec } from 'quickjs:os';
import { parseMonitor } from '../lib/planner/agent-options.js';
import { parseReview } from '../lib/planner/review-options.js';
import { words } from '../lib/planner/agent-options.js';
import { joinList, keptLine, readForm, stepValue, typeForm, writeForm } from '../lib/form/index.js';
import { parseBrief } from '../lib/project/brief-spec.js';
import { parseAgent } from '../lib/planner/agent-options.js';
import { exit, loadFile } from 'std';

let failed = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);

  if(!ok) failed++;
  console.log(`${ok ? 'ok' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
const pick = (line, ...names) => names.map(n => readForm(line).values[n]);

eq('no form', ['hello', '/help', '/brief show', '/brief save x', '/brief ?', '/agent list', '/agent say a go', ' /brief'].map(readForm), Array(8).fill(null));
eq('brief', pick('/brief recon 4000 state=off refresh', 'source', 'size', 'state', 'refresh'), ['recon', '4000', 'off', 'on']);
eq('brief from', pick('/brief from my notes.md 900', 'source', 'file', 'size'), ['from', 'my notes.md', '900']);
eq('handoff', pick('/handoff local=on size=9k keep "the" plan', 'local', 'size', 'text'), ['on', '9k', 'keep "the" plan']);
eq('agent', pick('/agent bridge:deepseek chat="Phalanx harness" mode=auto', 'model', 'chat', 'mode'), ['bridge:deepseek', 'Phalanx harness', 'auto']);

eq('partial value', [readForm('/agent bridge:deepseek mode=au').faults.mode !== undefined, readForm('/agent bridge:deepseek mode=au').values.mode], [true, 'au']);
eq('from without a file', Object.keys(readForm('/brief from').faults), ['file']);
eq('bare has no fault', ['/brief', '/handoff', '/agent', '/review'].map(l => readForm(l).faults), [{}, {}, {}, {}]);

/* setting and resetting leaves the line as it was */
for(const [line, name, value] of [
  ['/brief', 'source', 'recon'],
  ['/brief recon preload=2', 'size', '4000'],
  ['/brief', 'refresh', 'on'],
  ['/handoff keep the plan', 'local', 'on'],
  ['/handoff', 'text', 'keep the plan'],
  ['/agent bridge:deepseek role=reviewer', 'mode', 'auto'],
])
  eq(`there and back: ${line} ${name}`, writeForm(writeForm(line, name, value), name, ''), line);

eq('unknown words stay', writeForm('/agent bridge:deepseek role=reviewer mode=auto tools=recon', 'mode', 'manual'), '/agent bridge:deepseek role=reviewer tools=recon');
eq('default removes', writeForm('/handoff local=on x', 'local', 'off'), '/handoff x');
eq('option goes before the text', writeForm('/handoff keep it', 'replace', 'on'), '/handoff replace=on keep it');
eq('size keeps its spelling', writeForm('/brief max-chars=900', 'size', '800'), '/brief max-chars=800');
eq('size goes after the source', writeForm('/brief recon state=off', 'size', '900'), '/brief recon 900 state=off');
eq('quoting', writeForm('/agent bridge:deepseek', 'chat', 'Phalanx harness'), '/agent bridge:deepseek chat="Phalanx harness"');
eq('leaving from drops the file', writeForm('/brief from a.md 900', 'source', 'recon'), '/brief recon 900');
eq('a model without a bridge drops chat', writeForm('/agent bridge:deepseek chat=new mode=auto', 'model', 'qwen'), '/agent qwen mode=auto');

eq('a size before from is spelled out', writeForm('/brief 900', 'source', 'from'), '/brief from max-chars=900');
eq('a size set without a file', writeForm('/brief from', 'size', '900'), '/brief from max-chars=900');
eq('refresh goes with from', writeForm('/brief refresh', 'source', 'from'), '/brief from');
eq('a path keeps its words', pick('/brief from refresh 9 900', 'file', 'size', 'refresh'), ['refresh 9', '900', '']);
eq('a tail keeps what looks like an option', pick('/handoff keep size=9 and local=on', 'text', 'size', 'local'), ['keep size=9 and local=on', '', '']);

/* what the form writes, the real parsers read */
let line = '/brief';
for(const [n, v] of [['source', 'recon'], ['size', '4000'], ['state', 'off'], ['only', 'desc,tags']]) line = writeForm(line, n, v);
eq('brief parses', parseBrief(line.slice(7)).error, undefined);
line = '/agent';
for(const [n, v] of [['mode', 'auto'], ['model', 'bridge:gemini'], ['may', 'build,commit']]) line = writeForm(line, n, v);
eq('agent parses', parseAgent(line.slice(7)).values, { mode: 'auto', may: 'build,commit' });

eq('typed letter is refused', [typeForm('/brief 900', 'size', '900x'), typeForm('/brief 900', 'size', '9000')], ['/brief 900', '/brief 9000']);
const MAY = ['build', 'commit', 'none'];
eq('none stands alone', [joinList(['build', 'none'], ['build'], MAY), joinList(['build', 'none'], ['none'], MAY)], ['none', 'build']);
eq('nothing ticked grants nothing', writeForm('/agent bridge:x', 'may', joinList([], ['build'], MAY)), '/agent bridge:x may=none');
eq('no sections clears the option', writeForm('/brief only=arch', 'only', joinList([], ['arch'], ['desc', 'arch'])), '/brief');
eq('focus', pick('/brief explore "the /agent command" 900', 'source', 'focus', 'size'), ['explore', 'the /agent command', '900']);
eq('focus written and dropped', [writeForm('/brief recon', 'focus', 'monitor role'), keptLine('/brief recon "monitor role"')], ['/brief recon "monitor role"', '/brief recon']);
eq('one-time words are not kept', [keptLine('/handoff local=on replace=on keep it'), keptLine('/brief 900')], ['/handoff local=on', '/brief 900']);

/* options without a field (role=, feed=) and unknown ones */
eq('an option without a field', readForm('/agent bridge:deepseek role=planner feed=brief').faults, {});
eq('its bad value is marked on its field', Object.keys(readForm('/agent bridge:deepseek role=zz').faults), ['role']);
const { parseAgent: parse, OPTIONS } = await import('../lib/planner/agent-options.js');
eq('every option is a field', OPTIONS.map(o => o.name).filter(n => !readForm('/agent').fields.some(f => f.name === n)), []);
eq('may goes with the planner role', writeForm('/agent bridge:x may=commit', 'role', 'reviewer'), '/agent bridge:x role=reviewer');
eq('an unknown option too', Object.keys(readForm('/agent x foo=1').faults), ['']);

/* the web page loads these five: they may import each other, nothing else */
const PAGE = ['form.js', 'form/index.js', 'form/brief.js', 'form/handoff.js', 'form/agent.js', 'form/review.js', 'form/monitor.js', 'form/web.js', 'commands/spec/fields.js', 'commands/spec/brief.js', 'commands/spec/handoff.js', 'commands/spec/agent.js', 'commands/spec/review.js', 'commands/spec/monitor.js', 'project/brief-spec.js', 'planner/agent-options.js', 'count-arg.js', 'planner/review-options.js'];
const lib = import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '') + '../lib/';
const imports = PAGE.flatMap(f => [...loadFile(lib + f).matchAll(/^import [^;]*?from '([^']+)';|import\('([^']+)'\)/gm)].map(m => (m[1] ?? m[2]).replace(/^.*\//, '')));
eq('page files stay browser-safe', imports.filter(i => !PAGE.some(p => p.endsWith(i))), []);

eq('model=', [pick('/brief recon model=x:7b', 'source', 'model'), pick('/handoff model=x keep the plan', 'model', 'text')], [['recon', 'x:7b'], ['x', 'keep the plan']]);
eq('model= is one time', [keptLine('/brief recon model=x'), keptLine('/handoff model=x size=9k keep')], ['/brief recon', '/handoff size=9k']);
eq('model= in a brief', [parseBrief('recon model=x').model, /not show/.test(parseBrief('show model=x').error), /takes a model name/.test(parseBrief('model=').error)], ['x', true, true]);
/* /monitor: every word the command takes, written as it reads it */
let mon = '/monitor';
for(const [n, v] of [['target', 'agent-1'], ['act', 'auto'], ['every', 'rounds:5'], ['tools', 'on'], ['reply-chars', '900'], ['result-chars', '80']]) mon = writeForm(mon, n, v);
eq('monitor line', mon, '/monitor agent-1 auto rounds:5 tools replies=900 results=80');
eq('the command reads it', [parseMonitor(mon.slice(8)).errors, parseMonitor(mon.slice(8)).values['monitor-reply-max'], readForm(mon).faults], [[], '900', {}]);
eq('off goes alone', writeForm(mon, 'off', 'on'), '/monitor agent-1 off');
eq('a bare line has no fault', readForm('/monitor').faults, {});
console.log(failed ? `${failed} FAILED` : 'all ok');
/* the spinboxes of the page */
const field = (line, name) => readForm(line).fields.find(f => f.name === name);
const counts = line => readForm(line).fields.filter(f => f.spin).map(f => f.name);

eq('spin fields', ['/brief', '/handoff', '/agent'].map(counts), [['size', 'preload', 'ctx'], ['size'], ['turns', 'max-chars']]);

const size = field('/handoff', 'size'),
  brief = field('/brief', 'size'),
  ctx = field('/brief', 'ctx');

eq('step from the default', [stepValue(size, '', 1), stepValue(size, '', -1)], ['25000', '23000']);
eq('step keeps a unit', [stepValue(brief, '6k', 1), stepValue(brief, '6K', -1)], ['7k', '5K']);
eq('step from unset', stepValue(brief, '', -1), '6000');
eq('step stops at the range', [stepValue(ctx, '0', -1), stepValue(brief, '500', -1), stepValue(field('/agent', 'turns'), '999', 1)], ['0', '500', '999']);
eq('step ends on the maximum', stepValue(field('/agent', 'turns'), '995', 1), '999');
eq('step leaves a non count', stepValue(brief, 'abc', 1), 'abc');
eq('step onto the default drops the word', typeForm('/handoff size=25000', 'size', stepValue(size, '25000', -1)), '/handoff');

/* /review */
let rv = '/review';
for(const [n, v] of [['reviewer', 'agent-1'], ['history', '3'], ['include', 'calls,checks'], ['paths', 'lib/a.js'], ['note', 'mind "errors"'], ['mode', 'auto']]) rv = writeForm(rv, n, v);
eq('review line', rv, `/review agent-1 lib/a.js history=3 include=calls,checks note='mind "errors"' mode=auto`);
eq('quotes reach the reviewer', parseReview(words(rv).slice(1)).how.note, 'mind "errors"');
const two = writeForm('/review agent-1', 'paths', 'a.js b.js');
eq('two paths', [readForm(two).values.paths, parseReview(words(two).slice(1)).paths], ['a.js b.js', ['a.js', 'b.js']]);
eq('review fields read back', pick(rv, 'reviewer', 'history', 'include', 'paths'), ['agent-1', '3', 'calls,checks', 'lib/a.js']);

const parsed = parseReview(words(writeForm('/review agent-1', 'note', 'watch the error paths')).slice(1));

eq('review parses', [parsed.who, parsed.how.note, parsed.paths, parsed.errors], ['agent-1', 'watch the error paths', [], []]);
eq('a bad value is marked on its field', Object.keys(readForm('/review agent-1 files=zz').faults), ['files']);
eq('one-time words of a review', keptLine('/review agent-1 history=3 note=x lib/a.js'), '/review agent-1 history=3');

/* the last values belong to the session */
/* the user's own settings (dialogs off) must not reach the forms tested */
setenv('XDG_CONFIG_HOME', '/nonexistent');
setenv('XDG_CACHE_HOME', `${getenv('TMPDIR') ?? '/tmp'}/phalanx-test-forms-${Date.now()}`);

const opened = [];
const repl = line => ({ openForm: async (command, last) => (opened.push(last), line) });

runtime.cacheKey = 'one';
await runForm('/brief', repl('/brief recon'));
runtime.cacheKey = 'two';
await runForm('/brief', repl(null));
runtime.cacheKey = 'one';
await runForm('/brief', repl(null));
eq('per session', opened, ['/brief', '/brief', '/brief recon']);
exec(['rm', '-rf', getenv('XDG_CACHE_HOME')]);

exit(failed ? 1 : 0);
