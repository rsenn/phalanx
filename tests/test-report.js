/* test-report: a conversation as report data and markdown, and /report's arguments */
import * as std from 'std';
import { mkdirs, rmrf } from '../lib/session/session-cache.js';
import { savedReport } from '../lib/session/session-report.js';
import { buildReport, renderReport, looksLikeReport, workRecord } from '../lib/session/report.js';
import { turnsHolding } from '../lib/session/report.js';
import { parseReportArgs, overviewBy } from '../lib/commands/report.js';
import { ReportPane, typedArgs, isReportLine } from '../lib/tui/report-pane.js';
import { setTimeout } from 'quickjs:os';
import { reportBusy } from '../lib/tui/session-ui.js';
import { runSlashCommand } from '../lib/commands/index.js';
import { isInstant } from '../lib/tui/instant-commands.js';
import { runtime } from '../lib/session/runtime.js';
import { Agent } from '../lib/agent/agent.js';
import { parseBrief } from '../lib/project/brief-spec.js';
import { reportRequest, withReportRequest, reportStart } from '../lib/agent/report-request.js';

const check = (what, ok) => {
  /* a throw after an await would end qjsm with status 0 */
  if(!ok) {
    console.log(`FAIL test-report: ${what}`);
    std.exit(1);
  }
};
const call = (id, name, args) => ({ id, name, args });
const result = (id, name, content) => ({ role: 'tool', toolCallId: id, name, content });

const messages = [
  { role: 'user', content: '(automatic project scan) …' },
  { role: 'assistant', content: 'Got it' },
  { role: 'user', content: 'fix the parser\n\n<file>…</file>', request: 'fix the parser', attachedFiles: [{ path: 'p.js' }] },
  { role: 'assistant', content: 'I read it first.', reasoning: 'where is the bug', toolCalls: [call('1', 'read_file', { path: 'p.js' })] },
  result('1', 'read_file', 'const a = 1;'),
  { role: 'assistant', content: '', toolCalls: [call('2', 'edit_file', { path: 'p.js' }), call('3', 'run_command', { command: 'make test' })] },
  result('2', 'edit_file', 'ok'),
  result('3', 'run_command', '(exit 2)\nfailed'),
  { role: 'user', content: '(you changed code that no test has checked)' },
  { role: 'assistant', content: 'Fixed, but the test fails.' },
  { role: 'user', content: 'summarize', request: 'summarize' },
  { role: 'assistant', content: '', toolCalls: [call('4', 'done', { summary: '## Done\n- a\n- b' })] },
  result('4', 'done', 'done: the turn ends'),
];

const rows = [{ task: 'fix the parser', ms: 65000, requests: 3, tokens: { prompt: 4000, completion: 100 }, models: ['m1'], stop: 'ok', check: { state: 'failed' } }];

const one = buildReport(messages, { rows, session: 's' });
check('last turn only', one.range.shown === 1 && one.range.total === 2 && one.turns[0].n === 2);
check('a done summary is the reply', one.turns[0].reply === '## Done\n- a\n- b');
check('its report is the overview', one.overview.by === 'reply');

const all = buildReport(messages, { last: Infinity, rows, session: 's' });
const [first] = all.turns;
check('two turns', all.turns.length === 2);
check('the task without attachments', first.task === 'fix the parser' && first.attached[0] === 'p.js');
check('nudge is a note, not a turn', first.notes.length === 1);
check('files', first.files.written.join() === 'p.js' && first.files.read.join() === 'p.js');
check('command', first.commands[0].cmd === 'make test' && first.commands[0].exit === 2);
check('stats matched', first.stats.ms === 65000 && all.turns[1].stats === null);
check(`totals: ${JSON.stringify(all.totals)}`, all.totals.calls === 4 && all.totals.failed === 1 && all.totals.tokens === 4100);

const md = renderReport(all);
check('markdown', ['## Task', 'fix the parser', '✗ `run_command` make test (exit 2)', '✓ `edit_file` p.js', 'Fixed, but the test fails.', '1m 5s'].every(s => md.includes(s)));
check('full has reasoning', renderReport(all, { full: true }).includes('where is the bug'));

const digest = buildReport(messages.slice(0, 10), { session: 's' });
check(`digest: ${digest.overview.text}`, digest.overview.by === 'digest' && digest.overview.text.includes('make test') && digest.overview.text.includes('p.js'));

check('nothing yet', renderReport(buildReport([], {})).includes('Nothing was asked yet'));

const compacted = buildReport([{ role: 'user', content: '[compacted] earlier work' }, { role: 'assistant', content: 'Understood' }, ...messages.slice(10)], {});
check('the summary is not a turn', compacted.earlier.startsWith('[compacted]') && compacted.range.total === 1);

const old = buildReport([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: '(nudge)' }], {});
check('unmarked messages', old.range.total === 1 && old.turns[0].task === 'hi' && old.turns[0].reply === 'hello');

const shell = buildReport([{ role: 'user', content: '!ls', typed: true }, result('!-user', 'run_command', 'a b'), { role: 'assistant', content: 'two files' }], {});
check('shell turn', shell.turns[0].kind === 'shell' && shell.turns[0].commands[0].cmd === 'ls');

check('report look', looksLikeReport('## Result') && looksLikeReport('1. a\n2. b\n3. c') && !looksLikeReport('done.'));

const args = parseReportArgs('/report 3 by=local full save=r.md');
check('args', args.last === 3 && args.by === 'local' && args.full && args.to === 'save' && args.file === 'r.md');
check('all, raw', parseReportArgs('/report all -').last === Infinity && parseReportArgs('/report -').raw);
const sel = parseReportArgs('/report full msg:user/all since:10m');
check('msg: takes the rest', sel.full && sel.msg === 'user/all since:10m' && sel.last === Infinity);
check('msg: alone', !!parseReportArgs('/report msg:').error);
const talk = [{ role: 'user', typed: true, content: 'one' }, { role: 'assistant', content: 'a' }, { role: 'user', typed: true, content: 'two' }, { role: 'assistant', content: 'b' }];
check('a selected message brings its turn', turnsHolding(talk, [talk[3]]).map(m => m.content).join() === 'two,b');
check('unknown', !!parseReportArgs('/report nope').error);

const written = await overviewBy(one, 'm2', { ask: async () => ({ content: 'all good' }) });
check('a model overview', written.overview.by === 'm2' && written.overview.text === 'all good');

const kept = await overviewBy(one, 'm2', {
  ask: async () => {
    throw new Error('429');
  },
});
check('a failed model leaves the report', kept.overview.by === 'reply');

/* the pane that follows the typed line */
check('report line', isReportLine('/report') && isReportLine('/report 2') && !isReportLine('/reports') && !isReportLine(''));
check('half-typed word', typedArgs('/report 2 cop').last === 2 && typedArgs('/report 2 cop').pending === 'cop' && !!typedArgs('/report nope').error);

let restored = 0,
  drawn = '';
const tui = {
  pane: null,
  setPane(fn) {
    this.pane = fn;
    this.drawPane();
  },
  drawPane() {
    drawn = (this.pane?.(60, 40) ?? []).join('\n').replace(/\x1b\[[0-9;]*m/g, '');
  },
};
const pane = new ReportPane({ tui, messages: () => messages, rows: () => [], session: () => 's', restore: () => (restored++, (tui.pane = null)) });

pane.update('/rep');
check('no pane yet', !pane.open && !tui.pane && !restored);
pane.update('/report');
check('synopsis first', drawn.includes('/report [N|all]') && drawn.includes('save[=FILE]]') && drawn.includes('gathering') && !drawn.includes('preview'));
await new Promise(r => setTimeout(r, 200));
check('then what was gathered', /turns +1 of 2/.test(drawn) && drawn.includes('preview') && drawn.includes('summarize'));
pane.update('/report all save=x.md by=local');
check('the arguments show', /turns +2 of 2/.test(drawn) && drawn.includes('file x.md') && drawn.includes('the local model, on Enter'));
pane.update('');
check('the line gone, the view back', !pane.open && restored === 1);

/* asking a model for the report */
check('off by default', reportRequest({}, 'main') === '' && withReportRequest('x', {}, 'workers') === 'x');
check('by role', !!reportRequest({ reportAsk: 'main' }, 'main') && !reportRequest({ reportAsk: 'main' }, 'workers') && !!reportRequest({ reportAsk: 'all' }, 'workers'));
const asked = withReportRequest('do it', { reportAsk: 'all', reportSections: 'open,done' }, 'main');
check('format', asked.startsWith('do it\n\n') && asked.indexOf('### Open') < asked.indexOf('### Done') && !asked.includes('### Changed'));
check('ask arguments', parseReportArgs('/report ask on').ask.to === 'all' && parseReportArgs('/report ask main sections=done').ask.sections === 'done' && !!parseReportArgs('/report ask sections=nope').error && parseReportArgs('/report ask').ask.to === '');
check('report start', reportStart('a\n## Report\nb') === 2 && reportStart('no') === -1);
const own = buildReport([{ role: 'user', content: asked, request: 'do it' }, { role: 'assistant', content: 'Some words.\n\n## Report\n### Done\n- it' }]);
check('the asked report is the overview', own.turns[0].task === 'do it' && own.overview.text.startsWith('## Report') && renderReport(own).includes('### Reply\n\nSome words.'));
pane.update('/report ask workers');
check('the pane shows the request', drawn.includes('asked of  workers') && drawn.includes('Report'));
pane.update('');

/* model-less /report runs beside a turn and answers the client that sent it */
check('runs beside a request', ['/report', '/report 2 full', '/report ask on'].every(isInstant) && !isInstant('/report by=main'));
Object.assign(runtime, { agent: { messages: messages.slice(), baseMessageCount: 2 }, opts: {}, turnRunning: true });
const got = [];
await reportBusy('/report -', runSlashCommand, ev => got.push(ev));
runtime.turnRunning = false;
check('the client gets the report', got[0]?.type === 'output' && got[0].text.includes('summarize') && got[1]?.phase === 'panel');

/* delegated and planner runs, open items and the record made of them */
const delegating = [
  { role: 'user', content: 'split it', request: 'split it' },
  { role: 'assistant', content: '', toolCalls: [call('a', 'spawn_agent', { task: 'write docs' }), call('b', 'spawn_agent', { task: 'bg job', background: true })] },
  result('a', 'spawn_agent', 'Sub-agent (m1, docs, 12s) completed task "write docs":\n\nDocs written.\n\n(A weaker model did this: check it before relying on it.)'),
  result('b', 'spawn_agent', 'bg1 started in the background; its result arrives as a message when it is done.'),
  { role: 'user', content: '[harness] background sub-agent bg1 (build, 3s) did not finish the task "bg job":\n\nSub-agent failed (m2): no memory' },
  { role: 'assistant', content: 'Done.\n\n## Report\n### Done\n- split\n### Open\n- the manual\n' },
];
const agentRows = [{ type: 'agent-run', at: 5, agent: 'agent-1', model: 'bridge:x', goal: 'review it', ok: false, replies: 2, summary: 'no reply', files: ['a.js'] }];
const work = buildReport(delegating, { last: 1, rows: agentRows });
const [ran, failed] = work.turns[0].delegated;
check('a sub-agent run', ran.model === 'm1' && ran.ok && ran.secs === 12 && ran.report === 'Docs written.' && ran.task === 'write docs');
check('a background one that failed', failed.kind === 'build' && !failed.ok && failed.task === 'bg job' && !work.turns[0].notes.length);
check('planner runs and open items', work.agents.length === 1 && work.open.join('|') === 'the manual|sub-agent failed: bg job|agent-1 stopped: review it');
const shownWork = renderReport(work);
check('rendered', shownWork.includes('## Planner runs') && shownWork.includes('### Delegated') && shownWork.includes('✗ agent-1'));
const record = workRecord(work);
check('the record', record.includes('Asked:\n- split it') && record.includes('Delegated:') && record.includes('Open:\n- the manual') && workRecord(buildReport([])) === '');
check('planner runs without a turn', renderReport(buildReport([], { rows: agentRows })).includes('agent-1'));

/* /brief report */
check('brief report parses', parseBrief('report').turns === Infinity && parseBrief('report 3').turns === 3 && !!parseBrief('report x').error);
Object.assign(runtime, { agent: Object.assign(new Agent(), { messages: delegating.slice(), baseMessageCount: 0 }), opts: { root: `/tmp/test-report-brief-${Date.now()}` }, saveSession: () => {} });
await runSlashCommand('/brief report');
await runSlashCommand('/brief report');
const brief = runtime.agent.messages[0].content;
check('the brief has the recent work once', brief.startsWith('(project brief') && brief.split('## Recent work').length === 2 && brief.includes('split it') && runtime.agent.baseMessageCount === 2);

/* /split report: the pane as view 7 */
let reads = 0;
const viewTalk = delegating.slice();
const viewPane = new ReportPane({ tui: {}, messages: () => viewTalk, rows: () => (reads++, []), session: () => 's', opts: () => ({}), restore: () => {} });
const shown = viewPane.viewLines(60);
check('the view shows the last turn', shown[0].includes('report') && shown.join('\n').includes('split it'));
check('the view is gathered once', viewPane.viewLines(60) === shown && reads === 1);
viewTalk.push({ role: 'user', content: 'and then' });
check('a new message gathers it again', viewPane.viewLines(60) !== shown && reads === 2);

/* a saved session is read, never written */
const cache = `${std.getenv('TMPDIR') || '/tmp'}/test-report-${Date.now()}`;
std.setenv('XDG_CACHE_HOME', cache);
mkdirs(`${cache}/phalanx/sessions/saved-1`);
const put = (file, text) => {
  const f = std.open(`${cache}/phalanx/sessions/saved-1/${file}`, 'w');
  f.puts(text);
  f.close();
};
put('session.json', JSON.stringify({ version: 1, messages: [{ role: 'user', content: 'scan' }, { role: 'user', typed: true, content: 'old work' }, { role: 'assistant', content: 'done it' }], baseMessageCount: 1 }));
put('state.json', JSON.stringify({ name: 'yesterday' }));
const saved = savedReport('yesterday', { last: Infinity });
check('a saved session by name', saved.session === 'yesterday' && saved.range.total === 1 && renderReport(saved).includes('old work'));
check('by key too', savedReport('saved-1').range.total === 1);
check('an unknown session', savedReport('nothing').error.includes('no saved session'));
put('session.json', '{');
check('an unreadable file is left in place', !!savedReport('saved-1').error && std.loadFile(`${cache}/phalanx/sessions/saved-1/session.json`) === '{');
check('session=', parseReportArgs('/report 2 session=yesterday').session === 'yesterday');
check('session= with msg: is refused', !!parseReportArgs('/report session=x msg:1').error);
rmrf(cache);

console.log('test-report: ok');
