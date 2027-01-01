import { thinkNote } from '../clients/think-note.js';
import { exit, loadFile } from 'std';
import { Transcript } from '../session/transcript.js';
import { SessionLog } from '../session/session-log.js';
import { SessionStore } from '../session/session-store.js';
import { restoreChanges } from '../session/changes-store.js';
import { cleanLimits } from '../agent/limits.js';
import { persistState } from '../session/persist.js';
import { sessionFile, sessionDir, saveSessionState, thinkForModel } from '../session/session-cache.js';
import { note } from '../look.js';
import { thinkSetting } from '../config.js';
import { dim, red } from '../ansi.js';
import { DEFAULT_MAX_ROUNDS } from '../cli/parse-args.js';
import { retargetHarness } from '../session/harness.js';
import { NOTOOLS_PROMPT } from '../agent/system-prompt.js';
import { runtime } from '../session/runtime.js';
import { BRIDGE_PROMPT, delegationApplies, formatSystemPrompt, isDefaultSystem, removeFile, skillsApply, withDelegateNote } from '../agent/state.js';
import { skippedModels } from '../gateway/state.js';
import { isSystem, systemMessage } from '../data/message.js';

export async function bootResume() {
  const { agent, cacheKey, client, opts } = runtime;
if(opts.provider === "ollama") console.log(dim(await thinkNote(client)));

/* the session's files live in ~/.cache/phalanx/sessions/KEY/, not in the current directory */
/* no --name: the funny one made at the start (lib/session/session-name.js); the cache key is the project (or --name), see lib/session/session-cache.js */
runtime.usageSession = cacheKey;
runtime.usageProvider = opts.label ?? opts.provider;
agent.log = new SessionLog(sessionFile(cacheKey, "session.log"));
runtime.journal = new Transcript(sessionFile(cacheKey, "transcript.jsonl"));
runtime.journalN = () => agent.messages.length;
agent.log.onReply = (text, model) => runtime.journal?.add({ n: runtime.journalN(), reply: true, text, ...(model ? { model } : {}) });
agent.resetFiles(opts.model, opts.root, `${sessionDir(cacheKey)}/diffs`);
agent.store = new SessionStore(sessionFile(cacheKey, "session.json"));
restoreChanges();

/* Handle --resume: load serialized state from temp file */
runtime.saved = agent.store.load();

if(opts.resume) {
const stateText = loadFile(opts.resume);
if(!stateText) {
  console.log(red(`error: cannot read resume file ${opts.resume}`));
  exit(1);
}
try {
  const state = JSON.parse(stateText);
  agent.messages = state.messages;
  agent.baseMessageCount = state.baseMessageCount ?? 0;
  /* from here on this is the saved session: the store of the working directory must not stand in for it */
  runtime.saved = { messages: agent.messages, baseMessageCount: agent.baseMessageCount };

  /* Restore opts from state, but keep CLI args */
  opts.provider = state.provider ?? opts.provider;
  /* the client was built with the configured default: it is what requests name */
  if(state.model) opts.model = client.model = state.model;
  opts.fallbackModel = state.fallbackModel ?? opts.fallbackModel;
  opts.root = state.root ?? opts.root;
  retargetHarness(opts.root);
  opts.mode = state.mode ?? opts.mode;
  opts.temperature = state.temperature ?? opts.temperature;
  opts.numCtx = state.numCtx ?? opts.numCtx;
  opts.maxRounds = state.maxRounds ?? opts.maxRounds;
  if(state.maxRounds != null && state.maxRounds !== DEFAULT_MAX_ROUNDS) opts.maxRoundsExplicit = true;
  opts.maxStale = state.maxStale ?? opts.maxStale;
  opts.limits = cleanLimits(state.limits);
  opts.stream = state.stream ?? opts.stream;
  opts.think = thinkSetting(opts.model) ?? thinkForModel(state.thinkByModel, opts.model, state.think ?? opts.think);
  opts.noSystem = state.noSystem ?? opts.noSystem;
  opts.noTools = state.noTools ?? opts.noTools;
  opts.tools = state.tools ?? opts.tools;
  opts.noFailover = state.noFailover ?? opts.noFailover;
  opts.failoverMask = state.failoverMask ?? opts.failoverMask;
  opts.noHandoff = state.noHandoff ?? opts.noHandoff;
  opts.handoffTurns = state.handoffTurns ?? opts.handoffTurns;
  opts.handoffModel = state.handoffModel ?? opts.handoffModel;
  opts.scan = state.scan ?? opts.scan;
  opts.allowPaid = state.allowPaid ?? opts.allowPaid;
  opts.cdpHost = state.cdpHost ?? opts.cdpHost;
  opts.cdpPort = state.cdpPort ?? opts.cdpPort;
  opts.name = state.sessionName ?? opts.name;
  opts.sessionId = state.sessionId ?? opts.sessionId;
  runtime.runAfterStart = state.thenRun;
  runtime.bgShells?.adopt(state.shells);
  for(const m of state.skippedModels ?? []) if(m.until > Date.now()) skippedModels.set(m.name, { until: m.until, reason: m.reason });

  /* a restart comes through here, not through the branch below: the delegation switch is set here too (it was left off, so a
     restarted session was never told it may delegate and spawn_agent ran on the primary) */
  runtime.delegateNotesOn = delegationApplies(opts);
  runtime.skillNotesOn = skillsApply(opts);
  if(isSystem(agent.messages[0]) && !isDefaultSystem(agent.messages[0], opts.root)) agent.messages[0].content = withDelegateNote(agent.messages[0].content, opts.model);

  console.log(note(`resumed session from ${opts.resume}: ${agent.messages.length} messages`, "resume"));

  // Clean up temp file
  removeFile(opts.resume);
} catch(e) {
  console.log(red(`error: failed to parse resume file: ${e.message}`));
  exit(1);
}
} else {
runtime.saved = agent.store.load();
if(agent.store.corrupt) console.log(red(`error: ${agent.store.path} could not be read: it was kept as ${agent.store.corrupt} and this session starts cold`));
runtime.delegateNotesOn = delegationApplies(opts);
runtime.skillNotesOn = skillsApply(opts);
agent.messages = runtime.saved
  ? runtime.saved.messages
  : opts.failsafe || opts.noSystem
    ? []
    : [systemMessage(opts.noTools ? NOTOOLS_PROMPT : opts.label === "bridge" ? BRIDGE_PROMPT : formatSystemPrompt(opts.root))];
agent.baseMessageCount = runtime.saved ? runtime.saved.baseMessageCount : agent.messages.length;
/* a resumed session carries the system prompt of the run that saved it; a custom one gets the delegation note too */
if(runtime.saved && isSystem(agent.messages[0]) && !isDefaultSystem(agent.messages[0], opts.root)) agent.messages[0].content = withDelegateNote(agent.messages[0].content, opts.model);
if(opts.noSystem && isSystem(agent.messages[0])) {
  agent.conversation.setSystem('');
  if(runtime.saved) runtime.saved.baseMessageCount = Math.max(0, runtime.saved.baseMessageCount - 1);
}
}

runtime.saveSession = () => (agent.store.save(agent.messages, agent.baseMessageCount), persistState());

/* context window of the model, for the status line */
/* the model a /model command picked outlives the process: the next start of this session goes on with it unless --model is given */
runtime.rememberModel = () => saveSessionState(runtime.cacheKey, { model: opts.model });
}
