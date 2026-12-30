/* test-gateway-login.js: a gateway that does not answer is not a rejected token, and notes do not pile up. */
import { setenv, unsetenv } from 'std';
import { readProvider, updateProvider } from '../lib/session/provider-files.js';
import { debugPorts, dashboardTokenFromBrowsers, startupCdp } from '../lib/gateway/cdp-token.js';
import { Gateway } from '../lib/gateway/freellm.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-gateway-login: ${what}`);
};

setenv('FREELLMAPI_DASHBOARD_TOKEN', 'test-token');
let failure = Object.assign(new Error('no response after 10s'), { timedOut: true });
const gateway = new Gateway({
  baseUrl: 'http://localhost:1/v1',
  fetchJSON: async () => {
    throw failure;
  },
});

/* a throw would leave the requests started beside it without a handler */
let early;
gateway.api('/api/models').catch(e => (early = e.message));
await null;
check(`no session rejects: ${early}`, /no dashboard session/.test(early));

await gateway.login({ cdp: null });
await gateway.login({ cdp: {} });
check(`timeout: ${gateway.dashboardNote}`, /does not answer/.test(gateway.dashboardNote) && !/rejected/.test(gateway.dashboardNote));

failure = new Error('Authentication required');
for(let i = 0; i < 2; i++) await gateway.login({ cdp: { host: '127.0.0.1', port: 1 } });
check(`said once: ${gateway.dashboardNote}`, gateway.dashboardNote.split('rejected').length === 2);

console.log('test-gateway-login: ok');

const PROCESSES = `11 chrome --remote-debugging-port=9223 --user-data-dir=/p
12 chrome --type=renderer --remote-debugging-port=9223
13 chrome --headless=new --remote-debugging-port=9335
15 chrome --type=renderer --remote-debugging-port=9335
14 bash -c pgrep -af remote-debugging-port`;
check('ports of browsers with a window', JSON.stringify(debugPorts(PROCESSES)) === '[9223]');

/* 9222 is closed, 9223 holds the token */
const asked = [];
const ask = async (origin, { port, open }) => {
  asked.push(`${port}${open ? ' open' : ''}`);
  if(port === 9222) throw new Error('no answer');
  return open ? 'tok' : null;
};
const found = await dashboardTokenFromBrowsers('http://localhost:3001', { open: true, ask, running: () => [9223] });
check(`the other browser: ${asked}`, found.token === 'tok' && found.answered.join() === '127.0.0.1:9223');
check(`open tabs first: ${asked}`, asked.join() === '9222,9223,9222 open,9223 open');

let thrown;
await dashboardTokenFromBrowsers('http://localhost:3001', { ask, running: () => [] }).catch(e => (thrown = e.message));
check('no browser at all', thrown === 'no answer');

console.log('test-gateway-login: browsers ok');

/* start-up opens a dashboard tab only for freellm with a browser running */
const opens = (label, ports) => startupCdp({ label, cdpPort: 9222 }, () => ports).open;
check('freellm with a browser', opens('freellm', [9223]));
check('freellm without a browser', !opens('freellm', []));
check('another provider', !opens(undefined, [9223]));

console.log('test-gateway-login: startup ok');

/* the browser token is cached per URL: the next start needs no browser; a refused one is dropped */
{
  const dir = `/tmp/phalanx-test-login-${Date.now()}`;
  setenv('XDG_CACHE_HOME', dir);
  unsetenv('FREELLMAPI_DASHBOARD_TOKEN');
  unsetenv('FREELLMAPI_EMAIL');
  const url = 'http://localhost:2';
  updateProvider('freellm', url, { token: 'cached' });
  let refuse = false;
  const gw = new Gateway({
    baseUrl: `${url}/v1`,
    fetchJSON: async () => {
      if(refuse) throw Object.assign(new Error('Authentication required'), { status: 401 });
      return {};
    },
  });
  check('cached token opens the dashboard', (await gw.login({ cdp: null })) && gw.tokenSource === 'cached browser token');
  refuse = true;
  check('a refused one does not', !(await gw.login({ cdp: null })));
  check('and is dropped', !('token' in readProvider('freellm', url)));
  console.log('test-gateway-login: cached token ok');
}
