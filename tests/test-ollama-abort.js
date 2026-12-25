/* test-ollama-abort: abort() ends a request that has no answer yet with 'interrupted', not as a dropped
   connection, which failover would retry */
import { exit, open, loadFile } from 'std';
import * as os from 'quickjs:os';
import { OllamaClient } from '../lib/clients/ollama-client.js';

const tmp = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-abort-${Date.now()}.py`;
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
const cleanup = () => {
  os.kill(pid, os.SIGTERM);
  os.remove(tmp);
  os.remove(portFile);
};
const check = (what, ok) => {
  if(!ok) {
    cleanup();
    console.log(`test-ollama-abort: ${what}`);
    exit(1);
  }
};

let port = 0;
for(let i = 0; i < 300 && !port; i++) {
  port = +(loadFile(portFile) ?? 0);
  if(!port) os.sleep(50);
}
check('the holding server did not start within 15 s', port > 0);

for(const stream of [false, true]) {
  const client = new OllamaClient({ host: '127.0.0.1', port, model: 'x', think: false });
  const messages = [{ role: 'user', content: 'hi' }];
  const sent = (stream ? client.chatStream(messages, {}, () => {}) : client.chat(messages)).then(
    () => 'answered',
    e => e.message,
  );

  await new Promise(res => os.setTimeout(res, 500));
  check(`${stream ? 'stream' : 'chat'}: a request is pending`, client.abort() === true);
  const got = await Promise.race([sent, new Promise(res => os.setTimeout(() => res('still pending'), 5000))]);
  check(`${stream ? 'stream' : 'chat'}: ends as interrupted (${got})`, got === 'interrupted');
}

cleanup();
console.log('test-ollama-abort: ok');
exit(0);
