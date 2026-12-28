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
import { mkdir, realpath as osRealpath, setTimeout } from 'quickjs:os';
import { askUser } from '../agent/approvals.js';
import { roleClient } from '../agent/supervisor-client.js';
import { runToolLoop } from '../agent/tool-loop.js';
import { executeTool } from '../agent/tool-requests.js';
import { formatSystemPrompt, systemNotes } from '../agent/state.js';
import { renderBoundedPrompt } from '../agent/bounded-prompt.js';
import { startBridge } from '../gateway/bridge-process.js';
import { listFiles, listToFile } from '../project/project-brief.js';
import { configDir } from '../config.js';
import { mirror, note } from '../look.js';
import { runtime } from '../session/runtime.js';
import { chatTarget, chatTransport } from './chat-target.js';
import { plannerBlock } from './block.js';
import { fitReply } from './fit-reply.js';
import { createRecon, isSecret } from './recon.js';
import { goalFiles } from './goal-files.js';
import { makeOutbound, neverSendLines, NEVER_SEND_FILE } from './outbound.js';
import { createPlanSession } from './session.js';

/* chat-bridge's own Chrome; 9222 is often the user's browser */
const CDP_PORT = 9223;
const SHOWN_LINES = 24;

const quote = p => `'${String(p).replace(/'/g, "'\\''")}'`;

/* the planner's client; bridge:SITE starts a chat-bridge of its own, `where`
   says where chat-target looks for a chat by title */
async function plannerClient(model, opts) {
  if(!model.startsWith('bridge:')) return { client: await roleClient(model, opts, { timeoutMs: 900000 }), stop() {} };

  const site = model.slice('bridge:'.length),
    running = getenv('PHALANX_BRIDGE_URL'),
    cdpPort = Number(getenv('PHALANX_BRIDGE_CDP_PORT')) || (opts.cdpPort && opts.cdpPort !== 9222 ? opts.cdpPort : CDP_PORT);
  const bridge = running ? null : await startBridge({ scriptPath: scriptArgs[0], cdpHost: opts.cdpHost, cdpPort, allowPaid: opts.allowPaid });
  const { OpenAIClient } = await import('../clients/openai-client.js');
  const bridgeUrl = running || bridge.url,
    client = new OpenAIClient({ ...opts, baseUrl: bridgeUrl, apiKey: 'chat-bridge', model: site, timeoutSecs: 900 });

  return { client, where: { site, bridgeUrl, cdpUrl: `http://${opts.cdpHost || '127.0.0.1'}:${cdpPort}` }, stop: () => bridge?.stop() };
}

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
    write: (path, text) => {
      const at = place(path),
        f = at && openFile(at, 'w');

      if(!f) throw new Error(`cannot write ${path}`);
      f.puts(text);
      f.close();
    },
  };
}

/* tracked and new files, ignored ones left out; without git it is walked */
export async function projectList(root) {
  const { text, status } = await listToFile('git ls-files --cached --others --exclude-standard', root);

  return status === 0 && text.trim() ? text.split('\n').filter(Boolean) : listFiles(root);
}

/* what goes to the planner and what it answers stand on its colour; the rest are notes */
export function printed(kind, text, id) {
  const lines = String(text).split('\n'),
    head = lines.slice(0, SHOWN_LINES).join('\n'),
    more = lines.length > SHOWN_LINES ? `\n  … ${lines.length - SHOWN_LINES} more lines in the transcript` : '';
  const label = { harness: '→ planner', planner: '← planner', worker: '→ worker', note: 'planner', preview: 'to go out' }[kind] ?? kind;

  const { tui } = runtime;

  if(tui?.active && (kind === 'harness' || kind === 'planner' || kind === 'preview')) {
    const render = width => plannerBlock(id, `${id} ${label}`, `${head}${more}`, width);

    mirror(render(0), 'architect');
    tui.onPanelWidth(tui.openPanel(render(tui.width)), render);
    return;
  }

  console.log(note(`${label}${kind === 'note' ? ': ' : '\n'}${head}${more}`, kind === 'note' ? 'warn' : 'architect'));
}

/* a planner that can be given goals.
 *
 *   string  model    MODEL or bridge:SITE
 *   object  options  name -> value, from resolveOptions()
 *   object  client   the session's client, the worker
 *   string  id       how it is addressed
 *
 *   returns  { id, model, run(goal), transcript, close() }
 */
export async function openPlanner({ model, options, client, id = 'agent-1' }) {
  const { agent, confirmRun, opts } = runtime,
    { root } = opts;
  const io = projectFiles(root);
  const outbound = makeOutbound({ root: osRealpath(root)[0], home: getenv('HOME'), neverSend: neverSendLines(loadFile(`${root}/${NEVER_SEND_FILE}`)) });
  const recon = createRecon({ root, files: (await projectList(root)).filter(p => !outbound.hidden(p)), read: p => loadFile(`${root}/${p}`), realpath: p => osRealpath(p)[1] ? null : osRealpath(p)[0] });
  const planner = await plannerClient(model, opts);
  let target = { header: null };

  if(planner.where)
    try {
      target = await chatTarget(options.chat?.value, planner.where);
    } catch(e) {
      planner.stop();
      throw e;
    }
  /* a bridge titles the chat after x-session-name */
  if(planner.where) planner.client.extraHeaders = { 'x-session-name': opts.name, ...(target.header ? { 'x-chat-bridge-chat': target.header } : {}) };
  if(options.chat?.value === 'resume' && options.chat.from === 'typed') printed('note', 'chat=resume is not built yet: give chat=URL or chat="TITLE"');

  const dir = `${configDir()}/planner`,
    transcript = `${dir}/${root.split('/').pop()}-${Date.now()}.md`;
  mkdir(configDir(), 0o700);
  mkdir(dir, 0o700);

  const keep = (name, text) => {
    const f = openFile(name, 'a');
    if(!f) return;
    f.puts(text);
    f.close();
  };

  let mode = options.mode?.value ?? 'manual',
    since = 0;

  async function confirm(what, text) {
    if(mode === 'auto') return true;
    printed('preview', `the ${what}:\n${text}`, id);
    state('ask', `send the ${what}?`);

    const question = what === 'task' ? 'Run this task?' : what === 'patch' ? 'Apply this patch?' : 'Send this to the planner?';
    const k = await runtime.repl.choose(question, ['Yes', 'Yes, and stop asking', 'No'], { message: question, detail: text });

    if(k === 1) mode = 'auto';
    return k < 2;
  }

  let status = null;

  const state = (active, task) => {
    status = active ? { phase: active, since: Date.now(), task } : null;
    runtime.roleState = active && { active, since: Date.now(), task, tokens: 0, prompt: 0, window: 0 };
    runtime.tui?.drawPane();
  };

  async function worker(spec, watch) {
    const text = renderBoundedPrompt(spec),
      messages = [
        { role: 'system', content: `${formatSystemPrompt(root)}${systemNotes(root, client.model)}` },
        { role: 'user', content: text, request: text },
      ];

    state('worker', `${spec.id}: ${spec.goal}`);
    return await runToolLoop(client, messages, { ...opts, model: client.model, watch }, agent.log, confirmRun, askUser, agent.abortRef, null);
  }

  async function check(command) {
    state('check', command);
    const output = String(await executeTool('run_command', { command, timeout_seconds: 600 }, root, confirmRun, askUser));

    return { ok: /^\(exit 0\)/.test(output), output };
  }

  async function diff(paths) {
    if(!paths.length) return '';

    const list = paths.map(quote).join(' ');
    const { text } = await listToFile(`git diff -- ${list}; for f in ${list}; do [ -f "$f" ] && ! git ls-files --error-unmatch -- "$f" >/dev/null 2>&1 && git diff --no-index -- /dev/null "$f"; done`, root);

    return text.trim();
  }

  async function commit(paths, message, { push }) {
    const list = paths.map(quote).join(' '),
      cmd = `git add -- ${list} && git commit -q -m ${quote(`planner: ${message}`)} -- ${list}${push ? ' && git push -q' : ''}`;
    const { text, status } = await listToFile(`(${cmd}) 2>&1`, root);

    return { ok: status === 0, output: text };
  }

  const may = (options.may?.value ?? '').split(','),
    permissions = Object.fromEntries(['write_tests', 'build', 'testsuite', 'install', 'commit', 'push'].map(p => [p, may.includes(p)]));
  const allow = (options.allow?.value ?? '').split(',');

  const send = chatTransport(planner.client, { existing: !!target.header, log: text => printed('note', text) });
  const session = createPlanSession({
    transport: async messages => {
      state('planner', `${model}: thinking`);

      /* Escape has to reach a reply that takes minutes */
      agent.abortRef.current = () => {
        runtime.stopRequested = true;
        return planner.client.abort?.() ?? false;
      };
      try {
        return await send(messages);
      } finally {
        agent.abortRef.current = null;
      }
    },
    recon,
    outbound,
    takenOver: !!target.header,
    worker,
    check,
    diff,
    ...io,
    commit,
    saveBrief: (briefId, text) => keep(`${dir}/brief-${Date.now()}-${briefId}.md`, text),
    confirm,
    sleep: seconds => new Promise(resolve => setTimeout(resolve, seconds * 1000)),
    log: (kind, text) => {
      keep(transcript, `\n## ${kind}\n\n${text}\n`);
      printed(kind, text, id);
    },
    stopped: () => runtime.stopRequested,
    permissions,
    maxChars: Number(options['max-chars']?.value) || 12000,
    maxTurns: Number(options.turns?.value) || 40,
    tokenCap: Number(options.cap?.value) || 100000,
    watching: allow.includes('interrupt') && options.mode?.value === 'auto',
    calls: allow,
    /* gemini shows a json block as a tree, which the bridge reads as labels */
    fence: model.includes('gemini') ? 'js' : 'json',
    readable: options.style?.value !== 'terse',
  });

  let chatName = null;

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
    async run(goal) {
      if(opts.mode === 'plan') throw new Error('the session is in plan mode, a planner task could not edit: /mode first');
      runtime.stopRequested = false;
      since++;

      const index = fitReply(
        [
          { title: 'files', variants: recon.call('list').variants, start: 0 },
          { title: 'docs', variants: recon.call('heads').variants, start: 1 },
        ],
        Math.floor((Number(options['max-chars']?.value) || 12000) / 2),
      ).text;

      try {
        const named = goalFiles(goal, io.read, outbound.hidden);

        return await session.run(named.goal, { index, files: named.files });
      } finally {
        state(null);
      }
    },
    close: () => planner.stop(),
  };
}
