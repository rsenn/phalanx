/* planner-mock: an OpenAI endpoint that plays a planner and a worker from a
 * scenario file, and writes every request it got to a log.
 *
 *   qjsm tests/e2e/planner-mock.js SCENARIO.json LOG PORT
 *
 *   scenario  { planner: [reply...], worker: [run...] }
 *   run       "text", [{name, args}...] or a list of such rounds
 *
 * planner replies are taken in order for model "deepseek"; a worker run
 * starts at a TASK message and plays its rounds, then closing sentences
 */
import * as std from 'std';
import { setTimeout } from 'quickjs:os';

const [, scenarioFile, logFile, port] = scriptArgs;
const scenario = JSON.parse(std.loadFile(scenarioFile));
let calls = 0,
  rounds = [];

const log = entry => {
  const f = std.open(logFile, 'a');
  f.puts(JSON.stringify(entry) + '\n');
  f.close();
};

const completion = (model, message) =>
  Response.json({
    id: 'mock',
    object: 'chat.completion',
    model,
    choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  });

Bun.serve({
  port: +port,
  hostname: '127.0.0.1',
  async fetch(req) {
    if(req.method === 'GET') return Response.json({ object: 'list', data: ['deepseek', 'worker'].map(id => ({ id, object: 'model' })) });

    const { model, messages } = await req.json(),
      last = messages.at(-1),
      text = typeof last.content === 'string' ? last.content : (last.content ?? []).map(p => p.text ?? '').join('');

    log({ model, role: last.role, text, messages: messages.length });

    if(model === 'deepseek') {
      const reply = scenario.planner.shift() ?? 'nothing more to say';

      if(reply.delay) await new Promise(r => setTimeout(r, reply.delay));
      if(reply.delay) return completion(model, { role: 'assistant', content: '```json\n{"done": "late"}\n```' });
      if(reply.status) return new Response(JSON.stringify({ error: { message: reply.message, code: reply.message } }), { status: reply.status });
      return completion(model, { role: 'assistant', content: typeof reply === 'string' ? reply : '```json\n' + JSON.stringify(reply) + '\n```' });
    }

    if(last.role === 'user' && /^TASK /.test(text)) {
      const run = scenario.worker.shift() ?? [];
      rounds = typeof run === 'string' || !(Array.isArray(run[0]) || typeof run[0] === 'string') ? [run] : [...run];
    }

    const step = rounds.shift();

    if(!Array.isArray(step) || !step.length) return completion(model, { role: 'assistant', content: typeof step === 'string' ? step : 'done: the change is made' });

    return completion(model, {
      role: 'assistant',
      content: '',
      tool_calls: step.map(c => ({ id: `call_${++calls}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })),
    });
  },
});
