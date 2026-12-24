/* test-gateway-login.js: a gateway that does not answer is not a rejected token, and notes do not pile up. */
import { setenv } from 'std';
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

await gateway.login({ cdp: null });
await gateway.login({ cdp: {} });
check(`timeout: ${gateway.dashboardNote}`, /does not answer/.test(gateway.dashboardNote) && !/rejected/.test(gateway.dashboardNote));

failure = new Error('Authentication required');
for(let i = 0; i < 2; i++) await gateway.login({ cdp: { host: '127.0.0.1', port: 1 } });
check(`said once: ${gateway.dashboardNote}`, gateway.dashboardNote.split('rejected').length === 2);

console.log('test-gateway-login: ok');
