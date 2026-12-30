/* resume-id: what `-r, --resume [ID]` names, resolved before the session boots */
import { exit, getenv, loadFile } from 'std';
import { getpid, isatty, realpath, stat } from 'quickjs:os';
import { listSessions } from '../agent/control-socket.js';
import { listSavedSessions, loadSessionState, pickRoot, runningPid, sessionKey } from '../session/session-cache.js';
import { sessionsCommand } from '../tui/session-browser.js';
import { pickSession } from '../tui/resume-picker.js';
import { runtime } from '../session/runtime.js';
import { red } from '../ansi.js';

/** the saved session `id` names, by key else by name (the newest of those), or null */
export const findSession = (id, sessions) => sessions.find(s => s.key === id) ?? sessions.find(s => s.name === id) ?? null;

/** key -> pid of the other process that has the session open, or null */
export function liveSessions() {
  const running = new Map();
  for(const s of listSessions()) {
    if(s.pid === getpid()) continue;
    running.set(s.name, s.pid);
    if(s.root) running.set(sessionKey({ root: s.root }), s.pid);
  }
  return key => running.get(key) ?? runningPid(key);
}

const fail = text => (console.log(red(text)), exit(1));

/* sets runtime.resumeKey (and opts.root) from opts.resume; a state file of /restart is left alone */
export async function resolveResume(opts) {
  if(opts.resume === undefined) return;

  const sessions = listSavedSessions();
  const live = liveSessions();
  let key;

  if(opts.resume === '') {
    if(!isatty(0) || !isatty(1)) {
      console.log(sessionsCommand([], null));
      fail('error: --resume without an ID needs a terminal');
    }
    key = await pickSession({ sessions, root: opts.root, live });
    if(key === null) exit(0);
  } else {
    key = findSession(opts.resume, sessions)?.key;
    if(!key) return void (stat(opts.resume)[0] || fail(`error: no saved session "${opts.resume}" (--sessions lists them)`));
    if(live(key)) fail(`error: session ${key} is running in pid ${live(key)}`);
  }

  if(!opts.given.has('root')) {
    const picked = pickRoot(loadSessionState(key), dir => stat(dir)[0] !== null);
    if(picked && picked.root !== (realpath(opts.root)[0] ?? opts.root)) {
      opts.root = picked.root;
      if(picked.fallback) console.log(red(`the last directory of this session is gone, going on in ${picked.root}`));
    }
  }

  opts.resume = undefined;
  runtime.resumeKey = key;
}
