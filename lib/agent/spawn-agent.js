import { taskDir, subAgentDir } from './subagent-dir.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { getpid } from 'quickjs:os';
import { findPeers, askPeer, peerAnswer } from './peer.js';
import { KINDS, plainModel } from './delegates.js';
import { runToolLoop } from './tool-loop.js';
import { runtime } from '../session/runtime.js';
import { collectIngestFiles, ingestPrompt, foldNotes } from './ingest.js';
import { DOCS_BRIEF, SUB_LINE_CAPS, activePeerHandles, activeSubClients, delegateKey, formatSystemPrompt, subAgentPrompt, delegates, notesCheck, systemNotes, bgAgents, delegateLocks, stoppedAgents, checkStop } from './state.js';
import { delegateCandidates, onlyLocal } from './delegate-candidates.js';
import { setPhase, watchNet, livePanel, flushLive } from '../tui/session-ui.js';
import { docWriteNote } from './delegate-check.js';
import { createDocStream } from './doc-stream.js';
import { standby, standbyReady } from '../gateway/state.js';
import { LOCAL_DELEGATE_CTX, omitToolsForSubAgent, providerPrefix, bridgeSubClient, subAgentClientPlan, toolsForSubAgent } from './delegate-tools.js';
import { withReportRequest } from './report-request.js';
import { isSystem, systemMessage, userMessage } from '../data/message.js';

export async function spawnAgentRun(parentClient, parentMessages, opts, log, confirmRun, askUser, abortRef, forEach, args) {
  const { delegateNotesOn, gatewayRef, tui } = runtime;
  const { task, max_turns = 10, read_only = false } = args;
  const kind = KINDS.includes(args.kind) ? args.kind : "other";
  /* "standby" names the warm standby model, when there is one */
  let subModel = args.model === "standby" ? (standbyReady() ? standby.id : undefined) : typeof args.model === "string" ? plainModel(args.model) : args.model;
  let chosen = null;
  /* the memory's key of a model: one with a provider in front is its own key */
  const keyOf = id => (providerPrefix(id) ? id : delegateKey(opts, id));
  /* `ollama/MODEL` (or a delegate keyed `ollama:MODEL`) runs on the local Ollama server whatever the primary's provider */
  let viaOllama = typeof args.model === "string" && /^ollama\//.test(args.model) && opts.provider !== "ollama";

  let peer = null;

  /* no model named: the one that worked best for this kind of job, among the discovered and the set ones;
     workers (other phalanx instances, maybe on another provider) come first in the order of discovery */
  if((!subModel || subModel === "auto") && delegates.enabled && delegateNotesOn) {
    const prefix = delegateKey(opts, "");
    const peers = findPeers({ root: opts.root, selfPid: getpid() }).filter(p => !p.busy);
    const ranked = delegates
      .rank(kind, [...peers.map(p => `peer:${p.name}`), ...(await delegateCandidates(opts)).map(id => delegateKey(opts, id))])
      .filter(r => r.id.startsWith(prefix) || r.id.startsWith("peer:") || (opts.provider !== "ollama" && r.id.startsWith("ollama:")) || ((r.pinned || delegates.data.added.includes(r.id)) && providerPrefix(r.id)));
    const best = ranked[0]?.id;

    if(best?.startsWith("peer:")) peer = peers.find(p => `peer:${p.name}` === best) ?? null;
    else if(best && !best.startsWith(prefix) && best.startsWith("ollama:")) {
      viaOllama = true;
      subModel = best.slice("ollama:".length);
      chosen = best;
    } else subModel = best?.startsWith(prefix) ? best.slice(prefix.length) : best;
    if(subModel && !viaOllama && subModel !== opts.model) chosen = keyOf(subModel);
  } else if(typeof subModel === "string" && subModel.startsWith("peer:")) {
    peer = findPeers({ root: opts.root, selfPid: getpid(), all: true }).find(p => `peer:${p.name}` === subModel);
    if(!peer) return `Sub-agent failed: no phalanx session "${subModel.slice(5)}" listens on this project (phalanx-ctl list)`;
  } else if(viaOllama) chosen = `ollama:${subModel}`;
  else if(subModel && subModel !== opts.model) chosen = keyOf(subModel);
  if(subModel === "auto") subModel = undefined;

  /* a name the gateway does not list but the local Ollama server has: asked of Ollama directly, never sent to the gateway
     (it would hang there, the model is not in its catalog) */
  if(!viaOllama && !peer && subModel && opts.provider === "openai" && !providerPrefix(subModel) && onlyLocal(subModel, { local: ollamaModels() ?? [], gateway: gatewayRef?.modelsCached().map(m => m.id) ?? [] })) {
    viaOllama = true;
    chosen = `ollama:${subModel}`;
  }

  const t0 = Date.now();

  /* another phalanx instance does the job: its own provider, model and tools, isolated by /reset when it is a worker */
  if(peer) {
    const id = `peer:${peer.name}`;
    const listed = runtime.subAgents.get(args.agentId);
    if(listed) listed.model = `peer:${peer.name}`;
    if(tui?.active) setPhase("sub-agent", { tool: `spawn_agent via ${peer.name}: ${task.slice(0, 40)}` });

    try {
      const pre = [...(peer.worker ? ["/reset"] : []), ...(read_only && peer.mode !== "plan" ? ["/mode plan"] : [])];
      const line = `[task delegated by phalanx ${opts.name ?? "primary"}: do it yourself, never delegate it further, finish with a short summary of what you did and changed] ${read_only ? "(read-only: change nothing) " : ""}${task}`;
      const handle = {};
      activePeerHandles.add(handle);
      const r = await askPeer(peer, pre, line, { timeoutMs: (max_turns * 90 + 120) * 1000, handle }).finally(() => activePeerHandles.delete(handle));
      if(read_only && peer.mode !== "plan") await askPeer(peer, [], `/mode ${peer.mode}`, { timeoutMs: 20000 });

      /* the peer waiting for its user, or busy: not the model's fault, nothing is remembered */
      if(r.waiting || r.busy) return `Sub-agent not run (${peer.name}): ${r.error}. Do the task yourself or use another model.`;

      const answer = peerAnswer(r.text);
      const ok = r.ok && answer.length > 0;
      delegates.record(id, kind, { ok, ms: Date.now() - t0 });
      runtime.lastDelegate = { id, kind };
      if(!ok) return `Sub-agent failed (${peer.name}): ${r.error ?? "empty answer"}`;
      return `Sub-agent (${peer.name}: ${peer.provider}/${peer.model}, ${kind}, ${((Date.now() - t0) / 1000).toFixed(0)}s) completed task "${task}":\n\n${answer}\n\n(Another instance did this, possibly a weaker model: check it before relying on it.)${notesCheck(kind, answer, opts.root)}`;
    } finally {
      if(tui?.active) setPhase("idle");
    }
  }

  // Create a new client for the sub-agent (or reuse parent if same model)
  let subClient = parentClient;
  let originalModel = opts.model;

  let plan = null;
  let subWindow;

  if(subModel && (viaOllama || subModel !== opts.model)) {
    /* gateway and hosted models go to their own client; only `ollama/...` or --provider ollama is asked of the local server */
    plan = subAgentClientPlan(opts, subModel, viaOllama);
    const subOpts = { ...opts, ...plan.over, model: plan.model };

    if(plan.kind === "bridge") subClient = await bridgeSubClient(plan.model, opts, delegates.chatOf(subModel));
    else if(plan.kind === "ollama") {
      /* a local delegate writes whole documents: a big window, no output cap */
      const { OllamaClient } = await import("../clients/ollama-client.js");
      subClient = new OllamaClient({ ...subOpts, host: plan.host, port: plan.port, numCtx: (subWindow = Math.max(opts.numCtx ?? 0, LOCAL_DELEGATE_CTX)), timeoutSecs: 3600 /* 0 would fire the stall timer at once */ });
    } else if(plan.kind === "gemini") subClient = new (await import("../clients/gemini-client.js")).GeminiClient(subOpts);
    else subClient = new (await import("../clients/openai-client.js")).OpenAIClient(subOpts);
    subClient.usageKind = kind; /* usage.jsonl rows of this sub-agent carry it */
    watchNet(subClient, "sub-agent");
  }

  const trackedSub = subClient !== parentClient;
  if(trackedSub) activeSubClients.add(subClient);

  /* one directory in `files`: the sub-agent works inside it, so its relative paths are the project's;
     no `files` but the task names exactly one directory: the same, so its bare `README.md` resolves inside it */
  const projectDir = subAgentDir(args.files, opts.root) ?? taskDir(args.files, task, opts.root);

  // Build isolated messages for sub-agent
  const systemPrompt = subAgentPrompt(isSystem(parentMessages[0]) ? parentMessages[0].content : formatSystemPrompt(opts.root) + systemNotes(opts.root, opts.model));

  const allowedNames = toolsForSubAgent(kind, read_only);
  const subMessages = [
    systemMessage(systemPrompt),
    userMessage(withReportRequest(`You are a sub-agent handling this task: ${task}\n\n${projectDir ? `You are already inside ${projectDir}. Use paths relative to it; do not prefix them with ${projectDir.replace(/\/+$/, "").split("/").pop()}/.\n\n` : Array.isArray(args.files) && args.files.length ? `Start from these paths: ${args.files.join(", ")}\n\n` : ""}${kind === "docs" ? DOCS_BRIEF + "\n\n" : ""}${read_only ? "You are in READ-ONLY mode. You may only use inspection tools (list_directory, read_file, outline, grep). Do not make any changes." : `Your tools: ${allowedNames.join(", ")}. Complete the task and give a one-line result.`}`, opts, "workers")),
  ];

  /* docs sub-agent: the write_file content streams into a live panel that stays in the transcript */
  const docsStreamed = kind === "docs" && opts.docStream === true;
  let docStream = null;
  let docTimer = null;
  let docPending = null;

  if(tui?.active && docsStreamed && args.agentId) {
    const panes = new Map(); // path -> livePanel
    let current = null;

    const flushDoc = () => {
      docTimer = null;
      if(docPending) {
        docPending.pane.update(docPending.title, docPending.text, { tail: true });
        docPending = null;
      }
    };

    docStream = createDocStream({
      onStart: path => {
        current = path || "write_file";
        if(!panes.has(current)) panes.set(current, livePanel(`▶ ${current}`, "", { type: "request", kind: 1, tail: true, group: "messages" }));
      },
      onText: text => {
        const pane = panes.get(current);

        if(!pane) return;
        docPending = { pane, title: `▶ ${current}`, text };
        if(!docTimer) docTimer = setTimeout(flushDoc, 200);
      },
      onDone: () => {
        clearTimeout(docTimer);
        flushDoc();
        flushLive?.();
      },
    });
  }

  // Filter tools if read_only
  const subOpts = {
    ...opts,
    root: projectDir ?? opts.root,
    maxRounds: max_turns,
    autoExtend: false,
    agentId: args.agentId,
    /* a small model drowns in a long result: list_directory is cut at 100 lines, run_command at 50 */
    lineCaps: SUB_LINE_CAPS,
    /* a sub-agent never spawns agents or restarts the harness itself */
    omitTools: omitToolsForSubAgent(kind, read_only),
    noStreak: kind === "docs",
    wholeRead: kind === "docs",
    window: subWindow /* the sub-agent's own context window, not the parent's */,
    tools: docsStreamed || plan?.kind === "bridge" ? "emulated" : opts.tools,
    stream: docsStreamed ? true : opts.stream,
    ...(docStream ? { onRawToken: tok => docStream.push(tok) } : {}),
  };

  // Update status to show sub-agent activity
  /* the status names the sub-agent's model and the endpoint it is really asked at, so a local model is seen not to go through the gateway */
  const where = (subClient.baseUrl ? `${opts.label ?? "gateway"} ` : "ollama ") + (subClient.baseUrl ? subClient.baseUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "") : `${subClient.host ?? "localhost"}:${subClient.port ?? 11434}`);
  runtime.subAgentInfo = `sub-agent: ${subModel ?? opts.model} @ ${where}`;
  const listed = runtime.subAgents.get(args.agentId);
  if(listed) listed.model = subModel ?? opts.model;
  if(tui?.active) setPhase("sub-agent", { tool: `${runtime.subAgentInfo} - ${task.slice(0, 40)}` });

  try {
    /* `stateless` with `files`: no tools, one plain request per file, the harness folds the answers (doc/17_ARCHITECTURE.md, "Ingest") */
    if(args.stateless === true && Array.isArray(args.files) && args.files.length) {
      const got = await ingestRun(
        subClient,
        task,
        args.files.filter(p => typeof p === "string"),
        opts.root,
        abortRef,
        runtime.subAgentInfo,
      );
      if(chosen) {
        delegates.record(chosen, kind, { ok: got.read > 0, ms: Date.now() - t0 });
        runtime.lastDelegate = { id: chosen, kind };
      }
      if(!got.read) return `Sub-agent ingest (${subModel ?? opts.model}): no readable file in ${JSON.stringify(args.files)}${got.skipped.length ? `: ${got.skipped.join(", ")}` : ""}`;
      return `Sub-agent (${subModel ?? opts.model} @ ${where}, ${kind}, ${((Date.now() - t0) / 1000).toFixed(0)}s) read ${got.read} files for "${task}" - ${got.found} had findings${got.more ? `, ${got.more} more files were left out (limit)` : ""}${got.skipped.length ? `, skipped: ${got.skipped.slice(0, 5).join(", ")}` : ""}:\n\n${got.text || "(nothing found)"}\n\n(A small model read the files without tools. Do not redo the search or the reading yourself; read at most one cited file to spot-check.)${notesCheck(kind, got.text, opts.root)}`;
    }

    const reply = await runToolLoop(subClient, subMessages, subOpts, log, confirmRun, askUser, abortRef, forEach);
    /* a model that finished and said something did its job; whether the work was good is for the user's /delegate good|bad */
    if(chosen) {
      delegates.record(chosen, kind, { ok: String(reply ?? "").trim().length > 0, ms: Date.now() - t0 });
      runtime.lastDelegate = { id: chosen, kind };
    }
    return `Sub-agent (${subModel ?? opts.model}, ${kind}, ${((Date.now() - t0) / 1000).toFixed(0)}s) completed task "${task}":\n\n${reply}${chosen ? "\n\n(A weaker model did this: check it before relying on it.)" : ""}${notesCheck(kind, reply, opts.root)}${kind === "docs" ? docWriteNote(task, opts.root) : ""}`;
  } catch(e) {
    if(chosen) {
      delegates.record(chosen, kind, { ok: false, ms: Date.now() - t0 });
      runtime.lastDelegate = { id: chosen, kind };
    }
    return `Sub-agent failed (${subModel ?? opts.model}): ${e.message}`;
  } finally {
    docStream?.finish();
    if(docTimer) {
      clearTimeout(docTimer);
      docTimer = null;
    }
    if(docPending) docPending.pane.update(docPending.title, docPending.text, { tail: true });
    runtime.subAgentInfo = "";
    activeSubClients.delete(subClient);
    // Restore original model if we switched
    if(subClient !== parentClient) {
      subClient.destroy();
    }
    if(tui?.active) setPhase("idle");
  }
}

/** a sub-agent owns each file it writes until it ends (the tool loop takes them by its id) */
export async function spawnAgent(parentClient, parentMessages, opts, log, confirmRun, askUser, abortRef, forEach, args) {
  const id = args.agentId ?? bgAgents.nextId();
  args = { ...args, agentId: id };
  /* what the status pane lists; the run fills `model` once it has chosen one */
  runtime.subAgents.set(id, { id, kind: args.kind ?? "other", task: String(args.task ?? ""), model: "", t0: Date.now() });
  try {
    /* model=agent-1: the open agent's chat answers, no sub-agent is made */
    const open = runtime.planners?.get(args.model);

    if(open) {
      runtime.subAgents.get(id).model = `${args.model} (${open.model})`;
      return await open.ask(String(args.task ?? ""));
    }
    if(/^agent-\d+$/.test(args.model ?? "")) return `Sub-agent failed: no open agent ${args.model}; the user opens one with /agent MODEL`;
    return await spawnAgentRun(parentClient, parentMessages, opts, log, confirmRun, askUser, abortRef, forEach, args);
  } finally {
    runtime.subAgents.delete(id);
    delegateLocks.release(id);
  }
}

/** aborts every running sub-agent request (the stream too: the local server stops generating); whether there was one */
export function abortSubAgents() {
  let any = false;

  for(const h of activePeerHandles) {
    h.cancel?.();
    any = true;
  }

  activePeerHandles.clear();

  for(const c of activeSubClients) any = c.abort?.() || any;

  activeSubClients.clear();

  /* the background agents end now, whatever they wait on (a request, a command, a confirmation): their locks are freed
     and a loop still running behind them stops at its next round */
  const ended = bgAgents.stopAll();
  for(const id of ended) {
    stoppedAgents.add(id);
    delegateLocks.release(id);
  }

  if(ended.length) runtime.subAgentInfo = "";
  runtime.subAgents.clear();
  return any || ended.length > 0;
}

/**
 * Ingest: the sub-agent's model reads the files one request each, without tools (doc/17_ARCHITECTURE.md, "Ingest"); the answers
 * come back as `path: notes` lines. Progress goes into subAgentInfo for the status text.
 */
export async function ingestRun(client, task, paths, root, abortRef, base) {
  const { files, skipped, more } = collectIngestFiles(paths, root);
  const notes = [];

  for(const [i, file] of files.entries()) {
    checkStop();
    runtime.subAgentInfo = `${base} · ingest ${i + 1}/${files.length}`;
    abortRef.current = () => client.abort();

    let answer = "";
    try {
      answer = (await client.chat([userMessage(ingestPrompt(task, file))], { max_tokens: 300 }))?.content ?? "";
    } catch(e) {
      if(/interrupted/i.test(e.message)) throw e;
      answer = ""; /* one file the model cannot answer is a file with nothing */
    }

    notes.push({ path: file.path, answer });
  }

  abortRef.current = null;
  return { ...foldNotes(notes), skipped, more };
}
