/* test-client-failed-meta.js: C7 onMeta metadata for Ollama/Gemini.
   Ollama is exercised against a local python3 HTTP server (loopback only, no
   external network); Gemini's API host is hardcoded in lib/clients/gemini-client.js,
   so its success/failure onMeta shapes are covered through the pure geminiUsage()
   parser. No top-level await: everything runs inside main().
 */
import { open, exit, loadFile, getenv } from 'std';
import * as os from 'quickjs:os';
import { OllamaClient } from '../lib/clients/ollama-client.js';
import { ollamaUsage } from '../lib/clients/ollama-client.js';
import { geminiUsage } from '../lib/clients/gemini-client.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-client-failed-meta: ${what}`);
};

const tmp = `${getenv('TMPDIR') || '/tmp'}/test-client-failed-meta-${Date.now()}`;
const portFile = `${tmp}.port`;

async function main() {
  os.mkdir(tmp, 0o755);
  os.remove(portFile);
  const py = open(`${tmp}.py`, 'w');
  py.puts(`import http.server, json
class H(http.server.BaseHTTPRequestHandler):
  def log_message(self, *a): pass
  def _send(self, code, obj):
    b = json.dumps(obj).encode()
    self.send_response(code)
    self.send_header('content-type', 'application/json')
    self.send_header('content-length', str(len(b)))
    self.end_headers()
    self.wfile.write(b)
  def do_POST(self):
    n = int(self.headers.get('content-length', 0))
    body = json.loads(self.rfile.read(n) or b'{}')
    model = body.get('model', '')
    if model.startswith('fail'):
      self._send(500, {'error': 'boom'}); return
    stream = bool(body.get('stream', False))
    if stream:
      out = json.dumps({'model': model, 'message': {'role': 'assistant', 'content': 'stream1'}, 'done': False}) + '\\n'
      out += json.dumps({'model': model, 'message': {'role': 'assistant', 'content': 'stream2'}, 'done': False}) + '\\n'
      out += json.dumps({'model': model, 'message': {}, 'done': True, 'done_reason': 'stop', 'prompt_eval_count': 10, 'eval_count': 5}) + '\\n'
      b = out.encode(); self.send_response(200)
      self.send_header('content-type', 'application/x-ndjson')
      self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b); return
    self._send(200, {'model': model, 'message': {'role': 'assistant', 'content': 'hi'}, 'done': True, 'done_reason': 'stop', 'prompt_eval_count': 10, 'eval_count': 5})
srv = http.server.HTTPServer(('127.0.0.1', 0), H)
open('${portFile}', 'w').write(str(srv.server_address[1]))
srv.serve_forever()
`);
  py.close();
  const pid = os.exec(['python3', `${tmp}.py`], { block: false });

  let port = 0;
  for(let i = 0; i < 300 && !port; i++) {
    port = +(loadFile(portFile) ?? 0);
    if(!port) os.sleep(50);
  }
  check('the local Ollama server did not start within 15 s', port > 0);

  const mk = (model) => new OllamaClient({ host: '127.0.0.1', port, model });

  /* (a) Ollama chat() success: onMeta once, usage.total = prompt+completion, price field present */
  let chatPrice;
  {
    const c = mk('ok');
    let fired = 0, last;
    c.onMeta = (m) => { fired++; last = m; };
    const r = await c.chat([{ role: 'user', content: 'hi' }]);
    check('(a) chat returned content', r.content === 'hi');
    check('(a) onMeta fired exactly once', fired === 1);
    check('(a) usage.total is prompt+completion', last.usage.total === 15);
    /* Ollama publishes no prices, so estimateCost stays undefined; the field must be present so chat and chatStream can stay in parity */
    chatPrice = last.price;
    check('(a) a price field is present', 'price' in last && last.price === undefined);
    check('(a) no error on success', last.error === undefined);
  }

  /* (b) Ollama chat() failure: onMeta once with error and no usage */
  {
    const c = mk('fail');
    let fired = 0, last;
    c.onMeta = (m) => { fired++; last = m; };
    let threw = false;
    try { await c.chat([{ role: 'user', content: 'hi' }]); } catch { threw = true; }
    check('(b) chat threw on the 500', threw === true);
    check('(b) onMeta fired exactly once', fired === 1);
    check('(b) error is set', typeof last.error === 'string' && last.error.length > 0);
    check('(b) no usage on failure', last.usage === undefined);
    check('(b) finish is error', last.finish === 'error');
  }

  /* (c) geminiUsage parser: prompt/completion/total/reasoning/cached */
  {
    const u = geminiUsage({ usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120, thoughtsTokenCount: 7, cachedContentTokenCount: 30 } });
    check('(c) prompt', u.prompt === 100);
    /* completion includes reasoning tokens (candidates + thoughts) per geminiUsage's shape */
    check('(c) completion', u.completion === 27);
    check('(c) total', u.total === 120);
    check('(c) reasoning', u.reasoning === 7);
    check('(c) cached', u.cached === 30);
  }

  /* (d) ollamaUsage with prompt_eval_count/eval_count -> total = sum */
  {
    const u = ollamaUsage({ prompt_eval_count: 40, eval_count: 8 });
    check('(d) prompt from prompt_eval_count', u.prompt === 40);
    check('(d) completion from eval_count', u.completion === 8);
    check('(d) total is the sum', u.total === 48);
  }

  /* (e/f) Ollama chatStream: last onMeta carries usage and price */
  {
    const c = mk('stream');
    let fired = 0, last;
    c.onMeta = (m) => { fired++; last = m; };
    const r = await c.chatStream([{ role: 'user', content: 'hi' }], {}, () => {});
    check('(e/f) stream content joined', r.content === 'stream1stream2');
    check('(e/f) stream onMeta fired exactly once', fired === 1);
    check('(e/f) stream usage.total is the sum', last.usage.total === 15);
    /* stream price must match chat price (item 2 parity); both undefined for Ollama */
    check('(e/f) stream price equals chat price', last.price === chatPrice);
    check('(e/f) stream finish is stop', last.finish === 'stop');
  }

  os.remove(portFile);
  os.remove(`${tmp}.py`);
  os.remove(tmp);
  if(pid) os.kill(pid, os.SIGTERM);
}

main().then(() => { console.log('test-client-failed-meta: ok'); exit(0); })
     .catch((e) => { console.log(`test-client-failed-meta: ${e.message}`); exit(1); });
