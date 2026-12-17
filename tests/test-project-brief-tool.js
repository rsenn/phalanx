/* test-project-brief-tool.js: tools/project-brief.js, the resumable docs pipeline and its options */
import { getenv, setenv } from 'std';
import * as std from 'std';
import { mkdir } from 'quickjs:os';
import { condenseDocs, openState, parseArgs, render } from '../tools/project-brief.js';

const ok = (c, what) => {
  if(!c) throw new Error(`test-project-brief-tool: ${what}`);
};
const base = `${getenv('TMPDIR') || '/tmp'}/test-project-brief-${Date.now()}`;
mkdir(base, 0o755);
setenv('XDG_CONFIG_HOME', base);   /* the condenser memo goes here, not to the real config */

/* a client that condenses by cutting, and counts its calls */
const fake = () => ({ model: 'fake', calls: 0, async chatStream(m, o) { this.calls++; return { content: m[1].content.split('\n\n').slice(1).join('\n\n').slice(0, 100) }; } });
const docs = [{ name: 'a.md', text: 'a'.repeat(5000) }, { name: 'b.md', text: 'b'.repeat(40) }, { name: 'c.md', text: 'c'.repeat(9000) }];

/* a run, then a resume that needs no model call */
const path = `${base}/state.json`;
let c = fake(), lines = [];
let r = await condenseDocs({ docs, size: 600, client: c, state: openState(path), head: 'H', log: l => lines.push(l) });
ok(r && r.brief.startsWith('H\n\n## a.md'), `brief: ${r?.brief.slice(0, 40)}`);
ok(r.steps >= 2 && c.calls >= 2, `steps ${r.steps}, calls ${c.calls}`);
ok(r.short === 1, `short ${r.short}`);

const st = openState(path);
ok(st.size === r.steps, `state holds ${st.size}, ran ${r.steps}`);
c = fake();
const r2 = await condenseDocs({ docs, size: 600, client: c, state: st, head: 'H' });
ok(r2.brief === r.brief && c.calls === 0 && r2.kept === r.steps, `resume: calls ${c.calls}, kept ${r2.kept}`);

/* --fresh ignores the file; no path keeps nothing */
ok(openState(path, { fresh: true }).size === 0, 'fresh');
ok(openState(null).size === 0, 'no path');

/* a failing model: null, the error given, finished steps kept */
let err = null;
const bad = { model: 'fakebad', async chatStream() { throw new Error('interrupted: refused'); } };
const rb = await condenseDocs({ docs, size: 600, client: bad, state: openState(null), head: 'H', onError: e => (err = e) });
ok(rb === null && /refused/.test(err?.message), `failure ${err}`);

/* the options */
let o = parseArgs(['--size=3000', '-q', '--out', 'x.txt', 'doc', '5000', '--state', 'auto', '--format', 'json']);
ok(o.size === 5000 && o.verbose === 0 && o.out === 'x.txt' && o.inputs[0] === 'doc' && o.state === 'auto' && o.format === 'json', JSON.stringify(o));
ok(parseArgs(['--ctx', '16384', '-']).size === 4588 && parseArgs(['-']).inputs[0] === '-', 'ctx and stdin');
for(const bad of [[], ['--nope', 'x'], ['--format', 'xml', 'x'], ['--size', '10', 'x'], ['--out']]) {
  let t = null;
  try { parseArgs(bad); } catch(e) { t = e; }
  ok(typeof t === 'string', `usage error for ${bad}`);
}

ok(parseArgs(['x']).mode === 'ingest' && parseArgs(['--explore', 'x']).mode === 'explore' && parseArgs(['--mode=explore', 'x']).mode === 'explore', 'modes');
let tm = null;
try { parseArgs(['--mode', 'both', 'x']); } catch(e) { tm = e; }
ok(typeof tm === 'string', 'bad mode');

/* the output formats */
const res = { brief: 'Title\nbody', chars: 10, by: 'm', at: 'now' };
ok(render(res, 'text') === 'Title\nbody\n', 'text');
ok(render(res, 'md').startsWith('# Title\n\nbody'), 'md');
ok(JSON.parse(render(res, 'json')).chars === 10, 'json');
console.log('ok');
