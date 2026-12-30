/* test-web-dashboard-token.js: the tokens phalanxd tries on the gateway. */
import fs from 'fs';
import { exit, getenv } from 'std';
import { dashboardTokens, fetchWithTokens } from '../web/dashboard-token.js';

let failed = 0;
function eq(name, got, want) {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
}

const file = `${getenv('TMPDIR') || '/tmp'}/test-dashboard-token-${Date.now()}.json`,
  origin = 'http://gw:1';

fs.writeFileSync(file, JSON.stringify({ [origin]: { token: 'new' } }));
eq('env then cached', dashboardTokens(origin, { env: 'old', file }), ['old', 'new']);
eq('cached alone', dashboardTokens(origin, { env: '', file }), ['new']);
eq('another gateway', dashboardTokens('http://other', { env: '', file }), []);
eq('no file', dashboardTokens(origin, { env: 'old', file: `${file}.none` }), ['old']);
fs.unlinkSync(file);

const asked = [];
const get = async (url, { headers }) => {
  asked.push(headers.authorization ?? '-');
  return { status: headers.authorization === 'Bearer new' ? 200 : 401 };
};

eq('a refused token is followed by the next', [(await fetchWithTokens('u', ['old', 'new'], get)).status, asked.splice(0)], [200, ['Bearer old', 'Bearer new']]);
eq('all refused', (await fetchWithTokens('u', ['old'], get)).status, 401);
asked.length = 0;
await fetchWithTokens('u', [], get);
eq('no token still asks', asked, ['-']);

console.log(failed ? `${failed} failed` : 'web-dashboard-token: all ok');
exit(failed ? 1 : 0);
