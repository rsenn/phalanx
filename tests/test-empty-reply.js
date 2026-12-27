/* test-empty-reply.js: a reply with no text and no tool call: the note, asking once more, and what the
 * Ollama client keeps of it */
import { emptyReplyNote } from '../lib/session/usage-stats.js';
import * as std from 'std';
import { askForText, isEmptyReply, describeEmpty, emptyNudge, EmptyReplyError } from '../lib/clients/empty-reply.js';
import * as os from 'os';
import { OllamaClient } from '../lib/clients/ollama-client.js';
import { summarize } from '../lib/failover/handoff.js';

const check = (what, ok, got) => {
  if(!ok && got !== undefined) console.log(JSON.stringify(got));
  if(!ok) throw new Error(`test-empty-reply: ${what}`);
};

const meta = (finish, usage, extra = {}) => ({ finish, usage, ...extra });

check('text: no note', emptyReplyNote({ content: 'hi', meta: meta('stop', {}) }) === null);
check('tool call: no note', emptyReplyNote({ content: '', toolCalls: [{ name: 'a' }], meta: meta('tool_calls', {}) }) === null);
check('error: no note', emptyReplyNote({ content: '', meta: meta(undefined, undefined, { error: 'x' }) }) === null);
check('nothing at all: no note', emptyReplyNote(null) === null);

const stop = emptyReplyNote({ content: '  \n', reasoning: 'thinking...', meta: meta('stop', { completion: 1224, reasoning: 1160 }) });
check('stop with reasoning', stop.includes('no text') && stop.includes('finish=stop') && stop.includes('1.2k completion tokens') && stop.includes('1.2k reasoning') && stop.includes('may be in its reasoning'));

const length = emptyReplyNote({ content: '', meta: meta('length', { completion: 4096, reasoning: 4096 }) });
check('length', length.includes('finish=length') && length.includes('token limit'));

const bare = emptyReplyNote({ content: '', meta: {} });
check('no meta', bare === 'the model returned no text (finish=?)');
check('no reasoning, no hint', !emptyReplyNote({ content: '', meta: meta('stop', { completion: 0 }) }).includes('reasoning'));


/* asked once more, never dropped */
const spent = { content: '', reasoning: 'let me think about it', meta: { finish: 'length', usage: { completion: 514 } } };
const silent = { content: '', meta: { finish: 'stop', usage: { completion: 1 } } };

function fake(...replies) {
  const sent = [];
  return { sent, ask: async m => (sent.push(m), replies.shift()) };
}

const user = [{ role: 'user', content: 'condense this' }];

check('text is not empty', !isEmptyReply({ content: 'x' }));
check('a tool call is not empty', !isEmptyReply({ content: '', toolCalls: [{}] }));
check('the description has finish, tokens and thinking', /length/.test(describeEmpty(spent)) && /514/.test(describeEmpty(spent)) && /think about it/.test(describeEmpty(spent)), describeEmpty(spent));
check('the nudge names the finish reason', /length.*thinking short/.test(emptyNudge(spent)), emptyNudge(spent));

const notes = [];
let f = fake(spent, { content: 'one' });
let r = await askForText(f.ask, user, { prefill: true, onNote: l => notes.push(l) });
check('length: asked again with the answer begun', f.sent[1].at(-1).role === 'assistant' && f.sent[1].at(-1).content === '- ', f.sent[1]);
check('the begun text is part of the answer', r.content === '- one', r);
check('the first empty reply is noted', notes.length === 1 && /length/.test(notes[0]), notes);

f = fake(silent, { content: 'two' });
r = await askForText(f.ask, user, { prefill: true });
check('stop with nothing: plain second ask', f.sent[1] === user && r.content === 'two', r);

f = fake({ content: '', meta: { finish: 'stop', usage: { completion: 1085 } } }, { content: 'hidden' });
r = await askForText(f.ask, user, { prefill: true });
check('stop after many tokens: asked with the answer begun', r.content === '- hidden', r);

f = fake(spent, { content: 'three' });
r = await askForText(f.ask, user);
check('no prefill where the server cannot continue', f.sent[1] === user && r.content === 'three', r);

f = fake(silent, spent);
const e = await askForText(f.ask, user).catch(e => e);
check('empty twice throws with the facts', e instanceof EmptyReplyError && e.finish === 'length' && e.reasoning === spent.reasoning && e.usage.completion === 514, e?.message);
check('asked twice, not more', f.sent.length === 2, f.sent.length);

/* the Ollama client keeps finish reason, thinking and tokens */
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

console.log('test-empty-reply: ok');
std.exit(0);
