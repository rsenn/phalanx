# Runtime environment contract (phalanx / qjs-* projects)

Runtime is **qjsm** (QuickJS + qjs-modules). Never node, never bun.
`qjs` = bare engine (needs `--std` for std/os); `qjsm` = engine + module
system + `std`/`os`/`process` globals + the two shim layers below.

Layer 1 — engine & C natives: `std`, `os` are builtins; native addons are
`.so` C modules imported by specifier (`lws.so` = fetch/serve/listen/
connect/WebSocket/TCP_INFO, plus textcode, sockets, mmap, yaml, ...).
They are real build artifacts (cmake at repo root), resolved by qjsm at
runtime. No node_modules, no bundler, no stubs. (Only `qjsc` needs `-D`
for dynamic modules; qjsm does not.)

Layer 2 — `lib/node.js` (auto-imported by qjsm before the script; `-N`
off): `node:fs` & friends loaders, bare names via node_modules/package.json
*when present*, `.cjs`/CommonJS + `globalThis.require`, startup globals
(URL, TextEncoder/Decoder, Blob, WHATWG streams, structuredClone, crypto,
performance, setImmediate, Intl, EventTarget, atob/btoa, `global`),
first-read globals (Buffer, File, Event/CustomEvent/DOMException,
WebAssembly; fetch/Request/Response/Headers/WebSocket only when qjs-lws is
in the module path). `process` is qjsm's own (`-P` off).

Layer 3 — `lib/bun.js` (default export installed as `globalThis.Bun`;
`-B` = node only): Bun.file/write/stdin/stdout/stderr/mmap, Bun.plugin
(runtime hooks only: sync callbacks, loaders js/json/text, no bundler),
Bun.YAML, utilities (spawn/spawnSync, Glob, which, sleep/sleepSync,
inspect, deepEquals/deepMatch, stringWidth/stripANSI, readableStreamTo*,
fileURLToPath/pathToFileURL, allocUnsafe, concatArrayBuffers, peek, gc,
nanoseconds), Bun.serve/fetch/listen/connect only with qjs-lws installed.
`bun:<name>` resolves to `bun/<name>` in the module path.

Verification rules (hard):
- Run `qjsm file.js` directly for ES module files, or `qjsm -e "import('./file.js').then(...).catch(e => { console.error(e); process.exit(1); })"`.
  (`qjsm -e` runs in script mode: top-level static `import` throws `SyntaxError`, and promise rejections must call `process.exit(1)`.)
- `bun`/`node` are the wrong runtime: they choke on `std`/`os` builtins and `.so` imports and prove nothing.
- `qjsm`'s `node:child_process` shim does not provide `execFileSync`; use top-level `await import(...)` in `.js` tests or `std.popen` / `os.exec` / `Bun.spawnSync` instead.
- An absent optional layer is an absent global, not an error:
  `typeof fetch === "undefined"` without qjs-lws, `Bun.serve` undefined
  likewise. Code feature-detects; you never stub.
- `std`/`os`/`process` imports are never "missing dependencies".
- Pure-JS modules verify directly under qjsm in any checkout; modules that
  import `lws.so` need the addon built (cmake) — if it isn't built, say
  verification is limited to the pure-JS graph instead of inventing stubs.
- Never use bare `/tmp` scripts or symlink mirrors; keep test paths under `REPO="$PWD"` and clean up.
- Project gate: `./smoke.sh` (imports every `lib/**/*.js`, runs `tests/test-rawcolor.js`, boots the REPL in a pty with `--listen`).
  Note: `./smoke.sh` exceeds `run_command`'s fixed 20s kill limit (`timeout N` cannot extend it); verify targeted `qjsm` checks in `run_command` and have the user run `./smoke.sh` directly in the shell.