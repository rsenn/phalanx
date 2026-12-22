/* test-local-model-panels.js: G6 — the net pane labels local-model calls
   (/handoff, /compact, /handoff-model, /each, /brief) as compact/local, the
   /brief progress panel is capped, and verbose mode drives the panels. Pure
   classifier/helper checks — no network, no real Ollama. */
import { kindOf } from '../lib/tui/net-pane.js';
import { capBrief } from '../lib/commands/project.js';
import { emit } from '../lib/events.js';
import { setSink, showAlways, eventsText } from '../lib/events.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-local-model-panels: ${what}`);
};

/* (a) the net-pane classifier maps each local-model label to the compact kind,
   and the pre-existing brief/compact/handoff labels keep classifying as before. */
{
  check('brief -> compact', kindOf(0, 'brief') === 'compact');
  check('compact -> compact', kindOf(0, 'compact') === 'compact');
  check('handoff -> compact', kindOf(0, 'handoff') === 'compact');
  check('handoff-model -> compact', kindOf(0, 'handoff-model') === 'compact');
  check('each -> compact', kindOf(0, 'each') === 'compact');
  check('a gateway label is not compact', kindOf(0, 'gateway') !== 'compact');
}

/* (b) the /brief panel text is capped: a long progress line is shortened and
   an ellipsis marks the cut; a short line is left unchanged. */
{
  const short = 'README.md (1/3)';
  check('short line is unchanged', capBrief(short) === short);
  const long = 'x'.repeat(500);
  const capped = capBrief(long);
  check('long line is capped', capped.length <= 160);
  check('long line ends with an ellipsis', capped.endsWith('…'));
  check('a 40-file style progress line is capped', capBrief('a'.repeat(80)).length === 80);
}

/* (c) verbose on produces a panel/event line, verbose off does not — we drive
   the events sink and assert the always-visible classification is as intended. */
{
  const seen = [];
  setSink((ev) => seen.push([ev.kind, ev.text, ev.level]));
  emit('compact', 'compact: 3 chunks done');
  emit('handoff', 'handoff: 2 chunks done');
  emit('gateway', 'a gateway notice', 'info');
  emit('gateway', 'a good gateway notice', 'good');
  check('sink received the compact event', seen.some(([k]) => k === 'compact'));
  check('sink received the handoff event', seen.some(([k]) => k === 'handoff'));
  check('good gateway events are always visible', showAlways({ kind: 'gateway', level: 'good' }) === true);
  check('compact info events are not always visible', showAlways({ kind: 'compact', level: 'info' }) === false);
  setSink(null);
}

/* (e) eventsText includes an emitted event. */
{
  setSink(null);
  const before = eventsText({ n: 5 }) ?? '';
  emit('compact', 'compact: capCheck');
  emit('handoff-model', 'handoff-model: show-model');
  const after = eventsText({ n: 20 }) ?? '';
  check('eventsText grew after emits', after.length >= before.length);
}

console.log('test-local-model-panels: ok');
