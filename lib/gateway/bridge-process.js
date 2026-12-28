/**
 * `--provider bridge`: hands back the OpenAI endpoint URL of the shared
 * examples/chat-bridge, started on a free port when none is running.
 *
 * The bridge is found, in this order: $CHAT_BRIDGE, the in-repo
 * ../chat-bridge/chat-bridge.js next to this repl (or the qjs-lws checkout's examples/chat-bridge), or a `chat-bridge`
 * executable on PATH (what `cmake --install` creates).
 */
import { clearTimeout, close, exec, getpid, kill, open as osOpen, pipe, read, remove, setTimeout, waitpid, mkdir, O_CREAT, O_RDONLY, O_TRUNC, O_WRONLY, WNOHANG } from 'quickjs:os';
import { getenv, loadFile, open } from 'std';
import { toString } from 'lws.so';
import { emit } from '../events.js';

const SIGTERM = 15;
const SIGKILL = 9;
const EINTR = 4;

/** the command line that runs the bridge, or null */
export function bridgeCommand(scriptPath) {
  const env = getenv('CHAT_BRIDGE');
  if(env) return env.endsWith('.js') ? ['qjsm', env] : [env];

  /* the one next to this repl first: same checkout, same version */
  const dir = (scriptPath ?? '').replace(/[^/]*$/, '') || './';
  for(const local of [`${dir}../chat-bridge/chat-bridge.js`, `${dir}../qjs-lws/examples/chat-bridge/chat-bridge.js`]) if(loadFile(local) !== null) return ['qjsm', local];

  return exec(['/bin/sh', '-c', 'command -v chat-bridge >/dev/null'], { block: true }) === 0 ? ['chat-bridge'] : null;
}

/* a command's output, '' when it prints nothing */
function output(args) {
  const [r, w] = pipe();
  const nul = osOpen('/dev/null', O_WRONLY);
  const pid = exec(args, { block: false, stdout: w, stderr: nul });
  close(w);
  close(nul);

  const buf = new Uint8Array(4096);
  let out = '',
    n;
  while((n = read(r, buf.buffer, 0, buf.length)) > 0 || n === -EINTR) if(n > 0) out += toString(buf.buffer.slice(0, n));
  close(r);
  waitpid(pid, 0);
  return out;
}

const has = name => exec(['/bin/sh', '-c', `command -v ${name} >/dev/null`], { block: true }) === 0;
const sleepFor = ms => new Promise(r => setTimeout(r, ms));
const running = pid => kill(pid, 0) === 0;
const LOCAL = ['127.0.0.1', 'localhost', '[::1]'];

/* a file of /proc has size 0, loadFile() reads nothing from it */
function cmdline(pid) {
  const f = open(`/proc/${pid}/cmdline`, 'r');
  if(!f) return [];
  const argv = (f.readAsString() ?? '').split('\0').filter(a => a !== '');
  f.close();
  return argv;
}

/* is `argv` a shared bridge this phalanx may use? not a test one (--attach),
   not one with a browser of its own choosing (--profile) */
export function usableBridge(argv, { cdpHost = '127.0.0.1', cdpPort = 9222, allowPaid = false } = {}) {
  const opt = (name, def) => (argv.includes(name) ? argv[argv.lastIndexOf(name) + 1] : def);

  if(!argv.slice(0, 2).some(a => /(^|\/)chat-bridge(\.js)?$/.test(a)) || !argv.includes('serve')) return false;
  if(argv.includes('--attach') || argv.includes('--profile') || argv.includes('--allow-paid') !== allowPaid) return false;

  const host = opt('--host', '127.0.0.1');
  if(LOCAL.includes(cdpHost)) return LOCAL.includes(host);
  return host === cdpHost && Number(opt('--port', 9222)) === cdpPort;
}

/* the port `pid` listens on, 0 if none */
function listenPort(pid) {
  return Number(/^n.*:(\d+)$/m.exec(output(['lsof', '-n', '-P', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn']))?.[1] ?? 0);
}

/* tests narrow the pattern to their own fake bridges */
const bridgePids = options =>
  output(['pgrep', '-f', getenv('PHALANX_BRIDGE_PGREP') || 'chat-bridge.*serve'])
    .split('\n')
    .map(Number)
    .filter(p => p && running(p) && usableBridge(cmdline(p), options));

/* bridgeInfo: the shared bridges running now, none is started.
 *
 *   object  options  as usableBridge() takes them
 *
 *   returns  [{ pid, port, uptime }]; port 0 while it does not listen,
 *            uptime as ps prints it, '1-03:04:05'
 */
export function bridgeInfo(options) {
  return bridgePids(options).map(pid => ({ pid, port: listenPort(pid), uptime: output(['ps', '-o', 'etime=', '-p', String(pid)]).trim() }));
}

/* does the bridge at `url` answer? */
async function answers(url, timeoutMs) {
  const { OpenAIClient } = await import('../clients/openai-client.js');
  const client = new OpenAIClient({ baseUrl: url, apiKey: 'chat-bridge', model: 'auto' });
  try {
    return (await client.fetchJSON(`${url}/health`, { timeoutMs }))?.source === 'chat-bridge';
  } catch(e) {
    return false;
  } finally {
    client.destroy();
  }
}

/* one phalanx at a time looks for the bridge or starts it */
async function locked(dir, fn) {
  const path = `${dir}/bridge.lock`;

  for(let empty = 0; mkdir(path, 0o700) !== 0; ) {
    const owner = Number(loadFile(`${path}/pid`) ?? 0);
    empty = owner ? 0 : empty + 1;
    if((owner && !running(owner)) || empty > 20) {
      remove(`${path}/pid`);
      remove(path);
    } else await sleepFor(100);
  }

  const f = open(`${path}/pid`, 'w');
  f.puts(String(getpid()));
  f.close();
  try {
    return await fn();
  } finally {
    remove(`${path}/pid`);
    remove(path);
  }
}

/* startBridge: the one chat-bridge all phalanx processes share, see
 * doc/17_ARCHITECTURE.md; it is found or else started, and outlives us.
 *
 * ```js
 * const bridge = await startBridge({ scriptPath: scriptArgs[0] });
 * // bridge.url and bridge.pid follow a bridge that was started again
 * bridge.stop(); // stops watching, the bridge stays
 * ```
 *
 *   string    scriptPath  path of repl.js, to find the in-repo bridge
 *   string    cdpHost     the browser's debugging address
 *   number    cdpPort
 *   boolean   allowPaid   let the bridge use pay-as-you-go sites
 *   number    timeoutMs   how long a start may take
 *   number    probeMs     how long one health check may take
 *   number    watchMs     how often the bridge is looked after
 *   function  onMove      told the new URL when it changes
 *
 *   returns  { url, pid, stop() }
 *   throws   Error when there is none and none can be started
 */
export async function startBridge({ scriptPath, cdpHost = '127.0.0.1', cdpPort = 9222, allowPaid = false, timeoutMs = 20000, probeMs = 5000, watchMs = 5000, onMove } = {}) {
  if(!has('lsof')) throw new Error('lsof is needed to find a running chat-bridge, install it');

  const dir = `${getenv('HOME') ?? '.'}/.cache/phalanx`;
  mkdir(`${getenv('HOME') ?? '.'}/.cache`, 0o755);
  mkdir(dir, 0o755);

  let url = null,
    pid = 0,
    child = 0,
    timer = null,
    stopped = false,
    starts = [];

  const reap = () => {
    if(child && waitpid(child, WNOHANG)[0] === child) child = 0;
  };

  const end = async p => {
    for(const sig of [SIGTERM, SIGKILL]) {
      try {
        kill(p, sig);
      } catch(e) {}
      for(let i = 0; i < 40; i++) {
        reap();
        if(!running(p) || !cmdline(p).length) return;
        await sleepFor(50);
      }
    }
  };

  /* a running one that answers; those that never do are ended */
  const find = async () => {
    const pids = bridgePids({ cdpHost, cdpPort, allowPaid });

    for(let tries = 0; tries < 3; tries++) {
      if(tries) await sleepFor(1000);
      for(const p of pids) {
        const port = listenPort(p);
        if(port && (await answers(`http://127.0.0.1:${port}/v1`, probeMs))) return { pid: p, url: `http://127.0.0.1:${port}/v1` };
      }
      if(!pids.length) return null;
    }

    for(const p of pids.filter(running)) {
      emit('bridge', `chat-bridge ${p} does not answer, ended`, 'warn');
      await end(p);
    }
    return null;
  };

  const launch = async listen => {
    const cmd = bridgeCommand(scriptPath);
    if(!cmd) throw new Error('chat-bridge not found: install it (cmake --install), put it on PATH, or set CHAT_BRIDGE');

    const log = `${dir}/bridge-${cdpPort}.out`;
    const nul = osOpen('/dev/null', O_RDONLY),
      out = osOpen(log, O_WRONLY | O_CREAT | O_TRUNC, 0o600);
    /* setsid: the terminal's Ctrl-C and hangup must not reach it.
       --timeout: a planner's reply can take longer than the bridge's 180 s */
    child = exec([...(has('setsid') ? ['setsid'] : []), ...cmd, '--timeout', '900', '--listen', String(listen), '--host', cdpHost, '--port', String(cdpPort), ...(allowPaid ? ['--allow-paid'] : []), 'serve'], { block: false, stdin: nul, stdout: out, stderr: out });
    close(nul);
    close(out);

    for(const limit = Date.now() + timeoutMs; ; await sleepFor(50)) {
      const text = loadFile(log) ?? '',
        at = /chat-bridge: (http:\/\/\S+\/v1)/.exec(text)?.[1];
      if(at) return { pid: child, url: at };

      reap();
      if(!child) throw new Error(text.trim().split('\n').pop() || 'chat-bridge exited at startup');
      if(Date.now() > limit) {
        await end(child);
        throw new Error('chat-bridge did not report its address in time');
      }
    }
  };

  /* linked into runsvdir and not held down: runsv starts it, give it time */
  const service = getenv('PHALANX_BRIDGE_SERVICE') || '/etc/service/chat-bridge';
  const supervised = async () => {
    if(loadFile(`${service}/run`) === null || loadFile(`${service}/down`) !== null) return null;
    for(const limit = Date.now() + timeoutMs; Date.now() < limit; await sleepFor(500)) {
      const got = await find();
      if(got) return got;
    }
    return null;
  };

  const ensure = () =>
    locked(dir, async () => {
      let got = (await find()) ?? (await supervised());

      if(!got) {
        starts = starts.filter(t => Date.now() - t < 60000);
        if(starts.length >= 3) throw new Error('chat-bridge keeps exiting, not started again');
        starts.push(Date.now());

        const port = url ? Number(new URL(url).port) : 0;
        try {
          got = await launch(port);
        } catch(e) {
          if(!port) throw e;
          got = await launch(0); /* the old port is taken */
        }
      }

      const moved = url !== null && got.url !== url;
      ({ pid, url } = got);
      if(moved) onMove?.(url);
    });

  let warned = false;
  const watch = () => {
    timer = setTimeout(async () => {
      reap();
      if(!running(pid) || !cmdline(pid).length) {
        try {
          await ensure();
          emit('bridge', `chat-bridge ended, now ${pid} at ${url}`, 'warn');
          warned = false;
        } catch(e) {
          if(!warned) emit('bridge', e.message, 'warn');
          warned = true;
          pid = 0;
        }
      }
      if(!stopped) watch();
    }, watchMs);
  };

  await ensure();
  watch();

  return {
    get url() {
      return url;
    },
    get pid() {
      return pid;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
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
