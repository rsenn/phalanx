/* an Ollama reply with no text keeps its finish reason, thinking and tokens */
import * as std from 'std';
import * as os from 'os';
import { OllamaClient } from '../lib/clients/ollama-client.js';
import { summarize } from '../lib/failover/handoff.js';

let failed = 0;
const check = (name, ok, got) => {
  console.log(`${ok ? 'ok' : 'FAIL'} - ${name}${ok ? '' : ` (${JSON.stringify(got)})`}`);
  if(!ok) failed++;
};

const port = 8799;
const server = `
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers['content-length'])))
        if req['model'] == 'sum':
            # empty at the cap until the answer is begun for it
            begun = req['messages'][-1]['role'] == 'assistant'
            capped = 'num_predict' in req['options']
            out = json.dumps({'done': True, 'done_reason': 'length', 'message': {'role': 'assistant', 'content': 'the summary' if begun and capped else ''}})
            self.send_response(200)
            self.send_header('content-length', str(len(out)))
            self.end_headers()
            return self.wfile.write(out.encode())
        last = {'model': 'm', 'done': True, 'done_reason': 'length', 'prompt_eval_count': 7, 'eval_count': 9, 'message': {'role': 'assistant', 'content': ''}}
        if req.get('stream'):
            out = json.dumps({'message': {'role': 'assistant', 'content': '', 'thinking': 'hmm'}, 'done': False}) + '\\n' + json.dumps(last) + '\\n'
        else:
            last['message']['thinking'] = 'hmm'
            out = json.dumps(last)
        self.send_response(200)
        self.send_header('content-length', str(len(out)))
        self.end_headers()
        self.wfile.write(out.encode())
HTTPServer(('127.0.0.1', ${port}), H).serve_forever()
`;
const pid = os.exec(['python3', '-I', '-c', server], { block: false });
const messages = [{ role: 'user', content: 'x' }];

(async () => {
  await os.sleepAsync(700);
  const client = new OllamaClient({ host: '127.0.0.1', port, model: 'm', think: false });

  try {
    const thoughts = [];
    for(const [name, call] of [
      ['chat', () => client.chat(messages, { numPredict: 9 })],
      ['chatStream', () => client.chatStream(messages, { numPredict: 9, onReasoning: t => thoughts.push(t) }, () => {})],
    ]) {
      const r = await call();
      check(`${name}: empty reply returned with finish and tokens`, r.content === '' && r.meta?.finish === 'length' && r.meta.usage.completion === 9, r);
      check(`${name}: thinking kept`, r.reasoning === 'hmm', r);
    }
    check('chatStream: thinking passed on as it comes', thoughts.join('') === 'hmm', thoughts);

    const streamed = await client.chatStream(messages, {}, () => {}).catch(e => e);
    check('full window, streamed: the thinking of all chunks is on the error', streamed.reasoning === 'hmm' && /3 chars of thinking/.test(streamed.message), streamed?.message);

    const notes = [];
    const sum = await summarize([{ role: 'user', content: 'do a thing' }], { host: '127.0.0.1', port, model: 'sum', onNote: l => notes.push(l) });
    check('handoff summary: capped, so an empty reply is asked again with the answer begun', /the summary/.test(sum ?? '') && /asking again/.test(notes[0]), { sum, notes });

    const e = await client.chat(messages).catch(e => e);
    check('full window: the error carries what came back', e.reasoning === 'hmm' && e.finish === 'length' && /9 tokens came back, 3 chars of thinking/.test(e.message), e?.message);
  } catch(e) {
    check('no exception', false, String(e?.message ?? e));
  } finally {
    client.destroy();
    os.kill(pid, os.SIGTERM);
    os.waitpid(pid, 0);
  }
  std.exit(failed ? 1 : 0);
})();
