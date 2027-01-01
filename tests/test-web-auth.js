import fs from 'fs';
import { parseCookies, safeEqual, cookiePath, randomToken, loadToken, isPublic } from '../web/auth.js';

let fails = 0;
const eq = (a, b, what) => { if(JSON.stringify(a) !== JSON.stringify(b)) { fails++; console.log('FAIL', what, JSON.stringify(a), '!=', JSON.stringify(b)); } };

eq(parseCookies('a=1; phalanx_auth=xy=z; b'), { a: '1', phalanx_auth: 'xy=z' }, 'parseCookies');
eq(parseCookies(undefined), {}, 'parseCookies empty');
eq([safeEqual('abc', 'abc'), safeEqual('abc', 'abd'), safeEqual('abc', 'ab'), safeEqual('', 'a'), safeEqual('', '')], [true, false, false, false, true], 'safeEqual');
eq(['/phalanx/', '/', '/a/b/', '/a/../', 'phalanx/', '/a b/', '/a;x/', null].map(cookiePath), ['/phalanx/', '/', '/a/b/', '/', '/', '/', '/', '/'], 'cookiePath');
eq(/^[0-9a-f]{64}$/.test(randomToken()) && randomToken() !== randomToken(), true, 'randomToken');

const d = "/tmp/phalanx-auth-test";
try { fs.unlinkSync(`${d}/web-token`); } catch {}
const t = loadToken(d);

eq([t.length, loadToken(d) === t], [64, true], 'loadToken persists');
fs.unlinkSync(`${d}/web-token`);
try { fs.rmdirSync(d); } catch {}

/* the manifest's icons exist and are served without the login cookie */
for(const { src } of JSON.parse(fs.readFileSync('web/manifest.webmanifest', 'utf-8')).icons)
  eq([fs.existsSync(`web/${src}`), /^icon[\w.-]*\.(svg|png)$/.test(src)], [true, true], `manifest icon ${src}`);

eq(['/pop.html', '/pop.js', '/web-token', '/server.js'].map(isPublic), [true, true, false, false], 'the bookmarklet page is public');

console.log(fails ? `${fails} failed` : 'ok');
process.exit(fails ? 1 : 0);
