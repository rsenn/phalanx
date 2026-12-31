/**
 * net-pane: the lines of the network pane (/split net), one box per TCP
 * connection of this process with its state, traffic, the request on it and
 * a peek at what flows right now. No box lines: a connection is a rectangle with a background colour by its
 * type (TYPES), separated from the next by half-block characters on the black ground.
 *
 * ```js
 * sockets = ownSockets();
 * annotateRates(sockets);                       // per poll
 * const lines = netPaneLines(width, sockets, net.records);
 * ```
 *
 * Sockets come from lib/project/resources.js (lws.so tcpInfo), requests from lib/tui/net-activity.js;
 * they are paired by the peer port of the request's URL, so connections of
 * other threads (the exploration worker) show without a request.
 */

import { style } from 'terminal/style';
import { fgSgr } from '../ansi.js';
import { meter, panel } from '../look.js';
import { ACCENT, getColor, getPanelMode, panelStyle } from '../palette.js';
import { portOf, wire } from '../wire/wire-log.js';
import { PORT_NAMES } from '../project/resources.js';
import { exitAfterNewnym, exitIp, measure, newExit, proxied, proxySettings, setProxyEnabled, torHost } from '../gateway/proxy-probe.js';

const esc = n => s => `\x1b[${n}m${s}\x1b[0m`;
const dim = esc(2);
const bold = esc(1);
/* a foreground colour from the palette: emits the same 38;2 rgb escape as the old literal `col(rgb, s)` */
const col = (name, s) => style(s, { fg: getColor(name) });

const bytes = n => (n == null ? '-' : n < 1024 ? `${Math.round(n)}B` : n < 1048576 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`);
const secs = ms => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`);
const clip = (s, n) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);
/** a peek at text: one line, newlines as ⏎, the end of it (what flowed last) */
const peek = (s, n) => {
  const t = String(s ?? '').replace(/\s*\n\s*/g, '⏎').trim();
  return t.length > n ? `…${t.slice(-(n - 1))}` : t;
};

/**
 * a line cut to n visible cells: escape sequences are kept and not counted, the cut gets an ellipsis and a reset.
 * A box line that is wider than the box wraps and makes the box grow and shrink from poll to poll.
 */
export function fitLine(line, n) {
  const s = String(line).replace(/[\r\n]+/g, ' ');
  const SGR = /\x1b\[[0-9;]*[A-Za-z]/y;
  if([...s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')].length <= n) return s;

  let out = '';
  let seen = 0;
  for(let i = 0; i < s.length; ) {
    SGR.lastIndex = i;
    const m = SGR.exec(s);
    if(m) {
      out += m[0];
      i += m[0].length;
      continue;
    }

    if(seen >= n - 1) break;
    const ch = String.fromCodePoint(s.codePointAt(i));
    out += ch;
    seen++;
    i += ch.length;
  }

  return `${out}…\x1b[0m`;
}

const prev = new Map();

/** adds sent/received rates (bytes/s) to the sockets, from the last call */
export function annotateRates(sockets, now = Date.now()) {
  const seen = new Set();

  for(const s of sockets) {
    if(s.kind !== 'tcp') continue;
    const key = `${s.local}>${s.peer}`;
    const p = prev.get(key);
    seen.add(key);
    if(p && now > p.t) {
      s.upRate = Math.max(0, ((s.sent - p.sent) * 1000) / (now - p.t));
      s.downRate = Math.max(0, ((s.received - p.received) * 1000) / (now - p.t));
    }
    prev.set(key, { t: now, sent: s.sent, received: s.received });
  }

  for(const k of prev.keys()) if(!seen.has(k)) prev.delete(k);
}

/** "host:port" of a URL, the port implied by the scheme when absent: 'http://127.0.0.1:11434/api/chat' -> '127.0.0.1:11434' */
export const hostOf = url => {
  const m = /^([a-z]+):\/\/(?:[^/@]*@)?(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?/.exec(String(url ?? ''));
  return m ? `${m[2]}:${m[3] ?? (m[1] === 'https' ? '443' : '80')}` : '';
};
const pathOf = url => /^[a-z]+:\/\/[^/]+(\/.*)?$/.exec(String(url ?? ''))?.[1] ?? '/';

/**
 * the hops the gateway tried, from its X-Fallback-Detail (with timings) or X-Fallback-Trail header:
 * "blaze/glm-5.2 key1=rate_limited t=0+62ms msg=...; router9/glm-5.2 key2=upstream_error" -> [{ route, platform, key, outcome, ms }]
 */
export function hopsOf(m) {
  const out = [];
  for(const part of String(m.detail ?? m.trail ?? '').split(/;\s*/)) {
    const h = /^(\S+?)\/(\S+) key(\d+)[=:]\s*(\w+)(?: t=\d+\+(\d+)ms)?/.exec(part);
    if(h) out.push({ platform: h[1], model: h[2], key: +h[3], outcome: h[4], ms: h[5] != null ? +h[5] : null });
    else if(/^\+\d+ more/.test(part)) out.push({ more: part });
  }
  return out;
}

const OUTCOME = { rate_limited: 'WARN', upstream_error: 'ERROR', success: 'OK', ok: 'OK' };

/** at most `max` hop lines: provider/model key N, the outcome in colour, the time; a last line counts the rest */
function hopLines(m, w, max = 2) {
  const hops = hopsOf(m);
  const shown = hops.filter(h => !h.more).slice(0, max);
  const all = hops.filter(h => !h.more).length;
  const rest = all - shown.length + +(/\d+/.exec(hops.find(h => h.more)?.more ?? '')?.[0] ?? 0);
  const out = shown.map(h => `${dim('↳')} ${bold(h.platform)}${dim('/')}${clip(h.model, Math.max(8, w - 30))} ${dim(`key${h.key}`)} ${col(OUTCOME[h.outcome] ?? 'ERROR', h.outcome)}${h.ms != null ? dim(` ${h.ms}ms`) : ''}`);
  if(rest > 0) out.push(dim(`↳ +${rest} more`));
  return out;
}

/* the order a connection was first seen in, by its local address; forgotten with the connection */
const firstSeen = new Map();
let seenCount = 0;

/** the sockets in the order they were first seen (a new one goes last) */
export function stableOrder(sockets) {
  const now = new Set(sockets.map(s => s.local));

  for(const k of firstSeen.keys()) if(!now.has(k)) firstSeen.delete(k);
  for(const s of sockets) if(!firstSeen.has(s.local)) firstSeen.set(s.local, seenCount++);
  return [...sockets].sort((a, b) => firstSeen.get(a.local) - firstSeen.get(b.local));
}

/** elapsed time of a running request in whole seconds ("<1s" under one): it changes once a second, not at every redraw */
const running = ms => (ms < 1000 ? '<1s' : `${Math.floor(ms / 1000)}s`);

/** the lines describing one request inside a box, w cells wide */
function requestLines(r, w, now, waitSecs) {
  const m = r.meta;
  const el = (r.endedAt ?? now) - r.t0;
  const out = [];
  const route = m.routedVia && m.routedVia !== m.requested ? `${m.requested} → ${m.routedVia}` : (m.requested ?? '?');

  if(r.done) {
    const bad = m.error || (m.status && m.status >= 400);
    out.push(`${bad ? col('ERROR', '✗') : col('OK', '✔')} ${m.status ?? ''} ${secs(el)} ${dim(`↓ ${bytes(m.bytesIn)}`)} ${clip(route, w - 20)}`.replace(/\s+/g, ' '));
    if(m.url) out.push(dim(clip(`${hostOf(m.url)}${pathOf(m.url)}`, w)));
    if(m.error) out.push(col('ERROR', clip(m.error, w)));
    if(m.subject) out.push(dim('↑ ') + col('WARN', clip(m.subject, w - 3)));
    out.push(...hopLines(m, w));
    return out;
  }

  /* the first token is due within this (chat-round.js): a local Ollama gets longer, --first-token-secs decides */
  const limit = 1000 * (waitSecs ?? (/\/api\/(chat|generate)\b/.test(m.url ?? '') ? 900 : 90));
  out.push(`${bold(`${r.phase ?? 'waiting'}`)} ${dim(`${r.label}`)} ${clip(route, w - 24)}`);
  out.push(`${limit > 0 ? `${meter(Math.min(1, Math.floor(el / 1000) * 1000 / limit), Math.max(6, Math.min(16, w - 24)))} ` : ''}${running(el)}${m.ttfbMs != null ? dim(` headers ${secs(m.ttfbMs)}`) : ''}${m.chunks ? dim(` ${m.chunks} chunks ${(m.chunks / Math.max(0.001, el / 1000)).toFixed(1)}/s`) : ''}`);
  out.push(...hopLines(m, w, 1));
  if(m.url) out.push(dim(`POST ${clip(`${hostOf(m.url)}${pathOf(m.url)}`, w - 5)}${m.status ? `  → ${m.status}` : ''}`));
  if(m.subject) out.push(dim('↑ ') + col('WARN', clip(m.subject, w - 3)) + (m.bytesOut ? dim(` · ${bytes(m.bytesOut)}`) : ''));
  else if(m.request) out.push(dim('↑ ') + col('WARN', peek(m.request, w - 3)));
  if(m.tailReasoning && !m.tail) out.push(dim('◌ ') + col('NET_DOWN', peek(m.tailReasoning, w - 3)));
  if(m.tail) out.push(dim('↓ ') + col('ARROWS', peek(m.tail, w - 3)));
  return out;
}

/**
 * @param {number} width       cells of the pane
 * @param {object[]} sockets   ownSockets() result, rates annotated
 * @param {object[]} records   NetActivity#records
 */
/** the kinds of connection: name; the colour and the look (fill or border) are the panel type `net.<kind>` of the theme */
export const TYPES = {
  model: 'model',
  sub: 'sub-agent',
  standby: 'standby',
  explore: 'exploration',
  compact: 'compaction',
  cdp: 'CDP',
  http: 'http',
  tcp: 'tcp',
};

/** the type of a connection: what the request on it is for, else what its port says */
export function kindOf(port, label) {
  if(String(port) === '9222') return 'cdp';
  if(/explor/i.test(label ?? '')) return 'explore';
  if(/brief|compact|handoff|handoff-model|each/i.test(label ?? '')) return 'compact';
  if(/sub-agent/i.test(label ?? '')) return 'sub';
  if(/standby/i.test(label ?? '')) return 'standby';
  if(label) return 'model';
  if(['11434', '3001'].includes(String(port))) return 'model';
  return ['80', '443', '8080'].includes(String(port)) ? 'http' : 'tcp';
}

/** the name of a kind in the colour of its card: on its background in fill mode, in its colour in border mode, in the border colour on the background in both */
export const legendChip = k => {
  const hex = getColor(`PANEL.net.${k}`);
  const mode = getPanelMode(`net.${k}`);
  if(mode === 'both') return style(` ${TYPES[k]} `, { fg: hex, bg: getColor(`PANEL.net.${k}.fill`) });
  return mode === 'fill' ? style(` ${TYPES[k]} `, { bg: hex }) : style(` ${TYPES[k]} `, { fg: hex });
};
const strip = s => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

/**
 * a rectangle: a plain terminal/widgets panel on the background of the type, the first line its bold title, one
 * blank row above and below; the lines are cut and padded to the width so every card is as wide as the pane.
 * `background` ('#rrggbb') replaces the fill of the type: the strength shade of the card's model
 */
export function block(kind, lines, width, background) {
  const inner = width - 2;
  const [title, ...rest] = lines.map(l => {
    const t = fitLine(l, inner);
    return t + ' '.repeat(Math.max(0, inner - [...strip(t)].length));
  });

  return panel(title, rest.join('\n'), width + 1, background ? { ...panelStyle(`net.${kind}`), background } : { type: `net.${kind}` }).split('\n');
}

/**
 * the cards one under the other; two neighbours of one kind in fill mode have the same background and would run together,
 * so a black line on their background goes between them
 *
 * @param {{kind: string, lines: string[], background?: string}[]} cards
 * @returns {string[]}
 */
export function stackBlocks(cards) {
  const out = [];

  cards.forEach((c, i) => {
    if(i && cards[i - 1].kind === c.kind && cards[i - 1].background === c.background && (c.background || getPanelMode(`net.${c.kind}`) === 'fill')) out.push(style('─'.repeat([...strip(c.lines[0] ?? '')].length), { fg: '#000000', bg: c.background ?? getColor(`PANEL.net.${c.kind}`) }));
    out.push(...c.lines);
  });

  return out;
}

/** how a connection leaves: through the SOCKS proxy, direct, or either (a gateway that proxies some platforms): the chip */
const ROUTES = { socks: [' SOCKS ', '#7c3aed', '#ffffff'], direct: [' DIRECT ', '#16a34a', '#04130a'], mixed: [' SOCKS/DIRECT ', '#d97706', '#1a1100'] };
export const routeBadge = route => (ROUTES[route] ? style(ROUTES[route][0], { fg: ROUTES[route][2], bg: ROUTES[route][1], bold: true }) : '');

/**
 * the cards of the pane as data, for the web console: the pairing, kind and route the TUI draws
 *
 * ```js
 * netCards(sockets, net.records, Date.now(), netRoute)
 * // [{ kind: 'compact', route: 'direct', name: 'ollama', state: 'ESTAB', local, peer, sent, received, upRate, downRate, rtt,
 * //    requests: [{ label, phase, done, host: '127.0.0.1:11434', ... }] }]
 * ```
 */
export function netCards(sockets, records, now = Date.now(), route = () => null) {
  const tcp = sockets.filter(s => s.kind === 'tcp');
  const used = new Set();
  const cards = [];
  const wire = r => ({ label: r.label, phase: r.phase, done: r.done, t0: r.t0, endedAt: r.endedAt, model: r.meta.routedVia && r.meta.routedVia !== r.meta.requested ? `${r.meta.requested} → ${r.meta.routedVia}` : r.meta.requested, url: r.meta.url, host: hostOf(r.meta.url), status: r.meta.status, error: r.meta.error, subject: r.meta.subject, bytesIn: r.meta.bytesIn, bytesOut: r.meta.bytesOut, chunks: r.meta.chunks, ttfbMs: r.meta.ttfbMs, tail: r.meta.tail?.slice(-120) });

  for(const s of stableOrder(tcp)) {
    const port = /:(\d+)$/.exec(s.peer)?.[1];
    const mine = records.filter(r => !used.has(r) && portOf(r.meta.url) === port);
    const rs = mine.filter(r => !r.done).concat(mine.filter(r => r.done).slice(-1));
    for(const r of rs) used.add(r);
    const main = rs.find(r => !r.done) ?? rs[0];
    cards.push({ kind: kindOf(port, main?.label), route: route(s, main), name: PORT_NAMES[port] ?? '', state: s.state, local: s.local, peer: s.peer, sent: s.sent, received: s.received, upRate: s.upRate, downRate: s.downRate, rtt: s.rtt, requests: rs.map(wire) });
  }

  for(const r of records.filter(r => !used.has(r) && (!r.done || now - r.endedAt < 60000))) {
    const port = portOf(r.meta.url);
    cards.push({ kind: kindOf(port, r.label), route: route(null, r), name: PORT_NAMES[port] ?? (hostOf(r.meta.url) || `:${port}`), requests: [wire(r)] });
  }

  return cards;
}

/* the card picked with Alt-Up/Down (null: none), and the rows of each card
 * in the lines last built: [{ key, from, to }], `to` exclusive */
export const selection = { key: null };
let cardRows = [];

/* `line` of a card with a heavy frame cell at both ends; the top and bottom
 * row (`ends`: the two corners) become a frame line. same width, same
 * background. */
function frameLine(line, width, ends) {
  const mark = ch => `\x1b[1m${fgSgr(ACCENT)}${ch}\x1b[22;39m`;
  let at = 0;

  return line.replace(/\x1b\[[0-9;]*[A-Za-z]|[\s\S]/gu, t => {
    if(t.length > 1 && t.startsWith('\x1b')) return t;

    const i = at++;
    if(i === 0 || i === width - 1) return mark(ends ? ends[i ? 1 : 0] : '┃');
    return ends && (t === ' ' || t === '─') ? mark('━') : t;
  });
}

const frame = (lines, width) => lines.map((l, i) => frameLine(l, width, i === 0 ? '┏┓' : i === lines.length - 1 ? '┗┛' : null));

/**
 * selectCard: picks the card above (-1) or below (+1) the picked one
 *
 * ```js
 * off = selectCard(1, tui.paneOff, height); // scroll position that shows it
 * ```
 *
 *   number  step    -1 or 1; with no card picked, one that is on screen
 *   number  off     first pane line on screen
 *   number  height  lines on screen
 *
 *   returns  `off`, moved only as far as the picked card needs to be seen
 *            whole (a taller one: its top). Up from the first card picks
 *            none and returns 0.
 */
export function selectCard(step, off, height) {
  if(!cardRows.length) return Math.max(0, off + step);

  let i = cardRows.findIndex(c => c.key === selection.key);

  if(i >= 0) i = Math.min(cardRows.length - 1, i + step);
  else {
    i = step > 0 ? cardRows.findIndex(c => c.from >= off) : cardRows.findLastIndex(c => c.to <= off + height);
    if(i < 0) i = step > 0 ? cardRows.length - 1 : 0;
  }

  if(i < 0) {
    selection.key = null;
    return 0;
  }

  const { key, from, to } = cardRows[i];
  selection.key = key;

  if(from < off) return from;
  return to > off + height ? Math.min(from, to - height) : off;
}

/* the connection pinned with Alt-Enter (key null: none), its card as last
 * built, the scroll position to come back to, and the dump's first column */
export const pin = { key: null, card: null, port: null, off: 0, x: 0 };

/**
 * pinCard: Alt-Enter in the net pane; pins the picked card with its raw
 * traffic under it, or lets the pinned one go.
 *
 * ```js
 * pinCard(tui); // false: nothing picked, the key is not ours
 * ```
 */
export function pinCard(tui) {
  if(pin.key === null) {
    if(selection.key === null) return false;
    Object.assign(pin, { key: selection.key, card: null, port: null, off: tui.paneOff, x: 0 });
    tui.paneOff = Number.MAX_SAFE_INTEGER; /* the newest traffic */
  } else {
    tui.paneOff = pin.off;
    pin.key = null;
  }
  tui.drawPane();
  return true;
}

/* a left click on `row` of the screen, in the net pane: a click on a card
 * pins it, a click on the pinned card lets it go, as Alt-Enter does; false:
 * no card there */
export function clickCard(tui, row) {
  /* the pinned card stays put under the header row, however far the traffic
     is scrolled */
  if(pin.key !== null) return row >= 2 && row < 2 + (pin.card?.length ?? 0) && pinCard(tui);

  const line = tui.paneOff + row - 1;
  const hit = cardRows.find(c => line >= c.from && line < c.to);

  if(!hit) return false;
  selection.key = hit.key;
  return pinCard(tui);
}

/** Alt-Up/Down in the net pane: picks a card and scrolls it into view */
export function stepCard(tui, step) {
  if(pin.key !== null) return void tui.scrollPane(step);

  const off = selectCard(step, tui.paneOff, tui.top - 1);

  if(!tui.scrollPane(off - tui.paneOff)) tui.drawPane();
}

/* Alt-←/→: the traffic under the pinned card `step` columns further right
 * (negative: left); false: nothing is pinned */
export function scrollDump(tui, step) {
  if(pin.key === null) return false;
  pin.x = Math.max(0, pin.x + step);
  tui.drawPane(); /* the build stops it at the end of the longest line */
  return true;
}

/* the pinned card alone, then its traffic. `head` rows stay at the top when
 * the pane scrolls, `follow` keeps a pane at its end there */
function pinnedLines(blocks, W) {
  const b = blocks.find(b => b.key === pin.key);
  if(b) Object.assign(pin, { card: b.lines, port: b.port });

  const total = wire.trafficWidth(pin.port);
  pin.x = Math.min(pin.x, Math.max(0, total - W));
  pin.bar = null;

  if(total > W) {
    const size = Math.max(1, Math.round((W * W) / total));
    pin.bar = { width: W, total, size, from: Math.round(((W - size) * pin.x) / (total - W)) };
  }

  /* the rule says how far the dump is scrolled sideways */
  const at = pin.x ? `─ ← ${pin.x} ` : '';
  const top = [`${bold(col('ACCENT', 'network'))} ${dim(`pinned${b ? '' : ', gone'} · click or Alt-Enter goes back`)}`, ...(pin.card ?? []), dim(at + '─'.repeat(W - at.length))];
  const rows = wire.traffic(pin.port, W, pin.x);
  const out = [...top, ...(rows.length ? rows : [dim('(no traffic recorded for this connection)')])];

  /* too wide: a scrollbar stays under the traffic */
  const bar = pin.bar;
  const foot = bar ? [dim('─'.repeat(bar.from)) + '━'.repeat(bar.size) + dim('─'.repeat(W - bar.from - bar.size))] : [];

  return Object.assign(out, { head: top.length, follow: true, foot });
}

/**
 * @param {number} width       cells of the pane
 * @param {object[]} sockets   ownSockets() result, rates annotated
 * @param {object[]} records   NetActivity#records
 * @param {(socket: object|null, record: object|undefined) => 'socks'|'direct'|'mixed'|null} [route]  how a connection leaves, shown as a chip before its title
 * @param {number} [waitSecs]  the first-token limit of a request
 * @param {(requested: string, routedVia?: string) => string|null} [shade]  the background of a card by its model
 */
export function netPaneLines(width, sockets, records, now = Date.now(), route = () => null, waitSecs, shade = () => null) {
  const W = Math.max(24, width - 1); /* a rectangle */
  const w = W - 2; /* inside it */
  const tcp = sockets.filter(s => s.kind === 'tcp');
  const live = records.filter(r => !r.done);
  const recent = records.filter(r => r.done && now - r.endedAt < 60000).reverse();
  const used = new Set();
  const out = [`${bold(col('ACCENT', 'network'))} ${dim(`${tcp.length} connections, ${live.length} requests active`)}`];
  const blocks = [];
  const seen = new Set();
  const routes = new Set();

  const add = (key, kind, lines, r, port) => {
    const background = (r && shade(r.meta.requested, r.meta.routedVia)) ?? undefined;
    seen.add(kind);
    const card = block(kind, lines, W, background);
    blocks.push({ key, kind, background, port, lines: key === selection.key ? frame(card, W) : card });
  };

  /* a connection keeps its place for as long as it lives: cards that jump on every poll make the pane nervous */
  const withReq = s => records.filter(r => !used.has(r) && portOf(r.meta.url) === /:(\d+)$/.exec(s.peer)?.[1]);
  const ordered = stableOrder(tcp);

  for(const s of ordered) {
    const port = /:(\d+)$/.exec(s.peer)?.[1];
    const name = PORT_NAMES[port] ?? '';
    const rs = withReq(s).filter(r => !r.done).concat(withReq(s).filter(r => r.done).slice(-1));
    for(const r of rs) used.add(r);
    const kind = kindOf(port, (rs.find(r => !r.done) ?? rs[0])?.label);

    const how = route(s, rs.find(r => !r.done) ?? rs[0]);
    const chip = routeBadge(how);
    if(chip) routes.add(how);

    add(s.local, kind, [
      `${chip ? `${chip} ` : ''}${bold(`${TYPES[kind]}${name && name !== TYPES[kind] ? ` · ${name}` : ''}${rs.some(r => !r.done) ? ' ●' : ''}`)} ${dim(s.state)}`,
      dim(`${s.local} → ${s.peer}`),
      `${col('ARROWS', `↑ ${bytes(s.sent)}`)}${s.upRate ? dim(` ${bytes(s.upRate)}/s`) : ''}  ${col('NET_DOWN', `↓ ${bytes(s.received)}`)}${s.downRate ? dim(` ${bytes(s.downRate)}/s`) : ''}${s.rtt != null ? dim(`  rtt ${s.rtt}ms`) : ''}`,
      ...rs.flatMap(r => [dim('─'.repeat(w)), ...requestLines(r, w, now, waitSecs)]),
    ], rs.find(r => !r.done) ?? rs[0], port);
  }

  /* requests whose connection is gone or not listed: still worth a rectangle */
  for(const r of [...live, ...recent].filter(r => !used.has(r))) {
    const port = portOf(r.meta.url);
    const kind = kindOf(port, r.label);
    const how = route(null, r);
    const chip = routeBadge(how);
    if(chip) routes.add(how);
    add(`${r.label}@${r.t0}`, kind, [`${chip ? `${chip} ` : ''}${bold(`${TYPES[kind]} · ${PORT_NAMES[port] ?? (hostOf(r.meta.url) || `:${port}`)} · ${r.label}${r.done ? '' : ' ●'}`)}`, ...requestLines(r, w, now, waitSecs)], r, port);
  }

  if(pin.key !== null) return pinnedLines(blocks, W);

  if(!blocks.length) out.push('', dim('(no connection open, no request yet)'));
  else out.push([...seen].map(k => legendChip(k)).join(' '), ...(routes.size ? [[...routes].map(routeBadge).join(' ')] : []));
  const stacked = stackBlocks(blocks);
  let at = 0;

  cardRows = blocks.map(({ key, lines }) => {
    const from = stacked.indexOf(lines[0], at);
    at = from + lines.length;
    return { key, from: out.length + from, to: out.length + at };
  });

  return [...out, ...stacked];
}

