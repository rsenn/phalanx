import { submitOf } from '../lib/agent/control-socket.js';

const check = (what, got, want) => {
  if(JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`test-submit: ${what}: ${JSON.stringify(got)}`);
};

check('plain', submitOf('hello'), null);
check('submit', submitOf('{"type":"submit","line":"what is this?","files":["/a/b.png",3]}'), { line: 'what is this?', files: ['/a/b.png'] });
check('no files', submitOf('{"type":"submit","line":"x"}'), { line: 'x', files: [] });
check('bad', [submitOf('{"type":"submit","line":5}'), submitOf('{"type":"submit"')], [null, null]);
console.log('ok');
