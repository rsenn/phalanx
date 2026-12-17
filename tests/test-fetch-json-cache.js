/* test-fetch-json-cache.js: a big gateway table that did not change is not parsed again (same object back); one that
   changed, and any other path, is parsed. Needs python3. */
import { exit, setenv, open, loadFile } from 'std';
import * as os from 'quickjs:os';
import { OpenAIClient } from '../lib/clients/openai-client.js';

let pid;
const tmp = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-fjc-${Date.now()}.py`;
const portFile = `${tmp}.port`;
const cleanup = () => {
  if(pid) os.kill(pid, os.SIGTERM);
  os.remove(tmp);
  os.remove(portFile);
};
const check = (what, ok) => {
  if(!ok) {
    cleanup();
    console.log(`test-fetch-json-cache: ${what}`);
    exit(1);
  }
};

const f = open(tmp, 'w');
f.puts(`import http.server
n = {'v': 0}

class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/api/models/bump':
            n['v'] += 1
        body = ('{"n": %d}' % (n['v'] if self.path != '/api/other' else 0)).encode()
        self.send_response(200)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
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
check('the server did not start within 15 s', port > 0);

try {
  setenv('OPENAI_API_URL', `http://127.0.0.1:${port}/v1`);
  setenv('OPENAI_API_KEY', 'k');
  const c = new OpenAIClient({ model: 'm' });
  const base = `http://127.0.0.1:${port}`;

  const a = await c.fetchJSON(`${base}/api/models`);
  const b = await c.fetchJSON(`${base}/api/models`);
  check('same text: same object back', a === b);

  const x = await c.fetchJSON(`${base}/api/other`);
  const y = await c.fetchJSON(`${base}/api/other`);
  check('other paths are parsed every time', x !== y && x.n === 0);

  await c.fetchJSON(`${base}/api/models/bump`);
  const d = await c.fetchJSON(`${base}/api/models`);
  check('a changed table is read again', d !== a && d.n === 1);
  console.log('test-fetch-json-cache: ok');
  cleanup();
  exit(0);
} finally {
  cleanup();
}
