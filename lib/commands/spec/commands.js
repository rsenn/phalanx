/* commands: the one declaration of every slash command.
 *
 *   name, aliases  what is typed
 *   summary        one line
 *   words          the fixed words of the first argument
 *   after          word -> the words that may follow it
 *   syn            the synopsis, where it does not follow from words
 *   closed         the only argument is one optional word of `words`
 *
 * what dispatch takes after the name, by default anything after a space:
 *
 *   takes   'bare' nothing, a list one of these words, {tail} that prefix,
 *           'space' any white space, 'needs' only with a space
 *   short   a flag that stands for the name: '-m'
 *   also    a pattern of another spelling: 'set\\s+think' for /set think
 *   parts   subcommand -> takes, for one with its own handler; '*' is any
 *           other argument
 */
import { MODES } from '../../agent/modes.js';

export const COMMANDS = [
  { name: '/reset', summary: 'clear the conversation, keep the project scan', takes: 'bare' },
  { name: '/clear', summary: 'wipe the conversation completely', takes: { tail: 'msg:' } },
  { name: '/cd', summary: 'change the project directory', syn: '/cd DIR' },
  { name: '/stop', summary: 'stop the request, the queue and the sub-agents' },
  { name: '/ping', summary: 'out-of-band ping to the session: shown in the TUI, never sent to the model', syn: '/ping [PAYLOAD]' },
  { name: '/exit', aliases: ['/quit'], summary: 'quit', takes: 'bare' },
  { name: '/help', summary: 'list the commands, or explain one', syn: '/help [COMMAND [SUB]]' },
  { name: '/keys', aliases: ['/shortcuts'], summary: 'the keyboard shortcuts', words: ['split', 'theme', 'input'], syn: '/keys [WORD]' },
  { name: '/split', summary: 'the pane right of the transcript', words: ['diff', 'git', 'status', 'net', 'quota', 'context', 'report', 'proxy', 'off', 'next', 'prev'], syn: '/split [diff|git|status|net|quota|context|report|off|next|prev] [%N]' },
  { name: '/proxy', summary: 'the socks proxy of the gateway', words: ['on', 'off', 'inherit', 'global', 'auto', 'probe', 'exit', 'keyless'], after: { global: ['on', 'off'], auto: ['on', 'off'], keyless: ['apply', 'clear', 'fix'] } },
  { name: '/view', summary: 'panel N, or all of planner ID, full-screen in a pager (TUI)', syn: '/view [N|ID]' },
  { name: '/mouse', summary: 'wheel scrolls the transcript (TUI)', words: ['on', 'off'], takes: ['on', 'off'] },
  { name: '/uptime', summary: 'how long this process has been running' },
  { name: '/about', summary: 'version, model, endpoint, gateway, mode' },
  { name: '/apply', summary: 'run handoff tasks that ship a finished patch, no model unless one fails', syn: '/apply DIR|TASK' },
  { name: '/run', summary: 'run a shell command now, no model round trip', syn: '/run COMMAND', takes: 'needs' },
  { name: '/undo', summary: 'restore the files the last prompt changed', takes: ['context'] },
  { name: '/diff', summary: 'git diff of the project', takes: 'bare' },
  { name: '/each', summary: 'run TASK once per output line of CMD', syn: '/each CMD :: TASK' },
  { name: '/mode', summary: 'show or set the mode', words: MODES, syn: '/mode [NAME]' },
  { name: '/verbose', summary: 'full tool results and all headers', words: ['on', 'off'], takes: ['on', 'off'] },
  { name: '/attach', summary: 'send an image or audio file with the next prompt', syn: '/attach PATH' },
  { name: '/noattach', summary: 'stop attaching the files a prompt names', words: ['on', 'off'], takes: ['on', 'off'] },
  { name: '/goal', summary: 'work toward TEXT turn after turn until it is met', syn: '/goal [TEXT]' },
  { name: '/report', summary: 'what the last turns did', words: ['all', 'full', 'json', 'copy', 'save'], syn: '/report [N|all] [by=MODEL] [to=ID]' },
  { name: '/image', summary: 'make or edit a picture; list and edit the stored ones', words: ['list', 'info', 'ops', 'link', 'jobs', 'cancel', 'history', 'get', 'refine'], syn: '/image [-r REF] [-e FILE|last [-m MASK]] [PROMPT]' },
  { name: '/think', summary: 'model thinking for the next turns', words: ['detect', 'on', 'off', 'auto', 'low', 'medium', 'high'], also: 'set\\s+think' },
  { name: '/remote-control', aliases: ['/listen'], summary: 'open the control socket', words: ['off'], syn: '/remote-control [PATH|off]' },
  { name: '/queue', summary: 'the prompts waiting behind the running one', words: ['list', 'next', 'clear', 'drop', 'flush', 'pick'], syn: '/queue [list|next|clear|drop N]' },
  { name: '/env', summary: 'the environment variables this session records', words: ['forget'], takes: ['forget'] },
  { name: '/sessions', summary: 'browse or prune the saved sessions', words: ['list', 'prune'], syn: '/sessions [list|prune [DAYS]]' },
  { name: '/theme', summary: 'edit the colour palette (TUI)', words: ['list', 'reset'], closed: true },
  { name: '/rename', summary: 'rename the session', syn: '/rename [NAME]' },
  { name: '/model', summary: 'show or switch the model', words: ['next', 'list', 'skip', 'unskip', 'health', 'likely', 'explore', 'sweep', 'scope'], after: { list: ['all'], scope: ['off'] }, syn: '/model [NAME|next|list [all]|skip|unskip|health|likely|explore|sweep|scope]', short: '-m' },
  { name: '/provider', summary: 'show or switch the provider', words: ['ollama', 'gemini', 'openai', 'freellm', 'bridge'], syn: '/provider [NAME]' },
  { name: '/fallback', summary: 'the fallback model for failover', words: ['off'], syn: '/fallback [NAME|off]' },
  { name: '/route', summary: 'how the gateway routes this session', words: ['list', 'smart', 'fast', 'cheap', 'reliable', 'balanced', 'auto', 'profile', 'new'], syn: '/route [list|smart|fast|cheap|reliable|balanced|auto|profile NAME|MODEL|new]' },
  { name: '/handoff-model', summary: 'the local model that writes summaries', words: ['default'], syn: '/handoff-model [NAME|default]' },
  { name: '/brief', summary: 'write a brief of the project into the context', words: ['explore', 'recon', 'condense', 'show', 'save', 'from', 'refresh', 'model='], syn: '/brief [explore|recon|condense|show|save|from FILE] [CHARS] [only=..] [state=off] [model=NAME] [to=ID]' },
  { name: '/handoff', summary: 'write a document for another assistant', words: ['local=on', 'model=', 'size=', 'replace=on'], syn: '/handoff [local=on] [model=NAME] [size=N] [replace=on] [TEXT] [to=ID]' },
  { name: '/compact', summary: 'summarize the older turns, keep the last N', words: ['model='], syn: '/compact [N] [model=NAME]' },
  { name: '/standby', summary: 'the warm standby model', words: ['on', 'off', 'probe', 'switch', 'auto'], syn: '/standby [on|off|probe|switch|MODEL|auto]' },
  { name: '/config', summary: 'the global settings', words: ['set', 'unset'], syn: '/config [?|get KEY|set KEY VALUE|unset KEY|session noFailover on|off]' },
  { name: '/skill', summary: 'load a skill into the conversation', words: ['off', 'loaded'], syn: '/skill [NAME [request]|off [NAME]|loaded]' },
  { name: '/bg', summary: 'the shell jobs', words: ['list', 'logs', 'stop', 'wait', 'prune'], after: { stop: ['all'] }, syn: '/bg [list | logs ID [N] | stop ID|all | wait [ID...] [SECONDS] | prune]' },
  { name: '/agents', summary: 'the sub-agents', words: ['list', 'show'], after: { list: ['running', 'done', 'failed'] }, syn: '/agents [list [running|done|failed]|show ID]' },
  { name: '/delegate', summary: 'sub-agent delegation', words: ['on', 'off', 'add', 'remove', 'pin', 'ban', 'unban', 'good', 'bad', 'forget'], syn: '/delegate [models|on|off|add MODEL [KIND..]|remove MODEL|pin KIND [MODEL]|ban MODEL|unban MODEL|good|bad|forget]' },
  { name: '/bounded', summary: 'the bounded task guard', words: ['on', 'off', 'auto'], closed: true },
  { name: '/limits', summary: 'the loop limits and detectors, where each value comes from', words: ['set', 'off', 'reset', 'save', 'unsave', 'group'], syn: '/limits [set NAME N|off NAME|reset NAME|save NAME [N]|unsave NAME|group detectors|bounded on|off]' },
  { name: '/restart', summary: 'restart the harness, the session is kept', words: ['force'], takes: ['force'] },
  { name: '/events', summary: 'the recent background events', syn: '/events [KIND|WORD] [N]' },
  { name: '/budget', summary: 'the token budget of this run', words: ['requests', 'off'], after: { requests: ['off'] }, syn: '/budget [N|off]' },
  { name: '/triage', summary: 'clean against failed turnarounds', words: ['here', 'handoff'], syn: '/triage [here|handoff [N]] [OPTIONS] [to=ID]' },
  { name: '/usage', summary: 'tokens and requests per model', words: ['day', 'week', 'month', 'stats', 'history'], syn: '/usage [history [DAYS]]', short: '-u', parts: { history: 'args' } },
  { name: '/last', summary: 'everything known about the last request', syn: '/last [N]' },
  { name: '/quota', summary: 'the quota use of this session per platform', takes: 'bare' },
  { name: '/requests', summary: 'the last N requests, one line each', syn: '/requests [N]' },
  { name: '/gateway', summary: 'ask the freellmapi gateway', words: ['usage', 'status', 'providers', 'keys', 'forecast', 'quota', 'limits', 'limited', 'models', 'login'], syn: '/gateway [usage|status|providers|keys|forecast|quota|limits|limited|models|where MODEL|has PROVIDER[#KEY]|login]', short: '-g' },
  { name: '/tools', summary: 'the tools the model can call', words: ['auto', 'on', 'off', 'emulated', 'probe'], syn: '/tools' },
  { name: '/supervisor', summary: 'the tandem no-tool monitor, or turn it off', words: ['off'], syn: '/supervisor [MODEL|off]' },
  { name: '/triad', summary: 'enable the three-role runtime (solo, watch, refine, off)', syn: '/triad [MODE]' },
  { name: '/tandem', summary: 'roles by model; /tandem run GOAL plans and works task by task; /tandem off', syn: '/tandem worker=M [supervisor=M] [architect=M]' },
  { name: '/planner', summary: 'a second model (bridge:SITE is a web chat) plans bounded tasks, the session\'s model does them', syn: '/planner MODEL [name=value ...] GOAL' },
  { name: '/agent', summary: 'a planner that stays open', words: ['say', 'list', 'show', 'close', 'monitor'], syn: '/agent MODEL [name=value ...] | say ID GOAL | monitor ID [on|off] | list | show ID | close ID' },
  { name: '/copy', summary: 'copy a panel, or everything from one planner, to the clipboard', syn: '/copy [N|#N|ID]' },
  { name: '/screenshot', summary: 'the screen as plain text, to the clipboard or FILE', syn: '/screenshot [FILE]' },
  { name: '/record', summary: 'record the terminal as an asciinema .cast file', syn: '/record [FILE|off]' },
  { name: '/monitor', summary: 'have a planner watch the main model', syn: '/monitor [MODEL|ID] [off|show|ask|auto|turn|rounds:N|replies|tools|results=N|reasoning=N|role=|system=]' },
  { name: '/say', summary: 'give a planner a goal, or send /view panel N to it again', syn: '/say ID GOAL|N' },
  { name: '/review', summary: 'let a planner review the changes and commit what it approves; alone opens a form', syn: '/review [ID|MODEL [name=value ...] [FILE ...]]' },
  { name: '/task', summary: 'a job the harness judges: CMD runs after it, FILE becomes FILE.done only on exit 0', words: ['run', 'check'], syn: '/task [run FILE check=CMD | check]' },
  { name: '/ledger', summary: 'what became of the tasks of the last days: checked, not checked, no change', words: ['here'], syn: '/ledger [here] [DAYS]' },
  { name: '/done', summary: 'mark the last task as done, for /ledger', takes: 'bare' },
  { name: '/failed', summary: 'mark the last task as failed, for /ledger', takes: 'bare' },
  { name: '/system', summary: 'show or set the system prompt', words: ['default', 'file', 'off'], syn: '/system [default|+TEXT|file PATH|off|TEXT]' },
  { name: '/stream', summary: 'token streaming', words: ['on', 'off'], takes: ['on', 'off'] },
  { name: '/redraw', summary: 'draw the screen again (TUI)', takes: 'bare' },
  { name: '/js', summary: 'evaluate JavaScript in the REPL', syn: '/js CODE', takes: 'space' },
  { name: '/status', summary: 'model, connection and session info', takes: 'bare' },
  { name: '/files', summary: 'this session\'s file exchange', takes: 'bare' },
  { name: '/context', summary: 'where the context window goes', words: ['all', 'tools', 'show', 'save', 'copy', 'usage'], syn: '/context [all|tools|show N|save N FILE|copy N]', takes: ['usage'], parts: { tools: 'bare', compact: 'bare', all: 'bare', '*': 'space' } },
  { name: '/log', summary: 'the conversation so far', words: ['tools'], takes: 'bare', parts: { tools: 'bare' } },
  { name: '/export', summary: 'copy or save the conversation', syn: '/export [-|FILE] [msg:SEL] [to=ID]' },
];
