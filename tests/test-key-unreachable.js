/* test-key-unreachable.js: keys that cannot connect are said once, together, and again when they recover */
import { reportUnreachable, resetKeys } from '../lib/gateway/key-events.js';
import { eventsText } from '../lib/events.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-key-unreachable: ${what}`);
};
const now = Date.parse('2026-12-13T12:00:00Z');
const bad = id => ({ id, platform: 'google', lastHealthError: 'connect ECONNREFUSED 127.0.0.1:9050', lastHealthyAt: '2026-12-11 10:00:06' });

resetKeys();
reportUnreachable([{ id: 9, platform: 'speka', lastHealthError: 'Speka key validation is temporarily inconclusive', lastHealthyAt: '2026-12-02 03:50:00' }], p => p, now);
check('an inconclusive validation is not unreachable', !/speka/.test(eventsText({ n: 50 })));
reportUnreachable([bad(1), bad(2), { id: 3, platform: 'groq', lastHealthyAt: '2026-12-13 11:59:00' }], p => p, now);
reportUnreachable([bad(1), bad(2)], p => p, now);
let t = eventsText({ n: 10 });
check('said once for the two keys', (t.match(/2 google keys cannot connect/g) ?? []).length === 1);
reportUnreachable([{ id: 1, platform: 'google', lastHealthyAt: '2026-12-13 11:59:00' }, { id: 2, platform: 'google', lastHealthyAt: '2026-12-13 11:59:00' }], p => p, now);
t = eventsText({ n: 10 });
check('recovery said', /google keys connect again/.test(t));

{
  /* a switch from a key with a cooldown to another is said; a plain rotation is not */
  const { reportKeyUse } = await import('../lib/gateway/key-events.js');
  resetKeys();
  const mk = (a, b, cd) => [{ id: 1, platform: 'google', monthlyUsage: { requests: a }, cooldowns: cd }, { id: 2, platform: 'google', monthlyUsage: { requests: b }, cooldowns: [] }];
  reportKeyUse(mk(10, 5, []), p => p, now);
  reportKeyUse(mk(11, 5, []), p => p, now);
  reportKeyUse(mk(11, 6, []), p => p, now);
  check('a rotation without a limit is silent', !/key 1 -> 2/.test(eventsText({ n: 50 })));
  reportKeyUse(mk(11, 6, [{ source: 'rpd', expiresAtMs: now + 3 * 3600e3 }]), p => p, now);
  reportKeyUse(mk(11, 7, [{ source: 'rpd', expiresAtMs: now + 3 * 3600e3 }]), p => p, now);
  reportKeyUse(mk(12, 7, [{ source: 'rpd', expiresAtMs: now + 3 * 3600e3 }]), p => p, now);
  reportKeyUse(mk(12, 8, [{ source: 'rpd', expiresAtMs: now + 3 * 3600e3 }]), p => p, now);
  check('a limit-driven switch is said', /google: key 1 -> 2 \(key 1 rpd limit, back in 3h\)/.test(eventsText({ n: 50 })));
}
