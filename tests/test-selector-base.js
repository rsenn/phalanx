/* selector base: the grammar, composing, evaluating, and that it stays pure */
import * as std from 'std';
import { Selector, maskRe, textMatcher, words } from '../lib/selector.js';

const same = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-selector-base: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

/* numbers, scoped by parity, `last:N`, `+big -big` */
class Numbers extends Selector {
  static scope = (w, ctx) => (ctx.scopes?.includes(w) ? w : ctx.strict ? { error: `"${w}/": no scope` } : null);
  static item = w => (w === 'all' ? { all: true } : /^\d+$/.test(w) ? { n: +w } : /^last:\d+$/.test(w) ? { last: +w.slice(5) } : /\//.test(w) ? { name: w } : null);
  static inScope = (scope, one) => one % 2 === (scope === 'odd' ? 1 : 0);
  static pick = (value, pool, list) => (value.all ? pool : value.last ? pool.slice(-value.last) : pool.filter(i => list[i] === value.n));
  static itemMatches = (value, one) => value.n === one;
  static filters = [{ match: w => /^[+-]./.test(w), parse: w => (w.slice(1) === 'big' ? w : { error: `${w}: unknown` }), test: (one, v) => one > 4 === (v[0] === '+'), format: v => v }];
}

const ctx = { scopes: ['odd', 'even'] };
const list = [1, 2, 3, 4, 5, 6, 7];
const text = t => String(Numbers.parse(t, ctx));
const pick = t => Numbers.parse(t, ctx).select(list).map(i => list[i]);
const error = (t, c = ctx) => Numbers.parse(t, c).error;

same(words('a ~"b c" \'d e\' f'), ['a', '~"b c"', "'d e'", 'f'], 'words');
same(!!maskRe('qw?n*').test('Qwen3'), true, 'mask ignores case');
same(textMatcher('disk*full')('Disk is full'), true, 'text mask');
same(textMatcher('a*b')('a\nb'), false, 'text mask within a line');

for(const t of ['3', '2,5', 'odd/last:2', 'odd,even/3', 'odd/all', '+big', '3 -big', 'even/all +big']) same(text(t), t, `round trip ${t}`);
same(text('2 5'), '2,5', 'spaces between items');
same(text('odd/+big'), 'odd/all +big', 'filter glued to the slash');

same(pick('2,5'), [2, 5], 'items');
same(pick('5 2 5'), [2, 5], 'a union, in list order');
same(pick('odd/last:2'), [5, 7], 'last within the scope');
same(pick('+big'), [5, 6, 7], 'filters alone');
same(pick('even/all -big'), [2, 4], 'scope and filter');
same(Numbers.parse('odd/3', ctx).matches(3), true, 'matches');
same(Numbers.parse('odd/3', ctx).matches(2), false, 'matches not');

same(error(''), 'nothing named', 'empty');
same(error('x'), '"x": not an item', 'bad item');
same(error('3 +small'), '+small: unknown', 'bad filter');
same(error('+big 3'), '"3": the filters go at the end', 'item after a filter');
same(error('z/3', { strict: true }), '"z/": no scope', 'bad scope');
same(text('z/3'), 'z/3', 'an unknown prefix is part of the item');

class All extends Numbers {
  static empty = 'all';
  static none = '*';
}
same(String(All.parse('', ctx)), '*', 'the empty text is written');
same(All.parse('', ctx).select(list).length, 7, 'empty: everything');

const s = Numbers.parse('3', ctx);
same(String(s.withItem('5').withScope('odd', ctx).withFilter('+big')), 'odd/3,5 +big', 'composing');
same(String(s), '3', 'composing leaves the original');
same(String(s.withItem('5').without('3')), '5', 'without an item');
same(String(Numbers.parse('odd/3 +big', ctx).without('odd').without('+big')), '3', 'without scope and filter');
same(s.withItem('3') === s, true, 'a repeated item changes nothing');
same(s.withItem('x').error, '"x": not an item', 'composing refuses');
same(Object.isFrozen(s) && Object.isFrozen(s.items), true, 'immutable');

/* plugins: a registered scope is completed and checked */
class Boxes extends Selector {}
Boxes.register('box', { list: () => ['one', 'two'] });
same(Selector.plugins.size, 0, 'a registry per class');
same(String(Boxes.parse('box/two,o*')), 'box/two,o*', 'known items');
same(Boxes.parse('box/six').error, '"six": not in box (one, two)', 'unknown item');
same(Boxes.complete('box/t'), ['box/two'], 'complete an item');
same(Boxes.complete('b'), ['box/'], 'complete a scope');

/* lib/selector.js and lib/selector/ import each other only */
const dir = scriptArgs[0].replace(/[^/]*$/, '') || './';
for(const file of ['selector.js']) {
  const imports = [...std.loadFile(`${dir}../lib/${file}`).matchAll(/^(?:import|export)\b[^\n]*\bfrom\s+'([^']+)'/gm)].map(m => m[1]);
  same(imports.filter(from => !/^\.\/selector(\/|\.js)/.test(from)), [], `${file} is pure`);
}

console.log('test-selector-base: ok');
