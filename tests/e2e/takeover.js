/* takeover.js: take over a web chat through a real chat-bridge (planner-takeover.sh).
 * Usage: qjsm takeover.js TITLE BRIDGE-URL */
import { OpenAIClient } from '../../lib/clients/openai-client.js';
import { chatTarget, chatTransport } from '../../lib/planner/chat-target.js';
import { exit } from 'std';

const [title, bridgeUrl] = scriptArgs.slice(1);
const client = new OpenAIClient({ baseUrl: bridgeUrl, apiKey: 'chat-bridge', model: 'fakename', timeoutSecs: 60 });
const target = await chatTarget(title, { site: 'fakename', bridgeUrl });
client.extraHeaders = { 'x-chat-bridge-chat': target.header };

const send = chatTransport(client, { existing: true, log: text => console.log(`log: ${text}`) });
const messages = [];

for(const content of ['the opening message', 'the second message']) {
  messages.push({ role: 'user', content });
  const reply = await send(messages);
  messages.push({ role: 'assistant', content: reply });
  console.log(`reply: ${reply}`);
}
console.log(`chat: ${target.header}`);
exit(0);
