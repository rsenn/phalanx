/**
 * /bg: the shell jobs (run_command background: true, and the foreground ones while they run).
 *
 *   /bg                     the list, same as /bg list
 *   /bg logs ID [N]         the last N lines of a job's output (default 40)
 *   /bg stop ID|all         ends a job (SIGTERM, SIGKILL after 2 s)
 *   /bg wait [ID...] [S]    blocks until the jobs end (all background ones without ids), S seconds at most
 *                           (default 600); the model still gets its notification
 *   /bg prune               forgets the ended jobs (their logs stay on disk)
 *   /bg --notify            internal: the line the idle wake-up queues
 */
import { note } from '../look.js';
import { red, dim } from '../ansi.js';
import { runtime } from '../session/runtime.js';
import { bgShells } from '../agent/state.js';
import { formatWait } from '../agent/shell-events.js';
import { WAKE_LINE, runShellExitTurn } from '../agent/shell-turn.js';
import { formatTable, fmtMs } from '../session/usage-stats.js';
import { lastLines } from '../agent/background-shells.js';
import { isCount, parseCount } from '../count-arg.js';

const USAGE = 'usage: /bg [list | logs ID [N] | stop ID|all | wait [ID...] [SECONDS] | prune]';

/** the table of /bg list: id, kind, state, time, command */
export function shellTable(rows) {
  return formatTable([['id', 'kind', 'state', 'exit', 'time', 'command'], ...rows.map(r => [r.id, r.kind, r.state, r.exitCode ?? '', fmtMs(r.elapsedMs), r.command.replace(/\s+/g, ' ').slice(0, 70)])]);
}

export async function cmdBg(prompt, client) {
  const [verb = 'list', ...args] = prompt.slice('/bg'.length).trim().split(/\s+/).filter(Boolean);

  if(prompt.trim() === WAKE_LINE) {
    return void (await runShellExitTurn(client));
  }

  if(verb === 'list') {
    const rows = bgShells.list();
    return void console.log(rows.length ? shellTable(rows) : note('no shell jobs (run_command with background: true starts one)'));
  }

  if(verb === 'logs') {
    const job = args[0] && bgShells.get(args[0]);
    if(!job) return void console.log(args[0] ? red(`error: no shell ${args[0]}`) : USAGE);

    const text = bgShells.logs(job.id) ?? '';
    const lines = lastLines(text, Math.max(1, parseCount(args[1]) || 40));
    return void console.log(`${dim(`${job.id}  ${job.state}  ${job.logPath ?? '(foreground: output is kept in memory)'}`)}\n${lines.join('\n') || dim('(no output yet)')}`);
  }

  if(verb === 'stop') {
    if(args[0] === 'all') return void console.log(note(`stopping: ${bgShells.stopAll().join(', ') || 'nothing is running'}`));
    if(!args[0]) return void console.log(USAGE);

    return void console.log(bgShells.stop(args[0]) ? note(`stopping ${args[0]}`) : red(`error: ${args[0]} is not running`));
  }

  if(verb === 'wait') {
    const last = args.at(-1);
    const secs = args.length && isCount(last) && !bgShells.resolveId(last) ? parseCount(args.pop()) : 0;
    if(!args.length && !bgShells.active('bg').length) return void console.log(note('no background shell is running'));

    console.log(note(`waiting for ${args.length ? args.join(', ') : 'every background shell'}${secs ? ` (at most ${secs} s)` : ''}`));
    /* the user is waiting, not the model: its notification stays queued */
    return void console.log(formatWait(await bgShells.wait(args.length && args[0] !== 'all' ? args : [], { timeoutMs: (secs || 600) * 1000, ack: false, isStopped: () => runtime.stopRequested })));
  }

  if(verb === 'prune') return void console.log(note(`forgot ${bgShells.prune()} ended job(s)`));

  console.log(USAGE);
}
