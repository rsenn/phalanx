/* test-metadata-timeout.js: a question at start (Ollama /api/show, a gateway's GET /usage) to a server that accepts the
   connection and never answers gives up after metadataTimeoutMs, not after the chat timeout (15 min). */
import { exit, setenv, open, loadFile } from 'std';
import * as os from 'quickjs:os';
import { OllamaClient } from '../lib/clients/ollama-client.js';
import { OpenAIClient } from '../lib/clients/openai-client.js';

const check = (what, ok) => {
  if(!ok) {
    cleanup();
    console.log(`test-metadata-timeout: ${what}`);
    exit(1);
  }
};

const tmp = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-hold-${Date.now()}.py`;
const portFile = `${tmp}.port`;
const f = open(tmp, 'w');
f.puts(`import socket
s = socket.socket()
s.bind(('127.0.0.1', 0))
s.listen(5)
open('${portFile}', 'w').write(str(s.getsockname()[1]))
held = []
while True:
    held.append(s.accept()[0])
`);
f.close();

const pid = os.exec(['python3', tmp], { block: false });
function cleanup() {
  os.kill(pid, os.SIGTERM);
  os.remove(tmp);
  os.remove(portFile);
}

let port = 0;
for(let i = 0; i < 300 && !port; i++) {
  port = +(loadFile(portFile) ?? 0);
  if(!port) os.sleep(50);
}
check('the holding server did not start within 15 s', port > 0);

const BOUND = 700;
const timed = async fn => {
  const t0 = Date.now();
  const r = await Promise.race([fn().then(v => ({ v }), e => ({ e })), new Promise(res => os.setTimeout(() => res({ late: true }), 8000))]);
  return { ...r, ms: Date.now() - t0 };
};

/* Ollama: canThink() is false and not cached, within the bound */
const o = new OllamaClient({ host: '127.0.0.1', port, model: 'x' });
o.metadataTimeoutMs = BOUND;
let r = await timed(() => o.canThink());
check(`canThink answers within the bound (${r.ms} ms, ${JSON.stringify(r)})`, !r.late && r.v === false && r.ms >= BOUND - 100 && r.ms < 3000);
r = await timed(() => o.canThink());
check(`a timed-out lookup is asked again, not remembered (${r.ms} ms)`, r.ms >= BOUND - 100);

/* gateway endpoint: getJSON rejects with timedOut within the bound */
setenv('OPENAI_API_URL', `http://127.0.0.1:${port}/v1`);
setenv('OPENAI_API_KEY', 'k');
const c = new OpenAIClient({ model: 'm' });
c.metadataTimeoutMs = BOUND;
r = await timed(() => c.getJSON('/usage'));
check(`getJSON rejects with timedOut within the bound (${r.ms} ms, ${JSON.stringify(r.e?.message)})`, r.e?.timedOut === true && r.ms < 3000);

cleanup();
console.log('test-metadata-timeout: ok');
exit(0);
