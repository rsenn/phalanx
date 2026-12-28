# What a small local model can do: scenarios

`qjsm tools/scenario-bench.js [--model lfm3] SCENARIO...` runs the cases of `tools/scenarios/<name>.json`; `all` names every scenario.
Every check is mechanical.
On a terminal the exchange is shown as text, ours marked `▶`, the model's `◀` (`--pretty` when piped, `--quiet`
off); `--color` highlights the text too (JSON, XML, markdown, code), so markdown is shown rendered. `--verbose` prints each request and reply as raw JSON instead; `--out` always keeps them as `*.jsonl`. `--help` lists the
options. The planner (`bridge:*`) is simulated: its queries are written into the case files.

| Scenario | The model gets | It returns | Checked |
|---|---|---|---|
| recon | a question in prose; `list_directory`, `read_file`, `grep`, `outline` | a handoff: Answer, Evidence (`file:line`), Not found | expected facts named, invented paths, `file:line` that exist |
| shell | a task and its input files | one bash script | `bash -n`, then stdout or files after a run in `bwrap` |
| edit | prose with numbered code blocks; `edit_file`, `insert_above`, `write_file` | calls that name blocks by number | the resulting files, byte for byte |
| log | a long test or build output | TEST, AT, ERROR of the first real failure | the three fields; ERROR is a line of the log |
| pick | a task, the files of `lib/` and `tools/` with their header line | at most 6 paths | all files the real commit changed, none invented |
| repair | a broken tool call, the real tool schemas | the call it meant | tool name and arguments exactly |
| commit | the diff of a real commit | subject and ChangeLog entries | subject form, every changed file named, none invented |
| review | a task and a diff, some with a planted omission | done or not done, what is missing | the verdict, and the omission is named |

Decisions:

- review has complete diffs too, else "not done" every time would pass.
- pick and commit take their truth from git history, so they need the phalanx repository as `--root`.
- A run check ("do the tests pass?"), prompt routing and compaction recall are not built yet.

- edit: the model passes block numbers, not code, so it cannot corrupt what it copies. The harness refuses a
  number that does not exist, an `old` that is not found exactly once, a path the prose does not name, and a
  `write_file` over an existing file.
- shell: the script is untrusted. It sees `/usr` read-only and its own work directory, no network, 10 s.
- The window is 16384, as the other local jobs use: another size makes ollama reload the model.
- Full tool calls, `file:function` edits and fixed formats (XML, JSON) need no model and are not tested here.

`--handoff FILE` writes one markdown file instead of the files in `--out`, to paste into a web chat: the
setup and the question, a result table (passed runs per case), then for each failing case its first failing
exchange, clipped. The home directory is written as `~`.

`--models MASK,...` and `--max-size GB` sweep the local models of `ollama list`, smallest first, one after
the other (`ollama stop` between them). Sizes are the GB ollama shows; cloud models have none and are left
out. Result rows and the handoff name the model; the files in `--out` get it as a prefix.

What the harness does for the model (shell, pick, recon), because small models failed for lack of it:

- shell: the files are shown with the task; the script is run once in a copy and the model sees its output
  and the files after it, then may correct it once. The expected result is never shown.
- pick and recon: the harness searches `lib/`, `tools/` and `repl.js` for the words of the task first
  (`lib/project/task-search.js`, no model). pick chooses from the 20 best files; recon gets the 8 best as
  a start. The benchmark's own files are left out: they hold the answers. A tool call written as text counts.
