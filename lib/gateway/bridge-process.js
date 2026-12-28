/**
 * `--provider bridge`: starts examples/chat-bridge as a child process on a
 * free port and hands back its OpenAI endpoint URL, so the repl needs no
 * separately started server.
 *
 * The bridge is found, in this order: $CHAT_BRIDGE, the in-repo
 * ../chat-bridge/chat-bridge.js next to this repl (or the qjs-lws checkout's examples/chat-bridge), or a `chat-bridge`
 * executable on PATH (what `cmake --install` creates).
 */
import { close, exec, kill, open as osOpen, pipe, read, setReadHandler, setTimeout, sleep, waitpid, mkdir, O_RDONLY, WNOHANG } from 'quickjs:os';
import { getenv, loadFile, open } from 'std';
import { toString } from 'lws.so';
import { emit } from '../events.js';

const SIGTERM = 15;
const SIGKILL = 9;
const EINTR = 4;
const EAGAIN = 11;

/** the command line that runs the bridge, or null */
export function bridgeCommand(scriptPath) {
  const env = getenv('CHAT_BRIDGE');
  if(env) return env.endsWith('.js') ? ['qjsm', env] : [env];

  /* the one next to this repl first: same checkout, same version */
  const dir = (scriptPath ?? '').replace(/[^/]*$/, '') || './';
  for(const local of [`${dir}../chat-bridge/chat-bridge.js`, `${dir}../qjs-lws/examples/chat-bridge/chat-bridge.js`]) if(loadFile(local) !== null) return ['qjsm', local];

  return exec(['/bin/sh', '-c', 'command -v chat-bridge >/dev/null'], { block: true }) === 0 ? ['chat-bridge'] : null;
}

/* startBridge: a chat-bridge child that is started again when it exits.
 *
 * ```js
 * const bridge = await startBridge({ scriptPath: scriptArgs[0] });
 * // bridge.url stays valid over restarts, bridge.pid follows them
 * bridge.stop();
 * ```
 *
 *   string   scriptPath  path of repl.js, to find the in-repo bridge
 *   string   cdpHost     the browser's debugging address
 *   number   cdpPort
 *   boolean  allowPaid   let the bridge use pay-as-you-go sites
 *   number   timeoutMs   how long the first start may take
 *
 *   returns  { url, pid, stop() }
 *   throws   Error when the first start fails
 */
export async function startBridge({ scriptPath, cdpHost = '127.0.0.1', cdpPort = 9222, allowPaid = false, timeoutMs = 20000 } = {}) {
  const cmd = bridgeCommand(scriptPath);
  if(!cmd) throw new Error('chat-bridge not found: install it (cmake --install), put it on PATH, or set CHAT_BRIDGE');

  let url = null,
    out = '',
    pid = 0,
    rfd = -1,
    stopped = false,
    restarts = [],
    status = 0;

  const closeRfd = () => {
    if(rfd < 0) return;
    setReadHandler(rfd, null);
    close(rfd);
    rfd = -1;
  };

  /* true once the child is gone and reaped */
  const reap = (tries = 40) => {
    for(let i = 0; pid && i < tries; i++) {
      const [got, st] = waitpid(pid, WNOHANG);

      if(got === pid) {
        pid = 0;
        status = st;
      } else sleep(50);
    }
    return !pid;
  };

  /* the pipe ended: the bridge is gone, start it again on the same port */
  const ended = () => {
    closeRfd();
    if(url === null || stopped || !reap()) return;

    restarts = restarts.filter(t => Date.now() - t < 60000);
    if(restarts.length >= 3) return emit('bridge', 'chat-bridge keeps exiting, not started again', 'warn');
    restarts.push(Date.now());
    const how = status & 127 ? `signal ${status & 127}` : `exit code ${(status >> 8) & 255}`;
    emit('bridge', `chat-bridge ended (${how}), started again; it last said: ${out.trim().split('\n').pop()}`, 'warn');
    start(new URL(url).port);
  };

  const start = listen => {
    const [r, wfd] = pipe();
    /* the child must not share the terminal's stdin: anything it reads there
       is a keystroke the repl never sees */
    const nul = osOpen('/dev/null', O_RDONLY);
    /* --timeout: a planner's reply can take longer than the bridge's 180 s */
    pid = exec([...cmd, '--timeout', '900', '--listen', String(listen), '--host', cdpHost, '--port', String(cdpPort), ...(allowPaid ? ['--allow-paid'] : []), 'serve'], { block: false, stdin: nul, stdout: wfd, stderr: wfd });
    close(nul);
    close(wfd);
    rfd = r;
    out = '';

    const buf = new Uint8Array(4096);

    /* stays installed after the URL line: draining the pipe means the bridge
       can never block (or die of SIGPIPE) writing to it. At EOF it has to go,
       or the pipe stays readable and the event loop spins on it */
    setReadHandler(r, () => {
      const n = read(r, buf.buffer, 0, buf.length);
      if(n === 0 || (n < 0 && n !== -EINTR && n !== -EAGAIN)) return ended();
      if(n > 0) {
        /* the last lines say why it exited */
        out = (out + toString(buf.buffer.slice(0, n))).slice(-4096);
        url ??= /chat-bridge: (http:\/\/\S+\/v1)/.exec(out)?.[1] ?? null;
      }
    });
  };

  const stop = () => {
    stopped = true;
    if(rfd >= 0) setReadHandler(rfd, null);
    /* a reaped pid may already be another process */
    if(pid) {
      try {
        kill(pid, SIGTERM); /* the bridge closes the tabs it opened */
      } catch(e) {}
      if(!reap()) {
        try {
          kill(pid, SIGKILL);
        } catch(e) {}
      }
    }
    closeRfd();
  };

  start(0);

  for(const end = Date.now() + timeoutMs; url === null; ) {
    if(reap(1)) {
      closeRfd();
      throw new Error(out.trim().split('\n').pop() || 'chat-bridge exited at startup');
    }
    if(Date.now() > end) {
      stop();
      throw new Error('chat-bridge did not report its address in time');
    }
    await new Promise(r => setTimeout(r, 50));
  }

  return {
    url,
    get pid() {
      return pid;
    },
    stop,
  };
}

/**
 * The model for a session that did not name one: the available models
 * taken in turn, remembering where the last session stopped, so successive
 * sessions spread over the sites (and their free-tier quotas).
 *
 * @param {{name: string, available: boolean}[]} models
 * @returns {string|null}
 */
export function pickModel(models) {
  const ok = models.filter(m => m.available);
  if(!ok.length) return null;

  const dir = `${getenv('HOME') ?? '.'}/.cache/phalanx`;
  const file = `${dir}/bridge-next`;
  const n = parseInt(loadFile(file) ?? '', 10) || 0;
  const pick = ok[n % ok.length];

  mkdir(`${getenv('HOME') ?? '.'}/.cache`, 0o755);
  mkdir(dir, 0o755);
  const f = open(file, 'w');
  if(f) {
    f.puts(String(n + 1));
    f.close();
  }

  return pick.name;
}
