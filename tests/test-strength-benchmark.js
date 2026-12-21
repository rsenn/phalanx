/* test-strength-benchmark.js: F9 — the strength tier of a model name comes from
   a family benchmark table (BENCHMARK_FAMILIES, keyed by familyOf(name)), not
   regex patterns; an intelligence score still wins when present. Pure, no network. */
import { BENCHMARK_FAMILIES, modelStrength } from '../lib/gateway/rating.js';
import { familyOf } from '../lib/gateway/siblings.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-strength-benchmark: ${what}`);
};

/* (a) every table key equals familyOf(key) — catches a typo in a key */
{
  let ok = true, bad;
  for(const key of Object.keys(BENCHMARK_FAMILIES)) {
    if(key !== familyOf(key)) { ok = false; bad = key; break; }
  }
  check('every BENCHMARK_FAMILIES key equals familyOf(key)', ok);
  if(!ok) check(`no bad key (found "${bad}")`, false);
  check('the table has at least 8 families', Object.keys(BENCHMARK_FAMILIES).length >= 8);
}

/* (b) concrete model names map to their family tier */
{
  check('gpt-4o -> tier 0', modelStrength('gpt-4o').tier === BENCHMARK_FAMILIES['gpt-4o'].tier);
  check('opus -> tier 0', modelStrength('opus').tier === BENCHMARK_FAMILIES.opus.tier);
  const qwen = BENCHMARK_FAMILIES['qwen2.5-7b'];
  check('qwen2.5-7b uses the table value', qwen !== undefined && modelStrength('qwen2.5-7b').tier === qwen.tier);
  check('a versioned sibling shares its family tier', modelStrength('gpt-4o-2024-08-06').tier === BENCHMARK_FAMILIES['gpt-4o'].tier);
}

/* (c) an unknown model is tier 9 with label 'unknown' */
{
  const s = modelStrength('some-unknown-model-xyz');
  check('unknown model is tier 9', s.tier === 9);
  check('unknown model has label unknown', s.label === 'unknown');
}

/* (d) an intelligence score wins over the table */
{
  const s = modelStrength('gpt-4o', 0.82);
  const table = BENCHMARK_FAMILIES['gpt-4o'].tier;
  /* tier from intelligence = min(9, floor((1 - 0.82) * 10)) = 1, not the table's 0 */
  check('intelligence wins over the table', s.tier === 1);
  check('intelligence result differs from the table tier', s.tier !== table);
}

/* (e) sorting by strength orders strongest first */
{
  const arr = [{ name: 'some-unknown-model-xyz' }, { name: 'qwen2.5-7b' }, { name: 'gpt-4o' }];
  const sorted = arr.map(m => ({ name: m.name, strength: modelStrength(m.name).tier }))
                    .sort((a, b) => a.strength - b.strength)
                    .map(m => m.name);
  check('sort by strength gives gpt-4o first', sorted[0] === 'gpt-4o');
  check('unknown sorts last', sorted[2] === 'some-unknown-model-xyz');
}

console.log('test-strength-benchmark: ok');
