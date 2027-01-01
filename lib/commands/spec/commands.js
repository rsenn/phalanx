/* commands: the one declaration of every slash command.
 *
 *   name, aliases  what is typed
 *   summary        one line
 *   help           its lines of /help, each typed form then ` - ` and what it does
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
import { MODES, MODE_INFO } from '../../agent/modes.js';

export const COMMANDS = [
  { name: '/reset', summary: 'clear the conversation, keep the project scan', takes: 'bare', help: [
    '/reset          - clear conversation history (keeps the initial project scan)',
  ] },
  { name: '/clear', summary: 'wipe the conversation completely', takes: { tail: 'msg:' }, help: [
    '/clear [msg:SEL] - wipe conversation history completely, including the initial project scan; msg:SEL removes only those messages (3, 3-7, since:2h, since:3p, tool/all), shown and asked first',
  ] },
  { name: '/cd', summary: 'change the project directory', syn: '/cd DIR', help: [
    '/cd DIR         - change the project directory (~, ~user, - for the previous one) the model works in (file refs, writes, run_command all follow it)',
  ] },
  { name: '/stop', summary: 'stop the request, the queue and the sub-agents', help: [
    '/stop           - stop the running request, the queue and every sub-agent at once (never queued)',
  ] },
  { name: '/ping', summary: 'out-of-band ping to the session: shown in the TUI, never sent to the model', syn: '/ping [PAYLOAD]' },
  { name: '/exit', aliases: ['/quit'], summary: 'quit', takes: 'bare', help: [
    '/exit, /quit    - quit',
  ] },
  { name: '/help', summary: 'list the commands, or explain one', syn: '/help [COMMAND [SUB]]', help: [
    '/help [COMMAND [SUBCOMMAND]] - this text, or a detailed explanation of one command or subcommand',
  ] },
  { name: '/keys', aliases: ['/shortcuts'], summary: 'the keyboard shortcuts', words: ['split', 'theme', 'input'], syn: '/keys [WORD]', help: [
    '/keys, /shortcuts [WORD] - the keyboard shortcuts; a word shows only the sections whose title contains it (split, theme, input ...)',
  ] },
  { name: '/split', summary: 'the pane right of the transcript', words: ['diff', 'git', 'status', 'net', 'quota', 'context', 'report', 'proxy', 'off', 'next', 'prev'], syn: '/split [diff|git|status|net|quota|context|report|off|next|prev] [%N]', help: [
    '/split [diff|git|status|net|quota|context|report|proxy|off|next|prev] [%N] - (%N: the pane takes N percent of the terminal, 30 columns at least and 40 left for the transcript, /split %30 alone resizes; drag the divider with the mouse, Ctrl-X then < or > moves it 2 columns; keys: F2 next view, Shift-F2 previous, Alt-1..8 diff/git/status/net/quota/context/report/proxy, Alt-0 off, Alt-\\ on/off; Ctrl-X then d g s n q c r p o or Tab; /proxy opens the proxy view) a pane right of the transcript: this session\'s file changes as diffs (default), git diff of the project, the live status (what happens now, the request, sockets with their traffic, memory), net: a box per TCP connection (also to local models) with state, traffic rates, the request on it, its progress and a peek at what flows, or quota: the gateway\'s month budget and a meter per model and limit window. /split alone toggles',
  ] },
  { name: '/proxy', summary: 'the socks proxy of the gateway', words: ['on', 'off', 'inherit', 'global', 'auto', 'probe', 'exit', 'keyless'], after: { global: ['on', 'off'], auto: ['on', 'off'], keyless: ['apply', 'clear', 'fix'] }, help: [
    '/proxy [on|off|inherit|global on|off|auto [on|off]|probe|exit|keyless [apply|clear|fix]] - the socks proxy the gateway sends upstream requests through: settings, latency it adds (probe measures direct vs proxied, 3 runs each), time to first byte per platform; on/off sends the session\'s model through the proxy or direct (all its providers, for every session that uses it; wins over the global switch), inherit drops that, global on/off switches the proxy for all of the gateway\'s upstream requests (the URL stays saved); exit asks for a new exit (tor-change-exitnode.sh) and measures again; keyless lists the keyless providers (quotas counted per IP address) that are limited now and could work again through another address, keyless apply sends their keys through the anonymizing socks proxy (127.0.0.1:9050, asks first, can clear their cooldowns), keyless fix does the whole round (proxy their keys, NEWNYM on the control port 127.0.0.1:9051, probe that the exit address really changed, clear cooldowns, one request per provider to see it answers again, a second address if not), keyless clear takes them off the proxy',
  ] },
  { name: '/view', summary: 'panel N, or all of planner ID, full-screen in a pager (TUI)', syn: '/view [N|ID]', help: [
    '/view [N #N...|ID|msg:SEL] - panel N (the last one), several panels N M..., all of planner ID, or context messages SEL, full-screen in a pager: arrows, PgUp/PgDn, Home/End, mouse wheel, q back',
  ] },
  { name: '/mouse', summary: 'wheel scrolls the transcript (TUI)', words: ['on', 'off'], takes: ['on', 'off'], help: [
    '/mouse [on|off] - the mouse wheel scrolls the transcript (on, the default: select text with Shift-drag) or the terminal handles the mouse (off)',
  ] },
  { name: '/uptime', summary: 'how long this process has been running', help: [
    '/uptime         - how long this process has been running (since the start or the last /restart); acts at once, even while the model works',
  ] },
  { name: '/about', summary: 'version, model, endpoint, gateway, mode', help: [
    '/about          - the session panel shown at startup: version, model, endpoint, gateway, mode, root, log',
  ] },
  { name: '/apply', summary: 'run finished handoff patches, or pasted tool calls and scripts', syn: '/apply DIR|TASK|PASTE', help: [
    '/apply DIR|TASK - run the handoff tasks that ship a finished patch by script (patch, checks, records, commit, push); the model is asked only when a step fails. A request naming such a prompt.txt or task file does the same first',
    '/apply PASTE    - paste JSON tool calls or a shell script after it: shown as tool calls (a script is dry-run first), asked for once, then run',
  ] },
  { name: '/run', summary: 'run a shell command now, no model round trip', syn: '/run COMMAND', takes: 'needs', help: [
    '/run <command>  - run a shell command yourself, right now (no model round trip, no approval prompt - it\'s you asking, not the model)',
  ] },
  { name: '/undo', summary: 'restore the files the last prompt changed', takes: ['context'], help: [
    '/undo [context] - restore every file the model changed during the last prompt, or the messages just removed from the context; context: always the messages',
  ] },
  { name: '/diff', summary: 'git diff of the project', takes: 'bare', help: [
    '/diff           - git diff of the project (what has been changed so far)',
  ] },
  { name: '/each', summary: 'run TASK once per output line of CMD', syn: '/each CMD :: TASK', help: [
    '/each <cmd> :: <task> - run <task> once per output line of <cmd> ({} = the item), each in a fresh conversation',
  ] },
  { name: '/mode', summary: 'show or set the mode', words: MODES, syn: '/mode [NAME]', help: [
    `/mode [NAME]    - show or set the mode: ${MODES.map(m => `${m} (${MODE_INFO[m]})`).join(', ')}. Shift-Tab or Alt-Tab cycles it`,
  ] },
  { name: '/verbose', summary: 'full tool results and all headers', words: ['on', 'off'], takes: ['on', 'off'], help: [
    '/verbose [on|off] - show full tool results, every request and response with all gateway headers (Ctrl-O toggles)',
  ] },
  { name: '/attach', summary: 'send an image or audio file with the next prompt', syn: '/attach PATH', help: [
    '/attach PATH - send an image or audio file with the next prompt: its [Image #N] label is put in the input line',
  ] },
  { name: '/noattach', summary: 'stop attaching the files a prompt names', words: ['on', 'off'], takes: ['on', 'off'], help: [
    '/noattach [on|off] - stop (on) or resume (off) attaching the files a prompt names; no argument toggles; acts at once',
  ] },
  { name: '/goal', summary: 'work toward TEXT turn after turn until it is met', syn: '/goal [TEXT]', help: [
    '/goal [TEXT]    - work toward TEXT turn after turn until a reply says it is met (Esc or /stop ends it); alone it shows how the last goal ended',
  ] },
  { name: '/report', summary: 'what the last turns did', words: ['all', 'full', 'json', 'copy', 'save'], syn: '/report [N|all] [by=MODEL] [to=ID|main|*]', help: [
    '/report [N|all] [by=local|main|MODEL] [session=NAME] [full] [json] [-|copy|save[=FILE]] [to=ID|main|*] [msg:SEL] - a report of the last N turns (1): task, what was done, replies; by= has a model write the overview; session= reads a saved session; - prints the plain markdown',
  ] },
  { name: '/image', summary: 'make or edit a picture; list and edit the stored ones', words: ['list', 'info', 'ops', 'link', 'jobs', 'cancel', 'history', 'get', 'refine'], syn: '/image [-r REF] [-e FILE|last [-m MASK]] [PROMPT]', help: [
    '/image [-r REF] [-p FILE] [-e FILE|last [-m MASK]] [-o FILE] [-s WxH] [-n 1..4] [PROMPT] - make or edit a picture (OpenAI Images API, gemini-image), saved beside earlier ones',
    '/image list [TEXT] | info ID | ops | link ID[:N] | jobs | cancel JOB | history [N] | get ID[:N] | refine ID[:N] [region=X,Y,W,H] PROMPT - the images chat-bridge stored: find, download, edit again',
  ] },
  { name: '/think', summary: 'model thinking for the next turns', words: ['detect', 'on', 'off', 'auto', 'low', 'medium', 'high'], also: 'set\\s+think', help: [
    '/think [detect|on|off|auto|low|medium|high] - show or set model thinking for the next turns, saved with the session (/set think MODE does the same)',
  ] },
  { name: '/remote-control', aliases: ['/listen'], summary: 'open the control socket', words: ['off'], syn: '/remote-control [PATH|off]', help: [
    '/remote-control [PATH|off] - open the control socket now, so phalanx-ctl or Claude Code can type into this session; off closes it. /listen is the same command',
  ] },
  { name: '/queue', summary: 'the prompts waiting behind the running one', words: ['list', 'next', 'clear', 'drop', 'flush', 'pick'], syn: '/queue [list|next|clear|drop N]', help: [
    '/queue [list|next|clear|drop N|flush|pick N] - the prompts waiting behind the running request (Enter queues one while the model works); flush cancels the running request and sends them all now, pick N sends only number N now, next sends the front one now (Ctrl-C and Esc keep the queue, Up at an empty prompt pulls the newest back); Ctrl-X Ctrl-S sends the typed prompt now (it goes first, the running request is cancelled, the queue follows); on an empty line it does what /queue flush does. The queue lives in memory only',
  ] },
  { name: '/env', summary: 'the environment variables this session records', words: ['forget'], takes: ['forget'], help: [
    '/env [forget]    - the environment variables this session records (API keys, masked); forget deletes the record',
  ] },
  { name: '/sessions', summary: 'browse or prune the saved sessions', words: ['list', 'prune'], syn: '/sessions [list|prune [DAYS]]', help: [
    '/sessions [list|prune [DAYS]] - browse the saved sessions (Enter loads one, i inspects it); list prints them, prune deletes the ones unused for DAYS (30)',
  ] },
  { name: '/theme', summary: 'edit the colour palette (TUI)', words: ['list', 'reset'], closed: true, help: [
    '/theme [list|reset] - edit the colour palette full-screen (rgb sliders, every change shows at once, s saves ~/.config/phalanx/theme.json); list prints the colours, reset puts the defaults back and saves',
  ] },
  { name: '/rename', summary: 'rename the session', syn: '/rename [NAME]', help: [
    '/rename [NAME]  - rename the session (phalanx-ctl -s NAME picks it); without NAME a funny one is made up',
  ] },
  { name: '/model', summary: 'show or switch the model', words: ['next', 'list', 'skip', 'unskip', 'health', 'likely', 'explore', 'sweep', 'scope'], after: { list: ['all'], scope: ['off'] }, syn: '/model [NAME|next|list [all]|skip|unskip|health|likely|explore|sweep|scope]', short: '-m', help: [
    '/model [NAME|next|key:ID[,key:ID..]|key:off|list [all]|caps [FILTER]|skip|unskip|pin [MASK]|unpin|api [MODEL] [curl|fetch]|direct [PROVIDER/MODEL]] - show provider/model/endpoint; api shows the provider\'s API URL, headers, a completion query and the model list call; direct restarts a gateway model on its provider itself (key: PLATFORM_API_KEY, else revealed with FREELLMAPI_PASSWORD; /provider freellm goes back); list hides the models the endpoint calls unavailable (no key, disabled), list all shows them; switch model by #, name, or pattern; /model skip marks current as skipped (10m cooldown), /model unskip removes skip; key:ID,key:ID lists the models reachable through those gateway keys (/gateway keys shows the ids) and restricts the model selection to them (list, /model NAME and patterns, skip, standby, takeover, exploration; the model in use moves to the strongest usable one of them), key:off lifts it; key:PROVIDER#ID/MASK (or key:PROVIDER/MASK) takes only those models of a key; skip|unskip PATTERN takes masks and PROVIDER/MODEL (kilo/qwen*: only models no other provider serves are skipped) - the gateway still picks the key of a request itself; pin, skip, unskip, when and explore take a comma list (a,b*); pin, skip, unskip, list, explore, next, scope and /model itself take a selector [PROVIDERS/]MODELS [+cap -cap] (tools img aud vid imggen vidgen tts stt emb dec srch fus; img aud vid read, the gen ones make), caps [FILTER] counts per capability which models have it, as in pin kilo,groq/qwen*,glm* -tools; scope SELECTOR restricts the choice to every match; the last row of next builds a selector in a dialog; next lists the models most likely to work now (the warm standby, then the best rated ones verified lately) and switches to the one you choose; skip (typed by you) asks the same way after skipping, a round that skips by itself takes the warm standby, else the best rated',
    '/model likely [N] - the likely routes pane again: the N best rated usable models (8), probing up to 6 of those not tried yet',
    '/model sweep - /model a,b,c with the usable models of the last /model explore sweep',
    '/model a,b,c - restrict /model next, /model skip, the standby and the failover to these models (the best rated of them becomes the model); /model scope shows the list, /model scope off lifts it',
    '/model explore [tier=0] [workers=N] PATTERN.. - sweep the READY models matching a glob (nemotron*) or part of a name through both exploration tiers again (tier=0: the first only; workers=N: N at once, 1 to 8), update their ratings and show the ranking, so they appear in /model next',
    '/model health - display real-time health, quota and rate-limit status of all available models; the first call starts the async exploration of the READY ones in the background (what is it, obeys a system prompt, calls tools), cached in ~/.cache/phalanx/exploration.json and shown in the Probe and Says columns',
  ] },
  { name: '/provider', summary: 'show or switch the provider', words: ['ollama', 'gemini', 'openai', 'freellm', 'bridge'], syn: '/provider [NAME]', help: [
    '/provider [NAME] - show or switch the provider (ollama, gemini, openai, freellm, bridge)',
  ] },
  { name: '/fallback', summary: 'the fallback model for failover', words: ['off'], syn: '/fallback [NAME|off]', help: [
    '/fallback [NAME|off] - show or set fallback model for auto-failover',
  ] },
  { name: '/route', summary: 'how the gateway routes this session', words: ['list', 'smart', 'fast', 'cheap', 'reliable', 'balanced', 'auto', 'profile', 'new'], syn: '/route [list|smart|fast|cheap|reliable|balanced|auto|profile NAME|MODEL|new]', help: [
    '/route [list|smart|fast|cheap|reliable|balanced|auto|profile NAME|MODEL|new] - freellmapi routing: show what the gateway does with this session, pick a sort axis, a named chain or one pinned model; new restarts sticky routing',
  ] },
  { name: '/handoff-model', summary: 'the local model that writes summaries', words: ['default'], syn: '/handoff-model [NAME|default]', help: [
    '/handoff-model [NAME|default] - show or set the local ollama model that writes the summaries of /handoff, /compact, /brief and the failover handoff (Tab completes the installed models)',
  ] },
  { name: '/brief', summary: 'write a brief of the project into the context', words: ['explore', 'recon', 'condense', 'show', 'save', 'from', 'refresh', 'model='], syn: '/brief [explore|recon|condense|show|save|from FILE] [CHARS] [only=..] [state=off] [model=NAME] [to=ID|main|*]', help: [
    '/brief [?|explore|recon|condense|show|save [FILE]|copy|from FILE|report [N|all]] [CHARS|refresh] ["FOCUS"] [state=off] [only=desc,arch,comp,state,tags] [preload=N] [ctx=N] [max-chars=N] [model=NAME] [to=ID|main|*] - ? is a dialog that writes the line; a local model writes a brief of the project and makes it the project context (modes: /help brief)',
  ] },
  { name: '/handoff', summary: 'write a document for another assistant', words: ['local=on', 'model=', 'size=', 'replace=on'], syn: '/handoff [local=on] [model=NAME] [size=N] [replace=on] [TEXT] [to=ID|main|*]', help: [
    '/handoff [?] [local=on] [model=NAME] [size=N] [replace=on] [TEXT] [msg:SEL] [to=ID|main|*] - msg:SEL writes it from those messages only; ? is a dialog that writes the line; the model in use writes a document for another assistant (a web chat, another model) from this conversation, reading more files first when the knowledge is not in it yet; TEXT says what to keep and is given to the reader as its instructions. Then copy it to the clipboard / save it. local=on has the local summarizer take notes from the results already read instead. The conversation stays unless replace=on swaps it for the document. Esc cancels',
    '/handoff for=planner [out=clip|FILE|-] [GOALS] - a planner chat\'s first message: rules, this project\'s files, goals, lessons of the worker model; no model call',
  ] },
  { name: '/compact', summary: 'summarize the older turns, keep the last N', words: ['model='], syn: '/compact [N] [model=NAME]', help: [
    '/compact [N|msg:SEL] [model=NAME] - summarize the older turns now with a local model and keep the last N (default 3) verbatim, or replace only messages SEL with one summary; also done automatically when the context window fills up; model=NAME (also on /brief and /handoff) names the local model of this run',
  ] },
  { name: '/standby', summary: 'the warm standby model', words: ['on', 'off', 'probe', 'switch', 'auto'], syn: '/standby [on|off|probe|switch|MODEL|auto]', help: [
    '/standby [on|off|probe|switch|MODEL|auto] - the warm standby model: what the gateway would use next, probed with a tool call; switch takes it over, MODEL pins one, spawn_agent with model "standby" runs a sub-agent on it',
  ] },
  { name: '/config', summary: 'the global settings', words: ['set', 'unset'], syn: '/config [?|get KEY|set KEY VALUE|unset KEY|session noFailover on|off]', help: [
    '/config [?|get KEY|set KEY VALUE|unset KEY|session noFailover on|off] - session: stop or allow model failover in this session now; ? is a dialog for the saved settings; the global settings in ~/.config/phalanx/settings.json: defaults for options (provider, model, mode, compactAt, standby, ...), a command-line option wins; without arguments shows saved and current values',
  ] },
  { name: '/skill', summary: 'load a skill into the conversation', words: ['off', 'loaded'], syn: '/skill [NAME [request]|off [NAME]|loaded]', help: [
    '/skill [NAME [request]|off [NAME]|loaded] - load a skill (SKILL.md from ~/.config/phalanx/skills/ or ~/.claude/skills/) into the conversation, then answer the request if one follows; without arguments lists the skills; off unloads one (or all)',
  ] },
  { name: '/bg', summary: 'the shell jobs', words: ['list', 'logs', 'stop', 'wait', 'prune'], after: { stop: ['all'] }, syn: '/bg [list | logs ID [N] | stop ID|all | wait [ID...] [SECONDS] | prune]', help: [
    '/bg [list|logs ID [N]|stop ID|all|wait [ID...] [S]|prune] - the shell jobs (run_command background: true, and the commands that run now): list, show the tail of one\'s output, stop one, or wait for them; Down at an empty prompt opens the panel; runs at once except wait',
  ] },
  { name: '/agents', summary: 'the sub-agents', words: ['list', 'show'], after: { list: ['running', 'done', 'failed'] }, syn: '/agents [list [running|done|failed]|show ID]', help: [
    '/agents [list [running|done|failed]|show ID] - the sub-agents started with spawn_agent background: true: list (default, optionally one state) or show one\'s task and result; runs at once, never queued',
  ] },
  { name: '/delegate', summary: 'sub-agent delegation', words: ['on', 'off', 'add', 'remove', 'pin', 'ban', 'unban', 'good', 'bad', 'forget'], syn: '/delegate [models|on|off|add MODEL [chat=..] [KIND..]|remove MODEL|pin KIND [MODEL]|ban MODEL|unban MODEL|good|bad|forget]', help: [
    '/delegate [models|on|off|add MODEL [chat=..] [KIND..]|remove MODEL|pin KIND [MODEL]|ban MODEL|unban MODEL|good|bad|forget] - sub-agent delegation: the model is told it may hand docs, build wiring, summaries and repetitive jobs to weaker models; the harness discovers candidates (gateway or Ollama), picks per kind by what worked before and remembers it; chat=URL|"TITLE"|new binds a bridge:SITE delegate to a web chat; good/bad rates the last delegated run',
  ] },
  { name: '/bounded', summary: 'the bounded task guard', words: ['on', 'off', 'auto'], closed: true, help: [
    '/bounded [on|off|auto] - bounded task guard: caps read_file to <=120 lines, normalizes cmd->command, and blocks bare /tmp paths; on forces it, off disables it and lets read_file return whole files, auto follows the model profile',
  ] },
  { name: '/limits', summary: 'the loop limits and detectors, where each value comes from', words: ['set', 'off', 'reset', 'save', 'unsave', 'group'], syn: '/limits [set NAME N|off NAME|reset NAME|save NAME [N]|unsave NAME|group detectors|bounded on|off]', help: [
    '/limits [set NAME N|off NAME|reset NAME|save NAME [N]|unsave NAME|group detectors|bounded on|off] - the loop limits and detectors with the source of each value; 0 switches a detector off; save keeps a value in settings.json',
  ] },
  { name: '/restart', summary: 'restart the harness, the session is kept', words: ['force'], takes: ['force'], help: [
    '/restart [force] - restart the harness with current session state (serializes to temp file and re-execs); force cancels the running request and skips the startup check, the session is kept',
  ] },
  { name: '/events', summary: 'the recent background events', syn: '/events [KIND|WORD] [N]', help: [
    '/events [KIND|WORD] [N] - the recent background events: exploration results, what the gateway inspection saw change (limited, back, quota thresholds, unreachable), skips and switches, standby, takeover, failing models, proxy; in verbose mode (Ctrl+O) they also appear as one line each as they happen',
  ] },
  { name: '/budget', summary: 'the token budget of this run', words: ['requests', 'off'], after: { requests: ['off'] }, syn: '/budget [N|off]', help: [
    '/budget requests [N|off] - on a route with a day limit (20 requests): stop and ask when N (3) requests are left today; /budget requests shows it',
    '/budget [N|off] - the token budget of this run: tokens spent and the limit; N sets it, off removes it. The tool loop stops before a request that would start over it.',
  ] },
  { name: '/triage', summary: 'clean against failed turnarounds', words: ['here', 'handoff'], syn: '/triage [here|handoff [N]] [OPTIONS] [to=ID|main|*]', help: [
    '/triage [here|handoff [N]] [OPTIONS] [to=ID|main|*] - clean against failed turnarounds of the session cache (tools/triage.js, doc/12_TRIAGE.md): per model, with the incidents; here = this session only; handoff = the N worst incidents per model, read by a local model, with reproductions, as a prompt to investigate them; other words go to the script (help lists them; tools=all|run_command,grep filters by tool and lists shell failures; min-edits=N, max-edits=N and sort=edits|-edits|score pick and order sessions by their edits)',
  ] },
  { name: '/usage', summary: 'tokens and requests per model', words: ['day', 'week', 'month', 'stats', 'history'], syn: '/usage [history [DAYS]]', short: '-u', parts: { history: 'args' }, help: [
    '/usage [history [DAYS]] - tokens and requests of this session, per routed model and platform, and today\'s tokens by what became of the tasks; history DAYS (default 7) sums up the earlier sessions from usage.jsonl in ~/.cache/phalanx',
  ] },
  { name: '/last', summary: 'everything known about the last request', syn: '/last [N]', help: [
    '/last [N]       - everything known about the last request (or request #N of /requests): route, provider, request id, tokens, timings, fallbacks',
  ] },
  { name: '/quota', summary: 'the quota use of this session per platform', takes: 'bare' },
  { name: '/requests', summary: 'the last N requests, one line each', syn: '/requests [N]', help: [
    '/requests [N]   - the last N (10) requests of this session, one line each',
  ] },
  { name: '/gateway', summary: 'ask the freellmapi gateway', words: ['usage', 'status', 'providers', 'keys', 'forecast', 'quota', 'limits', 'limited', 'models', 'login'], syn: '/gateway [usage|status|providers|keys|forecast|quota|limits|limited|models|where MODEL|has PROVIDER[#KEY]|login]', short: '-g', help: [
    '/gateway [usage|status|providers [sort:rating|use]|keys [all|FILTER] [sort:use|requests|quota|ok|status|provider|id]|forecast|quota [FILTER]|limits [FILTER]|limited [FILTER]|models [FILTER]|where MODEL|has PROVIDER[#KEY]|api [MODEL] [curl|fetch]|media [image|video|tts|stt] [FILTER] [all]|login [HOST:PORT|PORT]] - ask the freellmapi gateway: month usage of all clients, upstream health, provider quotas, per-model quotas (dashboard session), models ready now; limits shows tokens and requests used per minute/day/month and when each limit ends, limited lists the models that cannot serve a request now and when they are back (/model list shows them too, not selectable). media lists the models that make images, video or speech and transcribe it (dashboard session). api shows the provider\'s own API URL and headers for a model (default: the one in use), a completion query as curl or fetch, and the model list call (dashboard session). login fetches the dashboard token from the browser (CDP), opening a dashboard tab if needed',
  ] },
  { name: '/tools', summary: 'the tools the model can call', words: ['auto', 'on', 'off', 'emulated', 'probe'], syn: '/tools', help: [
    '/tools [auto|on|off|emulated|probe] - list the tools; how the model gets them (native, as text, or none for a model without tool calling)',
  ] },
  { name: '/supervisor', summary: 'the tandem no-tool monitor, or turn it off', words: ['off'], syn: '/supervisor [MODEL|off]' },
  { name: '/triad', summary: 'enable the three-role runtime (solo, watch, refine, off)', syn: '/triad [MODE]', help: [
    '/triad [MODE] [worker=M] [supervisor=M] [architect=M] - enable the three-role runtime (MODE: solo|watch|refine|off): a tool worker plus an auto-selected no-tool supervisor (watch/refine) that steers it every round, and an architect (refine); the options pin a model per role',
  ] },
  { name: '/tandem', summary: 'roles by model; /tandem run GOAL plans and works task by task; /tandem off', syn: '/tandem worker=M [supervisor=M] [architect=M]', help: [
    '/tandem worker=M [supervisor=M] [architect=M] - (ROLE=MODEL) roles by model: the worker is the only one that calls tools; a supervisor (reviewer=) watches, an architect (planner=) writes bounded prompts; /tandem run GOAL works through GOAL task by task; /tandem off',
  ] },
  { name: '/planner', summary: 'a second model (bridge:SITE is a web chat) plans bounded tasks, the session\'s model does them', syn: '/planner MODEL [name=value ...] GOAL', help: [
    '/planner MODEL [name=value ...] GOAL - a planner (bridge:SITE is a web chat) reads the project through the harness and hands bounded tasks to the session\'s model; each task is checked and reported back; mode=manual (default) asks before every send, mode=auto sends by itself; may=write_tests,build,testsuite,install,commit,push',
  ] },
  { name: '/agent', summary: 'a planner that stays open', words: ['say', 'list', 'show', 'close', 'monitor'], syn: '/agent MODEL [name=value ...] | say ID GOAL | monitor ID [on|off] | list | show ID | close ID', help: [
    '/agent MODEL [name=value ...] - open a planner that stays, as the lowest free agent-N or name=ID: /agent say agent-1 GOAL runs it (and again for the next goal in the same chat); /agent list|show [agent-1]|close [agent-1]; /agent monitor [agent-1] [on|off] [act=show|ask|auto] [on=turn|rounds:N] sets monitoring, alone it lists who monitors (these four run at once; the id may be left out with one agent); chat=URL|"TITLE" takes over a web chat; open agents are opened again after /restart; /agent replay [agent-1] [N] acts on the chat\'s last N replies (1), for one the harness missed; /agent delete agent-1 deletes its chat on the site, after asking; alone it is a dialog that writes the line, or in a pipe lists the options; braced MODEL opens one planner per name (bridge:{gemini,deepseek})',
  ] },
  { name: '/copy', summary: 'copy a panel, or everything from one planner, to the clipboard', syn: '/copy [N|#N|ID]', help: [
    '/copy [N...|ID|msg:SEL] - the raw text of panels N (the last one), of everything shown by planner ID, or of context messages SEL, onto the clipboard (wl-copy, xclip, xsel or pbcopy)',
  ] },
  { name: '/screenshot', summary: 'the screen as plain text, to the clipboard or FILE', syn: '/screenshot [FILE]', help: [
    '/screenshot [FILE] - the screen as plain text (no colours), onto the clipboard or into FILE',
  ] },
  { name: '/record', summary: 'record the terminal as an asciinema .cast file', syn: '/record [FILE|off]', help: [
    '/record [FILE|off] - record the terminal to FILE (asciinema .cast, default TIME.cast), saved by off, exit and /restart',
  ] },
  { name: '/monitor', summary: 'have a planner watch the main model', syn: '/monitor [MODEL|ID] [off|show|ask|auto|turn|rounds:N|replies|tools|results=N|reasoning=N|role=|system=]', help: [
    '/monitor [MODEL|ID] [off] [show|ask|auto] [turn|rounds:N] [replies] [tools] [replies|tools|results|reasoning=N] [role=|system="TEXT"|@FILE] - have a planner watch the main model; alone: who monitors',
  ] },
  { name: '/say', summary: 'give a planner a goal, or send /view panel N to it again', syn: '/say ID GOAL|N', help: [
    '/say ID [GOAL]  - give the planner agent ID a goal and run it (short for /agent say ID GOAL); a closed one, also after /restart, is opened again with its last model and options; no GOAL only opens it; /agent list shows the ids; /say ID N... sends /view panels N to it again, /say ID msg:SEL those messages of the context; never queued',
  ] },
  { name: '/plan-take', summary: 'list what a planner reply asks for, nothing runs', syn: '/plan-take [FILE]', help: [
    '/plan-take [FILE] - what a planner reply asks for: tasks, calls, or file blocks and whether they apply; the reply is FILE, pasted after the command, or the clipboard; nothing runs',
  ] },
  { name: '/review', summary: 'let a planner review the changes and commit what it approves; alone opens a form', syn: '/review [ID|MODEL [name=value ...] [FILE ...]]', help: [
    '/review [ID|MODEL [name=value ...] [FILE ...]] - alone a form for what goes in (history= include= files= note= plan= recon= tasks= mode= max-chars=); a planner reviews this session (include=...,reasoning adds the model\'s thinking): the turns, tool calls, checks and the diff of the files it wrote (or FILE ...); if it approves, the harness commits them with its message (mode=manual asks first); if it does not, plan=ask|yes|no offers a planner round for the gaps and tasks=NAME writes them to handoff/NAME; recon=no lets the reviewer only judge, without looking at files or preparing what follows',
  ] },
  { name: '/task', summary: 'a job the harness judges: CMD runs after it, FILE becomes FILE.done only on exit 0', words: ['run', 'check'], syn: '/task [run FILE check=CMD | check]', help: [
    '/task [run FILE check=CMD|check] - a job the harness judges: after the turn it runs CMD, sends a failure back twice, and renames FILE to FILE.done only when CMD exits 0; alone it shows the current task and whether its code is checked',
  ] },
  { name: '/ledger', summary: 'what became of the tasks of the last days: checked, not checked, no change', words: ['here'], syn: '/ledger [here] [DAYS]', help: [
    '/ledger [here] [DAYS] - the tasks of the last DAYS (7) and what became of each: checked, check failed, not checked, no change, answered (turns.jsonl; here = this session only)',
  ] },
  { name: '/done', summary: 'mark the last task as done, for /ledger', takes: 'bare', help: [
    '/done, /failed - say how the last task ended; /ledger counts it as marked done or marked failed, over any check',
  ] },
  { name: '/failed', summary: 'mark the last task as failed, for /ledger', takes: 'bare' },
  { name: '/system', summary: 'show or set the system prompt', words: ['default', 'file', 'off'], syn: '/system [default|+TEXT|file PATH|off|TEXT]', help: [
    '/system         - print the system prompt',
    '/system default [N[-M]] - (re)set it to the default prompt, or only its lines N..M',
    '/system <text>, /system +<text>, /system file <path>, /system off - replace, append, load from a file, or remove it',
  ] },
  { name: '/stream', summary: 'token streaming', words: ['on', 'off'], takes: ['on', 'off'], help: [
    '/stream [on|off] - show or set token streaming',
  ] },
  { name: '/redraw', summary: 'draw the screen again (TUI)', takes: 'bare', help: [
    '/redraw         - clear the screen and draw the transcript, panes and input again',
  ] },
  { name: '/js', summary: 'evaluate JavaScript in the REPL', syn: '/js CODE', takes: 'space', help: [
    '/js <code>      - evaluate JavaScript in the REPL',
  ] },
  { name: '/status', summary: 'model, connection and session info', takes: 'bare', help: [
    '/status         - show model/connection/session info and the chat-bridge (PID, port, uptime)',
  ] },
  { name: '/files', summary: 'this session\'s file exchange', takes: 'bare', help: [
    '/files          - dump this session\'s file exchange (sent, received, diffs)',
  ] },
  { name: '/context', summary: 'where the context window goes', words: ['all', 'tools', 'show', 'save', 'copy', 'usage'], syn: '/context [all|tools|show N|save N FILE|copy N]', takes: ['usage'], parts: { tools: 'bare', compact: 'bare', all: 'bare', '*': 'space' }, help: [
    '/context        - where the window goes: a grid and the tokens per category (also /context usage)',
    '/context all    - the full context about to be sent to the model (system prompt + project scan + conversation): raw, inspect()-colored, or a one-line-per-message summary without it',
    '/context [show|save|copy SELECTION [FILE]] - /context 1 (or show 1-3, since:2h, user/last:3) opens the messages in full, save writes them to FILE, copy to the clipboard',
    '/context tools  - only the tool calls and their results (also /log tools)',
    '/context agent-1 [all|show|save|copy SELECTION] - the same for an open planner agent: its turns, size and messages',
    '/context find SELECTION - /split context lists only these messages (~error, since:10m); without SELECTION all again. In that pane: click or Alt-Up/Down picks a message, Shift a range, Ctrl-click or Alt-S marks, Alt-I writes msg:2,5-7 into the input',
  ] },
  { name: '/log', summary: 'the conversation so far', words: ['tools'], takes: 'bare', parts: { tools: 'bare' }, help: [
    '/log [tools]    - inspect just the conversation so far (no system prompt/project scan) - in the same form as /context all',
  ] },
  { name: '/export', summary: 'copy or save the conversation', syn: '/export [-|FILE] [msg:SEL] [to=ID|main|*]', help: [
    '/export [-|FILE] [msg:SEL] [to=ID|main|*] - export the conversation, or messages SEL: copy it to the clipboard or save it to a file (<YYYY-MM-DD-HHMMSS>-<session>.txt in the working directory); with FILE write it there, with - print it instead, so that ctl send gets it',
    '/export tools [N] [as=text|openai] [-|clip|FILE] - the tool calls with their results, the last N (default: since your last message), for a planner chat',
  ] },
];
