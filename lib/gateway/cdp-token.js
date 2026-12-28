/**
 * cdp-token: reads the freellmapi dashboard's session token out of the
 * browser the user is logged in with, over the Chrome DevTools Protocol.
 * The dashboard keeps it in localStorage, key freellmapi_dashboard_token,
 * of its own origin (http://localhost:3001).
 *
 * ```js
 * const token = await dashboardTokenFromBrowser('http://localhost:3001', { port: 9222 });
 * ```
 *
 * The browser must run with --remote-debugging-port, as for chat-bridge;
 * dashboardTokenFromBrowsers() finds such browsers by their process.
 * Without `open`, only tabs already showing the dashboard are read. With
 * it, a missing tab is opened in the background, read and closed again.
 */
import { WebSocketStream } from 'websocketstream.js';
import { TextDecoder } from 'textcode';
import { setTimeout } from 'quickjs:os';
import { popen } from 'std';

const TOKEN_KEY = 'freellmapi_dashboard_token';

/* the debugging ports of the running browsers with a window.
 *
 *   string  processes  `pgrep -af remote-debugging-port` output
 *
 *   returns  [9223], each port once
 */
export function debugPorts(processes = pgrep()) {
  const ports = new Set(),
    headless = new Set();

  for(const line of processes.split('\n')) {
    const port = Number(/--remote-debugging-port=(\d+)/.exec(line)?.[1]);
    if(port) ports.add(port);
    /* only the main process says so, its renderers name just the port */
    if(line.includes('--headless')) headless.add(port);
  }

  return [...ports].filter(p => !headless.has(p));
}

/* how the start-up asks the browsers for the token.
 *
 *   object    opts     label, cdpHost, cdpPort
 *   function  running  debugPorts, replaced by tests
 *
 *   returns  { host, port, open }, open as /gateway login when freellm
 *            is asked for and a browser is running
 */
export function startupCdp({ label, cdpHost, cdpPort }, running = debugPorts) {
  return { host: cdpHost, port: cdpPort, open: label === 'freellm' && running().length > 0 };
}

function pgrep() {
  const pipe = popen('pgrep -af remote-debugging-port', 'r');
  if(!pipe) return '';
  const text = pipe.readAsString();
  pipe.close();
  return text;
}

/* the dashboard token from `port`, else from another browser running here.
 *
 *   string  origin  gateway origin
 *   object  o       as dashboardTokenFromBrowser; ask, running for tests
 *
 *   returns  { token: string | null, answered: ['127.0.0.1:9223'] }
 *   throws   the first error when no browser answers
 */
export async function dashboardTokenFromBrowsers(origin, { host = '127.0.0.1', port = 9222, open = false, timeoutMs, ask = dashboardTokenFromBrowser, running = debugPorts } = {}) {
  /* pgrep only sees this machine */
  const local = host === '127.0.0.1' || host === 'localhost';
  const ports = [...new Set([port, ...(local ? running() : [])])];
  const answered = new Set();
  let failed;

  /* all open tabs first, before a new one is opened anywhere */
  for(const opening of open ? [false, true] : [false])
    for(const p of ports) {
      try {
        const token = await ask(origin, { host, port: p, open: opening, timeoutMs });
        answered.add(`${host}:${p}`);
        if(token) return { token, answered: [...answered] };
      } catch(e) {
        failed ??= e;
      }
    }

  if(!answered.size) throw failed;
  return { token: null, answered: [...answered] };
}

/* the devtools http endpoint through curl: an lws http request to that port
   breaks the next WebSocketStream to it (BUGS: ws-connect-after-http-to-devtools-port-fails) */
function devtoolsJSON(url, method = 'GET', timeoutMs = 1500) {
  const pipe = popen(`curl -sf -m ${Math.ceil(timeoutMs / 1000)} -X ${method} '${url.replace(/'/g, '')}'`, 'r');
  if(!pipe) throw new Error('cannot run curl');

  const text = pipe.readAsString();
  if(pipe.close() !== 0 || !text) throw new Error(`no answer from ${url.replace(/\/json.*/, '')}`);
  return JSON.parse(text);
}

/* rejects after ms, so a browser that does not answer cannot hang startup */
const within = (ms, p) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms}ms`)), ms))]);

/** both spellings of a local origin: localStorage is per origin, localhost and 127.0.0.1 differ */
function originsOf(origin) {
  const u = origin.replace(/\/+$/, '');
  return [...new Set([u, u.replace('//localhost', '//127.0.0.1'), u.replace('//127.0.0.1', '//localhost')])];
}

/**
 * one CDP command on a target's websocket, then close
 *
 * @returns {Promise<object>} the command's result
 */
async function cdpCall(wsUrl, method, params) {
  const { readable, writable } = await new WebSocketStream(wsUrl).opened;
  const writer = writable.getWriter();
  const reader = readable.getReader();
  const dec = new TextDecoder();
  let buf = '';

  await writer.write(JSON.stringify({ id: 1, method, params }));

  try {
    for(;;) {
      const { done, value } = await reader.read();
      if(done) throw new Error('CDP connection closed');
      buf += typeof value == 'string' ? value : dec.decode(value, { stream: true });

      let msg;
      try {
        msg = JSON.parse(buf);
      } catch(e) {
        continue; // frame not complete yet
      }

      buf = '';
      if(msg.id !== 1) continue;
      if(msg.error) throw new Error(`CDP ${msg.error.code}: ${msg.error.message}`);
      return msg.result;
    }
  } finally {
    writer.close().catch(() => {});
  }
}

async function readToken(wsUrl) {
  const r = await cdpCall(wsUrl, 'Runtime.evaluate', { expression: `localStorage.getItem(${JSON.stringify(TOKEN_KEY)})`, returnByValue: true });
  return r?.result?.value || null;
}

/**
 * the dashboard token from a logged-in browser tab
 *
 *   origin      gateway origin, e.g. http://localhost:3001
 *   host, port  browser debugging endpoint (127.0.0.1:9222)
 *   open        open a background tab when none shows the dashboard
 *   timeoutMs   per step (1500)
 *
 * @returns {Promise<string|null>} null when no tab has one
 * @throws when the browser cannot be reached
 */
export async function dashboardTokenFromBrowser(origin, { host = '127.0.0.1', port = 9222, open = false, timeoutMs = 1500 } = {}) {
  const base = `http://${host}:${port}`;
  const origins = originsOf(origin);
  const pages = devtoolsJSON(`${base}/json`, 'GET', timeoutMs).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);

  for(const t of pages.filter(t => origins.some(o => t.url.startsWith(o + '/') || t.url === o))) {
    const token = await within(timeoutMs, readToken(t.webSocketDebuggerUrl)).catch(() => null);
    if(token) return token;
  }

  if(!open) return null;

  /* each origin once: the user may have logged in under either spelling */
  for(const o of origins) {
    const t = devtoolsJSON(`${base}/json/new?${o}/`, 'PUT', timeoutMs);

    try {
      for(let i = 0; i < 10; i++) {
        const token = await within(timeoutMs, readToken(t.webSocketDebuggerUrl)).catch(() => null);
        if(token) return token;
        await new Promise(r => setTimeout(r, 300)); // the page may still be loading
      }
    } finally {
      try {
        devtoolsJSON(`${base}/json/close/${t.id}`, 'GET', timeoutMs);
      } catch(e) {}
    }
  }

  return null;
}
