/* test-openai-stream.js: chatStream reads an SSE answer from a local server (python3) and returns its text; an abort of
   the open stream wakes the read (live.dead). Needs python3. */
import { exit, setenv, open, loadFile } from 'std';
import * as os from 'quickjs:os';
import { OpenAIClient } from '../lib/clients/openai-client.js';
import { Failover } from '../lib/failover/failover.js';
import { executeTool } from '../lib/agent/tool-requests.js';

/* a failing check exits at once, so the server and its files are removed here, not only in the finally below */
let pid;
const tmp = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-sse-${Date.now()}.py`;
const portFile = `${tmp}.port`;
const cleanup = () => {
  if(pid) os.kill(pid, os.SIGTERM);
  os.remove(tmp);
  os.remove(portFile);
};
const check = (what, ok) => {
  if(!ok) {
    cleanup();
    console.log(`test-openai-stream: ${what}`);
    exit(1);
  }
};

const f = open(tmp, 'w');
f.puts(`import http.server
import json
import time

class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        content_length = int(self.headers.get('content-length', 0))
        body = self.rfile.read(content_length)
        req = json.loads(body) if body else {}
        model = req.get('model', '')

        self.send_response(200)
        self.send_header('content-type', 'text/event-stream')
        self.end_headers()

        # silent: headers, then no token
        if model == 'silent':
            self.wfile.flush()
            time.sleep(2)
            return

        # error-frame: returns an error frame then [DONE]
        if model == 'error-frame':
            self.wfile.write(b'data: {"error":{"message":"Provider error (x/y): stream interrupted","type":"stream_error"}}\\n\\n')
            self.wfile.write(b'data: [DONE]\\n\\n')
            return

        # empty: only [DONE], no content
        if model == 'empty':
            self.wfile.write(b'data: [DONE]\\n\\n')
            return

        # empty-with-finish: empty delta with finish_reason=stop, then [DONE]
        if model == 'empty-with-finish':
            self.wfile.write(b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\\n\\n')
            self.wfile.write(b'data: [DONE]\\n\\n')
            return

        # cut-tool: the arguments stop in the middle of the JSON
        if model == 'cut-tool':
            self.wfile.write(b'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"a","function":{"name":"ping","arguments":"{\\\\"value\\\\":"}}]},"finish_reason":"length"}]}\\n\\n')
            self.wfile.write(b'data: [DONE]\\n\\n')
            return

        # default: split UTF-8 test
        for t in ('he', 'llo'):
            self.wfile.write(('data: {"choices":[{"delta":{"content":"%s"}}]}\\n\\n' % t).encode())
        # Test split multi-byte UTF-8 character (€: e2 82 ac) across chunk boundaries
        self.wfile.write(b'data: {"choices":[{"delta":{"content":"split\\xe2')
        self.wfile.write(b'\\x82\\xac"}}]}\\n\\n')
        self.wfile.write(b'data: [DONE]\\n\\n')

    def log_message(self, *a): pass

srv = http.server.HTTPServer(('127.0.0.1', 0), H)
open('${portFile}', 'w').write(str(srv.server_address[1]))
srv.serve_forever()
`);
f.close();

pid = os.exec(['python3', tmp], { block: false });

/* the server takes its own free port and writes it once it listens: no fixed sleep (a loaded machine starts python slowly), no port that an earlier run still holds */
let port = 0;
for(let i = 0; i < 300 && !port; i++) {
  port = +(loadFile(portFile) ?? 0);
  if(!port) os.sleep(50);
}
check('the SSE server did not start within 15 s', port > 0);

try {
  setenv('OPENAI_API_URL', `http://127.0.0.1:${port}/v1`);
  setenv('OPENAI_API_KEY', 'k');

  // case: error-frame
  {
    const c = new OpenAIClient({ model: 'error-frame' });
    try {
      await c.chatStream([{ role: 'user', content: 'hi' }], {}, () => {});
      check('error-frame: chatStream should reject', false);
    } catch(e) {
      check('error-frame: e.name === OpenAIError', e.name === 'OpenAIError');
      check('error-frame: message includes stream interrupted', e.message.includes('stream interrupted'));
      check('error-frame: e.type === stream_error', e.type === 'stream_error');
      check('error-frame: Failover.applies(e) === true', Failover.applies(e) === true);
    }
  }

  // case: empty (no content, no finish_reason)
  {
    const c = new OpenAIClient({ model: 'empty' });
    try {
      await c.chatStream([{ role: 'user', content: 'hi' }], {}, () => {});
      check('empty: chatStream should reject', false);
    } catch(e) {
      check('empty: e.name === OpenAIError', e.name === 'OpenAIError');
      check('empty: message contains no content and no finish_reason', e.message.includes('no content and no finish_reason'));
    }
  }

  // case: empty-with-finish (empty delta with finish_reason=stop)
  {
    const c = new OpenAIClient({ model: 'empty-with-finish' });
    const r = await c.chatStream([{ role: 'user', content: 'hi' }], {}, () => {});
    check('empty-with-finish: resolves', r.content === '');
    check('empty-with-finish: meta.finish === stop', r.meta?.finish === 'stop');
  }

  // case: cut off tool arguments - a failed call, not a lost reply
  {
    const c = new OpenAIClient({ model: 'cut-tool' });
    const r = await c.chatStream([{ role: 'user', content: 'hi' }], {}, () => {});
    const call = r.toolCalls?.[0];
    check('cut-tool: the reply arrives with the call', call?.name === 'ping' && call.args.__unparsed === '{"value":');
    const out = await executeTool('run_command', call.args, '.', () => check('cut-tool: nothing may run', false));
    check('cut-tool: executing it says why nothing ran', /not valid JSON/.test(out));
  }

  // existing: split UTF-8
  {
    const c = new OpenAIClient({ model: 'm' });
    let out = '';
    const r = await Promise.race([c.chatStream([{ role: 'user', content: 'hi' }], {}, t => out += t), new Promise((_, rej) => os.setTimeout(() => rej(new Error('timeout')), 8000))]);
    check('the streamed text arrives with split UTF-8', out === 'hellosplit€' && r.content === 'hellosplit€');
  }

  /* the harness's own abort is logged under its reason, not as the user's interrupt */
  {
    const c = new OpenAIClient({ model: 'silent' });
    let row;
    c.onMeta = m => (row = m);
    os.setTimeout(() => c.abort('no first token in 1s'), 500);
    const e = await c.chatStream([{ role: 'user', content: 'hi' }], {}, () => {}).then(() => null, e => e);
    check(`a watchdog abort keeps its reason: ${row?.error}`, e?.message === 'interrupted' && row.error === 'no first token in 1s');
  }
} catch(e) {
  check(`chatStream threw: ${e.message}`, false);
} finally {
  cleanup();
}

console.log('test-openai-stream: ok');
exit(0);
