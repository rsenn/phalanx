/**
 * resources: the sockets this process owns, with the traffic over them,
 * and its memory and descriptors, for the status pane (/split status).
 *
 * ```js
 * const socks = ownSockets();
 * // [{ kind: 'tcp', state: 'ESTAB', local: '127.0.0.1:45678', peer: '127.0.0.1:3001', sent: 14200, received: 12100, rtt: 0.2, lws: { id: 3, protocol: 'http', buffered: 0 } }, ...]
 * processInfo();   // { rssKB: 45000, fds: 12 }
 * ```
 *
 * Connections come from LWSContext.sockets() (lws.so; the harness holds no
 * reference to the contexts its clients create). The counters are the
 * portable ones of node:net (`bytesRead`, `bytesWritten`, `writableLength`:
 * what write() accepted, not what the kernel sent); `tcpInfo` (Linux only,
 * kernel state, rtt and bytes) is an extra: it fills in what the portable
 * ones lack and adds state and rtt. Sockets with neither, or without a
 * peer (UDP, UNIX, a listener), are left out. An idle lws context holds
 * just a netlink socket, which has neither.
 */
import { open } from 'std';
import { LWSContext } from 'lws.so';
import { readdir } from 'quickjs:os';

/** what a peer port usually is here */
export const PORT_NAMES = { 3001: 'gateway', 9222: 'browser CDP', 9050: 'socks proxy', 9051: 'proxy control', 11434: 'ollama', 443: 'https', 80: 'http' };

/** ms until the next poll of a split pane: 1 s with a request in flight (live traffic), else 3 s */
export const pollDelay = activeRequests => (activeRequests ? 1000 : 3000);

/** "host:port" of an LWSSockAddr46, unbracketed, v4-mapped IPv6 as plain IPv4 */
const addrKey = ({ host, port }) => `${String(host).replace(/^\[|\]$/g, '').replace(/^::ffff:/i, '')}:${port}`;

/**
 * the pane entry of one socket, null when it has no counters or no peer
 *
 * ```js
 * toEntry({ id: 3, protocol: 'http', local: { host: '::ffff:10.0.0.2', port: 5 }, peer: { host: '1.2.3.4', port: 443 },
 *           bytesWritten: 9, bytesRead: 7, writableLength: 0 })
 * // { kind: 'tcp', state: 'open', local: '10.0.0.2:5', peer: '1.2.3.4:443', sent: 9, received: 7, rtt: undefined, lws: { id: 3, protocol: 'http', buffered: 0 } }
 * // with `tcpInfo: { state: 'ESTAB', rtt: 1.5 }` too: state 'ESTAB', rtt 1.5
 * ```
 */
export function toEntry(s) {
  const i = s.tcpInfo;
  const portable = s.bytesRead !== undefined || s.bytesWritten !== undefined;

  if((!i && !portable) || !s.local || !s.peer) return null;

  return {
    kind: 'tcp',
    state: i?.state ?? 'open',
    local: addrKey(s.local),
    peer: addrKey(s.peer),
    sent: s.bytesWritten ?? i?.bytesSent ?? 0,
    received: s.bytesRead ?? i?.bytesReceived ?? 0,
    rtt: i?.rtt,
    lws: { id: s.id, protocol: s.protocol, buffered: s.writableLength ?? i?.bufferedAmount ?? s.bufferedAmount },
  };
}

/**
 * the wire form of the sockets for the web console's network pane
 *
 * ```js
 * netState(ownSockets())
 * // [{ id: 3, protocol: 'http', state: 'ESTAB', local: '10.0.0.2:5', peer: '1.2.3.4:443', bytesSent: 9, bytesReceived: 7, rtt: 1.5, bufferedAmount: 0 }]
 * ```
 */
export const netState = sockets => sockets.map(s => ({ id: s.lws?.id, protocol: s.lws?.protocol, state: s.state, local: s.local, peer: s.peer, bytesSent: s.sent, bytesReceived: s.received, rtt: s.rtt, bufferedAmount: s.lws?.buffered ?? 0 }));

/** the TCP sockets of this process's lws contexts with their traffic (empty if lws.so lacks LWSContext.sockets) */
export function ownSockets() {
  if(typeof LWSContext.sockets !== 'function') return [];

  return LWSContext.sockets().map(toEntry).filter(Boolean);
}

/** resident memory and open descriptors of this process */
export function processInfo() {
  let rssKB;

  try {
    const f = open('/proc/self/status', 'r'); // loadFile() reads /proc files as empty
    rssKB = +(/VmRSS:\s+(\d+)/.exec(f.readAsString())?.[1] ?? NaN);
    f.close();
  } catch(e) {}

  const [fds] = readdir('/proc/self/fd');
  return { rssKB, fds: fds ? fds.filter(n => n !== '.' && n !== '..').length : undefined };
}
