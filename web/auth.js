/* web console login helpers: token file, cookie parsing, comparison.
 *
 *   const token = loadToken(dir)   read or create <dir>/web-token
 *   parseCookies('a=1; b=2')       { a: '1', b: '2' }
 *   safeEqual(a, b)                same length and equal, without an early exit
 *   cookiePath('/phalanx/x')       '/phalanx/x' only when it is a plain directory path
 */
import fs from "fs";

export const COOKIE = "phalanx_auth";

/* the cookie header as an object */
export function parseCookies(header) {
  const out = {};

  for(const part of String(header ?? "").split(";")) {
    const i = part.indexOf("=");

    if(i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }

  return out;
}

/* string equality whose time does not depend on where the strings differ */
export function safeEqual(a, b) {
  a = String(a);
  b = String(b);
  let d = a.length ^ b.length;

  for(let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ (b.charCodeAt(i % (b.length || 1)) | 0);

  return d === 0;
}

/* a cookie Path from the client: a directory like /phalanx/, else / */
export function cookiePath(p) {
  return typeof p == "string" && /^\/([\w.-]+\/)*$/.test(p) && !p.includes("..") ? p : "/";
}

/* 32 random bytes as 64 hex chars */
export function randomToken() {
  const b = new Uint8Array(32);
  const fd = fs.openSync("/dev/urandom", "r");

  try {
    fs.readSync(fd, b.buffer, 0, 32);
  } finally {
    fs.closeSync(fd);
  }

  return [...b].map(x => x.toString(16).padStart(2, "0")).join("");
}

/* the token of <dir>/web-token; made (mode 0600) when missing */
export function loadToken(dir) {
  const file = `${dir}/web-token`;

  try {
    const t = fs.readFileSync(file, "utf8").trim();

    if(t.length >= 32) return t;
  } catch {}

  const t = randomToken();

  fs.mkdirSync(dir, { recursive: true });
  /* qjsm ignores the mode argument of writeFileSync: a umask makes the file 0600 */
  const old = process.umask(0o077);

  try {
    fs.writeFileSync(file, t + "\n");
  } finally {
    process.umask(old);
  }

  return t;
}

/* reachable without the cookie: the login page, what a browser fetches
 * without credentials, and the code of the chat view, which the userscript
 * frames on other sites where the cookie is not sent; pop.* is the page with
 * the bookmarklet. all data needs the cookie */
const PUBLIC =
  /^\/(login\.html|sw\.js|manifest\.webmanifest|icon[\w.-]*\.(svg|png)|(console|pop)\.html|style\.css|(pop|app|commands|chat-view|quips|image-lines|image-ui)\.js|lib\/(form|form\/index|form\/brief|form\/handoff|form\/agent|form\/review|form\/web|commands\/spec\/fields|commands\/spec\/brief|commands\/spec\/handoff|commands\/spec\/agent|commands\/spec\/review|project\/brief-spec|planner\/agent-options|planner\/review-options|count-arg)\.js)$/;

export const isPublic = path => PUBLIC.test(path);
