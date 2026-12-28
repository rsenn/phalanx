# What a small local model can do: scenarios

`qjsm tools/scenario-bench.js [--model lfm3] recon|shell|edit` runs the cases of `tools/scenarios/<name>.json`.
Every check is mechanical.
On a terminal the exchange is shown as text, ours marked `▶`, the model's `◀` (`--pretty` when piped, `--quiet`
off); `--color` highlights the text too (JSON, XML, markdown, code), so markdown is shown rendered. `--verbose` prints each request and reply as raw JSON instead; `--out` always keeps them as `*.jsonl`. `--help` lists the
options. The planner (`bridge:*`) is simulated: its queries are written into the case files.

| Scenario | The model gets | It returns | Checked |
|---|---|---|---|
| recon | a question in prose; `list_directory`, `read_file`, `grep`, `outline` | a handoff: Answer, Evidence (`file:line`), Not found | expected facts named, invented paths, `file:line` that exist |
| shell | a task and its input files | one bash script | `bash -n`, then stdout or files after a run in `bwrap` |
| edit | prose with numbered code blocks; `edit_file`, `insert_above`, `write_file` | calls that name blocks by number | the resulting files, byte for byte |

Decisions:

- edit: the model passes block numbers, not code, so it cannot corrupt what it copies. The harness refuses a
  number that does not exist, an `old` that is not found exactly once, a path the prose does not name, and a
  `write_file` over an existing file.
- shell: the script is untrusted. It sees `/usr` read-only and its own work directory, no network, 10 s.
- The window is 16384, as the other local jobs use: another size makes ollama reload the model.
- Full tool calls, `file:function` edits and fixed formats (XML, JSON) need no model and are not tested here.
