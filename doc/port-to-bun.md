# Port to Bun: what stops phalanx from running there, and the plan

Status: plan, nothing built (2026-12-09). Surveyed with `grep` over `repl.js`, `ctl.js`, `lib/`, `web/`, `tools/`
and the qjs-modules sources; Bun 1.4.2 is installed here (`~/.bun/bin/bun`).

Goal: `bun repl.js` is a working harness (same TUI, same tools, same providers), and `qjsm repl.js` keeps
working. The port is a portability layer, not a fork: one code base, two runtimes.

## 1. Where we start

Already portable (do not redo):

| what | evidence |
|---|---|
| `web/server.js` runs on Bun (`Bun.connect` to the session sockets, `fs`) | its header; `phalanxd` runs it under qjsm through qjs-lws's `Bun.serve` |
| the terminal layer: escape sequences, key decoding, widths, `Screen`, `LineEditor` | `terminal/core.js` has a bun/node/deno backend (`process`, `node:fs`) in `terminal/internal.js` |
| shish as in-process wasm | `tests/test-shish-portable.js` runs on Bun |
| socket metering | `lib/project/resources.js` uses the node:net counters (2026-12-09) |

Everything else is a blocker. Size of the problem: `repl.js` 6.8k lines; imports of `std` in 81 files, `os` in 61,
`terminal` in 29 (tests included), `lws.so` in 8, `qjs-lws` source paths in 6, `sockets` in 3, `textcode` in 4.

## 2. Direction: one low-level API, mostly the one qjs-modules already has (decided 2026-12-09)

Not a new compat layer in phalanx. qjs-modules already carries the common surface, in two layers:

1. **tty primitives**, `terminal/core` over `terminal/internal.js` `backend`: `ttyWrite`, `ttyRead` (`EAGAIN` = -11),
   `ttySetRaw`, `ttyGetWinSize`, `sleep`, `getenv`, `TextDecoder` and the text measures. On qjsm they come from the
   `misc` module, on Bun/node/deno from `process` and `node:fs`. These are the "misc shims" and they exist. phalanx
   itself imports no `misc`; only `terminal/core` does. Bun therefore uses `terminal*`, `LineEditor`, `decodeKeys`,
   `Screen`, widgets and `ScrollView` as they are (`writeSync` also settles the one-write-per-frame rule).
2. **node and Bun APIs on qjsm**: `lib/process.js`, `fs.js`, `path.js`, `tty.js`, `readline.js`, `timers.js`, `events.js`,
   `stream.js`, `node/{child_process,os,util,buffer,events}.js`, `bun.js`, `bun/spawn.js` (`Bun.spawn`), `wasi.js`,
   `webassembly.js`. They are built on `std`/`os` for qjsm; Bun and node have them natively.

Rule for phalanx code: **write against the node/Bun names**, and let qjs-modules supply them on qjsm. That makes the
common API `node:fs` (sync), `node:path`, `node:os`, `node:child_process` / `Bun.spawn`, `node:net` (unix sockets,
counters), `node:tty`, `process` (`env`, `argv`, `pid`, `on('SIGINT')`, `stdout`), global `fetch`, `WebSocket`,
`TextDecoder`, `WebAssembly`. The `std`/`os` imports in phalanx are replaced by these (B3), not by a phalanx-owned
wrapper. What node does not have is added to **qjs-modules'** backend, in one place, next to `terminal/internal.js`:

| gap (not in node's API, or not shimmed yet) | qjsm | Bun |
|---|---|---|
| `onReadable(fd, cb or null)`: be told that stdin has bytes (the key loop needs it; `ttyRead` is a poll) | `io.setReadHandler` | `process.stdin.on('data')` plus `pause()` |
| `onSignal(name, cb)`, `onResize(cb)` | `os.signal`, `util.SIGWINCH` | `process.on(...)`, `stdout.on('resize')` |
| `spawn` that writes to a file/fd and yields the pid without a pipe read | `os.exec` + `waitpid` poll | `Bun.spawn` (`bun/spawn.js` has the qjsm side) |
| sync `popen(cmd)` for `git`, `curl` probes | `std.popen` | `Bun.spawnSync` / `execSync` |
| unix-socket server and client with the node:net counters | `sockets` module | `Bun.listen/connect({unix})` |
| transport for HTTP clients (B1) | lws | `fetch` |

Each gap is added to qjs-modules with a test that runs on both runtimes (qjs-modules already tests this way for
`terminal`); phalanx then only imports. A name that is still missing when a phalanx step needs it is added there first,
not shimmed locally. What stays in phalanx (`lib/compat/`): only code that is phalanx-specific, i.e. the `LLMClient`
transports and the `run-command` glue.

## 3. Blockers

### B1. HTTP clients are built on lws.so (hardest, most important)

`lib/clients/{ollama,openai,gemini}-client.js` each build their own `LWSContext` and drive libwebsockets directly
(`../../../quickjs/qjs-lws/lib/lws/{context,protocols}.js`, `lib/logger.js`, `LWS_SERVER_OPTION_*`, `toString` from
`lws.so`). They exist because the shared `fetch()` pools connections and has no long timeouts.

What they rely on, which `fetch` must be shown to give on Bun:
- a fresh connection per request, no pooling (the local server drops idle ones);
- streaming of the body (`chatStream` reads NDJSON/SSE incrementally);
- `abort()` reaching a request past its first byte (`AbortController` + `signal`);
- a dead-connection timeout (`no response after Ns`): Bun's `fetch` has `timeout`/`AbortSignal.timeout`;
- `onMeta` (model, ms, usage) and the request logger (`RequestLogger`, `watchNet`): pure JS on top;
- through a proxy (`/proxy`, SOCKS on 9050): Bun's `fetch` takes `proxy:` for HTTP proxies only, SOCKS needs
  `Bun.connect` plus a handshake (the existing `proxy-probe.js` already speaks SOCKS over `TCPSocket`).

Plan (decided 2026-12-09): a generic base class, `LLMClient` in `lib/clients/llm-client.js`, that owns everything the three
clients duplicate today, and `OllamaClient`, `OpenAIClient`, `GeminiClient` become thin subclasses of it.

| the base class owns (runtime-independent) | a subclass supplies |
|---|---|
| one request: URL, headers, body, per-request live record, `abort()` reaching a request past its first byte, `destroy()` | the endpoint, auth header, request body for `chat`/`chatStream` (messages, tools, options) |
| the dead-connection timeout (`no response after Ns`) and the long default timeouts | the mapping of the reply to `{ content, toolCalls }` and of usage to `onMeta` |
| body streaming and line framing: NDJSON (Ollama) and SSE (OpenAI, Gemini) readers | which framing (`'ndjson'` or `'sse'`) and the per-chunk parser |
| `onMeta` timing, `RequestLogger`, `watchNet` hooks, the registry of live sockets for the network pane | provider quirks (think, tool-call ids, `numCtx`, key rotation) |
| status handling: truncated reply check, error body capture, the status-less failures the failover keys on | provider error text |

The base class talks to the network through **one small transport interface**, `open(req) -> { status, headers,
body: ReadableStream, abort() }`, with two implementations picked at load time (`typeof scriptArgs`):
- `lws` (qjsm): today's `LWSContext`/`httpClient` path moved out of the three clients into one file, so qjsm loses
  nothing;
- `fetch` (Bun, and qjsm later): `fetch(url, { method, headers, body, signal, keepalive: false })` with an
  `AbortController`; `AbortSignal.timeout` for the dead-connection timeout.

The qjs-lws `fetch` can later replace the `lws` transport (fresh connection with `keepalive: false`, abort after the
first byte, dead-connection timeout, unbuffered body, `TypeError` on network errors); that is an optional last step
with its own tests in qjs-lws, not a precondition. Order: (1) write `LLMClient` + `lws` transport and move the
Ollama client onto it, tests unchanged and green on qjsm; (2) OpenAI and Gemini; (3) the `fetch` transport and a
fake-server test on Bun (streaming, abort, timeout, 429/5xx with and without a status); (4) the qjs-lws `fetch` option.
Steps 1-2 are a pure refactor on qjsm and shrink three clients of 450-770 lines; they are worth doing without Bun.

### B2. Other `lws.so` and `qjs-lws` imports

| file | uses | Bun replacement |
|---|---|---|
| `lib/run-command.js`, `bridge-process.js`, `proxy-probe.js`, `shell-ast.js` | `toString` (ArrayBuffer to string) | `new TextDecoder().decode` |
| `lib/gateway/proxy-probe.js` | `TCPSocket` from `qjs-lws/lib/tcpsocket.js` | `Bun.connect` / `node:net` (same counters, `bytesRead`...) |
| `lib/gateway/cdp-token.js` | `WebSocketStream` from `qjs-lws` | the global `WebSocket` (browser API, in Bun); keep a small `WebSocketStream` shim |
| `lib/tui/shell-ui-server.js` | `serve`, `Response` from `serve` | `Bun.serve` and the global `Response` (the code is already Bun-shaped) |
| `lib/project/resources.js` | `LWSContext.sockets()` | none on Bun: `ownSockets()` returns `[]`; the network pane lists sockets the harness registers itself (see B7) |
| `CMakeLists.txt` | builds/clones qjs-lws | a Bun run needs no build; add a `bun` start script |

The six imports by source path (`../../../quickjs/qjs-lws/...`) also break any checkout that lacks that sibling
directory, so they go behind the `LLMClient` transport (B1) in any case.

### B3. The QuickJS `std` and `os` modules (everywhere)

Used names (count of files): `std`: open 33, loadFile 33, getenv 28, setenv 12, exit 10, out 8, popen 6, err 4,
unsetenv 2, getenviron 2, puts, in, fdopen. `os`: setTimeout 18, mkdir 18, stat 13, readdir 12, clearTimeout 12,
getcwd 8, remove 7, S_IFDIR 6, exec 6, S_IFREG 5, realpath 5, kill 5, isatty 5, setReadHandler 4, rename 4, open 4,
waitpid 3, WNOHANG 3, ttyGetWinSize 3, read 3, getpid 3, close 3, utimes, sleep, signal, seek, pipe, write, symlink,
lstat, chdir, and the O_* flags.

Plan: replace them with the node names that qjs-modules already shims on qjsm (section 2), by script, one module
family per commit. The mapping, for the record:

| qjsm | common (node/Bun) |
|---|---|
| `loadFile(p)` (null on error) | `fs.readFileSync(p, 'utf8')` in a try, or a 3-line helper |
| `open(p, mode)` with `puts`/`close`/`readAsString` | `fs.openSync/writeSync/closeSync`, `readFileSync` |
| `getenv/setenv/unsetenv/getenviron` | `process.env` |
| `os.stat/lstat/readdir/mkdir/remove/rename/realpath/symlink/utimes/chdir/getcwd` | `fs.statSync/lstatSync/readdirSync/mkdirSync/rmSync/renameSync/realpathSync/symlinkSync/utimesSync`, `process.chdir/cwd` (`S_IFMT` bits from `stat.mode`, or `isDirectory()`) |
| `os.setTimeout/clearTimeout` | global `setTimeout/clearTimeout` |
| `os.isatty`, `ttyGetWinSize` | `tty.isatty`, `terminal/core` `windowSize` |
| `os.getpid`, `os.kill`, `exit` | `process.pid`, `process.kill`, `process.exit` |
| `std.out/err/in` | `process.stdout/stderr/stdin` |

### B4. Subprocesses: `os.exec` + `waitpid` polling, `std.popen`

`lib/run-command.js` runs the shell with `exec({block: false, stdout: fd})`, writes to an unlinked temp file and polls
`waitpid(pid, WNOHANG)` every 40 ms (a design forced by the single-threaded loop: a blocking pipe read stops it).
Also `bridge-process.js` (pipe + `setReadHandler`), `shell-ast.js`, `shish-gaps.js`, `repl.js:6624` (restart),
and `popen` for `git`, `curl`, `shish --help` probes in six places.

Plan: use `Bun.spawn` (qjs-modules `bun/spawn.js` gives it on qjsm) behind `spawn(argv, {stdoutFile, env, cwd}) -> {pid, wait(): Promise<status>, kill}` (stdout to a file or a pipe read with `await`; no polling needed). `run-command.js` keeps its
interface (`{output, status, timedOut}`), and the 32 KB cut, the 4 MB kill and the timeout stay in `run-command.js`.
`popen(cmd,'r')` becomes `child_process.execSync` / `Bun.spawnSync` (the gap table in section 2). `bridge-process.js` reads the bridge's URL line
from a `Bun.spawn` pipe instead of `setReadHandler`.

### B5. The REPL base class and the key loop (decided 2026-12-09: a new input loop over `LineEditor`)

`ChatREPL extends REPL` (`from 'repl'` = `qjs-modules/lib/repl.js`), and that base is QuickJS-shaped: `io.setReadHandler`,
`os.signal/isatty/platform`, `util`, `std` (`evalScript`, `loadScript`, `gc`), `inspect`. `ChatREPL` uses none of the
evaluation part. `termReadHandler` in `repl.js` drains stdin synchronously in one loop, which the queueing and `/exit`
logic relies on.

Decision: phalanx gets its own input loop, `lib/tui/input-loop.js`, and `ChatREPL` stops extending `REPL`.
- Input: `onReadable(0)` (gap table, section 2) -> bytes -> `decodeKeys` -> `LineEditor#key` (a pure state machine that
  never touches a tty) -> `submit` / history / completion callbacks. The drain-in-one-pass behaviour of
  `termReadHandler` is kept (all keys of one read are handled before anything else runs).
- It takes over from `REPL` only what `ChatREPL` uses: history (`historyAdd`, load/save), the completion callback,
  `run()`, the cleanup handlers and `exit()`, the piped mode, the line-editing display through `layoutInput`.
- One loop for both runtimes: written and tested on qjsm first (same behaviour as today: `/exit`, Esc, Ctrl-C x2/x3,
  `/stop`, queue, paste), then it runs on Bun with the backend of section 2.
- qjs-modules' `repl.js` stays as it is (the qjsm-only evaluation REPL); nothing is ported there.

### B6. Signals and terminal events

`os.signal` for SIGINT/SIGTERM/SIGHUP (`repl.js`, 6773) and `SIGWINCH` from `util` (`tui.js`): Bun has
`process.on('SIGINT' | 'SIGTERM' | 'SIGHUP' | 'SIGWINCH')`; `process.stdout.on('resize')` is simpler. These are the `onSignal` and `onResize` gaps of section 2. Raw mode makes Ctrl-C arrive as byte 3 (the code already handles it as a key), so
`SIGINT` only matters while the terminal is not raw.

### B7. Unix sockets: control socket, `phalanx-ctl`, peers

`lib/agent/control-socket.js`, `ctl.js`, `lib/agent/peer.js` use `sockets` (`Socket`, `SockAddr`, `AF_UNIX`) and
`textcode`. Bun: `Bun.listen({unix})` and `Bun.connect({unix})`; `TextDecoder/TextEncoder` are globals. The framing
(newline-delimited JSON) is runtime-independent, so only the thin socket layer changes: behind `listen(path, onData)` and `connect(path)` in the qjs-modules backend (gap table, section 2). `web/server.js` already uses `Bun.connect` for the client side.
The network pane's socket list: with no `LWSContext.sockets()`, the `LLMClient` transport registers each connection it opens
(id, protocol, peer, counters) so `ownSockets()` has something to show on both runtimes.

### B8. Smaller runtime-specific things

| item | where | Bun |
|---|---|---|
| `scriptArgs` | `repl.js` (8), `ctl.js`, `ollama-client.js` | `process.argv.slice(2)`; `compat.args` |
| `import.meta.main`, `import.meta.url` | `shish-gaps.js`, `build-id.js` | `import.meta.main` exists in Bun; `import.meta.url` is fine |
| `child_process`, `process`, `path`, `fs` imports | `repl.js`, `tools/` | already node names: work on Bun as they are |
| `from 'wasm'` | `lib/wasm-bridge.js` | its header says it already runs in a browser; use the global `WebAssembly` and `node:wasi` |
| `from 'util'` (`SIGWINCH`), `inspect`, `misc` | `tui.js`, `repl.js` | B6; `node:util` `inspect` for output |
| `stringWidth`, `stripAnsi`, `wrap`, `truncate` from `terminal` | 29 files | provided by the portable terminal layer (JS versions) |
| `#!/usr/bin/env qjsm`, `qjsm` in usage text | `repl.js`, help text | a second shebang entry `bin/phalanx-bun`, usage says `bun repl.js` |
| CMake install layout, `build-id` via `git describe` | `CMakeLists.txt`, `lib/build-id.js` | run from the source tree on Bun; build-id through `Bun.spawnSync` |
| timers and the event loop | whole code base | Bun's loop is the same model; the 20 ms lag slicer (`lib/lag.js`) and `startLagWatch` use `setTimeout` only |
| `tests/` (110 files) run as `qjsm tests/test-X.js` | all | they are plain scripts that throw; `bun tests/test-X.js` works once `compat` is in place; add `tests/run-all.sh RUNTIME` |

### B9. Things that will differ in behaviour, not API

- No lws TLS options: `LWS_SERVER_OPTION_*` goes away; Bun's TLS is the system store (set `NODE_EXTRA_CA_CERTS`).
- `abort()` while reading a body: confirm that aborting a Bun `fetch` rejects the pending `reader.read()` at once.
- stdout writes: `process.stdout.write` is async on pipes, but `ttyWrite` in the Bun backend is `fs.writeSync`, so the
  TUI's "one write per frame" rule holds as long as every frame goes through `ttyWrite`.
- Memory and `/proc` readers (`processInfo`) are the same on Linux; on other systems they return `undefined`.

## 4. Order of work

Each step ends with the tests of that area green on both runtimes, and a ChangeLog entry.

1. **Harness for two runtimes.** `tests/run-all.sh qjsm|bun`, the list of gaps (section 2) opened in qjs-modules,
   record today's baseline (which tests pass under `bun` with no change: pure-JS ones such as `test-abbreviate`,
   `test-pending-text`, `test-explore` with the fake client).
2. **Node names for `std`/`os`** (B3, B6, B8 small items): the mechanical rewrite of the imports, gaps added to qjs-modules first. Tests: all pure
   tests under Bun.
3. **Subprocesses** (B4): `run-command.js`, `shish-gaps.js`, `shell-ast.js`, `build-id.js`, the `popen` calls.
   Tests: `test-run-command`, `test-write-guards`, shish tests.
4. **`LLMClient`** (B1, B2): base class + `lws` transport, Ollama first, then OpenAI and Gemini (pure refactor on qjsm);
   then the `fetch` transport; `proxy-probe`, `cdp-token`, `shell-ui-server`. Tests: a local fake server (`Bun.serve`) for streaming,
   abort, timeout; live check against the local Ollama and the gateway.
5. **Unix sockets** (B7): `control-socket`, `ctl.js`, `peer.js`; `phalanx-ctl` against a Bun session and against a
   qjsm session (mixed).
6. **Input loop** (B5): `lib/tui/input-loop.js` over `LineEditor`, `ChatREPL` stops extending `REPL`; the biggest change to
   existing code, so it goes last of the structural ones; first on qjsm (same loop, prove no regression: `/exit`, Esc, Ctrl-C x2/x3, `/stop`, queue), then on Bun.
7. **TUI on Bun**: frame writes (B9), resize, mouse, `/split`, verbose. Check in tmux, as the resize work does.
8. **Docs and packaging**: README "Running on Bun", `bin/phalanx-bun`, the `17_ARCHITECTURE.md` source map (layer rule: no `std`/`os`/`misc` import in phalanx, only node/Bun names and `terminal*`), ChangeLog.

Rough weight: steps 1-3 small, 5 small, 4 and 6 large, 7 medium.

## 5. Decisions

Decided (2026-12-09):
- **Input loop:** a new one over `LineEditor`, `ChatREPL` no longer extends `REPL` (B5).
- **SOCKS:** stays; `proxy-probe` keeps its own handshake, over `node:net`/`Bun.connect` on Bun.
- **`phalanxd`:** stays on qjsm, not anytime soon on Bun.
- **Where the common backend lives:** the gaps of section 2 go to qjs-modules, phalanx only imports (follows from "Bun
  uses the qjs-modules abstractions"; revisit only if the user says otherwise).
- **Common HTTP client:** a generic `LLMClient` base class with a two-implementation transport; `OllamaClient`,
  `OpenAIClient` and `GeminiClient` are built on it (B1).

Open:
1. Is Bun a first-class target (both runtimes in CI) or a convenience (qjsm stays primary)? The user said "maybe".
   Until decided, every step keeps the qjsm path working and adds Bun beside it; nothing is removed.

## 6. How to check progress

```
grep -rlE "from '(std|os|misc|io|lws\.so|sockets|textcode|repl|util|wasm)'" lib repl.js ctl.js | wc -l   # target: 0 (the lws backend of transport.js aside)
grep -rn "qjs-lws/" lib repl.js ctl.js | wc -l                                                    # target: only the lws backend
tests/run-all.sh bun    # target: the same list green as tests/run-all.sh qjsm
```

## 7. Granular task list — the quickjs-only surface in `lib/` (audit 2026-12)

Inventory of every import in `lib/` that does not resolve on Bun. Specifier mix (file counts):
bare `'std'` 68, `'quickjs:os'` 60 (45 files use **both**, union 83), `'lws.so'` 9, `'lws/context.js'` +
`'lws/protocols.js'` 3, `'sockets'` 2, `'textcode'` 4, `'quickjs:repl'` 1, `'quickjs:util'` 1.
Names actually used: `std` — loadFile 37, getenv 27, open 22, out 14, popen 13, exit 12, getenviron 5,
err 5, setenv 2, puts 1, in 1, fdopen 1; `os` — setTimeout 23, getpid 16, clearTimeout 16, stat 15,
readdir 14, realpath 10, S_IFDIR 9, mkdir 8, kill 8, getcwd 7, exec 7, isatty 6, ttyGetWinSize 6,
S_IFREG 6, rename 5, open/close/read/seek 12, waitpid 4, signal 4, remove 4, WNOHANG 4, setReadHandler 3,
O_* 7, pipe 2, sleep 2, lstat 1. Nothing in `lib/` imports `misc`, `io`, `wasm`, `mmap` or `yaml`
(`lib/wasm-bridge.js` takes the `wasm` module as a *parameter*, no import — already portable).

One task = one commit = one grep-verifiable slice, each leaving `qjsm repl.js` green. Pure renames
(T1–T5, T7–T9) need no qjs-modules change; T6, T10, T11, T12 need the gap table (section 2) first.

### T1. `std.out` / `std.err` / `std.in` -> `process.stdout` / `process.stderr` / `process.stdin`

- what: 20 files (`lib/boot/*`, `lib/agent/chat-round.js`, `lib/agent/shell-ast.js`, `lib/tui/{tui,chat-repl,session-ui}.js`,
  `lib/session/*`…); `puts(s)` calls become `write(s)` (both have them; qjs-modules' `out` object already exposes both,
  so T1 is *mostly* an import-name change, not a call-site change).
- out of scope: anything that passes `std.out` as a *FILE handle* to C-level APIs (check `lib/tui/tui.js:205`,
  `lib/lag.js`; those move to `ttyWrite` with T11/T13).
- verify: `grep -rn "from 'std'" lib/ | grep -c "out\|err\|in"` drops by ~20 files; pure tests green on qjsm.

### T2. `std.getenv` / `std.getenviron` / `std.setenv` / `std.unsetenv` -> `process.env`

- what: 44 files (lib.std.getenv 27, getenviron 5, setenv 2 in `lib/config.js`, `lib/session/session-env.js`).
- shape: `getenv(x)` -> `process.env[x]`; `getenviron()` -> `{...process.env}` (return a copy, callers do not mutate);
  `setenv/unsetenv` -> assignment/delete.
- verify: `grep -rn "getenv\|getenviron\|setenv" lib/` -> 0 outside comments.

### T3. `std.loadFile` -> `fs.readFileSync(p, 'utf8')` null-on-error

- what: 37 files. Add **one** helper `lib/fs-read.js`: `loadFile(p)` (null on error, byte-identical semantics) so the 37
  call sites only change their import line. This helper stays in phalanx (it is a convention, not an API).
- verify: `grep -rn "loadFile" lib/ | grep -v "lib/fs-read.js"` -> only the helper and the 37 now-importing-it lines.

### T4. `std.open` FILE trio (`open`/`puts`/`close`/`readAsString`/`fdopen`) -> `fs.openSync`/`writeSync`/`readFileSync`

- what: 22 files; the `fdopen` in `lib/session/session-env.js` (redirect a FILE) is the one real design question — becomes
  `fs.openSync` + a wrapper object with a `puts` method, or direct `writeSync`. One sub-task, review separately.
- verify: no `std.open` left; `tests/test-write-guards.js` green.

### T5. `std.exit` -> `process.exit` (12 files)

- pure rename, trivial; do it with T1 in the same commit if convenient (same files).

### T6. `std.popen` -> `child_process.execSync` / `Bun.spawnSync` (13 files) — needs qjs-modules gap

- what: `lib/build-id.js`, `lib/shish-gaps.js`, `lib/session/harness.js`, `lib/agent/{peer,shell-ast}.js`,
  `lib/attach/clipboard.js`, `lib/boot/{models,start}.js`, `lib/commands/session.js`, `lib/gateway/cdp-token.js`,
  `lib/match.js`, `lib/project/reference-files.js`, `lib/tui/session-browser.js`, `lib/clients/ollama-client.js`.
- the qjs-modules side (`bun/spawn.js` already has the qjsm backend) must provide a sync `popen(cmd, mode) -> {out, code}`
  or plain `execSync` with the same "null on failure" contract before this starts.
- verify: shish tests + `tests/test-popen-*` green on both runtimes.

### T7. `os.setTimeout` / `os.clearTimeout` -> global `setTimeout` / `clearTimeout` (23 / 16, in 30+ files)

- pure rename; qjs-modules' global timers behave the same (event-loop model, section B8).

### T8. `os` filesystem names -> `node:fs` (60 files)

- stat 15, readdir 14, realpath 10, mkdir 8, getcwd 7, rename 5, remove 4, open/close/read/write/seek 12,
  lstat 1, O_* 7, S_* 17 (`stat.mode & os.S_IFDIR` -> `fs.statSync(p).isDirectory()`, or keep the `S_IF*` constants
  from a 5-line `lib/fs-const.js` if `mode` is needed numerically — decide in that commit).
- `lib/project/file-exchange.js` and `lib/agent/{tool-requests,state}.js` have `rmSync throws on missing, os.remove did
  not` comments: add the try/catch there explicitly; that is the one semantic difference in the whole T8.
- split into two commits: (a) the read-only side (stat/readdir/realpath/getcwd), (b) the mutating side
  (mkdir/remove/rename/open/write/seek/lstat) so the `rmSync` semantics are the only change in (b).

### T9. `os.getpid` / `os.kill` -> `process.pid` / `process.kill` (16 / 8, ~15 files)

- pure rename.

### T10. the remaining `os` names: exec, waitpid, signal, setReadHandler, pipe, sleep, isatty, ttyGetWinSize — needs qjs-modules gaps

- `exec` (7) + `waitpid`/`WNOHANG` (4/4) + `pipe` (2): **all** in `lib/run-command.js`, `lib/gateway/bridge-process.js`,
  `lib/agent/background-shells.js` — this *is* B4, one task: `spawn()` from `bun/spawn.js` with the qjsm backend.
- `signal` (4) in `lib/agent/*` and `lib/session/restart.js`: the `onSignal` gap (B6).
- `setReadHandler` (3): `lib/agent/background-shells.js`, `lib/gateway/bridge-process.js` — the `onReadable` gap.
- `sleep` (2): `Bun.sleepSync` / qjs-modules' `sleep`.
- `isatty` (6) -> `node:tty`'s `isatty` (qjs-modules `tty.js` has it; verify), `ttyGetWinSize` (6) ->
  `terminal/core` `windowSize` (already portable, section 1).

### T11. the LWS clients -> `LLMClient` base + two transports (B1, B2)

- files: `lib/clients/{ollama,openai,gemini}-client.js` (each 450-770 lines, the `lib/lws.so` + `lws/context.js` +
  `lws/protocols.js` + `lib/lws.js` imports all die here), `lib/agent/background-shells.js`, `lib/gateway/bridge-process.js`,
  `lib/gateway/proxy-probe.js` (`lib.lws.so` `toString` -> `TextDecoder`, `TCPSocket` -> `Bun.connect`/`lib.node:net`),
  `lib/project/resources.js` (`LWSContext.sockets()` -> registry, B7), `lib/run-command.js` (`lib.lws.so` `toString`),
  `lib/agent/shell-ast.js` (`lib.lws.so` `toString`).
- order inside the task: (1) base class + `lib.lws` transport, Ollama; (2) OpenAI, Gemini; (3) `lib.fetch` transport +
  fake-server test on Bun; (4) `proxy-probe`, `bridge-process`, `background-shells`, `resources`, `run-command`,
  `shell-ast` to the common surface. Sections B1-B2 already specify the shape; this section only pins the file list.

### T12. unix sockets -> the `lib.listen`/`lib.connect` unix backend (B7)

- files: `lib/agent/control-socket.js` and `lib/agent/peer.js` (`lib.sockets` `Socket`/`SockAddr`/`AF_UNIX` + `lib.textcode`),
  `lib/gateway/cdp-token.js` (`lib.textcode` `WebSocketStream` -> global `WebSocket` + a small shim),
  `lib/clients/openai-client.js` (`lib.textcode` — dies with T11 step 1, so just delete the import there).
- the qjs-modules side: `lib.listen(path, onData)` / `lib.connect(path)` with the `lib.Bun.listen({unix})` /
  `lib.Bun.connect({unix})` backend, newline-JSON framing stays in phalanx.

### T13. `lib.tui.chat-repl.js`: drop `from 'lib.quickjs:repl'` (B5)

- one file, the only `lib.quickjs:repl` user. `ChatREPL` stops extending `REPL`, gets `lib/tui/input-loop.js` over
  `lib.LineEditor`; `historyAdd`/load-save/completion/`run()`/`exit()`/piped mode move from the base class to the loop.
  Written and regression-tested on qjsm first (`/exit`, Esc, Ctrl-C x2/x3, `/stop`, queue), then it just runs on Bun.

### T14. `lib.tui.tui.js`: `lib.quickjs:util` `SIGWINCH` -> the `onSignal` gap (B6)

- one line; do it in the T10 commit.

### T15. `scriptArgs` -> `process.argv` (B8)

- files: `lib/clients/ollama-client.js` (8 uses), `lib/gateway/freellm.js` (4). A `lib.compat.args` shim is the
  alternative; decide when T11 lands the clients (if the base class owns argv it is one place).

### T16. `lib.build-id.js`: `os` -> `Bun.spawnSync` for `git describe`

- one file; rides on T6's sync-spawn gap.

### T17. gate: `lib.tests.run-all.sh` takes a `RUNTIME` argument

- `lib.tests/run-all.sh qjsm|bun`, record the baseline (which of the 110 tests are already pure-JS and green on Bun
  with zero changes: e.g. `lib.tests.test-abbreviate.js`, `lib.tests.test-pending-text.js`, `lib.tests.test-explore.js`),
  and add the section-6 greps as a `lib.tests/check-port.js` (target 0 / "only the lib.lws backend").

Dependency order: T1, T2, T5, T7 (pure, any order) -> T3, T4, T8, T9 (pure, any order) -> T15, T14 ->
qjs-modules gaps (`lib.spawn`/sync popen, `lib.listen`/`lib.connect` unix, `lib.onSignal`, `lib.onReadable`,
`lib.onResize`) -> T6, T16 -> T10 -> T11 -> T12 -> T13 -> T17 last. T13 and T17 are the only ones that change
how anything behaves; everything before them is import-line surgery that must be bit-for-bit green on qjsm.
