/* lib/extract: calls, files, patches and scripts out of messy text */
import { looseJson } from '../lib/extract/loose-json.js';
import { callShapes } from '../lib/extract/call-shapes.js';
import { extractParts } from '../lib/extract/parts.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-extract: ${what}`);
};
const is = (what, got, want) => check(`${what}: ${JSON.stringify(got)}`, JSON.stringify(got) === JSON.stringify(want));
const kinds = text => extractParts(text).map(p => p.kind);

const repaired = looseJson(`{'a': True, b: None, // c\n "d": [1, 2,], }`);
is('repairs', repaired.value, { a: true, b: null, d: [1, 2] });
check('says so', repaired.repaired && !repaired.cut);
is('quotes in a string', looseJson('{"c": "printf("hi")"}').value, { c: 'printf("hi")' });
is('raw newline', looseJson('{"c": "a\nb"}').value, { c: 'a\nb' });
check('valid JSON is not "repaired"', !looseJson('{"a": 1}').repaired);
check('cut off', looseJson('{"path": "a", "content": "x').cut && looseJson('[{"a": 1}').cut);
check('a shell group is no JSON', looseJson('{ echo a; }') === null);

const asked = `{
  "calls": [
    { "read": "grep", "pattern": "JS_NewError|JS_ThrowTypeError", "in": "quickjs-" },
    { "read": "grep", "pattern": "static JSValue js_.*throw|throw_.*\\\\(ctx", "in": "src/" },
    { "read": "list", "in": "include/" }
  ]
}`;
const calls = extractParts(asked);
is('read calls', calls.map(c => [c.name, c.args]), [
  ['grep', { path: 'quickjs-', pattern: 'JS_NewError|JS_ThrowTypeError' }],
  ['grep', { path: 'src/', pattern: 'static JSValue js_.*throw|throw_.*\\(ctx' }],
  ['list_directory', { dir: 'include/' }],
]);
is('read file', callShapes({ read: 'file', path: 'a', from: 2, to: 9 })[0].args, { end: 9, start: 2, path: 'a' });
is('a package.json is no call', callShapes({ name: 'x', version: '1' }), []);

const mixed = `Here is the fix.

File: a.js
\`\`\`js
x;
\`\`\`

PATCH_FILE: \`b.js\`
\`\`\`diff
@@
-1
+2
\`\`\`
END_FILE

\`\`\`bash
make test
\`\`\`
\`\`\`c src/m.c
int x;
\`\`\`
<tool_call><function=read_file><parameter=path>a.js</parameter></function></tool_call>
done`;
is('mixed', kinds(mixed), ['text', 'file', 'patch', 'shell', 'file', 'call', 'text']);
const [, file, patch, shell, titled] = extractParts(mixed);
is('file', [file.path, file.content], ['a.js', 'x;\n']);
is('patch', [patch.path, patch.old, patch.new], ['b.js', '1\n', '2\n']);
is('shell', shell.script, 'make test\n');
is('path in the fence line', titled.path, 'src/m.c');

const here = extractParts("write it:\ncat > n.md <<'EOF'\n```json\n{\"name\": \"run_command\", \"input\": {}}\n```\nEOF\nthanks");
is('a here-document holds no parts of its own', here.map(p => p.kind), ['text', 'shell', 'text']);
check('open fence is cut', extractParts('File: a\n```\nhalf')[0].cut);
check('open here-document is cut', extractParts("cat > a <<'EOF'\nhalf")[0].cut);
check('open call is cut', extractParts('{"name": "write_file", "input": {"path": "a", "content": "ha')[0].cut);
check('open xml call is cut', extractParts('<tool_call><function=write_file><parameter=path>a')[0].cut);
is('console prompts', extractParts('```console\n$ ls\nout\n```')[0].script, 'ls\n');
is('prose stays prose', kinds('a << b, and {braces} in [text]'), ['text']);

console.log('test-extract: ok');
