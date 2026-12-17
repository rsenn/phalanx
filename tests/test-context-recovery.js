/* test-context-recovery.js: when the native lws context reports "has been destroyed" (not by destroy()), OpenAIClient makes
   a new one and connects again, so a retry after a dropped reply works; after its own destroy() it does not. The native
   symptom is simulated by a clientConnect that throws it once. */
import { exit, setenv, open, loadFile } from 'std';
import * as os from 'quickjs:os';
import { LWSContext } from 'lws';
import { OpenAIClient } from '../lib/clients/openai-client.js';

let pid;
const tmp = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-ctx-${Date.now()}.py`;
const portFile = `${tmp}.port`;
const cleanup = () => {
  if(pid) os.kill(pid, os.SIGTERM);
  os.remove(tmp);
  os.remove(portFile);
};
const check = (what, ok) => {
  if(!ok) {
    cleanup();
    console.log(`test-context-recovery: ${what}`);
    exit(1);
  }
};

const f = open(tmp, 'w');
f.puts(`import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers.get('content-length', 0)))
        self.send_response(200); self.send_header('content-type', 'text/event-stream'); self.end_headers()
        self.wfile.write(b'data: {"choices":[{"delta":{"content":"hello"}}]}\\n\\ndata: [DONE]\\n\\n')
    def log_message(self, *a): pass
srv = http.server.HTTPServer(('127.0.0.1', 0), H)
open('${portFile}', 'w').write(str(srv.server_address[1]))
srv.serve_forever()
`);
f.close();
pid = os.exec(['python3', tmp], { block: false });

let port = 0;
for(let i = 0; i < 300 && !port; i++) {
  port = +(loadFile(portFile) ?? 0);
  if(!port) os.sleep(50);
}
check('the SSE server did not start within 15 s', port > 0);

setenv('OPENAI_API_URL', `http://127.0.0.1:${port}/v1`);
setenv('OPENAI_API_KEY', 'k');
const ask = c => Promise.race([c.chatStream([{ role: 'user', content: 'hi' }], {}, () => {}), new Promise((_, rej) => os.setTimeout(() => rej(new Error('timeout')), 8000))]);

const real = LWSContext.prototype.clientConnect;
check('clientConnect is on the prototype (the simulation needs it)', typeof real === 'function');
let thrown = 0;
LWSContext.prototype.clientConnect = function(...a) {
  if(thrown++ === 0) throw new Error('LWSContext internal lws_context has been destroyed');
  return real.apply(this, a);
};

try {
  const c = new OpenAIClient({ model: 'm' });
  let r;
  try {
    r = await ask(c);
  } catch(e) {
    r = { error: e.message };
  }
  check(`the request goes through on a new context (${JSON.stringify(r)})`, r.content === 'hello');
  check('the symptom was really hit once', thrown >= 2);

  /* our own destroy() is final: no new context behind the caller's back */
  const d = new OpenAIClient({ model: 'm' });
  d.destroy();
  let failed = false;
  try {
    await ask(d);
  } catch(e) {
    failed = true;
  }
  check('a destroy()ed client does not come back', failed);
} finally {
  LWSContext.prototype.clientConnect = real;
}

cleanup();
console.log('test-context-recovery: ok');
exit(0);
