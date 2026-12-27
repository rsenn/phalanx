# OpenAI-compatible streaming mock; the reply is picked by BENCH:<name> in the last user message
import json, sys, time, re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

md = ('## Result\n\nThe **hot path** is `wrap()` in *terminal*, see below for the [details](x).\n\n'
      '| function | calls | self |\n|---|---:|---:|\n| stringWidth | 1200 | 3% |\n| wrap | 30 | 9% |\n\n'
      '```js\nfor(const c of cells(line)) out += c.width; // comment\n```\n\n- one item with a fairly long explanation that needs to be wrapped by the terminal because it exceeds the width of the screen by far\n- two\n\n') * 24
wide = 'Grüße 世界 こんにちは 👩‍👩‍👧‍👦 ✅ é é wide and combining text in one line, 中文字符宽度测试 🚀🚀\n' * 100
bulk = ''.join('line %d of the bulk output, some words to fill the row a little more\n' % i for i in range(11000))
replies = {'md': (md, 12), 'wide': (wide, 12), 'bulk': (bulk, 200)}

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send_json(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path.endswith('/models'): return self.send_json(200, {'object': 'list', 'data': [{'id': 'mock', 'object': 'model'}]})
        self.send_json(404, {})
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        users = [m for m in body.get('messages', []) if m['role'] == 'user']
        t = users[-1]['content'] if users else ''
        if not isinstance(t, str): t = ' '.join(p.get('text', '') for p in t)
        names = re.findall(r'BENCH:(\w+)', t)
        name = names[-1] if names else ''
        if name == 'slow': time.sleep(10)
        text, n = replies.get(name, ('ok', 12))
        print('request', name, body.get('stream'), flush=True)
        if not body.get('stream'):
            return self.send_json(200, {'id': 'm', 'object': 'chat.completion', 'model': 'mock', 'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': text}, 'finish_reason': 'stop'}]})
        self.send_response(200); self.send_header('content-type', 'text/event-stream'); self.send_header('connection', 'close'); self.end_headers()
        def ev(o): self.wfile.write(b'data: ' + json.dumps(o).encode() + b'\n\n')
        for i in range(0, len(text), n):
            ev({'id': 'm', 'model': 'mock', 'choices': [{'index': 0, 'delta': {'content': text[i:i+n]}}]})
        ev({'id': 'm', 'model': 'mock', 'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]})
        ev({'id': 'm', 'model': 'mock', 'choices': [], 'usage': {'prompt_tokens': 100, 'completion_tokens': 20, 'total_tokens': 120}})
        self.wfile.write(b'data: [DONE]\n\n')

ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), H).serve_forever()
