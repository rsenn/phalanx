/* test-attachments.js: labels, path kinds, pasted paths, message parts and data stripping */
import { AttachStore, kindOfPath, pastedPath, openaiParts, openaiContent, geminiParts, ollamaImages, stripData, liveAttachments } from '../lib/attach/attachments.js';
import { elideOldTurns } from '../lib/agent/context-trim.js';

const check = (what, got, want) => {
  if(JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`test-attachments: ${what}: ${JSON.stringify(got)}`);
};

check('kind', [kindOfPath('~/a.JPG'), kindOfPath('x.wav'), kindOfPath('x.txt')], [{ kind: 'image', mime: 'image/jpeg' }, { kind: 'audio', mime: 'audio/wav' }, null]);
check('path quoted', pastedPath("'/tmp/a b.png'\n"), '/tmp/a b.png');
check('path file://', pastedPath('file:///tmp/a.mp3'), '/tmp/a.mp3');
check('path home', pastedPath('~/pic.webp'), '~/pic.webp');
check('not a path', [pastedPath('a.png'), pastedPath('/tmp/a.txt'), pastedPath('/a.png\n/b.png'), pastedPath('')], [null, null, null, null]);

const st = new AttachStore();
const a = st.add({ kind: 'image', mime: 'image/png', data: 'AAA' });
const b = st.add({ kind: 'audio', mime: 'audio/wav', data: 'BBB' });
const c = st.add({ kind: 'image', mime: 'image/png', data: 'CCC' });
check('labels', [a, b, c], ['[Image #1]', '[Audio #1]', '[Image #2]']);
check('take', st.take(`see ${c} and ${a} and ${a}, [Image #9]`).map(x => x.label), ['[Image #2]', '[Image #1]']);
check('left', st.size, 1);

/* a dropped turn gives its attachments back under the same labels; the counters go on */
const got = st.take(`${b} again`);
check('restore: taken', [got.length, st.size], [1, 0]);
st.restore(got);
check('restore: back', st.take(`${b}`).map(x => x.data), ['BBB']);
check('restore: next label', st.add({ kind: 'image', mime: 'image/png', data: 'DDD' }), '[Image #3]');

const at = [{ kind: 'image', mime: 'image/png', data: 'AAA', label: '[Image #1]' }, { kind: 'audio', mime: 'audio/mpeg', data: 'BBB', label: '[Audio #1]' }];
check('openaiContent keeps parts', openaiContent('hi', at, true), openaiParts('hi', at));
check('openaiContent old turn is a string', openaiContent('hi', at, false), 'hi\n[2 attachments of this earlier turn not resent]');
check('openai', openaiParts('hi', at), [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }, { type: 'input_audio', input_audio: { data: 'BBB', format: 'mp3' } }]);
check('gemini', geminiParts(at)[0], { inlineData: { mimeType: 'image/png', data: 'AAA' } });
check('ollama', ollamaImages(at), ['AAA']);
check('strip', stripData({ role: 'user', content: 'x', attachments: at }).attachments.map(x => x.data), [undefined, undefined]);
check('live', liveAttachments(stripData({ attachments: at })), []);

const msgs = [{ role: 'user', content: 'p1', attachments: at }, { role: 'assistant', content: 'r1' }, { role: 'user', content: 'p2', attachments: [{ ...at[0] }] }, { role: 'assistant', content: 'r2' }];
elideOldTurns(msgs);
check('old turn dropped', [liveAttachments(msgs[0]).length, liveAttachments(msgs[2]).length], [0, 1]);
console.log('ok');
