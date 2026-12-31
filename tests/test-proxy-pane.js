/* test-proxy-pane.js: the lines of the proxy pane, its box tables and that they fit the width */
import { proxyPaneLines } from '../lib/tui/proxy-pane.js';
import { stringWidth, stripAnsi } from 'terminal';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-proxy-pane: ${what}`);
};

const url = 'socks5h://192.168.178.52:9050';
const settings = { url, enabled: false, active: false, mode: 'forward', bypass: ['cloudflare'], keyProxies: new Map(['ovh', 'halx', 'sttai'].map(k => [k, url])) };
const t = { connect: 24, tls: 55, ttfb: 246, total: 246 };
const seen = {
  probe: { at: 0, url: 'https://api.groq.com/openai/v1/models', direct: t, proxy: null, overhead: 84 },
  records: [{ platform: 'nvidia', ttfbMs: 2100 }, { platform: 'ovh', ttfbMs: 900 }],
  cost: [{ platform: 'ovh', direct: 500, proxied: 1700, added: 1200, nDirect: 4, nProxied: 5 }],
};

for(const width of [50, 100]) {
  const lines = proxyPaneLines(width, settings, seen).map(stripAnsi);
  const all = lines.join('\n');
  const wide = lines.filter(l => stringWidth(l) > width);

  check(`fits ${width} cells: ${wide.join(' | ')}`, !wide.length);
  check('box tables', ['┌', '┼', '└'].every(c => all.includes(c)));
  check('the state', /^proxy\s+socks5h:/m.test(all) && all.includes('off'));
  check('a failed measurement', all.includes('failed'));
  check('overhead', all.includes('+84ms'));
  check('the keys of one proxy share a row', lines.filter(l => l.includes('│ socks5h')).length === 1);
  check(`the platforms of this session\n${all}`, /│ ovh +│ yes +│/.test(all) && /│ nvidia +│ no +│/.test(all));
}

check('no dashboard session', proxyPaneLines(60, null).join('\n').includes('/gateway login'));

console.log('test-proxy-pane: ok');
