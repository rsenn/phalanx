import { formatGatewayCanIKeepGoing, formatModelWhenDoesItComeBack, formatUsageWhichKeyRegainsQuota } from '../lib/gateway/command-views.js';

function check(what, condition) {
  if(!condition) {
    console.error(`FAIL: ${what}`);
    throw new Error(`Assertion failed: ${what}`);
  }
}

// 1. Error handling / distinct messages
check('gateway disabled error message', formatGatewayCanIKeepGoing(null, null, 'auto') === 'no quota-forecast: the gateway is not answering /v1/quota-forecast');
check('model unknown error message', formatModelWhenDoesItComeBack(null, 'foo') === 'unknown model: no availability data from gateway');
check('usage no key data error message', formatUsageWhichKeyRegainsQuota(null, 'day') === 'no key data: the dashboard session has no per-key usage');

// 2. Gateway "can I keep going" format
const mockGw = {
  enabled: true,
  remaining: 80,
  limit: 100,
  forecast: 'plenty'
};
const gwRes = formatGatewayCanIKeepGoing(mockGw, null, 'gemini-flash');
check('gateway output includes route', gwRes.includes('route: gemini-flash'));
check('gateway output includes capacity', gwRes.includes('80 / 100 requests remaining'));

// 3. Model "when does it come back" format
const mockAv = {
  byModel: new Map([
    ['model-a', { until: Date.now() + 60000, blocked: true, permanent: false, kinds: ['rpd'] }],
    ['model-b', { until: null, blocked: false, permanent: false, kinds: [] }]
  ])
};
const modelRes = formatModelWhenDoesItComeBack(mockAv, 'model-a');
check('model output includes model name', modelRes.includes('model-a'));
check('model output includes reason', modelRes.includes('req/day'));

// 4. Usage "which key regains quota" format
const mockKeyData = {
  keys: [
    { id: 'k1', name: 'key-1', platform: 'openai', monthlyUsage: { requests: 100, tokens: 5000 }, monthlyRequestCap: 1000 }
  ]
};
const usageRes = formatUsageWhichKeyRegainsQuota(mockKeyData, 'day');
check('usage output includes key name', usageRes.includes('key: key-1 (openai)'));
check('usage output includes requests', usageRes.includes('100 / 1.0k'));

console.log('test-command-unify: ok');
