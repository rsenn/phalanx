/* test-attach-command.js: the capability filter of /model list, and /attach putting a label in the line */
import './own-cache.js';
import { writeFileSync, rmSync } from 'fs';
import { parseSelector } from '../lib/gateway/selector.js';
import { runtime } from '../lib/session/runtime.js';
import { AttachStore } from '../lib/attach/attachments.js';
import { cmdAttach } from '../lib/commands/view.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-attach-command: ${what} ${JSON.stringify(got) ?? ''}`);
};

const f = parseSelector('qwen* +img +aud');
check('tags and name', f.models.join() === 'qwen*' && f.need.join() === 'img,aud', f);
check('a name alone', parseSelector('qwen3').models.join() === 'qwen3' && !parseSelector('').need.length);
check('unknown tag', /\+nope: not a capability/.test(parseSelector('+nope').error));

const png = `${import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '')}../.scratch-attach-${Date.now()}.png`;
writeFileSync(png, 'not really a png');
const store = new AttachStore();
let prefill = null;
runtime.opts = { root: '.' };
runtime.repl = { setPrefill: t => (prefill = t) };
runtime.keep = a => (a.error ? null : store.add(a));

await cmdAttach(`/attach ${png}`);
check('the label goes into the line', prefill === '[Image #1] ', prefill);
check('and the file is kept for it', store.take(prefill)[0]?.mime === 'image/png');
prefill = null;
await cmdAttach('/attach no-such.png');
await cmdAttach('/attach README.md');
check('a missing or unknown file leaves the line alone', prefill === null && store.size === 0, prefill);
rmSync(png);

console.log('test-attach-command: ok');
