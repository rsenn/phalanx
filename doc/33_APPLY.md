# Scripted apply of handoff tasks (`/apply`)

A handoff task that ships a finished patch needs no model: phalanx runs it as a script and asks a model only
when a step fails. Task queue and `status.md` as written by the phalanx-drive skill.

## The block

A task file takes part when it holds one fenced block with the info string `handoff`, JSON inside. The prose of
the task file stays; it is what the model reads after a failure.

````
```handoff
{
  "patch": "BF6b.patch",
  "files": ["lib/binfmt/binfmt_init_pe.c", "tests/test_binlist.sh"],
  "env": { "B": "build/x86_64-linux-gnu" },
  "steps": [
    { "run": "cmake $B && cmake --build $B --target all_tests binlist" },
    { "run": "$B/tests/all_tests", "expect": "FAILURE: 0" },
    { "run": "TMPDIR=$T sh tests/test_binlist.sh $B/binlist" },
    { "run": "cmake --build $B && cmake --install $B" }
  ],
  "changelog": { "file": "ChangeLog", "heading": "{date}:", "text": "- binfmt: `binlist -e` works on PE" },
  "edits": [
    { "file": "TODO", "delete_line": "    BF6b exports, PE" },
    { "file": "BUGS", "delete_entry": "- binfmt-macho-unchecked:" },
    { "file": "TODO", "replace_entry": "- binfmt-listing:", "with": "- binfmt-left-out:\n  text" }
  ],
  "commit": "binfmt: add PE exports",
  "push": ["origin main", "local main"]
}
```
````

| Key | Meaning |
|---|---|
| `patch` | beside the task file; default `ID.patch` |
| `files` | required; exactly the files the patch touches |
| `env` | variables for every step; `T` is always a new empty directory |
| `steps` | run in the project root after the patch; `exit` (0), `expect` / `reject` (regex on the output), `timeout` (s, max 600) |
| `changelog` | `text` goes on top of the bullets under `heading` (`{date}` = today); a missing heading is made at the top |
| `edits` | `delete_line`: that exact line. `delete_entry` / `replace_entry`: the line and all blank or indented lines after it |
| `commit` | required; the message as it is, no trailer is added |
| `push` | `"REMOTE BRANCH"` each; nothing starting with `-` or `+` |

## Order

Lines of `status.md` from the top; the project root is the git top level of that directory.

1. `[x]` and `[!]` are passed over. A `[~]` line, or a `[ ]` task without a block, ends the scripted part: the
   model takes it from there.
2. `Needs: ID,ID` in the task file: a needed task that is `[!]` blocks this one (`[!]`, note `needs ID`); one not
   done ends the scripted part.
3. Preflight: nothing staged; patch, record files clean; the patch touches exactly `files`; `git apply --check`.
4. Mark `[~]`, apply, run the steps, write ChangeLog and edits, stage `files` and the record files by name,
   commit, push.
5. Mark `[x]` with `check ok, HASH`.

A failing point stops the queue, leaves the tree and the `[~]` mark as they are, and hands the failing command
and its output to the model, which finishes the task or marks it blocked by the rules of the task file.

The patch and the record edits show in the changes pane (Alt-1), one entry per file titled `apply PATH`, as
the model's edits do: as soon as they are in the tree, so a failing task shows them too.

## Starting it

- `/apply DIR|TASK-FILE`.
- A typed request that names `prompt.txt` or a `task*` file of a directory with `status.md` ("Read
  handoff/x/prompt.txt and follow it.") runs the scripted tasks first; the model gets the line only when
  something is left.
- The commands are shown and asked for once ("yes, whole session" ends the asking). Declined: nothing runs and a
  typed request goes to the model unchanged.

## Pasted calls and scripts (Y38)

`/apply ` typed, then a paste: JSON tool calls or a shell script (here-docs that write files, scripts that gather
something for the clipboard). The paste stays in the input line, and nothing runs when it arrives.

- JSON: the common shapes (`name` with `input` / `arguments`, OpenAI `tool_calls`, Anthropic `tool_use`; one, an
  array or one per line, fenced or not; the planner's `{"calls": [{"read": ...}]}`).
- A whole reply may be pasted: files, patches and shell blocks become calls in order, prose is shown as not
  run, a part that is not closed refuses the paste (`35_EXTRACT.md`).
- Shell: dry-run by shish's `tools/dryrun.js` (`PHALANX_DRYRUN`, else `~/Sources/shish/tools/dryrun.js`). Its file
  calls replace the script only if the run is `ok`, exit 0, silent on stderr, leaves at least one call, and the
  script names no `chmod` or `ln` (dryrun.js drops those). In every other case, and without dryrun.js, the
  original script is the one command call, and why is said.
- Both become phalanx's own tool calls (`write_file`, `edit_file`, `run_command`), are shown, asked for once and
  only then executed, as a model's calls are (changes pane, `/undo`). An unknown tool name refuses the paste. A script after a changing call is
  not dry-run.

## A call the harness missed (`to=`)

`/apply to=ID` and then the paste, copied from the agent's web chat: the calls
are shown, asked for and run as above, and their results are sent to the agent,
which goes on with them. `to=main` gives them to the session's model.

`to=` counts only as the first word: further on it is part of the paste. With
`to=` anything that is no handoff directory is a paste, one line included.
