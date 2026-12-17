/* test-brief-retry.js: a failed condenser call is retried, and a finished call is not asked again */
import { getenv, setenv } from 'std';
import { mkdir } from 'quickjs:os';
import { condense } from '../lib/project/project-brief.js';

const base = `${getenv('TMPDIR') || '/tmp'}/test-brief-retry-${Date.now()}`;
mkdir(base, 0o755);
mkdir(`${base}/cfg`, 0o755);
mkdir(`${base}/cfg/phalanx`, 0o755);
setenv('XDG_CONFIG_HOME', `${base}/cfg`);

const ok = (c, what) => {
  if(!c) throw new Error(`test-brief-retry: ${what}`);
};

let calls = 0, fail = 1;
const client = { model: 'fake', async chatStream() { calls++; if(fail-- > 0) throw new Error('Ollama: stream stalled - no data for 180s, aborting'); return { content: 'short' }; } };
const notes = [];
const text = 'x'.repeat(500);

const a = await condense(client, text, 100, 'file a', n => notes.push(n));
ok(a === 'short', `result ${a}`);
ok(calls === 2 && notes.length === 1 && /retry 2\/3/.test(notes[0]), `retried once: ${calls} ${notes}`);

const kept = [];
const b = await condense(client, text, 100, 'file a', n => kept.push(n));
ok(kept.length === 1 && /kept from an earlier run/.test(kept[0]), `says it resumed: ${kept}`);
ok(b === 'short' && calls === 2, `finished call is taken from the memo: ${calls}`);

fail = 5;
let err = null;
try { await condense(client, 'y'.repeat(500), 100, 'file b', () => {}); } catch(e) { err = e; }
ok(err && /finished steps are kept/.test(err.message) && calls === 5, `gives up after 3 tries: ${calls}`);
console.log('test-brief-retry: ok');
