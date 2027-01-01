import { MODES, MODE_INFO } from '../agent/modes.js';

export const HELP_TEXT = `/reset          - clear conversation history (keeps the initial project scan)
/clear [msg:SEL] - wipe conversation history completely, including the initial project scan; msg:SEL removes only those messages (3, 3-7, since:2h, since:3p, tool/all), shown and asked first
/cd DIR         - change the project directory (~, ~user, - for the previous one) the model works in (file refs, writes, run_command all follow it)
/stop           - stop the running request, the queue and every sub-agent at once (never queued)
/exit, /quit    - quit
/help [COMMAND [SUBCOMMAND]] - this text, or a detailed explanation of one command or subcommand
/keys, /shortcuts [WORD] - the keyboard shortcuts; a word shows only the sections whose title contains it (split, theme, input ...)
/split [diff|git|status|net|quota|context|report|proxy|off|next|prev] [%N] - (%N: the pane takes N percent of the terminal, 30 columns at least and 40 left for the transcript, /split %30 alone resizes; drag the divider with the mouse, Ctrl-X then < or > moves it 2 columns; keys: F2 next view, Shift-F2 previous, Alt-1..8 diff/git/status/net/quota/context/report/proxy, Alt-0 off, Alt-\\ on/off; Ctrl-X then d g s n q c r p o or Tab; /proxy opens the proxy view) a pane right of the transcript: this session's file changes as diffs (default), git diff of the project, the live status (what happens now, the request, sockets with their traffic, memory), net: a box per TCP connection (also to local models) with state, traffic rates, the request on it, its progress and a peek at what flows, or quota: the gateway's month budget and a meter per model and limit window. /split alone toggles
/proxy [on|off|inherit|global on|off|auto [on|off]|probe|exit|keyless [apply|clear|fix]] - the socks proxy the gateway sends upstream requests through: settings, latency it adds (probe measures direct vs proxied, 3 runs each), time to first byte per platform; on/off sends the session's model through the proxy or direct (all its providers, for every session that uses it; wins over the global switch), inherit drops that, global on/off switches the proxy for all of the gateway's upstream requests (the URL stays saved); exit asks for a new exit (tor-change-exitnode.sh) and measures again; keyless lists the keyless providers (quotas counted per IP address) that are limited now and could work again through another address, keyless apply sends their keys through the anonymizing socks proxy (127.0.0.1:9050, asks first, can clear their cooldowns), keyless fix does the whole round (proxy their keys, NEWNYM on the control port 127.0.0.1:9051, probe that the exit address really changed, clear cooldowns, one request per provider to see it answers again, a second address if not), keyless clear takes them off the proxy
/view [N #N...|ID|msg:SEL] - panel N (the last one), several panels N M..., all of planner ID, or context messages SEL, full-screen in a pager: arrows, PgUp/PgDn, Home/End, mouse wheel, q back
/copy [N...|ID|msg:SEL] - the raw text of panels N (the last one), of everything shown by planner ID, or of context messages SEL, onto the clipboard (wl-copy, xclip, xsel or pbcopy)
/screenshot [FILE] - the screen as plain text (no colours), onto the clipboard or into FILE
/record [FILE|off] - record the terminal to FILE (asciinema .cast, default TIME.cast), saved by off, exit and /restart
/image [-r REF] [-p FILE] [-e FILE|last [-m MASK]] [-o FILE] [-s WxH] [-n 1..4] [PROMPT] - make or edit a picture (OpenAI Images API, gemini-image), saved beside earlier ones
/image list [TEXT] | info ID | ops | link ID[:N] | jobs | cancel JOB | history [N] | get ID[:N] | refine ID[:N] [region=X,Y,W,H] PROMPT - the images chat-bridge stored: find, download, edit again
/mouse [on|off] - the mouse wheel scrolls the transcript (on, the default: select text with Shift-drag) or the terminal handles the mouse (off)
/uptime         - how long this process has been running (since the start or the last /restart); acts at once, even while the model works
/about          - the session panel shown at startup: version, model, endpoint, gateway, mode, root, log
/apply DIR|TASK - run the handoff tasks that ship a finished patch by script (patch, checks, records, commit, push); the model is asked only when a step fails. A request naming such a prompt.txt or task file does the same first
/run <command>  - run a shell command yourself, right now (no model round trip, no approval prompt - it's you asking, not the model)
/undo [context] - restore every file the model changed during the last prompt, or the messages just removed from the context; context: always the messages
/diff           - git diff of the project (what has been changed so far)
/each <cmd> :: <task> - run <task> once per output line of <cmd> ({} = the item), each in a fresh conversation
/mode [NAME]    - show or set the mode: ${MODES.map(m => `${m} (${MODE_INFO[m]})`).join(", ")}. Shift-Tab or Alt-Tab cycles it
/think [detect|on|off|auto|low|medium|high] - show or set model thinking for the next turns, saved with the session (/set think MODE does the same)
/attach PATH - send an image or audio file with the next prompt: its [Image #N] label is put in the input line
/noattach [on|off] - stop (on) or resume (off) attaching the files a prompt names; no argument toggles; acts at once
/verbose [on|off] - show full tool results, every request and response with all gateway headers (Ctrl-O toggles)
/remote-control [PATH|off] - open the control socket now, so phalanx-ctl or Claude Code can type into this session; off closes it. /listen is the same command
/queue [list|next|clear|drop N|flush|pick N] - the prompts waiting behind the running request (Enter queues one while the model works); flush cancels the running request and sends them all now, pick N sends only number N now, next sends the front one now (Ctrl-C and Esc keep the queue, Up at an empty prompt pulls the newest back); Ctrl-X Ctrl-S sends the typed prompt now (it goes first, the running request is cancelled, the queue follows); on an empty line it does what /queue flush does. The queue lives in memory only
/env [forget]    - the environment variables this session records (API keys, masked); forget deletes the record
/sessions [list|prune [DAYS]] - browse the saved sessions (Enter loads one, i inspects it); list prints them, prune deletes the ones unused for DAYS (30)
/theme [list|reset] - edit the colour palette full-screen (rgb sliders, every change shows at once, s saves ~/.config/phalanx/theme.json); list prints the colours, reset puts the defaults back and saves
/rename [NAME]  - rename the session (phalanx-ctl -s NAME picks it); without NAME a funny one is made up
/model [NAME|next|key:ID[,key:ID..]|key:off|list [all]|caps [FILTER]|skip|unskip|pin [MASK]|unpin|api [MODEL] [curl|fetch]|direct [PROVIDER/MODEL]] - show provider/model/endpoint; api shows the provider's API URL, headers, a completion query and the model list call; direct restarts a gateway model on its provider itself (key: PLATFORM_API_KEY, else revealed with FREELLMAPI_PASSWORD; /provider freellm goes back); list hides the models the endpoint calls unavailable (no key, disabled), list all shows them; switch model by #, name, or pattern; /model skip marks current as skipped (10m cooldown), /model unskip removes skip; key:ID,key:ID lists the models reachable through those gateway keys (/gateway keys shows the ids) and restricts the model selection to them (list, /model NAME and patterns, skip, standby, takeover, exploration; the model in use moves to the strongest usable one of them), key:off lifts it; key:PROVIDER#ID/MASK (or key:PROVIDER/MASK) takes only those models of a key; skip|unskip PATTERN takes masks and PROVIDER/MODEL (kilo/qwen*: only models no other provider serves are skipped) - the gateway still picks the key of a request itself; pin, skip, unskip, when and explore take a comma list (a,b*); pin, skip, unskip, list, explore, next, scope and /model itself take a selector [PROVIDERS/]MODELS [+cap -cap] (tools img aud vid imggen vidgen tts stt emb dec srch fus; img aud vid read, the gen ones make), caps [FILTER] counts per capability which models have it, as in pin kilo,groq/qwen*,glm* -tools; scope SELECTOR restricts the choice to every match; the last row of next builds a selector in a dialog; next lists the models most likely to work now (the warm standby, then the best rated ones verified lately) and switches to the one you choose; skip (typed by you) asks the same way after skipping, a round that skips by itself takes the warm standby, else the best rated
/model likely [N] - the likely routes pane again: the N best rated usable models (8), probing up to 6 of those not tried yet
/model sweep - /model a,b,c with the usable models of the last /model explore sweep
/model a,b,c - restrict /model next, /model skip, the standby and the failover to these models (the best rated of them becomes the model); /model scope shows the list, /model scope off lifts it
/model explore [tier=0] [workers=N] PATTERN.. - sweep the READY models matching a glob (nemotron*) or part of a name through both exploration tiers again (tier=0: the first only; workers=N: N at once, 1 to 8), update their ratings and show the ranking, so they appear in /model next
/model health - display real-time health, quota and rate-limit status of all available models; the first call starts the async exploration of the READY ones in the background (what is it, obeys a system prompt, calls tools), cached in ~/.cache/phalanx/exploration.json and shown in the Probe and Says columns
/provider [NAME] - show or switch the provider (ollama, gemini, openai, freellm, bridge)
/fallback [NAME|off] - show or set fallback model for auto-failover
/route [list|smart|fast|cheap|reliable|balanced|auto|profile NAME|MODEL|new] - freellmapi routing: show what the gateway does with this session, pick a sort axis, a named chain or one pinned model; new restarts sticky routing
/handoff-model [NAME|default] - show or set the local ollama model that writes the summaries of /handoff, /compact, /brief and the failover handoff (Tab completes the installed models)
/brief [?|explore|recon|condense|show|save [FILE]|copy|from FILE|report [N|all]] [CHARS|refresh] ["FOCUS"] [state=off] [only=desc,arch,comp,state,tags] [preload=N] [ctx=N] [max-chars=N] [model=NAME] [to=ID] - ? is a dialog that writes the line; a local model writes a brief of the project and makes it the project context (modes: /help brief)
/handoff [?] [local=on] [model=NAME] [size=N] [replace=on] [TEXT] [msg:SEL] [to=ID] - msg:SEL writes it from those messages only; ? is a dialog that writes the line; the model in use writes a document for another assistant (a web chat, another model) from this conversation, reading more files first when the knowledge is not in it yet; TEXT says what to keep and is given to the reader as its instructions. Then copy it to the clipboard / save it. local=on has the local summarizer take notes from the results already read instead. The conversation stays unless replace=on swaps it for the document. Esc cancels
/compact [N|msg:SEL] [model=NAME] - summarize the older turns now with a local model and keep the last N (default 3) verbatim, or replace only messages SEL with one summary; also done automatically when the context window fills up; model=NAME (also on /brief and /handoff) names the local model of this run
/standby [on|off|probe|switch|MODEL|auto] - the warm standby model: what the gateway would use next, probed with a tool call; switch takes it over, MODEL pins one, spawn_agent with model "standby" runs a sub-agent on it
/bounded [on|off|auto] - bounded task guard: caps read_file to <=120 lines, normalizes cmd->command, and blocks bare /tmp paths; on forces it, off disables it and lets read_file return whole files, auto follows the model profile
/limits [set NAME N|off NAME|reset NAME|save NAME [N]|unsave NAME|group detectors|bounded on|off] - the loop limits and detectors with the source of each value; 0 switches a detector off; save keeps a value in settings.json
/config [?|get KEY|set KEY VALUE|unset KEY|session noFailover on|off] - session: stop or allow model failover in this session now; ? is a dialog for the saved settings; the global settings in ~/.config/phalanx/settings.json: defaults for options (provider, model, mode, compactAt, standby, ...), a command-line option wins; without arguments shows saved and current values
/skill [NAME [request]|off [NAME]|loaded] - load a skill (SKILL.md from ~/.config/phalanx/skills/ or ~/.claude/skills/) into the conversation, then answer the request if one follows; without arguments lists the skills; off unloads one (or all)
/bg [list|logs ID [N]|stop ID|all|wait [ID...] [S]|prune] - the shell jobs (run_command background: true, and the commands that run now): list, show the tail of one's output, stop one, or wait for them; Down at an empty prompt opens the panel; runs at once except wait
/agents [list [running|done|failed]|show ID] - the sub-agents started with spawn_agent background: true: list (default, optionally one state) or show one's task and result; runs at once, never queued
/delegate [models|on|off|add MODEL [KIND..]|remove MODEL|pin KIND [MODEL]|ban MODEL|unban MODEL|good|bad|forget] - sub-agent delegation: the model is told it may hand docs, build wiring, summaries and repetitive jobs to weaker models; the harness discovers candidates (gateway or Ollama), picks per kind by what worked before and remembers it; good/bad rates the last delegated run
/restart [force] - restart the harness with current session state (serializes to temp file and re-execs); force cancels the running request and skips the startup check, the session is kept
/events [KIND|WORD] [N] - the recent background events: exploration results, what the gateway inspection saw change (limited, back, quota thresholds, unreachable), skips and switches, standby, takeover, failing models, proxy; in verbose mode (Ctrl+O) they also appear as one line each as they happen
/budget requests [N|off] - on a route with a day limit (20 requests): stop and ask when N (3) requests are left today; /budget requests shows it
/budget [N|off] - the token budget of this run: tokens spent and the limit; N sets it, off removes it. The tool loop stops before a request that would start over it.
/triage [here|handoff [N]] [OPTIONS] [to=ID] - clean against failed turnarounds of the session cache (tools/triage.js, doc/12_TRIAGE.md): per model, with the incidents; here = this session only; handoff = the N worst incidents per model, read by a local model, with reproductions, as a prompt to investigate them; other words go to the script (help lists them; tools=all|run_command,grep filters by tool and lists shell failures; min-edits=N, max-edits=N and sort=edits|-edits|score pick and order sessions by their edits)
/usage [history [DAYS]] - tokens and requests of this session, per routed model and platform, and today's tokens by what became of the tasks; history DAYS (default 7) sums up the earlier sessions from usage.jsonl in ~/.cache/phalanx
/last [N]       - everything known about the last request (or request #N of /requests): route, provider, request id, tokens, timings, fallbacks
/requests [N]   - the last N (10) requests of this session, one line each
/gateway [usage|status|providers [sort:rating|use]|keys [all|FILTER] [sort:use|requests|quota|ok|status|provider|id]|forecast|quota [FILTER]|limits [FILTER]|limited [FILTER]|models [FILTER]|where MODEL|has PROVIDER[#KEY]|api [MODEL] [curl|fetch]|media [image|video|tts|stt] [FILTER] [all]|login [HOST:PORT|PORT]] - ask the freellmapi gateway: month usage of all clients, upstream health, provider quotas, per-model quotas (dashboard session), models ready now; limits shows tokens and requests used per minute/day/month and when each limit ends, limited lists the models that cannot serve a request now and when they are back (/model list shows them too, not selectable). media lists the models that make images, video or speech and transcribe it (dashboard session). api shows the provider's own API URL and headers for a model (default: the one in use), a completion query as curl or fetch, and the model list call (dashboard session). login fetches the dashboard token from the browser (CDP), opening a dashboard tab if needed
/tools [auto|on|off|emulated|probe] - list the tools; how the model gets them (native, as text, or none for a model without tool calling)
/triad [MODE] [worker=M] [supervisor=M] [architect=M] - enable the three-role runtime (MODE: solo|watch|refine|off): a tool worker plus an auto-selected no-tool supervisor (watch/refine) that steers it every round, and an architect (refine); the options pin a model per role
/tandem worker=M [supervisor=M] [architect=M] - (ROLE=MODEL) roles by model: the worker is the only one that calls tools; a supervisor (reviewer=) watches, an architect (planner=) writes bounded prompts; /tandem run GOAL works through GOAL task by task; /tandem off
/planner MODEL [name=value ...] GOAL - a planner (bridge:SITE is a web chat) reads the project through the harness and hands bounded tasks to the session's model; each task is checked and reported back; mode=manual (default) asks before every send, mode=auto sends by itself; may=write_tests,build,testsuite,install,commit,push
/agent MODEL [name=value ...] - open a planner that stays, as the lowest free agent-N or name=ID: /agent say agent-1 GOAL runs it (and again for the next goal in the same chat); /agent list|show [agent-1]|close [agent-1]; /agent monitor [agent-1] [on|off] [act=show|ask|auto] [on=turn|rounds:N] sets monitoring, alone it lists who monitors (these four run at once; the id may be left out with one agent); chat=URL|"TITLE" takes over a web chat; open agents are opened again after /restart; /agent replay [agent-1] [N] acts on the chat's last N replies (1), for one the harness missed; /agent delete agent-1 deletes its chat on the site, after asking; alone it is a dialog that writes the line, or in a pipe lists the options; braced MODEL opens one planner per name (bridge:{gemini,deepseek})
/monitor [MODEL|ID] [off] [show|ask|auto] [turn|rounds:N] [replies] [tools] [replies|tools|results|reasoning=N] [role=|system="TEXT"|@FILE] - have a planner watch the main model; alone: who monitors
/say ID [GOAL]  - give the planner agent ID a goal and run it (short for /agent say ID GOAL); a closed one, also after /restart, is opened again with its last model and options; no GOAL only opens it; /agent list shows the ids; /say ID N... sends /view panels N to it again, /say ID msg:SEL those messages of the context; never queued
/review [ID|MODEL [name=value ...] [FILE ...]] - alone a form for what goes in (history= include= files= note= mode= max-chars=); a planner reviews this session (include=...,reasoning adds the model's thinking): the turns, tool calls, checks and the diff of the files it wrote (or FILE ...); if it approves, the harness commits them with its message (mode=manual asks first)
/goal [TEXT]    - work toward TEXT turn after turn until a reply says it is met (Esc or /stop ends it); alone it shows how the last goal ended
/task [run FILE check=CMD|check] - a job the harness judges: after the turn it runs CMD, sends a failure back twice, and renames FILE to FILE.done only when CMD exits 0; alone it shows the current task and whether its code is checked
/ledger [here] [DAYS] - the tasks of the last DAYS (7) and what became of each: checked, check failed, not checked, no change, answered (turns.jsonl; here = this session only)
/done, /failed - say how the last task ended; /ledger counts it as marked done or marked failed, over any check
/system         - print the system prompt
/system default [N[-M]] - (re)set it to the default prompt, or only its lines N..M
/system <text>, /system +<text>, /system file <path>, /system off - replace, append, load from a file, or remove it
/stream [on|off] - show or set token streaming
/redraw         - clear the screen and draw the transcript, panes and input again
/js <code>      - evaluate JavaScript in the REPL
/status         - show model/connection/session info and the chat-bridge (PID, port, uptime)
/files          - dump this session's file exchange (sent, received, diffs)
/context        - where the window goes: a grid and the tokens per category (also /context usage)
/context all    - the full context about to be sent to the model (system prompt + project scan + conversation): raw, inspect()-colored, or a one-line-per-message summary without it
/context [show|save|copy SELECTION [FILE]] - /context 1 (or show 1-3, since:2h, user/last:3) opens the messages in full, save writes them to FILE, copy to the clipboard
/log [tools]    - inspect just the conversation so far (no system prompt/project scan) - in the same form as /context all
/context tools  - only the tool calls and their results (also /log tools)
/context find SELECTION - /split context lists only these messages (~error, since:10m); without SELECTION all again. In that pane: click or Alt-Up/Down picks a message, Shift a range, Ctrl-click or Alt-S marks, Alt-I writes msg:2,5-7 into the input
/export [-|FILE] [msg:SEL] [to=ID] - export the conversation, or messages SEL: copy it to the clipboard or save it to a file (<YYYY-MM-DD-HHMMSS>-<session>.txt in the working directory); with FILE write it there, with - print it instead, so that ctl send gets it
/export tools [N] [as=text|openai] [-|clip|FILE] - the tool calls with their results, the last N (default: since your last message), for a planner chat
/handoff for=planner [out=clip|FILE|-] [GOALS] - a planner chat's first message: rules, this project's files, goals, lessons of the worker model; no model call
/report [N|all] [by=local|main|MODEL] [full] [json] [-|copy|save[=FILE]] [to=ID] [msg:SEL] - a report of the last N turns (1): task, what was done, replies; by= has a model write the overview; - prints the plain markdown
Anything else is sent to the model as a prompt.`;

/** /help sections in the TUI: title, the commands under it (the rest go under "more") */
export const HELP_SECTIONS = [
  ["conversation", ["/reset", "/clear", "/undo", "/each", "/system", "/context", "/log", "/files"]],
  ["project", ["/cd", "/run", "/apply", "/diff"]],
  [
    "model and gateway",
    [
      "/model",
      "/events",
      "/route",
      "/provider",
      "/fallback",
      "/compact",
      "/handoff",
      "/handoff-model",
      "/brief",
      "/standby",
      "/bounded",
      "/limits",
      "/delegate",
      "/bg",
      "/bg",
  "/agents",
      "/config",
      "/skill",
      "/restart",
      "/stream",
      "/tools",
      "/usage",
      "/triage",
      "/budget",
      "/quota",
      "/last",
      "/requests",
      "/gateway",
      "/proxy",
      "/status",
      "/model health",
    ],
  ],
  [
    "session",
    [
      "/mode",
      "/supervisor",
      "/triad",
      "/tandem",
      "/planner",
      "/agent",
      "/monitor",
      "/say",
      "/review",
      "/goal",
      "/task",
      "/ledger",
      "/done",
      "/failed",
      "/think",
      "/verbose",
      "/attach",
      "/noattach",
      "/view",
      "/copy",
      "/screenshot",
      "/record",
      "/image",
      "/split",
      "/mouse",
      "/redraw",
      "/remote-control",
      "/queue",
      "/stop",
      "/rename",
      "/sessions",
      "/theme",
      "/env",
      "/about",
      "/uptime",
      "/js",
      "/help",
      "/keys",
      "/exit",
      "/export",
      "/report",
    ],
  ],
];

/** commands whose output the TUI shows as a panel (/js writes past std.out, /each talks to the model).
    The panel appears when the command returns, so /restart is not one: a restart never returns */
export const REPORT_COMMANDS = new Set([
  "/queue",
  "/report",
  "/mouse",
  "/proxy",
  "/reset",
  "/clear",
  "/undo",
  "/diff",
  "/cd",
  "/status",
  "/mode",
  "/think",
  "/verbose",
  "/remote-control",
  "/listen",
  "/model",
  "/provider",
  "/fallback",
  "/compact",
  "/handoff-model",
  "/route",
  "/standby",
  "/bounded",
  "/limits",
  "/delegate",
  "/agents",
  "/config",
  "/sessions",
  "/theme",
  "/env",
  "/usage",
  "/quota",
  "/last",
  "/requests",
  "/gateway",
  "/tools",
  "/supervisor",
  "/triad",
  "/tandem",
  "/task",
  "/ledger",
  "/done",
  "/failed",
  "/system",
  "/stream",
  "/files",
  "/context",
  "/log",
  "/run",
  "/apply",
  "/model health",
]);
