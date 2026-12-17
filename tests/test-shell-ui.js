/* 3-pane web view: state, AST line flags, and the served page/state */
import { writeFileSync, chmodSync } from 'fs';
import { ShellUi, astLines, PAGE } from '../lib/tui/shell-ui.js';
import { startShellUi } from '../lib/tui/shell-ui-server.js';
import { panePayload, parseConfirm } from '../lib/agent/shell-contract.js';

let fails = 0;
const eq = (n, got, want) => JSON.stringify(got) === JSON.stringify(want) || (console.log(`FAIL ${n}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`), fails++);

const word = s => ({ kind: 'word', list: [{ kind: 'string', range: [0, 1], stra: s }] });
const ast = [{ kind: 'list', cmds: [{ kind: 'simple_command', args: [word('echo'), word('hello')] }, { kind: 'simple_command', args: [word(':')] }] }];
const lines = astLines(ast);
const flagged = lines.filter(l => l.blocked).map(l => l.text.trim());

eq('flagged lines are the colon command only', [flagged[0], flagged.at(-1), lines.some(l => l.blocked && /echo/.test(l.text))], ['{', '}', false]);
eq('flagged span', flagged.length > 5 && flagged.some(l => l.includes('":"')), true);
eq('unflagged echo', lines.some(l => !l.blocked && l.text.includes('"echo"')), true);
eq('valid json again', JSON.parse(lines.map(l => l.text).join('\n')), ast);

const ui = new ShellUi();
const id = ui.begin('echo hello; rm -rf /', 'because');
eq('running', [ui.runs[0].status, ui.runs[0].left], ['running', 'because']);
const info = parseConfirm(JSON.stringify({ harness: 'confirm', ast, blocked: [{ command: 'rm -rf /', reason: 'root' }], script: 'echo hello; :' }));
ui.attach(id, panePayload(info));
eq('waiting', [ui.runs[0].status, ui.runs[0].right.script, ui.runs[0].middle.blocked[0].command], ['waiting', 'echo hello; :', 'rm -rf /']);
eq('original kept', [ui.runs[0].original, ui.runs[0].right.script], ['echo hello; rm -rf /', 'echo hello; :']);
ui.finish(id, '(exit 0)\nhello\n');
eq('done', [ui.runs[0].status, ui.runs[0].code], ['done', 0]);
const id2 = ui.begin('x');
ui.finish(id2, 'error: rejected by the user - the script was not run');
eq('rejected', ui.runs[1].status, 'rejected');
for(let i = 0; i < 30; i++) ui.begin('y');
eq('ring', ui.runs.length, 20);
/* the inline script must at least parse (it runs in a browser, not here) */
const script = PAGE.slice(PAGE.lastIndexOf('<script>') + 8, PAGE.lastIndexOf('</script>'));
eq('page script parses', (() => { try { new Function(script); return 'ok'; } catch(e) { return e.message; } })(), 'ok');
eq('page pauses', [PAGE.includes('Paused: shish intercepted'), PAGE.includes('safe script that runs'), PAGE.includes('?demo') || PAGE.includes('[?&]demo')], [true, true, true]);

/* web/index.html is PAGE in a file: UPDATE=1 qjsm tests/test-shell-ui.js rewrites it */
import { getenv, loadFile } from 'std';
if(getenv('UPDATE')) writeFileSync('web/index.html', PAGE);
eq('web/index.html is PAGE', loadFile('web/index.html') === PAGE, true);
eq('page uses textContent', [PAGE.includes('innerHTML'), PAGE.includes('textContent')], [false, true]);

/* the real shish, root read-only: blocked script -> run in the UI, with the blocked command flagged */
import { runHarness, setHarnessCommand, harnessAvailable } from '../lib/agent/shell-ast.js';
import { stat } from 'quickjs:os';
if(stat('/usr/bin/bwrap')[1] === 0) {
  const wrap = `/tmp/test-shell-ui-${Date.now()}.sh`;
  writeFileSync(wrap, '#!/bin/sh\nexec bwrap --ro-bind / / --dev /dev shish "$@"\n');
  chmodSync(wrap, 0o755);
  setHarnessCommand(wrap);

  if(harnessAvailable()) {
    const live = new ShellUi();
    const rid = live.begin('echo hello; rm -rf /', 'reasoning text');
    const res = await runHarness('echo hello; rm -rf /', { confirm: async (i, p) => (live.attach(rid, p), true) });
    live.finish(rid, `(exit ${res.status})\n${res.output}`);
    const run = live.runs[0];
    eq('live', [run.status, run.code, run.output.trim(), run.middle.blocked[0].command, run.left], ['done', 0, '(exit 0)\nhello', 'rm -rf /', 'reasoning text']);
    eq('live flagged', run.middle.lines.some(l => l.blocked && l.text.includes('":"')), true);
  } else console.log('skipped live part: installed shish has no --ast-harness');
}

const server = startShellUi(ui, 18778);
const state = await (await fetch('http://127.0.0.1:18778/state')).json();
eq('served state', state.runs.length, 20);
const page = await (await fetch('http://127.0.0.1:18778/')).text();
eq('served page', page.startsWith('<!doctype html>'), true);
eq('404', (await fetch('http://127.0.0.1:18778/nope')).status, 404);
server.stop?.();

if(fails) throw new Error(`${fails} failed`);
console.log('ok');
setTimeout(() => process.exit(0), 50);
