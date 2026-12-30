/* the session name now: the debug logs carry it; the cache key below only follows an explicit --name */

import { sessionsCommand } from '../tui/session-browser.js';
import { resolveResume } from './resume-id.js';
import { exit, getenv } from 'std';
import { getpid, realpath } from 'quickjs:os';
import { listSessions } from '../agent/control-socket.js';
import { Agent } from '../agent/agent.js';
import { relevantEnv, restoreEnv, readEnvRecord } from '../session/session-env.js';
import { funnyName } from '../session/session-name.js';
import { sessionKey, loadSessionState, setLogName, addRoot, adoptLegacySession, migrateLegacyFiles, applySettings, markRunning } from '../session/session-cache.js';
import { scratchDir, ensureScratchDir } from '../session/scratchpad.js';
import { ui } from '../session/ui-state.js';
import { snapshotHarness, initHarness } from '../session/harness.js';
import { runtime } from '../session/runtime.js';
import { skippedModels } from '../gateway/state.js';
import { bgShells } from '../agent/state.js';

export async function bootSession() {
  const { opts } = runtime;

if(opts.listSessions || opts.pruneSessions !== undefined) {
console.log(sessionsCommand(opts.pruneSessions !== undefined ? ["prune", String(opts.pruneSessions)] : [], null));
exit(0);
}

await resolveResume(opts);
/* a session picked with -r brings its own name back; --name does not apply */
const givenName = runtime.resumeKey ? undefined : opts.name;
if(runtime.resumeKey) opts.name = undefined;

/* the session's key and what it remembered: its settings come back unless the command line named them */
if(!runtime.resumeKey) {
  adoptLegacySession(opts);
  migrateLegacyFiles(sessionKey({ ...opts, name: givenName })); /* G4: old <model>.json/.log siblings -> this session */
}
runtime.cacheKey = runtime.resumeKey ?? sessionKey({ ...opts, name: givenName });
markRunning(runtime.cacheKey);
const savedState = loadSessionState(runtime.cacheKey);
runtime.restored = applySettings(opts, savedState.settings, opts.given).filter(k => k !== "verbose" && k !== "paneFrac" && k !== "paneScroll" && k !== "paneView"); /* verbose is the UI's: below, the pane ones are applied when the TUI starts */

/* per-session scratchpad under /tmp/phalanx-<uid>/<encoded-root>/<session-id>/scratchpad */
const launchRoot = realpath(opts.root)[0] ?? opts.root;
const sessionId = runtime.cacheKey;
runtime.scratchPadDir = scratchDir({ root: launchRoot, sessionId });
runtime.SCRATCH_NOTE = `\nscratch files (throwaway scripts, probes, generated media) go in ${runtime.scratchPadDir} — never the project root and never bare /tmp.`;
await ensureScratchDir({ root: launchRoot, sessionId });
bgShells.setLogDir(`${runtime.scratchPadDir}/shells`);

/* the environment the provider needs: what the shell lacks comes from the session's record (a set variable wins) */
runtime.envNames = relevantEnv(opts);
runtime.envRestored = restoreEnv(readEnvRecord(runtime.cacheKey), runtime.envNames);
if(opts.label === "freellm" && runtime.envRestored.length) {
if(getenv("FREELLMAPI_URL")) opts.baseUrl = getenv("FREELLMAPI_URL");
if(getenv("FREELLMAPI_KEY")) opts.apiKeyEnv = "FREELLMAPI_KEY";
}

/* the working directory: a plain start works where it was launched (--root wins; only --resume goes on where the session was), and the chain of directories is kept */
runtime.realRoot = d => realpath(d)[0] ?? d;
const launchDir = runtime.realRoot(opts.root);

runtime.startRoot = savedState.startRoot ?? launchDir;
/* the state of this conversation (lib/agent/agent.js, doc/00_J1-STATE.md) */
runtime.agent = new Agent();
runtime.agent.rootsList = savedState.roots ?? (savedState.root ? addRoot([], savedState.root, "start", savedState.updatedAt) : []);
const nowRoot = runtime.realRoot(opts.root);
if(!runtime.agent.rootsList.length) runtime.agent.rootsList = addRoot(runtime.agent.rootsList, nowRoot, "start");
else runtime.agent.rootsList = addRoot(runtime.agent.rootsList, nowRoot, opts.given.has("root") ? "--root" : "start");

if(savedState.settings?.verbose !== undefined && !opts.given.has("verbose") && savedState.settings.verbose !== ui.verbose) {
ui.verbose = savedState.settings.verbose;
runtime.restored.push("verbose");
}

for(const m of savedState.skippedModels ?? []) if(m.until > Date.now()) skippedModels.set(m.name, { until: m.until, reason: m.reason });

/* the name too, unless another session runs under it now */
if(!givenName && savedState.name && !listSessions().some(s => s.name === savedState.name && s.pid !== getpid())) opts.name = savedState.name;
opts.name ??= funnyName(listSessions().map(s => s.name));
setLogName(opts.name);
runtime.completionOllama = opts.provider === "ollama";
initHarness(opts.root);
snapshotHarness();

/* --provider bridge: run examples/chat-bridge ourselves and talk to it
 as an OpenAI endpoint (everything below sees provider 'openai') */
runtime.bridgeProc = null;
}
