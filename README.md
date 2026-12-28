# phalanx

A coding assistant that lives in your terminal. You describe what you want in plain words; phalanx reads your
project, asks a language model, and edits files and runs commands for you. It asks before it runs a command.

You choose the model:

| Provider | What you need |
|---|---|
| `freellm` (default) | a [freellmapi](https://github.com/tashfeenahmed/freellmapi) gateway: many free tiers, automatic failover |
| `ollama` | a local [Ollama](https://ollama.com) server; nothing leaves your machine |
| `gemini`, `openai` | an API key; `openai` covers any compatible endpoint |
| `bridge` | free chat websites (DeepSeek, Qwen, ...) driven in your own browser |

## First steps

```sh
cd ~/my-project
phalanx                                    # or: phalanx --provider ollama --model NAME
```

Then just type:

```
> explain what src/main.c does
> fix the bug in `lib/parse.js` and run the tests
> review *.md
```

- Name a file, directory or glob in your prompt and it is attached; there is no `@` syntax.
- Every file the model changes is shown as a diff. `/undo` takes back the changes of the last prompt.
- Enter while it works queues your next prompt. Ctrl-C or Esc cancels the request.
- Sessions are saved; `/sessions` browses them.

| Command | What it does |
|---|---|
| `/help` | every command |
| `/keys` | keyboard shortcuts |
| `/model` | show or change the model |
| `/config` | show or save your defaults |

## More than a chat

- **Web console** (`phalanxd`): watch and drive your sessions from a browser or phone.
- **Scripting:** pipe prompts in, or control a running session with `phalanx-ctl`.
- **Sub-agents and failover:** split work between models and carry on when one hits its limit.

## Install

phalanx runs on **qjsm**, the QuickJS shell of [qjs-modules](https://github.com/rsenn/qjs-modules); install that
first. You also need git, cmake 3.16 or newer and a C compiler.

```sh
git clone https://github.com/rsenn/phalanx.git
cd phalanx
cmake -S . -B build/$(gcc -dumpmachine)
cmake --build build/$(gcc -dumpmachine)
cmake --install build/$(gcc -dumpmachine)          # prefix /usr/local
```

This installs `phalanx` and `phalanx-ctl`. The one other dependency,
[qjs-lws](https://github.com/rsenn/qjs-lws), is found next to the source tree or else cloned and built.

| cmake option | Default | Meaning |
|---|---|---|
| `QJS_LWS_ROOT` | searched | qjs-lws source tree to use |
| `BUILD_QJS_LWS` | `AUTO` | `ON` always clone and build it, `OFF` use an installed one |
| `PHALANXD_SERVICE_DIR` | `auto` | runit service directory of the web console; empty: no service |
| `PHALANXD_USER`, `_HOST`, `_PORT` | `roman`, `127.0.0.1`, `8099` | who the web console runs as and where it listens |

To run from the source tree without installing: `qjsm repl.js`.

## Configure

Settings live in `~/.config/phalanx/` (`$XDG_CONFIG_HOME` is honoured):

| File | Content |
|---|---|
| `env` | `KEY=VALUE` lines read at startup, for keys and URLs |
| `settings.json` | default options (provider, model, ...); easiest through `/config set KEY VALUE` |
| `system.md` | replaces the built-in system prompt |

```sh
# ~/.config/phalanx/env - set what your provider needs
FREELLMAPI_KEY=freellmapi-...
FREELLMAPI_URL=http://localhost:3001/v1
GEMINI_API_KEY=...
OPENAI_API_KEY=...
```

For `ollama`, pull a model first (`ollama pull NAME`). For `bridge`, start Chrome with
`--remote-debugging-port=9222` and log in to the sites. A command-line option wins over a saved setting.

Web console, once installed:

```sh
sudo ln -s /var/service/phalanxd /etc/service/phalanxd   # enable the runit service
qjsm web/server.js --show-token                          # the login token
```

## Where to look (index for people and LLMs)

| To find | Read |
|---|---|
| every option, command and key | [doc/22_MANUAL.md](doc/22_MANUAL.md) |
| how it is built; read before changing code | [doc/17_ARCHITECTURE.md](doc/17_ARCHITECTURE.md) |
| design, plans, measurements | [doc/INDEX.md](doc/INDEX.md) |
| developer tools | [tools/INDEX.md](tools/INDEX.md) |
| shell scripts | [scripts/INDEX.md](scripts/INDEX.md) |
| service files of the web console | [runit/INDEX.md](runit/INDEX.md) |
| cheat sheets on outside code | [reference/INDEX.md](reference/INDEX.md) |
| rules for working on this repository | [CLAUDE.md](CLAUDE.md) |
| open work, known defects, history | [TODO.md](TODO.md), [BUGS](BUGS), [ChangeLog](ChangeLog) |

The code is in `repl.js` (entry), `ctl.js`, `lib/` (the implementation, by area), `web/` (web console) and `tests/`.
