# CLAUDE.md (phalanx)

The rules of `/home/roman/Sources/qjs-lws/CLAUDE.md` apply here: the four behavioural guidelines, the BUGS
format, running scripts with qjsm, option-object casing, the ChangeLog format, "Record design decisions BEFORE
implementing them", and the git rules (no `Co-Authored-By` or `Claude-Session` trailers, stage files by name). Claude
Code does not load it from here (this repository moved out of `qjs-lws/examples/` on 2026-12-08), so it is imported:

@/home/roman/Sources/qjs-lws/CLAUDE.md

What follows is what is added for phalanx; where the two differ, this file wins. The qjs-lws parts of that file
(Response, GitHub Pages, its own ChangeLog) do not concern this repository.

See `## repl.js size & structure`: new logic goes to `lib/`, `repl.js` stays thin; use `tools/extract-js.js` /
`tools/move-function.js` for migrations; update `tools/dest-map.json` with reviewed destinations.

phalanx keeps its own `ChangeLog`, `BUGS` and `TODO.md` in this directory (the root ones do not take its changes),
and its design in `doc/17_ARCHITECTURE.md`, the plan in `doc/18_PLAN.md`.

## Comments

Short and readable, a shape the eye takes in, not a block of prose. Applies to every comment you write or rewrite;
comments you are not otherwise touching stay as they are (Surgical Changes), and most existing ones are JSDoc
(`/** ... @param ... */`), which stays valid.

- Starts lowercase, unless the first word is an identifier that starts with an uppercase letter. Later sentences are
  fragments or follow after `;`.
- 75 columns at most, measured after the leading ` * ` or `/* `.
- A comment on behaviour is 4 lines at most; more than that is restructured: a one-line summary, then a short list
  or a table, never an unbroken paragraph. Object members get 1-2 lines on the member.
- A function's first line says what it does in plain words; after two lines a reader who has not seen the code can
  say what goes in and what comes out.
- State the current rule and, if not obvious, the one reason it has to be so. No "used to X / now Y", no references to
  `TODO.md`, issue names or "confirmed via repro X": that belongs in the commit message.
- Show instead of telling: a literal, an expression or a before/after pair beats a sentence. One concrete input and
  its result beats a description of the shape.
- One comment per function, never one block shared by several.
- Parameters, one per line, as aligned columns, with a blank ` *` line before and after:

  ```js
  /* one-line summary of what the function does.
   *
   *   Array   items  what this argument is / controls
   *   number  x, y   where it opens, screen pixels
   *
   *   returns  what the return value means
   */
  ```

- Multi-line code inside a comment is fenced with ```js on its own comment line; a one-line snippet stays in
  single backticks.
- A function, class or object that other files use gets a header block at its declaration, in JS terms: `Name: what it
  is`, then the usage as a fenced example, then arguments and result as columns, then what it throws. See
  `applyProviderBlocks` in `lib/gateway/provider-blocks.js` for the size to aim for.

## repl.js size & structure

Goal: `repl.js` stays a thin entry/harness around `lib/`: target about 1000 lines and at most 50 KB (today 9000+ lines,
450 KB; see `TODO.md`). All implementation logic and behaviour belongs in `lib/`, by area: `lib/tui/`, `lib/session/`,
`lib/agent/`, `lib/gateway/`, `lib/failover/`, `lib/project/`, `lib/attach/`, `lib/clients/`, `lib/*.js`.

- New functionality goes into `lib/`, never into `repl.js`. `repl.js` holds boot and entry wiring and calls into `lib/`.
  If it needs something, import it from `lib/` or add it to the right `lib/` module first. A small helper that only
  `repl.js` wiring uses still goes to `lib/` (a boot or init module); `repl.js` does not grow.
- Do not add helpers, constants or closures to `repl.js`.
- When you edit a function that still lives in `repl.js` and is not strictly boot/wiring, migrate it to `lib/` as part
  of the change (or at least do not grow it in place). Use `bun tools/extract-js.js ...` to plan and
  `bun tools/move-function.js ...` to move; keep `tools/dest-map.json` updated with the reviewed destinations.
- Behaviour stays the same: the smoke tests and the existing tests pass after each move; shared state is exported and
  imported back (or wrapped in setters) as the planner decides.
- Comments in `repl.js` describe the current layout for an LLM reader (which area owns what in `lib/`, what remains in
  `repl.js`), in the present tense. No "moved from/to" history (that is the ChangeLog).
- New code in `lib/` is findable by name and purpose: no catch-all files (`look.js`, `util.js`, `helpers.js`), and no
  one-function-per-file sprawl where one cohesive module says the purpose better.

## Track detours in TODO.md

The global rule "Track detours" applies. Here the task list is `TODO.md` in this directory: put the entries at the top
of "Open right now", mark the one in progress, and say what is postponed. Update them as they close.

## Task IDs in TODO.md

Always classify every `TODO.md` item as `<LETTER><number>[.<sub-task>]`: `H9`, `H9.2`.

- every line with a tick box has one, in bold right after the box: `- [ ] **H9** transcript scrollbar`.
- the letter is the kind of work, from the table in `TODO.md`; a new kind gets a new letter and a row there.
- a new item takes the next free number of its letter: check `TODO.md`, `BUGS`, `ChangeLog` and `doc/` first. A
  number is never reused or renumbered.
- sub-tasks are `.1`, `.2` under their item, one level only.
- an item covering several old IDs takes one and names the others: `**B3** (with B4, B5)`.

## Userscript version

Every committed change of `scripts/phalanx-overlay.user.js` raises its `@version`, in the same commit: Tampermonkey
updates an installed copy only for a higher number. The number is `major.minor.patch`:

| Part | Raised for |
|---|---|
| major | the console and the script no longer work with the other's older version |
| minor | a new or changed feature |
| patch | a fix, comments, metadata |

Name the new version in the history table of `doc/27_OVERLAY.md`.

## "Where is X?" answers

Every time the user asks where a facility or functionality of this project is located:

- Answer with the set of files and directories, and name the functions and classes/methods in each.
- Save that answer as a file in the session scratchpad directory, one file per question
  (`where-<topic>.md`).
- Copy the file's content to the clipboard (`xclip -selection clipboard < FILE`; `wl-copy < FILE` on
  Wayland). If copying fails, say so.
- Show the file's absolute path.

## Conventions

- Read `INDEX.md` first; update the indexes when you add, move or remove a file they name.
- ChangeLog: every change of the harness (`repl.js`, `ctl.js`, `smoke.sh`, `usage-baseline.js`, `lib/`, `tests/`, `doc/`,
  `README.md`, `BUGS`, `TODO.md`) goes in `ChangeLog` here, in the same task, newest entry first, GNU format as in the
  root `CLAUDE.md` (a header per day and author, a TAB before each `* file (function):`, 75 columns).
  Changes to `chat-bridge` (in the qjs-lws checkout, `examples/chat-bridge/`) are not logged here.
- Update popup text: automatic, nothing to edit. `cmake --install` makes the notes of a new web build from the
  `ChangeLog` entries that name a `web/` file and are new since the last build: the first sentence of each, joined
  with `; `. So the first sentence of a web entry is what the user reads on the phone: say what changed in plain
  words (`Monitor and Raw are one button.`), not file or function names. `web/version.json` keeps the ids of the
  entries already used (`seen`); `cmake/web-version.cmake` does it.
- Developer primer: `doc/17_ARCHITECTURE.md` is it (overview, source map, wiring, gotchas, tests). Update it in the same
  task as a significant change: a new or moved file in the source map, a new layer rule or wiring pattern, a gotcha you
  hit, a change to how tests or the install run. Keep it in descending order of importance and short. The decision
  goes in before the code (root rule).
- Tests: `qjsm tests/test-NAME.js`; a test that needs a terminal says so and is run as
  `script -qec "qjsm tests/test-NAME.js" /dev/null`. A change is not done until the tests that touch it pass; a new
  behaviour gets a test.
- Finish every task or fix before starting the next one, without asking: write a test for it (added to the existing
  `tests/test-*.js` of that facility, a new file only if none covers it), run it (with the tests that touch the change), reinstall (below), commit and push. Stage files by name; no commit while a test fails. Push
  `main` to both remotes, `origin` and `local`. A change with nothing to test or install (notes, docs) is still
  committed and pushed.
- Build directory: always `build/<host-triplet>/` (today `build/x86_64-linux-gnu`), never plain `build/`. Every
  `cmake -S . -B ...` and `cmake --install ...` below uses `build/$(gcc -dumpmachine)`; a bare `-B build` litters
  `build/` with a second tree.
- Every changeset (any file listed under ChangeLog above, `web/` included) ends with a full build and install, and a
  restart of the web server, without asking: `cmake -S . -B build/$(gcc -dumpmachine) && cmake --install build/$(gcc -dumpmachine) && sudo -n sv restart phalanxd`
  (the install does not require sudo; on permission problems do: `sudo chown $(id -u):staff /usr/local/ -R`).
  Then say that running TUI sessions still need `/restart`.
- After a change under `lib/` or `repl.js` that a running session should get: run `cmake -S . -B build/$(gcc -dumpmachine) && cmake --install build/$(gcc -dumpmachine)`
  here (`CMakeLists.txt`: installs `repl.js`, `ctl.js` and `lib/` with the qjs-lws import prefix stripped; finds qjs-lws, else clones and builds it, `BUILD_QJS_LWS`), then `/restart` the session. A
  running session keeps the code it started with.
- Keyboard table: a new or changed key goes in `lib/tui/keys-help.js` (`KEY_SECTIONS`); the block in `doc/22_MANUAL.md` is made from
  it (`UPDATE=1 qjsm tests/test-keys-help.js`). A new slash command also goes in `HELP_TEXT`, `HELP_SECTIONS` and
  `doc/22_MANUAL.md`; `README.md` stays a short introduction, install notes and index
  (`doc/17_ARCHITECTURE.md`, "how to add a command").
- Keep answers short. The language rule of the global `CLAUDE.md` stays (reply in the language of the prompt).
- Prompts: append every prompt that carries a requirement or decision (not "continue" or one-word answers) to
  `PROMPTS.md` in this directory, newest last, at the start of the turn. Header `## YYYY-MM-DD HH:MM - <dev>`, then
  the prompt verbatim as a `>` quote, secrets replaced by `[redacted]`. Same format as
  `~/Sources/one-time-pad/PROMPTS.md`.

## After every task or fix: test, install, commit, push

Every finished task or fix goes through these steps, without being asked:

1. Write a test for it and run it. Add it to the test file of the same
   facility if one exists (`tests/`, or an examples own `test/` and
   `test-*.js`), otherwise create a new file.
2. Re-install, always with the full build: `cmake --build
   build/x86_64-linux-gnu && cmake --install build/x86_64-linux-gnu`. No
   sudo is needed. On a permission error run
   ``sudo chown -R `id -u`:staff /usr/local/`` and install again. It
   installs the working tree, so look first for unfinished edits of another
   session.
3. Commit, following "Git commits" below.
4. Push to both remotes: `git push origin main && git push local main`.

A change with nothing to test or install (docs only) is still committed and
pushed. If a test fails, do not install or push; report it.
