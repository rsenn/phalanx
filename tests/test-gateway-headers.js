/* test-gateway-headers.js: freellmapi requests carry X-FreeLLM-Cache: on unless the env turns it off */
import { gatewayHeadersFor } from '../lib/gateway/gateway-headers.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-gateway-headers: ${what}`);
};

check('cache on by default', gatewayHeadersFor('s', true, {})['x-freellm-cache'] === 'on');
check('env off', !('x-freellm-cache' in gatewayHeadersFor('s', true, { PHALANX_FREELLM_CACHE: 'off' })));
check('bridge: session id only', Object.keys(gatewayHeadersFor('s', false, {})).join() === 'x-session-id');
check('task type kept', gatewayHeadersFor('s', true, {})['x-freellm-task-type'] === 'code');
check('no compression of tool results', gatewayHeadersFor('s', true, {})['x-freellm-compress'] === 'off');
console.log('test-gateway-headers: ok');
