# Project Brief (`/brief`) — the whole picture

## What it is
The harness collects what a project says about itself — `CLAUDE.md`, `README`, `TODO`, `BUGS`, `ChangeLog`, `doc/`, the other text files, plus the file tree — and has a **local Ollama instruct model condense it** into a brief sized to fit the coding model's context window. That brief becomes the project context of the running session, so a small/cheap model can start working without the user pasting a giant dump. Nothing in `lib/project/` talks to the model that does the coding; the brief is the only hand-off.

Code: `lib/project/project-brief.js` (condense), `lib/project/explore.js` (explore), `lib/project/brief-from.js` (from FILE). Design notes: `doc/13_PROJECT-EXPLORATION.md`.

---

## The command
```
/brief [CHARS|refresh|show|save [FILE]|explore [CHARS]|from FILE [CHARS]]
```
- **`/brief`** (plain) → condense mode, default size
- **`/brief N`** → target size in chars instead of the computed one
- **`/brief refresh`** → rebuild even though the cache hit
- **`/brief show`** → show the last brief (`lastBrief`/`storeBrief`, cached per project)
- **`/brief save FILE`** → write it out as a file
- **`/brief explore [N]`** → explore mode
- **`/brief from FILE [N]`** → only the doc files that FILE names, **never source**, depth 1

---

## The three generation modes

| mode | what the model does | what the harness does |
|---|---|---|
| condense (default) | condenses the ranked docs — one call per long file, then merges | picks docs (`pickDocs`, up to 40 files, 40k chars read); **renders the tree itself** (a small model can't be trusted to copy a listing) and cuts it to its share of the size by making it shallower |
| explore | explores the root with `list_directory`, `read_file`, `grep` only | lists the root itself; refuses the final answer before `MIN_READS=3` files are read; `MAX_ROUNDS=10`, tools withdrawn on the last round; `MAX_NUDGES=2`; tool results capped at 4000 chars |
| explore + preload | as explore | the harness also reads the 3 top docs (`pickDocs` order) *as if the model had asked* before the model's first turn — the option exists, not yet wired into `/brief` itself |
| from FILE | condenses the named docs | path extraction only, docs not source |

---

## Size rule
`briefSize(ctxTokens)` = ~8% of the window in chars (`ctxTokens * 3.5 * 0.08`), clamped to 1500–12000. A 16k-token window → ~4587 chars.

---

## Model that writes it
The **handoff model** — default `qwen3:4b-instruct` (`HANDOFF_MODEL` in `lib/failover/handoff.js`), overridable via:

- `/handoff-model NAME` (in-session, persisted with the session)
- `--handoff-model NAME` (command line)
- `~/.config/phalanx/settings.json` → `{ "handoffModel": "qwen3:4b-instruct" }` or `/config set handoffModel qwen3:4b-instruct`

If that client can't connect, the current model writes the brief instead. Runs at temperature 0.2, numCtx 16384, no thinking.

---

## Caching
Per project, keyed by size + model + mtimes/sizes of the files → `/brief` on an unchanged project is free; `refresh` bypasses.

---

## Progress
A pane (via `stepLog` in `repl.js`) streams one line per step — a file condensed, an explore round — with a fill-by-estimate bar that freezes when the step ends.

---

## Benchmarks (2026-12-09, `qjsm tools/brief-bench.js ROOT...`)

| mode | phalanx (6000 chars) | qjs-lws |
|---|---|---|
| condense | 651 s (11 min), 7224 chars, 1/1 grounded | 687 s, 7219 chars, 0/0 |
| explore | 53 s, 7 rounds, 47k tokens, 4838 chars | 24 s, 6 rounds, 29k tokens |
| **explore + preload 3** | **8 s, 2 rounds, 4.9k tokens, 15/17 grounded** | **8 s, 2 rounds, 5.7k tokens, 10/10** |

Reading: condense is by far the slowest with no quality gain; plain explore wastes rounds on grep/listing; preloading the top docs gives the best brief in ~10x less time and 5–10x fewer tokens, naming real files (`repl.js`, `ctl.js`, …). Caveats: one run each, 4B models aren't deterministic; "grounded" counts backticked path-like tokens that actually exist — a brief written with bold names scores 0 and the check says nothing about it, so read the briefs too.

---

## Known problems found

1. **File listing was wrong for big trees** (fixed 2026-12-09): `runCommand` cuts output at 32 KB and splices a marker; the marker, cut paths and `find`'s stderr were ending up as "files" in the brief for any repo >~600 files. Now goes through a temp file (`tests/test-brief-list.js`).
2. **Container roots are not handled**: a root with no `.git` and many child repos (384 subdirs, 368 git repos, 100k+ files) falls back to `find | head -5000`, so the brief describes the *first* child in `find` order as the project.

---

## Open recommendations / not built

1. **Make preload the default of `/brief explore`** (3 docs by `pickDocs` order) — one option change + one test; measured 6.5x faster, ~10x fewer tokens.
2. **Retire condense as the default** once preload is in; keep it as `/brief condense` for models that can't call tools.
3. **Container mode**: for a root with no `.git` and many child repos — skip the recursive `find`, list children with a one-line identity each (README first line, `package.json` name, file count from `git -C child ls-files`), group them, and let the model explore one child at a time. Harness-only first; a per-child model summary is the optional second step.
4. **Judge quality, not just speed**: have someone who knows the projects read 3 briefs before deciding the default.

---

## Where it fits
`/brief` is the sibling of `/compact`, `/handoff` and the failover handoff — all summary-only work on the handoff model. The condensed docs of the 8 named files you gave me at the start of this session *are* one such brief: produced by this pipeline, with the model used for it named in the header.