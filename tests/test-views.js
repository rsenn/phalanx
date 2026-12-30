/* the status and agents views of the TUI's main pane */
import * as std from 'std';
import { agentConsole } from '../lib/agent-colors.js';
import { toggleRawView, wire } from '../lib/wire/wire-log.js';
import { nextView, toView, useViews, views, ViewLog } from '../lib/tui/views.js';

const ok = (name, cond) => {
  if(!cond) {
    console.log(`FAIL ${name}`);
    std.exit(1);
  }
};
const plain = rows => rows.join('\n').replace(/\x1b\[[0-9;]*m/g, '');

const log = new ViewLog('x');
ok('empty', plain(log.rows(20)) === '(nothing yet)');
log.add('one');
log.set('k', width => `w=${width}`);
log.add('two');
log.set('k', width => `now ${width}`);
ok('a key is replaced in place, laid out at the width', plain(log.rows(20)) === 'one\nnow 20\ntwo' && plain(log.rows(30)).includes('now 30'));
log.remove('k');
ok('removed', plain(log.rows(20)) === 'one\ntwo');
ok('wrapped', log.rows(2).length > 2);

const tui = { active: true, rawSource: null, setRaw(s) { this.rawSource = s; }, rawChanged() {} };
useViews(() => true);
toView('status', 'gateway: m is limited');
agentConsole('agent-3').log('reads a file');
ok('routed to status', plain(views.status.rows(80)).includes('m is limited'));
ok('a sub-agent writes into the agents view', plain(views.agents.rows(80)).includes('reads a file') && !plain(views.status.rows(80)).includes('reads a file'));

nextView(tui);
ok('status first', tui.rawSource === views.status && views.status.onChange);
nextView(tui);
ok('then agents', tui.rawSource === views.agents && !views.status.onChange);
nextView(tui);
ok('then the conversation', tui.rawSource === null);

nextView(tui);
toggleRawView(tui, 'all');
ok('the raw switches leave another view alone', tui.rawSource === views.status && !wire.all);
toggleRawView(tui);
ok('Ctrl-W goes from a view to the wire', tui.rawSource === wire && !views.status.onChange);
toggleRawView(tui);
ok('and back to the conversation', tui.rawSource === null);

console.log('test-views: ok');
std.exit(0);
