/* test-selector-view.js: the view selector (lib/selector/view.js) */
import * as std from 'std';
import { ViewSelector } from '../lib/selector/view.js';
import { maskRe, textMatcher } from '../lib/selector.js';

const same = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-selector-view: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

const panels = [
  { title: 'agent-1 turn 1', text: 'hello' },
  { title: 'agent-1 turn 2', text: 'world' },
  { title: 'agent-2 turn 1', text: 'foo' },
  { title: 'other', text: 'bar' },
];
const ctx = {};
const env = { index: 0 };

const text = t => String(ViewSelector.parse(t, ctx));
const pick = t => ViewSelector.parse(t, ctx).select(panels, env).map(i => panels[i].title);
const error = (t, c = ctx) => ViewSelector.parse(t, c).error;

same(text(''), '*', 'empty is *');
same(pick(''), panels.map(p => p.title), 'all panels');

same(text('2'), '2', 'single panel');
same(pick('2'), ['agent-1 turn 2'], 'panel 2');

same(text('#3'), '#3', 'panel with #');
same(pick('#3'), ['agent-2 turn 1'], '#3');

same(text('1 3'), '1,3', 'two panels');
same(pick('1 3'), ['agent-1 turn 1', 'agent-2 turn 1'], 'two panels');

same(text('agent-1'), 'agent-1', 'agent id');
same(pick('agent-1'), ['agent-1 turn 1', 'agent-1 turn 2'], 'agent panels');

same(text('agent-1 2'), 'agent-1,2', 'agent and panel');
same(pick('agent-1 2'), ['agent-1 turn 1', 'agent-1 turn 2'], 'agent and panel (union, deduped)');

same(error('foo!'), '"foo!": a panel is #N or N, an agent id, or msg:SEL', 'bad item');
same(error('3 +tools'), '"+tools": no filters in a view selector', 'filter refused');
same(error('kilo/2'), '"kilo": no scopes in a view selector', 'scope refused');

/* msg: delegates to MessageSelector */
const msgEnv = { role: 'user', content: 'hello disk', toolCalls: null, at: Date.now() };
const msgSel = ViewSelector.parse('msg:user +tools', ctx);
same(msgSel.error, undefined, 'msg: parses');
same(msgSel.items[0].value.msg, 'user +tools', 'msg: item stored');

/* lib/selector/view.js imports only from lib/selector* */
const dir = scriptArgs[0].replace(/[^/]*$/, '') || './';
for(const file of ['selector/view.js']) {
  const imports = [...std.loadFile(`${dir}../lib/${file}`).matchAll(/^(?:import|export)\b[^\n]*\bfrom\s+'([^']+)'/gm)].map(m => m[1]);
  same(imports.filter(from => !/^\.\.\/selector(\/|\.js)/.test(from) && !/^\.\/selector(\/|\.js)/.test(from) && !/^\.\/message\.js$/.test(from)), [], `${file} is pure`);
}

console.log('test-selector-view: ok');