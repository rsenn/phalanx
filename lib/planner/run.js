/* planner-run: a planner session wired to the running phalanx session.
 *
 * ```js
 * const agent = await openPlanner({ model: 'bridge:deepseek', options, client });
 * const end = await agent.run('make greet() take a name');
 * agent.close();
 * ```
 *
 * the worker is the session's model, the planner only sees what
 * lib/planner/outbound.js lets through
 */
import { getenv, loadFile, open as openFile } from 'std';
import { lstat, mkdir, readdir, realpath as osRealpath, setTimeout, S_IFDIR, S_IFMT, S_IFREG } from 'quickjs:os';
import { askUser } from '../agent/approvals.js';
import { roleClient } from '../agent/supervisor-client.js';
import { runToolLoop } from '../agent/tool-loop.js';
import { executeTool } from '../agent/tool-requests.js';
import { formatSystemPrompt, systemNotes } from '../agent/state.js';
import { renderBoundedPrompt } from '../agent/bounded-prompt.js';
import { withReportRequest } from '../agent/report-request.js';
import { startBridge } from '../gateway/bridge-process.js';
import { listWithSubmodules } from '../project/project-brief.js';
import { mirror, note } from '../look.js';
import { runtime } from '../session/runtime.js';
import { cacheDir, mkdirs } from '../session/session-cache.js';
import { keepPanel } from '../session/state.js';
import { chatTarget, chatTransport } from './chat-target.js';
import { chatPrimed, chatId } from './primed.js';
import { plannerBlock, reflow } from './block.js';
import { collapsed, collapsedLine } from '../tui/collapse.js';
import { lineWindow } from '../tui/line-window.js';
import { agentColor } from '../agent-colors.js';
import { fgSgr } from '../ansi.js';
import { fitReply } from './fit-reply.js';
import { createRecon, isSecret } from './recon.js';
import { planChanged, planCommit, planDiff } from './repo-changes.js';
import { reviewMessage, touchedFiles, turnReport } from './review-report.js';
import { MONITOR_SIZES, OPTION_DEFAULTS, systemPrompt } from './agent-options.js';
import { goalFiles, goalPaths } from './goal-files.js';
import { briefingText } from './protocol.js';
import { makeOutbound, neverSendLines, NEVER_SEND_FILE } from './outbound.js';
import { loadChat, saveChat, rememberSendAll, keepCursor, keptCursor } from './remember.js';
import { missedReplies } from './missed-replies.js';
import { siteLimits } from './bridge-limits.js';
import { deleteSiteChat } from './site-chat.js';
import { createPlanSession, waitOrStop } from './session.js';
import { createMonitor, MAX_AUTO } from './monitor.js';
import { keepLoaded } from './keep-loaded.js';
import { isUser, systemMessage, userMessage } from '../data/message.js';

/* chat-bridge's own Chrome; 9222 is often the user's browser */
const CDP_PORT = 9223;
const SHOWN_LINES = 24;

/* transcripts grow and can go: cache, not config */
export const transcriptDir = () => `${cacheDir()}/planner`;

/* the name for the transcript: root-now.md, using the real name of root */
export function transcriptName(root, now) {
  const [real, err] = osRealpath(root);
  const path = (err ? root : real).replace(/\/+$/, '');
  const name = path.split('/').pop() || 'root';

  return `${name}-${now}.md`;
}

/* the planner's client; bridge:SITE uses the shared chat-bridge, `where`
   says where chat-target looks for a chat by title */
export async function plannerClient(model, opts) {
  if(!model.startsWith('bridge:')) return { client: await roleClient(model, opts, { timeoutMs: 900000 }), stop() {} };

  const site = model.slice('bridge:'.length),
    running = getenv('PHALANX_BRIDGE_URL'),
    cdpPort = Number(getenv('PHALANX_BRIDGE_CDP_PORT')) || (opts.cdpPort && opts.cdpPort !== 9222 ? opts.cdpPort : CDP_PORT);
  let client = null,
    where = null;
  const onMove = url => {
    if(client) client.baseUrl = url;
    if(where) where.bridgeUrl = url;
  };
  const bridge = running ? null : await startBridge({ scriptPath: scriptArgs[0], cdpHost: opts.cdpHost, cdpPort, allowPaid: opts.allowPaid, onMove });
  const { OpenAIClient } = await import('../clients/openai-client.js');
  const bridgeUrl = running || bridge.url;
  client = new OpenAIClient({ ...opts, baseUrl: bridgeUrl, apiKey: 'chat-bridge', model: site, timeoutSecs: 900 });

  /* a shared bridge's browser may be on another port than we would start */
  const port = (await client.fetchJSON(`${bridgeUrl}/health`).catch(() => null))?.browser?.port ?? cdpPort;
  where = { site, bridgeUrl, cdpUrl: `http://${opts.cdpHost || '127.0.0.1'}:${port}` };

  return { client, where, stop: () => bridge?.stop() };
}

/* the most the file list takes of a chat's first message */
const INDEX_CHARS = 4000;

/* what a run may read and write: inside the project, not a secret */
function projectFiles(root) {
  const base = osRealpath(root)[0];

  function place(path) {
    if(path.startsWith('/') || path.split('/').includes('..') || isSecret(path)) return null;
    const [real, err] = osRealpath(`${root}/${path}`);
    if(!err) return real.startsWith(base + '/') ? real : null;

    /* a new file: its directory has to be inside */
    const [dir, e] = osRealpath(`${root}/${path}`.replace(/\/[^/]*$/, ''));
    return !e && (dir === base || dir.startsWith(base + '/')) ? `${root}/${path}` : null;
  }

  return {
    read: path => {
      const at = place(path);
      return at ? loadFile(at) : null;
    },
    /* a directory's names, false for a file; a link is not followed */
    entries: path => {
      if(!place(path)) return null;
      const [st, err] = lstat(`${root}/${path}`),
        kind = err ? 0 : st.mode & S_IFMT;

      if(kind === S_IFREG) return false;
      return kind === S_IFDIR ? readdir(`${root}/${path}`)[0].sort() : null;
    },
    write: (path, text) => {
      const at = place(path),
        f = at && openFile(at, 'w');

      if(!f) throw new Error(`cannot write ${path}`);
      f.puts(text);
      f.close();
    },
  };
}

/* what goes to the planner and what it answers stand on its colour; the rest are notes */
export function printed(kind, text, id) {
  const lines = String(text).split('\n'),
    head = lines.slice(0, SHOWN_LINES).join('\n');
  const label = { harness: '━━▶ planner', planner: '◀━━ planner', worker: '→ worker', note: 'planner', preview: 'to go out' }[kind] ?? kind;
  const block = runtime.tui?.active && (kind === 'harness' || kind === 'planner' || kind === 'preview');

  if(block) return boxed(id, label, String(text), SHOWN_LINES, kind === 'harness');

  const more = lines.length > SHOWN_LINES ? `\n  … ${lines.length - SHOWN_LINES} more lines in the transcript` : '';

  console.log(note(`${label}${kind === 'note' ? ': ' : '\n'}${head}${more}`, kind === 'note' ? 'warn' : 'architect'));
}

/* a panel of the TUI: its number in the title, the whole text kept for /view.
 *
 *   number    max   lines shown at once, the wheel moves through the rest
 *   boolean   sent  it went to the planner
 */
function boxed(id, label, text, max = Infinity, sent = false) {
  const { tui } = runtime,
    number = keepPanel(`${id} ${label}`, text, id);
  const win = lineWindow({ n: number }),
    /* the mark of a sent message stands on its first line only */
    block = width => plannerBlock(id, `${id} ${label} · #${number}`, win.view(text, max), width, sent && !win.top),
    render = width => (collapsed.messages ? collapsedLine(`${id} ${label}`, text, width, { n: number, color: fgSgr(agentColor(/\d+/.exec(id)?.[0])) }) : block(width));
  render.scroll = d => !collapsed.messages && win.scroll(d);

  mirror(block(0), 'architect');
  tui.onPanelRender(tui.openPanel(render(tui.width)), render);
}

/* how a run of `id` ended: the planner's own words, shown whole.
 *
 *   string  label  'done after 3 replies'
 *   string  look   the note's colour, without a TUI
 */
export function ended(id, label, text, look) {
  const said = reflow(text);

  if(runtime.tui?.active) return boxed(id, label, said);
  console.log(note(`${id}: ${label}: ${said}`, look));
}

/* why a run ended early; `source` is what cancelled the request, if known */
/* runs `job` with Esc wired to `abort` and to what was running beside it */
export async function withAbort(ref, abort, job) {
  const outer = ref.current,
    own = () => {
      const a = abort();
      return outer?.() || a;
    };

  ref.current = own;
  try {
    return await job();
  } finally {
    if(ref.current === own) ref.current = outer;
  }
}

export const stopReason = source => (source === '/restart force' ? 'stopped by /restart force' : `stopped by the user${source ? ` (${source})` : ''}`);

/* a planner that can be given goals.
 *
 *   string  model    MODEL or bridge:SITE
 *   object  options  name -> value, from resolveOptions()
 *   object  client   the session's client, the worker
 *   string  id       how it is addressed
 *   bool    sendAll  "stop asking" was answered before: nothing is asked
 *
 *   returns  { id, model, run(goal), transcript, close() }
 */
export async function openPlanner({ model, options, client, id = 'agent-1', sendAll = false }) {
  const { agent, confirmRun, opts } = runtime,
    { root } = opts;
  const io = projectFiles(root);
  const outbound = makeOutbound({ root: osRealpath(root)[0], home: getenv('HOME'), neverSend: neverSendLines(loadFile(`${root}/${NEVER_SEND_FILE}`)) });
  /* the system prompt those options make; throws for a file it cannot send */
  const promptOf = values =>
    outbound.clean(
      systemPrompt(values.role?.value, values.system?.value, file => {
        const path = file.replace(/^~(?=\/)/, getenv('HOME'));

        if(outbound.hidden(path.replace(`${root}/`, '').replace(/^\.\//, ''))) throw new Error(`${file} is named in ${NEVER_SEND_FILE}`);
        return loadFile(path.startsWith('/') ? path : `${root}/${path}`);
      }),
    );
  promptOf(options); /* a bad one fails before anything starts */
  const { files, submodules, tracked } = await listWithSubmodules(root);
  const recon = createRecon({ root, submodules, tracked, stopped: () => runtime.stopRequested, files: files.filter(p => !outbound.hidden(p)), read: p => loadFile(`${root}/${p}`), realpath: p => osRealpath(p)[1] ? null : osRealpath(p)[0] });
  const planner = await plannerClient(model, opts);
  let target = { header: null };

  if(planner.where)
    try {
      target = await chatTarget(options.chat?.value, planner.where);
    } catch(e) {
      planner.stop();
      throw e;
    }
  /* a bridge titles the chat after x-session-name, and resumes that one */
  if(planner.where) planner.client.extraHeaders = { 'x-session-name': opts.name, ...(target.header ? { 'x-chat-bridge-chat': target.header } : {}) };

  const dir = transcriptDir(),
    transcript = `${dir}/${transcriptName(root, Date.now())}`;
  mkdirs(cacheDir());
  mkdir(dir, 0o700);

  const release = keepLoaded(planner.client, { note: t => printed('note', t, id), warn: t => printed('warn', t, id) });

  const keep = (name, text) => {
    const f = openFile(name, 'a');
    if(!f) return;
    f.puts(text);
    f.close();
  };

  /* a web chat keeps its own history on the site */
  const restored = planner.where ? null : loadChat(id, model);

  let mode = sendAll ? 'auto' : (options.mode?.value ?? 'manual'),
    since = restored?.goals ?? 0,
    background = false, /* a monitor report is out, beside the user's work */
    held = null, /* a /say made while one was */
    asking = false, /* the main model waits for a reply, see ask() */
    closed = false;

  async function confirm(what, text) {
    /* a monitor report was asked about before it was queued */
    if(mode === 'auto' || background) return true;
    printed('preview', `the ${what}:\n${text}`, id);
    state('ask', `send the ${what}?`);

    const question = { task: 'Run this task?', patch: 'Apply this patch?', commit: 'Commit this?' }[what] ?? 'Send this to the planner?';
    const k = await runtime.repl.choose(question, ['Yes', 'Yes, and stop asking', 'No'], { message: question, detail: text });

    if(k === 1) {
      mode = 'auto';
      sendAll = true;
      rememberSendAll(id);
    }
    return k < 2;
  }

  let status = null;

  const state = (active, task) => {
    status = active ? { phase: active, since: Date.now(), task } : null;
    /* roleState is the running turn's, a background report leaves it */
    if(!background) runtime.roleState = active && { active, since: Date.now(), task, tokens: 0, prompt: 0, window: 0 };
    runtime.tui?.drawPane();
  };

  async function worker(spec, watch) {
    const text = renderBoundedPrompt(spec),
      messages = [
        systemMessage(`${formatSystemPrompt(root)}${systemNotes(root, client.model)}`),
        userMessage(withReportRequest(text, opts, 'workers'), { request: text }),
      ];

    state('worker', `${spec.id}: ${spec.goal}`);
    return await runToolLoop(client, messages, { ...opts, model: client.model, watch }, agent.log, confirmRun, askUser, agent.abortRef, null);
  }

  async function check(command) {
    state('check', command);
    const output = String(await executeTool('run_command', { command, timeout_seconds: 600 }, root, confirmRun, askUser));

    return { ok: /^\(exit 0\)/.test(output), output };
  }

  const may = (options.may?.value ?? '').split(','),
    permissions = Object.fromEntries(['write_tests', 'build', 'testsuite', 'install', 'commit', 'push'].map(p => [p, may.includes(p)]));
  const allow = (options.allow?.value ?? '').split(',');

  const send = chatTransport(planner.client, { existing: !!target.header, fresh: !!planner.where && options.chat?.value === 'new', log: text => printed('note', text), goOn: () => confirm('message, after turns typed in the web chat', 'The chat has turns phalanx did not send.'), system: () => promptOf(options) });
  const rulesSent = !!planner.where && !!target.header && (await chatPrimed({ ...planner.where, chat: target.header }));
  if(rulesSent) printed('note', 'the chat has the planner rules already: the goal goes alone');
  if(restored) printed('note', `goes on with its conversation, ${restored.messages.length / 2} replies`, id);
  /* the chat's cursor after the reply being handled, kept once it was: a
     kill before that gives the reply again */
  const site = planner.where?.site;
  let pending = null;

  const commitCursor = () => {
    if(pending) keepCursor(site, opts.name, pending);
    pending = null;
  };

  const answered = async messages => {
    commitCursor();
    const reply = await send(messages),
      told = planner.client.lastMeta?.chatBridge;

    if(site && told?.chat?.id && told.turns?.cursor) pending = { chat: told.chat.id, cursor: told.turns.cursor };
    if(told?.model) printed('warn', 'the site switched the model', id);
    return reply;
  };

  const limits = site ? await siteLimits(planner.where) : {};
  if(limits.blocked) printed('warn', `the bridge holds sends to ${site} back: ${limits.blocked}`, id);
  /* a message may take twice max-chars: what the site is known to take rules
     unless max-chars= was given */
  const maxChars = Number(options['max-chars']?.value) || (limits.maxChars ? Math.floor((limits.maxChars - 100) / 2) : 12000);

  const session = createPlanSession({
    transport: async messages => {
      state('planner', `${model}: thinking`);

      /* Escape belongs to the user's turn while a report is out */
      if(background) return answered(messages);

      /* Escape has to reach a reply that takes minutes */
      return withAbort(
        agent.abortRef,
        () => {
          runtime.stopRequested = true;
          return planner.client.abort?.() ?? false;
        },
        () => answered(messages),
      );
    },
    wasCut: () => {
      const m = planner.client.lastMeta;
      return m?.chatBridge?.complete === false || m?.finish === 'length';
    },
    recon: {
      ...recon,
      /* Escape has to reach a long search too */
      call: (name, args) => withAbort(agent.abortRef, () => (runtime.stopRequested = true), () => recon.call(name, args)),
    },
    outbound,
    takenOver: !!target.header,
    rulesSent,
    restored,
    worker,
    check,
    diff: paths => planDiff(root, paths),
    ...io,
    commit: (paths, message, how) => planCommit(root, paths, message, how),
    saveBrief: (briefId, text) => keep(`${dir}/brief-${Date.now()}-${briefId}.md`, text),
    confirm,
    sleep: seconds => waitOrStop(seconds, () => (background ? closed : runtime.stopRequested), ms => new Promise(resolve => setTimeout(resolve, ms))),
    log: (kind, text) => {
      keep(transcript, `\n## ${kind}\n\n${text}\n`);
      /* after each reply, so a kill loses one request at most */
      if(kind === 'planner' && !planner.where) saveChat(id, model, { messages: session.messages, taskNo: session.taskNo, goals: since });
      /* the report and its answer are the monitor's to show */
      if(background && (kind === 'harness' || kind === 'planner')) return;
      printed(kind, text, id);
    },
    stopped: () => (background ? closed : runtime.stopRequested),
    stopText: () => stopReason(runtime.repl?.abortSource),
    permissions,
    maxChars,
    promptRead: () => {
      const sent = planner.client.lastMeta?.chatBridge?.sent;
      return sent?.truncated ? sent.read_chars : 0;
    },
    maxTurns: Number(options.turns?.value) || 40,
    tokenCap: Number(options.cap?.value) || 100000,
    watching: allow.includes('interrupt') && options.mode?.value === 'auto',
    calls: allow,
    /* gemini shows a json block as a tree, which the bridge reads as labels */
    fence: model.includes('gemini') ? 'js' : 'json',
    readable: options.style?.value !== 'terse',
  });

  let active = 0,
    chatName = null,
    seen = agent.messages.at(-1); /* monitor=on reports what follows it */

  /* the messages after `seen`; after a compaction or /clear, the last turn */
  function unseen() {
    const all = agent.messages,
      at = all.lastIndexOf(seen);

    seen = all.at(-1);
    return all.slice(at >= 0 ? at + 1 : Math.max(0, all.findLastIndex(m => isUser(m))));
  }

  /* characters of each part of a report, as turnReport takes them */
  const sizes = () => Object.fromEntries(['reply', 'args', 'result', 'reasoning'].map(k => [k, Number(options[`monitor-${k}-max`]?.value ?? OPTION_DEFAULTS[`monitor-${k}-max`])]));
  const monitoring = () => options.monitor?.value === 'on',
    act = () => options.act?.value ?? 'show';

  const monitor = createMonitor({
    id,
    act,
    every: () => Number(/^rounds:(\d+)$/.exec(options.on?.value ?? '')?.[1] ?? 0),
    collect() {
      const messages = unseen();

      return {
        text: turnReport(messages, { replies: options['monitor-replies']?.value !== 'off', tools: options['monitor-tools']?.value !== 'off', acts: act() !== 'show', max: sizes() }),
        typed: messages.some(m => isUser(m) && m.request && !String(m.request).startsWith('[monitor ')),
      };
    },
    confirm: text => confirm('observation', text),
    async send(text) {
      /* a run of this planner goes first */
      while(active) await new Promise(resolve => setTimeout(resolve, 500));
      if(closed) return null;

      background = true;
      try {
        return await session.observe(text);
      } finally {
        commitCursor();
        state(null);
        background = false;
      }
    },
    ui: {
      ok: n => console.log(note(`${id} ✓ report ${n}`)),
      advice: text => printed('planner', text, id),
      propose: line => runtime.repl?.setPrefill(line),
      /* not handleCmd: it would take the line the user is typing */
      submit: line => {
        console.log(note(`${id} → sent to the main model`));
        runtime.repl?.restoreQueue([line]);
      },
      turnRuns: () => !!runtime.turnRunning,
      capped: () => console.log(note(`${id}: ${MAX_AUTO} in a row sent without you, this one is only proposed`, 'warn')),
      failed: e => console.log(note(`${id}: ${e.message}`, 'warn')),
    },
  });

  /* one stretch of planner work, with a clear stop flag and status line */
  async function working(job) {
    if(opts.mode === 'plan') throw new Error('the session is in plan mode, a planner task could not edit: /mode first');
    await monitor.drain();
    runtime.stopRequested = false;
    if(runtime.repl) runtime.repl.abortSource = null;

    active++;
    try {
      const end = await job(),
        left = held ?? session.takeInterjection();

      held = null;

      /* a /say that came after the last message of the job */
      return left === null || runtime.stopRequested ? end : await session.resend(left);
    } finally {
      commitCursor();
      active--;
      state(null);
    }
  }

  /* the chat this planner writes into, null for none yet */
  const webChat = () => (target.header ? chatId(target.header) : options.chat?.value === 'new' ? (pending?.chat ?? keptCursor(site, opts.name)?.chat) : keptCursor(site, opts.name)?.chat) ?? null;

  return {
    id,
    model,
    /* chat-bridge's cb-xxxxxx of the planner's chat, null before a reply */
    get chatName() {
      return (chatName = planner.client.lastMeta?.headers?.['x-chat-bridge-chat-name'] ?? chatName);
    },
    transcript,
    session,
    get status() {
      return status;
    },
    get goals() {
      return since;
    },
    run(goal) {
      return working(async () => {
        since++;
        /* what the goal names is readable, ignored by git or not */
        for(const path of goalPaths(goal, io.entries, outbound.hidden)) recon.add(path);

        /* a goal that asks for a commit without the permission: say so up front, not on the last step */
        if(!permissions.commit && /\bgit\s+commit\b|\bcommit\b/i.test(String(goal ?? '')) && !/\b(?:do not|don't|not)\b/.test(String(goal ?? ''))) {
          printed('note', 'the goal asks for a commit, but may=commit is not set: the run will stop there, not commit', id);
        }

        const index = fitReply([recon.index()], Math.min(INDEX_CHARS, Math.floor(maxChars / 2))).text;
        const named = goalFiles(goal, io.read, outbound.hidden);

        return session.run(named.goal, { index, files: named.files });
      });
    },
    /* deletes the planner's web chat on the site, after asking: true once
       it is gone */
    async deleteChat() {
      const chat = site && webChat();

      if(!chat) return printed('note', 'no web chat to delete', id), false;
      if(!runtime.repl?.choose) return printed('warn', 'deleting a chat asks first: run it in a session', id), false;

      const question = `Delete the ${site} chat ${chat} on the site? This cannot be undone.`;

      if((await runtime.repl.choose(question, ['No, keep it', 'Yes, delete it'], { message: question })) !== 1) return printed('note', 'the chat stays', id), false;

      const { deleted, why } = await deleteSiteChat({ ...planner.where, chat });

      printed(deleted ? 'note' : 'warn', deleted ? `the ${site} chat ${chat} is deleted` : `the chat stays: ${why}`, id);
      return deleted;
    },
    /* acts on replies of the chat the harness never handled.
     *
     *   number  last  0: those after the kept cursor, else the chat's last N
     *
     *   returns  as run(), null when there was nothing to act on
     */
    async catchUp(last = 0) {
      /* a chat opened as new holds nothing to read back yet */
      const chat = !target.header && options.chat?.value === 'new' ? null : webChat();
      const from = chat && (last ? 'c_0' : keptCursor(site, opts.name, chat)?.cursor);

      if(!from) {
        if(last) printed('note', 'no web chat whose replies could be read back', id);
        return null;
      }

      const r = await missedReplies({ ...planner.where, conversation: chat, after: from }),
        replies = last ? r.replies.slice(-last) : r.replies,
        read = { chat, cursor: r.cursor };

      if(r.switched) printed('warn', 'the site switched the model in one of these replies', id);
      if(r.expired) printed('note', 'the chat journal no longer has the kept cursor: nothing is run', id);
      if(r.behind) printed('note', `the chat moved on further than its page shows: scroll to the end, then /agent replay ${id}`, id);
      if(r.cut.length) printed('note', `${r.cut.length} cut replies, not run`, id);
      if(!replies.length) {
        keepCursor(site, opts.name, read);
        return null;
      }

      printed('note', `acting on ${replies.length} replies of the chat`, id);
      return working(() => {
        pending = read;
        return session.replay(replies.map(x => x.text));
      });
    },
    /* a brief: context outside a run, the answer is only shown */
    tell(brief) {
      return working(() => session.observe(briefingText(brief)));
    },
    get monitoring() {
      return monitoring();
    },
    /* 'ask turn replies tools', the words /monitor takes */
    get monitorSettings() {
      const sent = ['replies', 'tools'].filter(c => options[`monitor-${c}`]?.value !== 'off');

      const caps = Object.entries(MONITOR_SIZES).flatMap(([word, name]) => ((options[name]?.value ?? OPTION_DEFAULTS[name]) === OPTION_DEFAULTS[name] ? [] : `${word}=${options[name].value}`));

      return [act(), /^rounds:/.test(options.on?.value) ? options.on.value : 'turn', ...sent, ...caps, ...(promptOf(options) ? ['own-prompt'] : [])].join(' ');
    },
    /* change the monitor options of an open planner.
     *
     *   object  values  monitor, monitor-*, act, on;
     *                   empty: monitor the other way round
     */
    setMonitor(values) {
      const was = this.monitoring,
        set = Object.keys(values).length ? { ...(values.act || values.on ? { monitor: 'on' } : {}), ...values } : { monitor: was ? 'off' : 'on' };

      promptOf({ ...options, ...Object.fromEntries(Object.entries(set).map(([n, value]) => [n, { value }])) });
      for(const [name, value] of Object.entries(set)) options[name] = { value, from: 'typed' };
      /* what happened while it was off stays unreported */
      if(!was && this.monitoring) seen = agent.messages.at(-1);
      if(!this.monitoring) monitor.drop();
    },
    /* monitor=on: a turn ended; the report goes out in the background */
    async observe() {
      if(!this.monitoring) return;
      await monitor.report();
      monitor.flush();
    },
    /* monitor=on: a tool round ended; advice to steer it with, or '' */
    async round() {
      return this.monitoring ? monitor.round() : '';
    },
    drain: () => monitor.drain(),
    /* a /say while this planner is at work does not wait for it.
     *
     *   string  text  the message
     *
     *   returns  'sent': instead of the awaited reply; 'next': with the next
     *            message; null: the planner is idle, run or resend it
     */
    interject(text) {
      if(!active) return null;
      /* the session is busy with a report: the text waits for the run */
      if(background || asking) {
        held = text;
        return 'next';
      }
      if(!session.interject(text)) return 'next';
      planner.client.abort?.();
      return 'sent';
    },
    /* one message from the main model (spawn_agent), sent as it is.
     *
     *   string  text  the task
     *
     *   returns  the reply, else why there is none, as a tool result
     */
    async ask(text) {
      const busy = `Sub-agent failed: ${id} is busy, ask again when it is done`;

      /* before drain() too: a report waits for the run that asks */
      if(active) return busy;
      await monitor.drain();
      if(active) return busy;

      active++;
      asking = true;
      try {
        return (await session.observe(text)) ?? `Sub-agent failed: ${id} sent no reply: ${session.halted}`;
      } finally {
        commitCursor();
        state(null);
        active--;
        asking = false;
        /* a /say made meanwhile goes on top of the next message */
        if(held !== null) session.interject(held);
        held = null;
      }
    },
    /* send `text` again, e.g. a message that never reached the chat */
    resend(text) {
      return working(() => session.resend(text));
    },
    /* show the session's work to this planner, commit what it approves.
     *
     *   string[]  named  files or directories; none: by how.files
     *   object    how    parseReview().how
     *
     *   returns  { ok, summary }
     */
    async review(named = [], how = {}) {
      const none = summary => ({ ok: false, summary });

      await monitor.drain();

      if(opts.mode === 'plan') return none('the session is in plan mode, nothing is committed: /mode first');

      runtime.stopRequested = false;
      if(runtime.repl) runtime.repl.abortSource = null;

      const messages = agent.messages.slice(agent.baseMessageCount),
        check = runtime.checkState?.snapshot();
      const wanted = named.length ? touchedFiles([], root, named) : how.files === 'all' ? ['.'] : touchedFiles(agent.messages, root, check?.files);
      const files = wanted.length ? (await planChanged(root, wanted)).filter(p => !outbound.hidden(p)) : [];

      if(!files.length) return none(`nothing to review: no uncommitted change in ${wanted.join(', ') || 'any file this session wrote'}; /review ${id} FILE...`);

      const patch = await planDiff(root, files),
        others = (await planChanged(root, ['.'])).filter(p => !files.includes(p));

      if(others.length) printed('note', `not part of the review: ${others.slice(0, 8).join(', ')}${others.length > 8 ? ` and ${others.length - 8} more` : ''}`);

      const size = how.maxChars ?? maxChars,
        usual = mode;

      mode = how.mode ?? mode;
      try {
        const r = await session.review(reviewMessage({ ...how, messages, files, patch, check, maxChars: size }), size);

        if(!r.approved) return { ...none(`not approved: ${r.summary}`), gaps: r.gaps, root, auto: mode === 'auto' };
        if((await planDiff(root, files)) !== patch) return none('approved, but the files changed during the review: run /review again');
        if(!(await confirm('commit', `${r.message}\n\n${files.join('\n')}`))) return none('approved, not committed by your choice');

        const c = await planCommit(root, files, r.message, { push: !!permissions.push, prefix: '' });

        return { ok: c.ok, summary: c.ok ? [`approved and committed${permissions.push ? ' and pushed' : ''}: ${r.message.split('\n')[0]}`, c.note].filter(Boolean).join('; ') : `approved, commit failed: ${c.output}` };
      } finally {
        mode = sendAll ? 'auto' : usual;
        state(null);
      }
    },
    /* a run in progress is cancelled, as by Escape */
    close() {
      closed = true;
      monitor.drop();
      if(monitor.busy) planner.client.abort?.();
      if(active) {
        runtime.stopRequested = true;
        if(runtime.repl) runtime.repl.abortSource = '/agent close';
        if(!agent.abortRef.current?.()) planner.client.abort?.();
      }
      release();
      planner.stop();
    },
  };
}
