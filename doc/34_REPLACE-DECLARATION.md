# replace_declaration

`replace_declaration(path, name, text)` replaces one whole JavaScript
declaration, found by name in the syntax tree. The model does not copy the
old code, so a long function costs its new text only and cannot fail on an
`old_string` that does not match.

| Rule | Why |
|---|---|
| `.js`, `.mjs`, `.cjs` only; other languages use `edit_file` | JS first; one parser |
| `name` is a top-level function, class, `const`, `let`, `var`, or `Class.method` | what a model names |
| `export` belongs to the declaration: `text` carries it | what is replaced is what `read_file` shows |
| the comment right above stays, unless `text` starts with a comment | a body change keeps its documentation |
| an unindented `text` without a backtick gets the declaration's indent | methods written at column 0 |
| refused: name not found or twice, `a = 1, b = 2`, a result that does not parse | never a half-replaced file |

It is a write tool like `edit_file`: same approval, `/undo`, plan mode.

The parser is meriyah from qjs-modules (`utilities/lib/meriyah.js`), installed
or in the checkout beside this one. Without it the tool says so.

Open: C and other languages.
